import {
	type DeploymentConfig,
	indexedDeploymentAddresses,
	readDeploymentEvents,
} from "@truth-post/sdk";
import { BlockNotFoundError, type Hex, type PublicClient } from "viem";
import type { ProjectionStore } from "./store.ts";

export const DEFAULT_POLL_INTERVAL_MS = 500;
export const DEFAULT_MAX_BLOCK_RANGE = 2_000n;
export const NO_BLOCK_NUMBER_CACHE_MS = 0;

const ZERO_BIGINT = 0n;
const ONE_BIGINT = 1n;
const MAX_MID_WINDOW_REORG_RETRIES = 2;

export type FollowerRpcClient = Pick<
	PublicClient,
	"getBlockNumber" | "getLogs" | "getBlock"
>;

export type BlockTimestampResolver = ((
	deploymentId: string,
	blockNumber: bigint,
) => Promise<bigint | null>) & {
	clear?: () => void;
};

export interface ChainFollowerOptions {
	readonly deployment: DeploymentConfig;
	readonly store: ProjectionStore;
	readonly client: FollowerRpcClient;
	readonly pollIntervalMs?: number;
	readonly maxBlockRange?: bigint;
	readonly resolveBlockTimestamp?: BlockTimestampResolver;
}

export interface ChainFollowerSyncResult {
	readonly synced: boolean;
	readonly paused: boolean;
	readonly headBlock: bigint;
	readonly chainHeadBlock: bigint;
	readonly eventsIndexed: number;
	readonly error: string | null;
}

export interface ChainFollower {
	syncOnce(): Promise<ChainFollowerSyncResult>;
	resetAndReplay(): Promise<ChainFollowerSyncResult>;
	start(): void;
	stop(): Promise<void>;
	isRunning(): boolean;
}

