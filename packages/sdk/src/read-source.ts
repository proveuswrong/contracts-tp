import type { Address } from "viem";
import {
	API_VERSION,
	buildRouteUrl,
	decodeWireJson,
	encodeWireJson,
	formatIdParam,
	INDEXER_ROUTES,
	type IndexerRouteKey,
	type RouteBody,
	type RouteParams,
	type RouteQuery,
	type RouteResponse,
} from "./api-contract.ts";
import {
	buildPoolFeed,
	computePoolConfidenceCohort,
	evaluateConfidenceAtBlock,
	isArchiveEligible,
} from "./feed.ts";
import type {
	AppealChain,
	AuthorReputation,
	AuthorView,
	Challenge,
	Claim,
	ClaimDetail,
	CuratorAssignment,
	CuratorStake,
	CuratorView,
	DeploymentSummary,
	Dispute,
	Entitlement,
	EvidenceItem,
	FaultConfig,
	FeedOrder,
	FeedResponse,
	FeedView,
	IndexerHealth,
	PendingBondAdjustment,
	Pool,
	PoolBudget,
	PoolHealth,
	PoolRecord,
	RelevanceRound,
	RelevanceRoundStatus,
	SearchResult,
} from "./types.ts";

const DEFAULT_TIMEOUT_MS = 10_000;
const HTTP_NOT_FOUND = 404;

function isTerminalRoundStatus(status: RelevanceRoundStatus): boolean {
	return status === "Finalized" || status === "Cancelled";
}

export interface ReadSource {
	getHealth(): Promise<IndexerHealth>;
	listDeployments(): Promise<readonly DeploymentSummary[]>;
	getPools(deploymentId?: string): Promise<readonly Pool[]>;
	getPool(poolId: bigint, deploymentId?: string): Promise<PoolRecord | null>;
	getPoolHealth(
		poolId: bigint,
		deploymentId?: string,
	): Promise<PoolHealth | null>;
	getFeed(
		poolId: bigint,
		view: FeedView,
		order?: FeedOrder,
		deploymentId?: string,
	): Promise<FeedResponse>;
	getClaim(
		poolId: bigint,
		claimId: bigint,
		deploymentId?: string,
	): Promise<ClaimDetail | null>;
	listPoolRounds(
		poolId: bigint,
		deploymentId?: string,
	): Promise<readonly RelevanceRound[]>;
	getRound(
		poolId: bigint,
		roundId: bigint,
		deploymentId?: string,
	): Promise<RelevanceRound | null>;
	getAppealChain(
		poolId: bigint,
		chainId: bigint,
		deploymentId?: string,
	): Promise<AppealChain | null>;
	getCurator(
		poolId: bigint,
		address: Address,
		deploymentId?: string,
	): Promise<CuratorView>;
	getAuthor(
		poolId: bigint,
		address: Address,
		deploymentId?: string,
	): Promise<AuthorView>;
	searchClaims(
		query: string,
		options?: { readonly poolId?: bigint; readonly deploymentId?: string },
	): Promise<readonly SearchResult[]>;
}

export interface IndexerClientOptions {
	readonly baseUrl: string;
	readonly fetchImpl?: typeof fetch;
	readonly timeoutMs?: number;
}

export interface IndexerClient extends ReadSource {
	readonly baseUrl: string;
	setFaults(faults: Partial<FaultConfig>): Promise<FaultConfig>;
}

export class IndexerHttpError extends Error {
	readonly status: number;
	readonly url: string;

	constructor(status: number, url: string, message: string) {
		super(`Indexer request failed (${String(status)}) for ${url}: ${message}`);
		this.name = "IndexerHttpError";
		this.status = status;
		this.url = url;
	}
}

