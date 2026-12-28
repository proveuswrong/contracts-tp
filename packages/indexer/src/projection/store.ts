import {
	API_VERSION,
	type Claim,
	createInMemoryReadSource,
	type DecodedLogEvent,
	type DeploymentConfig,
	type IndexerHealth,
	type InMemoryDataset,
	type PoolHealth,
	projectDeploymentEvents,
	type ReadSource,
	recordDeploymentLog,
} from "@truth-post/sdk";
import type { Address } from "viem";
import type { ReadModel } from "../server/read-model.ts";

const ZERO_BIGINT = 0n;

function minBigInt(a: bigint, b: bigint): bigint {
	if (a <= b) {
		return a;
	}
	return b;
}

function maxBigInt(a: bigint, b: bigint): bigint {
	if (a >= b) {
		return a;
	}
	return b;
}

export interface ProjectionStoreOptions {
	readonly indexerId?: string;
	readonly deployments: readonly DeploymentConfig[];
	readonly onFollowPausedChanged?: (paused: boolean) => void | Promise<void>;
	readonly resolveBlockTimestamp?: (
		deploymentId: string,
		blockNumber: bigint,
	) => Promise<bigint | null>;
}

interface DeploymentLogBook {
	readonly config: DeploymentConfig;
	readonly events: Map<string, DecodedLogEvent>;
	readonly blockTimestamps: Map<bigint, bigint>;
	headBlock: bigint;
	chainHeadBlock: bigint;
	generation: number;
}

export interface ProjectionStore extends Required<ReadModel> {
	recordLogs(
		deploymentId: string,
		events: readonly DecodedLogEvent[],
		headBlock: bigint,
		headTimestamp: bigint,
		chainHeadBlock?: bigint,
	): void;
	recordChainHead(deploymentId: string, chainHeadBlock: bigint): void;
	recordSyncError(message: string): void;
	clearSyncError(): void;
	resetDeployment(deploymentId: string): void;
	isFollowPaused(): boolean;
	getDeploymentHeadBlock(deploymentId: string): bigint;
}

async function resolveExactBlockTimestamp(
	book: DeploymentLogBook,
	block: bigint,
	resolver?: ProjectionStoreOptions["resolveBlockTimestamp"],
): Promise<bigint | null> {
	const exact = book.blockTimestamps.get(block);
	if (exact !== undefined) {
		return exact;
	}
	if (resolver === undefined) {
		return null;
	}
	const generation = book.generation;
	const resolved = await resolver(book.config.deploymentId, block);
	if (resolved === null || book.generation !== generation) {
		return null;
	}
	book.blockTimestamps.set(block, resolved);
	return resolved;
}

function filterClaimsForScope(
	claims: readonly Claim[],
	defaultDeploymentId: string,
	deploymentId?: string,
	poolId?: bigint,
): Claim[] {
	const targetDep = deploymentId ?? defaultDeploymentId;
	return claims.filter(
		(claim) =>
			claim.deploymentId === targetDep &&
			(poolId === undefined || claim.poolId === poolId),
	);
}

function advanceChainHead(book: DeploymentLogBook, candidate: bigint): void {
	if (candidate > book.chainHeadBlock) {
		book.chainHeadBlock = candidate;
	}
}

function computeHeadLag(
	headBlock: bigint,
	recordedChainHead: bigint,
): { readonly chainHeadBlock: bigint; readonly lagBlocks: bigint } {
	const chainHeadBlock = maxBigInt(recordedChainHead, headBlock);
	return {
		chainHeadBlock,
		lagBlocks: chainHeadBlock - headBlock,
	};
}