export function createRpcBlockTimestampResolver(
	client: Pick<PublicClient, "getBlock">,
): BlockTimestampResolver {
	const cache = new Map<bigint, bigint>();
	const resolve: BlockTimestampResolver = async (
		_deploymentId,
		blockNumber,
	) => {
		const cached = cache.get(blockNumber);
		if (cached !== undefined) {
			return cached;
		}
		try {
			const block = await client.getBlock({ blockNumber });
			cache.set(blockNumber, block.timestamp);
			return block.timestamp;
		} catch {
			return null;
		}
	};
	resolve.clear = () => {
		cache.clear();
	};
	return resolve;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function createChainFollower(
	options: ChainFollowerOptions,
): ChainFollower {
	const { deployment, store, client } = options;
	const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
	const maxBlockRange = options.maxBlockRange ?? DEFAULT_MAX_BLOCK_RANGE;

	if (!Number.isFinite(pollIntervalMs) || pollIntervalMs <= 0) {
		throw new RangeError(
			`pollIntervalMs must be a positive finite number, received ${String(pollIntervalMs)}`,
		);
	}
	if (maxBlockRange <= ZERO_BIGINT) {
		throw new RangeError(
			`maxBlockRange must be positive, received ${maxBlockRange.toString()}`,
		);
	}

	const deploymentId = deployment.deploymentId;
	const deploymentBlock = BigInt(deployment.deploymentBlock);
	const contractAddresses = indexedDeploymentAddresses(deployment);
	const resolveTimestamp =
		options.resolveBlockTimestamp ?? createRpcBlockTimestampResolver(client);

	let nextBlockToScan = deploymentBlock;
	let lastSyncedBlockNumber: bigint | null = null;
	let lastSyncedBlockHash: Hex | null = null;
	let running = false;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let activeSync: Promise<ChainFollowerSyncResult> | null = null;

	function resetLocalCursor(): void {
		resolveTimestamp.clear?.();
		store.resetDeployment(deploymentId);
		nextBlockToScan = deploymentBlock;
		lastSyncedBlockNumber = null;
		lastSyncedBlockHash = null;
	}

	async function readBlockHashOrNull(blockNumber: bigint): Promise<Hex | null> {
		try {
			const block = await client.getBlock({ blockNumber });
			return block.hash;
		} catch (error) {
			if (error instanceof BlockNotFoundError) {
				return null;
			}
			throw error;
		}
	}

	async function hasChainRolledBack(chainHeadBlock: bigint): Promise<boolean> {
		if (lastSyncedBlockNumber === null || lastSyncedBlockHash === null) {
			return false;
		}
		if (chainHeadBlock < lastSyncedBlockNumber) {
			return true;
		}
		const liveHash = await readBlockHashOrNull(lastSyncedBlockNumber);
		return liveHash !== lastSyncedBlockHash;
	}

	function pausedResult(
		chainHeadBlock: bigint,
		eventsIndexed: number,
	): ChainFollowerSyncResult {
		return {
			synced: false,
			paused: true,
			headBlock: store.getDeploymentHeadBlock(deploymentId),
			chainHeadBlock,
			eventsIndexed,
			error: null,
		};
	}

	async function executeSync(): Promise<ChainFollowerSyncResult> {
		let chainHeadBlock = store.getDeploymentHeadBlock(deploymentId);
		let eventsIndexed = 0;
		try {
			chainHeadBlock = await client.getBlockNumber({
				cacheTime: NO_BLOCK_NUMBER_CACHE_MS,
			});
			if (
				!store.isFollowPaused() &&
				(await hasChainRolledBack(chainHeadBlock))
			) {
				resetLocalCursor();
			}
			store.recordChainHead(deploymentId, chainHeadBlock);
			store.clearSyncError();

			if (store.isFollowPaused()) {
				return pausedResult(chainHeadBlock, eventsIndexed);
			}

			if (chainHeadBlock < deploymentBlock) {
				return {
					synced: true,
					paused: false,
					headBlock: store.getDeploymentHeadBlock(deploymentId),
					chainHeadBlock,
					eventsIndexed: 0,
					error: null,
				};
			}

			let fromBlock = nextBlockToScan;
			let midWindowReorgRetries = 0;

			async function restartAfterMidWindowReorg(): Promise<void> {
				resetLocalCursor();
				eventsIndexed = 0;
				if (midWindowReorgRetries >= MAX_MID_WINDOW_REORG_RETRIES) {
					throw new Error("Chain reorganized repeatedly during log window");
				}
				midWindowReorgRetries += 1;
				chainHeadBlock = await client.getBlockNumber({
					cacheTime: NO_BLOCK_NUMBER_CACHE_MS,
				});
				store.recordChainHead(deploymentId, chainHeadBlock);
				fromBlock = nextBlockToScan;
			}

			while (fromBlock <= chainHeadBlock) {
				if (store.isFollowPaused()) {
					return pausedResult(chainHeadBlock, eventsIndexed);
				}

				const spanEnd = fromBlock + maxBlockRange - ONE_BIGINT;
				const toBlock = spanEnd < chainHeadBlock ? spanEnd : chainHeadBlock;

				const headerBeforeHash = await readBlockHashOrNull(toBlock);
				if (headerBeforeHash === null) {
					await restartAfterMidWindowReorg();
					continue;
				}
				let windowResult: Awaited<ReturnType<typeof readDeploymentEvents>>;
				try {
					windowResult = await readDeploymentEvents(
						client,
						deployment,
						fromBlock,
						toBlock,
						{
							addresses: contractAddresses,
							resolveBlockTimestamp: (blockNumber) =>
								resolveTimestamp(deploymentId, blockNumber),
						},
					);
				} catch (error) {
					if (error instanceof BlockNotFoundError) {
						await restartAfterMidWindowReorg();
						continue;
					}
					throw error;
				}
				const { events, toBlockTimestamp } = windowResult;
				const headerAfterHash = await readBlockHashOrNull(toBlock);
				const rolledBackDuringWindow =
					headerAfterHash === null ||
					headerAfterHash !== headerBeforeHash ||
					(await hasChainRolledBack(chainHeadBlock));
				if (rolledBackDuringWindow) {
					await restartAfterMidWindowReorg();
					continue;
				}

				if (store.isFollowPaused()) {
					return pausedResult(chainHeadBlock, eventsIndexed);
				}

				store.recordLogs(
					deploymentId,
					events,
					toBlock,
					toBlockTimestamp,
					chainHeadBlock,
				);
				lastSyncedBlockNumber = toBlock;
				lastSyncedBlockHash = headerAfterHash;
				eventsIndexed += events.length;
				fromBlock = toBlock + ONE_BIGINT;
				nextBlockToScan = fromBlock;
			}

			return {
				synced: true,
				paused: false,
				headBlock: store.getDeploymentHeadBlock(deploymentId),
				chainHeadBlock,
				eventsIndexed,
				error: null,
			};
		} catch (error) {
			resolveTimestamp.clear?.();
			const message = errorMessage(error);
			store.recordSyncError(message);
			return {
				synced: false,
				paused: store.isFollowPaused(),
				headBlock: store.getDeploymentHeadBlock(deploymentId),
				chainHeadBlock,
				eventsIndexed,
				error: message,
			};
		}
	}

	function syncOnce(): Promise<ChainFollowerSyncResult> {
		if (activeSync !== null) {
			return activeSync;
		}
		const run = executeSync().finally(() => {
			if (activeSync === run) {
				activeSync = null;
			}
		});
		activeSync = run;
		return run;
	}

	function scheduleNextPoll(): void {
		if (!running || timer !== null) {
			return;
		}
		timer = setTimeout(() => {
			timer = null;
			if (!running) {
				return;
			}
			void syncOnce().finally(() => {
				scheduleNextPoll();
			});
		}, pollIntervalMs);
		timer.unref();
	}

	return {
		syncOnce,

		async resetAndReplay() {
			if (activeSync !== null) {
				await activeSync;
			}
			if (store.isFollowPaused()) {
				throw new Error("Cannot reset and replay while following is paused");
			}
			resetLocalCursor();
			return syncOnce();
		},

		start() {
			if (running) {
				return;
			}
			running = true;
			scheduleNextPoll();
		},

		async stop() {
			running = false;
			if (timer !== null) {
				clearTimeout(timer);
				timer = null;
			}
			if (activeSync !== null) {
				await activeSync;
			}
		},

		isRunning() {
			return running;
		},
	};
}