export function createIndexerClient(
	options: IndexerClientOptions,
): IndexerClient {
	const fetchFn = options.fetchImpl ?? globalThis.fetch;
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

	async function callRoute<K extends IndexerRouteKey>(
		routeKey: K,
		args?: {
			readonly params?: RouteParams<K>;
			readonly query?: RouteQuery<K>;
			readonly body?: RouteBody<K>;
		},
	): Promise<RouteResponse<K>> {
		const routeDef = INDEXER_ROUTES[routeKey];
		const url = buildRouteUrl(
			options.baseUrl,
			routeDef.path,
			args?.params as Readonly<Record<string, string>> | undefined,
			args?.query as Readonly<Record<string, string | undefined>> | undefined,
		);
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		try {
			const hasBody = args?.body !== undefined;
			const init: RequestInit = {
				method: routeDef.method,
				signal: controller.signal,
				headers: hasBody ? { "content-type": "application/json" } : {},
				...(hasBody ? { body: encodeWireJson(args.body) } : {}),
			};
			const response = await fetchFn(url, init);
			const text = await response.text();
			if (!response.ok) {
				throw new IndexerHttpError(
					response.status,
					url,
					text || response.statusText,
				);
			}
			return routeDef.validateResponse(
				decodeWireJson(text),
			) as RouteResponse<K>;
		} finally {
			clearTimeout(timer);
		}
	}

	async function callNullableRoute<K extends IndexerRouteKey>(
		routeKey: K,
		args?: {
			readonly params?: RouteParams<K>;
			readonly query?: RouteQuery<K>;
		},
	): Promise<RouteResponse<K> | null> {
		try {
			return await callRoute(routeKey, args);
		} catch (error) {
			if (
				error instanceof IndexerHttpError &&
				error.status === HTTP_NOT_FOUND
			) {
				return null;
			}
			throw error;
		}
	}

	return {
		baseUrl: options.baseUrl,
		async getHealth() {
			return callRoute("health");
		},
		async listDeployments() {
			const res = await callRoute("listDeployments");
			return res.deployments;
		},
		async getPools(deploymentId) {
			const res = await callRoute("listPools", {
				query: { deploymentId },
			});
			return res.pools;
		},
		async getPool(poolId, deploymentId) {
			return callNullableRoute("getPool", {
				params: { poolId: formatIdParam(poolId) },
				query: { deploymentId },
			});
		},
		async getPoolHealth(poolId, deploymentId) {
			return callNullableRoute("getPoolHealth", {
				params: { poolId: formatIdParam(poolId) },
				query: { deploymentId },
			});
		},
		async getFeed(poolId, view, order, deploymentId) {
			return callRoute("getFeed", {
				params: { poolId: formatIdParam(poolId), view },
				query: { order, deploymentId },
			});
		},
		async getClaim(poolId, claimId, deploymentId) {
			return callNullableRoute("getClaim", {
				params: {
					poolId: formatIdParam(poolId),
					claimId: formatIdParam(claimId),
				},
				query: { deploymentId },
			});
		},
		async listPoolRounds(poolId, deploymentId) {
			const res = await callRoute("listPoolRounds", {
				params: { poolId: formatIdParam(poolId) },
				query: { deploymentId },
			});
			return res.rounds;
		},
		async getRound(poolId, roundId, deploymentId) {
			const res = await callNullableRoute("getRound", {
				params: {
					poolId: formatIdParam(poolId),
					roundId: formatIdParam(roundId),
				},
				query: { deploymentId },
			});
			return res?.round ?? null;
		},
		async getAppealChain(poolId, chainId, deploymentId) {
			const res = await callNullableRoute("getAppealChain", {
				params: {
					poolId: formatIdParam(poolId),
					chainId: formatIdParam(chainId),
				},
				query: { deploymentId },
			});
			return res?.appealChain ?? null;
		},
		async getCurator(poolId, address, deploymentId) {
			return callRoute("getCurator", {
				params: { poolId: formatIdParam(poolId), address },
				query: { deploymentId },
			});
		},
		async getAuthor(poolId, address, deploymentId) {
			return callRoute("getAuthor", {
				params: { poolId: formatIdParam(poolId), address },
				query: { deploymentId },
			});
		},
		async searchClaims(query, opts) {
			const res = await callRoute("searchClaims", {
				query: {
					q: query,
					poolId:
						opts?.poolId !== undefined ? formatIdParam(opts.poolId) : undefined,
					deploymentId: opts?.deploymentId,
				},
			});
			return res.results;
		},
		async setFaults(faults) {
			const res = await callRoute("setFaults", { body: faults });
			return res.faults;
		},
	};
}

export interface ManifestSearchRecord {
	readonly deploymentId: string;
	readonly poolId: bigint;
	readonly claimId: bigint;
	readonly headline: string;
	readonly summary: string;
	readonly bodyText?: string;
}