function mergeDatasets(
	indexerId: string,
	datasets: readonly InMemoryDataset[],
	overallHeadBlock: bigint,
): InMemoryDataset {
	const receivingAddresses = new Map<string, Address>();
	const deploymentTimestamps: Record<string, bigint> = {};
	for (const dataset of datasets) {
		if (dataset.receivingAddresses !== undefined) {
			for (const [key, value] of dataset.receivingAddresses.entries()) {
				receivingAddresses.set(key, value);
			}
		}
		if (dataset.deploymentTimestamps !== undefined) {
			for (const [depId, timestamp] of Object.entries(
				dataset.deploymentTimestamps,
			)) {
				deploymentTimestamps[depId] = timestamp;
			}
		}
	}

	return {
		indexerId,
		currentBlock: overallHeadBlock,
		deployments: datasets.flatMap((dataset) => dataset.deployments),
		pools: datasets.flatMap((dataset) => dataset.pools),
		budgets: datasets.flatMap((dataset) => dataset.budgets),
		claims: datasets.flatMap((dataset) => dataset.claims),
		evidence: datasets.flatMap((dataset) => dataset.evidence),
		challenges: datasets.flatMap((dataset) => dataset.challenges),
		disputes: datasets.flatMap((dataset) => dataset.disputes),
		stakes: datasets.flatMap((dataset) => dataset.stakes),
		rounds: datasets.flatMap((dataset) => dataset.rounds),
		appealChains: datasets.flatMap((dataset) => dataset.appealChains),
		reputations: datasets.flatMap((dataset) => dataset.reputations),
		entitlements: datasets.flatMap((dataset) => dataset.entitlements),
		manifests: datasets.flatMap((dataset) => dataset.manifests),
		receivingAddresses,
		deploymentTimestamps,
	};
}

function wrapReadSourceWithClaims(
	source: ReadSource,
	claims: readonly Claim[],
	defaultDeploymentId: string,
	attachLag: (health: PoolHealth) => PoolHealth,
): ReadModel {
	return {
		getHealth: () => source.getHealth(),
		listDeployments: () => source.listDeployments(),
		getPools: (deploymentId) => source.getPools(deploymentId),
		async getPool(poolId, deploymentId) {
			const record = await source.getPool(poolId, deploymentId);
			if (record === null || record.health === null) {
				return record;
			}
			return {
				...record,
				health: attachLag(record.health),
			};
		},
		async getPoolHealth(poolId, deploymentId) {
			const health = await source.getPoolHealth(poolId, deploymentId);
			return health === null ? null : attachLag(health);
		},
		getFeed: (poolId, view, order, deploymentId) =>
			source.getFeed(poolId, view, order, deploymentId),
		getClaim: (poolId, claimId, deploymentId) =>
			source.getClaim(poolId, claimId, deploymentId),
		listPoolRounds: (poolId, deploymentId) =>
			source.listPoolRounds(poolId, deploymentId),
		getRound: (poolId, roundId, deploymentId) =>
			source.getRound(poolId, roundId, deploymentId),
		getAppealChain: (poolId, chainId, deploymentId) =>
			source.getAppealChain(poolId, chainId, deploymentId),
		getCurator: (poolId, address, deploymentId) =>
			source.getCurator(poolId, address, deploymentId),
		getAuthor: (poolId, address, deploymentId) =>
			source.getAuthor(poolId, address, deploymentId),
		searchClaims: (query, filter) => source.searchClaims(query, filter),
		async listClaims(deploymentId, poolId) {
			return filterClaimsForScope(
				claims,
				defaultDeploymentId,
				deploymentId,
				poolId,
			);
		},
	};
}