export interface InMemoryDataset {
	readonly indexerId: string;
	readonly currentBlock: bigint;
	readonly deployments: readonly DeploymentSummary[];
	readonly pools: readonly Pool[];
	readonly budgets: readonly PoolBudget[];
	readonly claims: readonly Claim[];
	readonly evidence: readonly EvidenceItem[];
	readonly challenges: readonly Challenge[];
	readonly disputes: readonly Dispute[];
	readonly stakes: readonly CuratorStake[];
	readonly rounds: readonly RelevanceRound[];
	readonly appealChains: readonly AppealChain[];
	readonly reputations: readonly AuthorReputation[];
	readonly entitlements: readonly Entitlement[];
	readonly manifests: readonly ManifestSearchRecord[];
	readonly receivingAddresses?: ReadonlyMap<string, Address>;
	readonly deploymentTimestamps?: Readonly<Record<string, bigint>>;
}

const MILLIS_PER_SECOND = 1_000;
const EPOCH_ISO_TIMESTAMP = new Date(0).toISOString();

function sameAddress(a: Address, b: Address): boolean {
	return a.toLowerCase() === b.toLowerCase();
}

export function createInMemoryReadSource(dataset: InMemoryDataset): ReadSource {
	const defaultDeploymentId = dataset.deployments[0]?.deploymentId;

	function resolveTargetDeployment(deploymentId?: string): string {
		const target = deploymentId ?? defaultDeploymentId;
		if (target === undefined) {
			throw new Error("No deployment configured in read source");
		}
		return target;
	}

	function resolveDeploymentHeadBlock(deploymentId: string): bigint {
		return (
			dataset.deployments.find((d) => d.deploymentId === deploymentId)
				?.headBlock ?? dataset.currentBlock
		);
	}

	function resolveDeploymentGeneratedAt(deploymentId: string): string {
		const seconds = dataset.deploymentTimestamps?.[deploymentId];
		if (seconds !== undefined && seconds > 0n) {
			return new Date(Number(seconds) * MILLIS_PER_SECOND).toISOString();
		}
		return EPOCH_ISO_TIMESTAMP;
	}

	function findPool(deploymentId: string, poolId: bigint): Pool | undefined {
		return dataset.pools.find(
			(p) => p.deploymentId === deploymentId && p.poolId === poolId,
		);
	}

	function entitlementsForOwner(
		deploymentId: string,
		owner: Address,
	): readonly Entitlement[] {
		return dataset.entitlements.filter(
			(e) => e.deploymentId === deploymentId && sameAddress(e.owner, owner),
		);
	}

	function computePoolHealth(pool: Pool): PoolHealth {
		const budget = dataset.budgets.find(
			(b) => b.deploymentId === pool.deploymentId && b.poolId === pool.poolId,
		) ?? {
			deploymentId: pool.deploymentId,
			poolId: pool.poolId,
			balanceWei: 0n,
			reservedWei: 0n,
			unencumberedWei: 0n,
			utilityTokenBalance: 0n,
			lastCreditedAt: null,
			lastDebitedAt: null,
			pausedForInsufficientFunds: true,
		};
		const poolStakes = dataset.stakes.filter(
			(s) =>
				s.deploymentId === pool.deploymentId &&
				s.poolId === pool.poolId &&
				s.status === "Active",
		);
		const eligibleSeatCount = poolStakes.reduce(
			(sum, s) => sum + s.seatCount,
			0n,
		);
		const poolRounds = dataset.rounds.filter(
			(r) => r.deploymentId === pool.deploymentId && r.poolId === pool.poolId,
		);
		const activeRoundCount = poolRounds.filter(
			(r) => !isTerminalRoundStatus(r.status),
		).length;
		const finalizedTimestamps = poolRounds
			.map((r) => r.finalizedAt)
			.filter((ts): ts is bigint => ts !== null);
		const lastRoundFinalizedAt = finalizedTimestamps.reduce<bigint | null>(
			(max, ts) => {
				if (max === null || ts > max) {
					return ts;
				}
				return max;
			},
			null,
		);

		const deploymentHeadBlock = resolveDeploymentHeadBlock(pool.deploymentId);

		return {
			deploymentId: pool.deploymentId,
			poolId: pool.poolId,
			budget,
			activeCuratorCount: poolStakes.length,
			eligibleSeatCount,
			roundCadenceSeconds: pool.relevanceParams.cadenceSeconds,
			activeRoundCount,
			lastRoundFinalizedAt,
			indexerHeadBlock: deploymentHeadBlock,
			chainHeadBlock: deploymentHeadBlock,
			lagBlocks: 0n,
		};
	}

	return {
		async getHealth() {
			return {
				indexerId: dataset.indexerId,
				apiVersion: API_VERSION,
				healthy: true,
				headBlock: dataset.currentBlock,
				chainHeadBlock: dataset.currentBlock,
				lagBlocks: 0n,
				lastError: null,
				lastSyncedAt: EPOCH_ISO_TIMESTAMP,
				deployments: dataset.deployments,
				faults: {
					stopFollowing: false,
					serveStaleBlocks: 0,
					failRequests: false,
				},
			};
		},
		async listDeployments() {
			return dataset.deployments;
		},
		async getPools(deploymentId) {
			if (deploymentId === undefined) {
				return dataset.pools;
			}
			return dataset.pools.filter((p) => p.deploymentId === deploymentId);
		},
		async getPool(poolId, deploymentId) {
			const dep = resolveTargetDeployment(deploymentId);
			const pool = findPool(dep, poolId);
			if (pool === undefined) return null;
			const health = computePoolHealth(pool);
			return { pool, budget: health.budget, health };
		},
		async getPoolHealth(poolId, deploymentId) {
			const dep = resolveTargetDeployment(deploymentId);
			const pool = findPool(dep, poolId);
			if (pool === undefined) return null;
			return computePoolHealth(pool);
		},
		async getFeed(poolId, view, order, deploymentId) {
			const dep = resolveTargetDeployment(deploymentId);
			const asOfBlock = resolveDeploymentHeadBlock(dep);
			return buildPoolFeed({
				deploymentId: dep,
				poolId,
				claims: dataset.claims,
				view,
				...(order !== undefined ? { order } : {}),
				asOfBlock,
				generatedAt: resolveDeploymentGeneratedAt(dep),
			});
		},
		async getClaim(poolId, claimId, deploymentId) {
			const dep = resolveTargetDeployment(deploymentId);
			const claim = dataset.claims.find(
				(c) =>
					c.deploymentId === dep &&
					c.poolId === poolId &&
					c.claimId === claimId,
			);
			const pool = findPool(dep, poolId);
			if (claim === undefined || pool === undefined) return null;

			const deploymentHeadBlock = resolveDeploymentHeadBlock(dep);
			const { percentiles } = computePoolConfidenceCohort(
				dataset.claims,
				dep,
				poolId,
				deploymentHeadBlock,
			);
			const { rawConfidence, lastAccrualBlock } = evaluateConfidenceAtBlock(
				claim,
				deploymentHeadBlock,
			);

			return {
				claim,
				pool,
				evidence: dataset.evidence.filter(
					(e) => e.deploymentId === dep && e.claimId === claimId,
				),
				challenges: dataset.challenges.filter(
					(ch) => ch.deploymentId === dep && ch.claimId === claimId,
				),
				disputes: dataset.disputes.filter(
					(d) => d.deploymentId === dep && d.claimId === claimId,
				),
				rounds: dataset.rounds.filter(
					(r) => r.deploymentId === dep && r.claimId === claimId,
				),
				appealChains: dataset.appealChains.filter(
					(ac) => ac.deploymentId === dep && ac.claimId === claimId,
				),
				confidence: {
					claimId: claim.claimId,
					confidenceIntegral: rawConfidence,
					lastAccrualBlock,
					accrualState: claim.confidenceAccrualState,
					displayPercentile: percentiles.get(claim.claimId) ?? null,
				},
				currentBlock: deploymentHeadBlock,
			};
		},
		async listPoolRounds(poolId, deploymentId) {
			const dep = resolveTargetDeployment(deploymentId);
			return dataset.rounds
				.filter((r) => r.deploymentId === dep && r.poolId === poolId)
				.sort((a, b) =>
					a.roundId < b.roundId ? 1 : a.roundId > b.roundId ? -1 : 0,
				);
		},
		async getRound(poolId, roundId, deploymentId) {
			const dep = resolveTargetDeployment(deploymentId);
			return (
				dataset.rounds.find(
					(r) =>
						r.deploymentId === dep &&
						r.poolId === poolId &&
						r.roundId === roundId,
				) ?? null
			);
		},
		async getAppealChain(poolId, chainId, deploymentId) {
			const dep = resolveTargetDeployment(deploymentId);
			return (
				dataset.appealChains.find(
					(ac) =>
						ac.deploymentId === dep &&
						ac.poolId === poolId &&
						ac.chainId === chainId,
				) ?? null
			);
		},
		async getCurator(poolId, address, deploymentId) {
			const dep = resolveTargetDeployment(deploymentId);
			const stake =
				dataset.stakes.find(
					(s) =>
						s.deploymentId === dep &&
						s.poolId === poolId &&
						sameAddress(s.curator, address),
				) ?? null;
			const curatorRounds = dataset.rounds.filter(
				(r) =>
					r.deploymentId === dep &&
					r.poolId === poolId &&
					r.draftedCurators.some((d) => sameAddress(d.curator, address)),
			);
			const activeAssignments: CuratorAssignment[] = [];
			const pastRoundIds: bigint[] = [];
			for (const round of curatorRounds) {
				if (isTerminalRoundStatus(round.status)) {
					pastRoundIds.push(round.roundId);
					continue;
				}
				const seatInfo = round.draftedCurators.find((d) =>
					sameAddress(d.curator, address),
				);
				const commitment = round.commitments.find((c) =>
					sameAddress(c.curator, address),
				);
				const revealed = round.revealedScores.some((s) =>
					sameAddress(s.curator, address),
				);
				activeAssignments.push({
					roundId: round.roundId,
					claimId: round.claimId,
					revision: round.revision,
					seats: seatInfo?.seats ?? 0,
					status: round.status,
					commitClosesAt: round.commitClosesAt,
					revealClosesAt: round.revealClosesAt,
					commitmentHash: commitment?.commitmentHash ?? null,
					hasCommitted: commitment !== undefined || revealed,
					hasRevealed: revealed,
				});
			}
			const entitlements = entitlementsForOwner(dep, address);
			const receiverKey = `${dep}:${address.toLowerCase()}`;
			const receivingAddress =
				dataset.receivingAddresses?.get(receiverKey) ?? address;
			return {
				deploymentId: dep,
				poolId,
				curator: address,
				stake,
				activeAssignments,
				pastRoundIds,
				entitlements,
				receivingAddress,
			};
		},
		async getAuthor(poolId, address, deploymentId) {
			const dep = resolveTargetDeployment(deploymentId);
			const reputation =
				dataset.reputations.find(
					(rep) =>
						rep.deploymentId === dep &&
						rep.poolId === poolId &&
						sameAddress(rep.author, address),
				) ?? null;
			const claims = dataset.claims.filter(
				(c) =>
					c.deploymentId === dep &&
					c.poolId === poolId &&
					sameAddress(c.author, address),
			);
			const totalBondedWei = claims
				.filter((c) => !isArchiveEligible(c))
				.reduce((sum, c) => sum + c.authorBondWei, 0n);
			const pendingAdjustments: PendingBondAdjustment[] = [];
			for (const c of claims) {
				if (
					c.pendingBondAdjustmentWei !== null &&
					c.bondAdjustmentEffectiveAt !== null
				) {
					pendingAdjustments.push({
						claimId: c.claimId,
						pendingBondAdjustmentWei: c.pendingBondAdjustmentWei,
						effectiveAt: c.bondAdjustmentEffectiveAt,
					});
				}
			}
			const entitlements = entitlementsForOwner(dep, address);
			return {
				deploymentId: dep,
				poolId,
				author: address,
				reputation,
				claims,
				totalBondedWei,
				pendingAdjustments,
				entitlements,
			};
		},
		async searchClaims(query, opts) {
			const needle = query.trim().toLowerCase();
			if (needle.length === 0) return [];
			const results: SearchResult[] = [];
			for (const manifest of dataset.manifests) {
				if (
					opts?.deploymentId !== undefined &&
					manifest.deploymentId !== opts.deploymentId
				) {
					continue;
				}
				if (opts?.poolId !== undefined && manifest.poolId !== opts.poolId) {
					continue;
				}
				const matchedFields: string[] = [];
				if (manifest.headline.toLowerCase().includes(needle))
					matchedFields.push("headline");
				if (manifest.summary.toLowerCase().includes(needle))
					matchedFields.push("summary");
				if (manifest.bodyText?.toLowerCase().includes(needle))
					matchedFields.push("body");
				if (matchedFields.length === 0) continue;

				const claim = dataset.claims.find(
					(c) =>
						c.deploymentId === manifest.deploymentId &&
						c.poolId === manifest.poolId &&
						c.claimId === manifest.claimId,
				);
				if (claim === undefined) continue;
				results.push({
					deploymentId: manifest.deploymentId,
					poolId: manifest.poolId,
					claimId: manifest.claimId,
					claim,
					headline: manifest.headline,
					summary: manifest.summary,
					matchedFields,
				});
			}
			return results;
		},
	};
}