export function createProjectionStore(
	options: ProjectionStoreOptions,
): ProjectionStore {
	if (options.deployments.length === 0) {
		throw new RangeError("ProjectionStore requires at least one deployment");
	}
	const indexerId = options.indexerId ?? "projection-indexer";
	const books = new Map<string, DeploymentLogBook>();
	const deploymentOrder: string[] = [];

	for (const config of options.deployments) {
		if (books.has(config.deploymentId)) {
			throw new Error(`Duplicate deploymentId: ${config.deploymentId}`);
		}
		const initialHead = BigInt(config.deploymentBlock);
		books.set(config.deploymentId, {
			config,
			events: new Map(),
			blockTimestamps: new Map(),
			headBlock: initialHead,
			chainHeadBlock: initialHead,
			generation: 0,
		});
		deploymentOrder.push(config.deploymentId);
	}

	const defaultDeploymentId = deploymentOrder[0] as string;
	let followPaused = false;
	let lastError: string | null = null;
	let lastSyncedAt: string | null = null;
	let cachedDataset: InMemoryDataset | null = null;
	let cachedSource: ReadSource | null = null;

	function invalidateCache(): void {
		cachedDataset = null;
		cachedSource = null;
	}

	function requireBook(deploymentId: string): DeploymentLogBook {
		const book = books.get(deploymentId);
		if (book === undefined) {
			throw new Error(`Unknown deploymentId: ${deploymentId}`);
		}
		return book;
	}

	function computeOverallHeads(): {
		readonly headBlock: bigint;
		readonly chainHeadBlock: bigint;
		readonly lagBlocks: bigint;
	} {
		let headBlock = ZERO_BIGINT;
		let chainHeadBlock = ZERO_BIGINT;
		let lagBlocks = ZERO_BIGINT;
		for (const id of deploymentOrder) {
			const book = books.get(id);
			if (book === undefined) {
				continue;
			}
			if (book.headBlock > headBlock) {
				headBlock = book.headBlock;
			}
			const bookLag = computeHeadLag(book.headBlock, book.chainHeadBlock);
			if (bookLag.chainHeadBlock > chainHeadBlock) {
				chainHeadBlock = bookLag.chainHeadBlock;
			}
			if (bookLag.lagBlocks > lagBlocks) {
				lagBlocks = bookLag.lagBlocks;
			}
		}
		return { headBlock, chainHeadBlock, lagBlocks };
	}

	function attachDeploymentLag(health: PoolHealth): PoolHealth {
		const book = books.get(health.deploymentId);
		if (book === undefined) {
			return health;
		}
		const { chainHeadBlock, lagBlocks } = computeHeadLag(
			health.indexerHeadBlock,
			book.chainHeadBlock,
		);
		return {
			...health,
			chainHeadBlock,
			lagBlocks,
		};
	}

	function ensureCurrentMaterialized(): {
		readonly dataset: InMemoryDataset;
		readonly source: ReadSource;
	} {
		if (cachedDataset !== null && cachedSource !== null) {
			return { dataset: cachedDataset, source: cachedSource };
		}
		const perDeployment = deploymentOrder.map((id) => {
			const book = books.get(id) as DeploymentLogBook;
			return projectDeploymentEvents(
				book.config,
				Array.from(book.events.values()),
				{
					indexerId,
					asOfBlock: book.headBlock,
					asOfTimestamp:
						book.blockTimestamps.get(book.headBlock) ?? ZERO_BIGINT,
				},
			);
		});
		const { headBlock } = computeOverallHeads();
		cachedDataset = mergeDatasets(indexerId, perDeployment, headBlock);
		cachedSource = createInMemoryReadSource(cachedDataset);
		return { dataset: cachedDataset, source: cachedSource };
	}

	return {
		recordLogs(deploymentId, events, headBlock, headTimestamp, chainHeadBlock) {
			const book = requireBook(deploymentId);
			for (const event of events) {
				if (!recordDeploymentLog(book.events, deploymentId, event)) {
					continue;
				}
				book.blockTimestamps.set(event.blockNumber, event.blockTimestamp);
			}
			if (headBlock >= book.headBlock) {
				book.headBlock = headBlock;
				book.blockTimestamps.set(headBlock, headTimestamp);
			}
			advanceChainHead(book, chainHeadBlock ?? headBlock);
			lastSyncedAt = new Date().toISOString();
			invalidateCache();
		},

		recordChainHead(deploymentId, chainHeadBlock) {
			advanceChainHead(requireBook(deploymentId), chainHeadBlock);
		},

		recordSyncError(message) {
			lastError = message;
		},

		clearSyncError() {
			lastError = null;
		},

		resetDeployment(deploymentId) {
			const book = requireBook(deploymentId);
			book.generation += 1;
			book.events.clear();
			book.blockTimestamps.clear();
			const initialHead = BigInt(book.config.deploymentBlock);
			book.headBlock = initialHead;
			book.chainHeadBlock = initialHead;
			invalidateCache();
		},

		isFollowPaused() {
			return followPaused;
		},

		getDeploymentHeadBlock(deploymentId) {
			return requireBook(deploymentId).headBlock;
		},

		async setFollowPaused(paused) {
			followPaused = paused;
			await options.onFollowPausedChanged?.(paused);
		},

		async getSnapshotAt(block) {
			const { headBlock } = computeOverallHeads();
			if (block > headBlock) {
				return null;
			}
			let earliestDeploymentBlock: bigint | null = null;
			for (const id of deploymentOrder) {
				const depBlock = BigInt(
					(books.get(id) as DeploymentLogBook).config.deploymentBlock,
				);
				if (
					earliestDeploymentBlock === null ||
					depBlock < earliestDeploymentBlock
				) {
					earliestDeploymentBlock = depBlock;
				}
			}
			if (earliestDeploymentBlock !== null && block < earliestDeploymentBlock) {
				return null;
			}
			const perDeployment: InMemoryDataset[] = [];
			for (const id of deploymentOrder) {
				const book = books.get(id) as DeploymentLogBook;
				if (block < BigInt(book.config.deploymentBlock)) {
					continue;
				}
				const clampedBlock = minBigInt(block, book.headBlock);
				const exactTimestamp = await resolveExactBlockTimestamp(
					book,
					clampedBlock,
					options.resolveBlockTimestamp,
				);
				if (exactTimestamp === null) {
					return null;
				}
				perDeployment.push(
					projectDeploymentEvents(
						book.config,
						Array.from(book.events.values()),
						{
							indexerId,
							asOfBlock: clampedBlock,
							asOfTimestamp: exactTimestamp,
						},
					),
				);
			}
			if (perDeployment.length === 0) {
				return null;
			}
			const snapshotDataset = mergeDatasets(indexerId, perDeployment, block);
			const snapshotSource = createInMemoryReadSource(snapshotDataset);
			return wrapReadSourceWithClaims(
				snapshotSource,
				snapshotDataset.claims,
				defaultDeploymentId,
				attachDeploymentLag,
			);
		},

		async listClaims(deploymentId, poolId) {
			const { dataset } = ensureCurrentMaterialized();
			return filterClaimsForScope(
				dataset.claims,
				defaultDeploymentId,
				deploymentId,
				poolId,
			);
		},

		async getHealth(): Promise<IndexerHealth> {
			const { dataset } = ensureCurrentMaterialized();
			const { headBlock, chainHeadBlock, lagBlocks } = computeOverallHeads();
			return {
				indexerId,
				apiVersion: API_VERSION,
				healthy: lastError === null,
				lastError,
				lastSyncedAt,
				headBlock,
				chainHeadBlock,
				lagBlocks,
				deployments: dataset.deployments,
				faults: {
					stopFollowing: followPaused,
					serveStaleBlocks: 0,
					failRequests: false,
				},
			};
		},

		async listDeployments() {
			return ensureCurrentMaterialized().source.listDeployments();
		},

		async getPools(deploymentId) {
			return ensureCurrentMaterialized().source.getPools(deploymentId);
		},

		async getPool(poolId, deploymentId) {
			const record = await ensureCurrentMaterialized().source.getPool(
				poolId,
				deploymentId,
			);
			if (record === null || record.health === null) {
				return record;
			}
			return {
				...record,
				health: attachDeploymentLag(record.health),
			};
		},

		async getPoolHealth(poolId, deploymentId) {
			const { source } = ensureCurrentMaterialized();
			const health = await source.getPoolHealth(poolId, deploymentId);
			if (health === null) {
				return null;
			}
			return attachDeploymentLag(health);
		},

		async getFeed(poolId, view, order, deploymentId) {
			return ensureCurrentMaterialized().source.getFeed(
				poolId,
				view,
				order,
				deploymentId,
			);
		},

		async getClaim(poolId, claimId, deploymentId) {
			return ensureCurrentMaterialized().source.getClaim(
				poolId,
				claimId,
				deploymentId,
			);
		},

		async listPoolRounds(poolId, deploymentId) {
			return ensureCurrentMaterialized().source.listPoolRounds(
				poolId,
				deploymentId,
			);
		},

		async getRound(poolId, roundId, deploymentId) {
			return ensureCurrentMaterialized().source.getRound(
				poolId,
				roundId,
				deploymentId,
			);
		},

		async getAppealChain(poolId, chainId, deploymentId) {
			return ensureCurrentMaterialized().source.getAppealChain(
				poolId,
				chainId,
				deploymentId,
			);
		},

		async getCurator(poolId, address, deploymentId) {
			return ensureCurrentMaterialized().source.getCurator(
				poolId,
				address,
				deploymentId,
			);
		},

		async getAuthor(poolId, address, deploymentId) {
			return ensureCurrentMaterialized().source.getAuthor(
				poolId,
				address,
				deploymentId,
			);
		},

		async searchClaims(query, filter) {
			return ensureCurrentMaterialized().source.searchClaims(query, filter);
		},
	};
}
