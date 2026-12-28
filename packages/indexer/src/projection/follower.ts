import type { DeploymentConfig } from "@truth-post/sdk";
import type { Address, Log, PublicClient } from "viem";
import {
	compareLogOrder,
	type DecodedLogEvent,
	decodeRawContractLog,
	INDEXED_CONTRACTS,
} from "./reducer.ts";
import type { ProjectionStore } from "./store.ts";

export const DEFAULT_POLL_INTERVAL_MS = 500;
export const DEFAULT_MAX_BLOCK_RANGE = 2_000n;
export const NO_BLOCK_NUMBER_CACHE_MS = 0;

const ZERO_BIGINT = 0n;
const ONE_BIGINT = 1n;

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

function uniqueDeploymentAddresses(deployment: DeploymentConfig): Address[] {
	const seen = new Set<string>();
	const addresses: Address[] = [];
	for (const name of INDEXED_CONTRACTS) {
		const address = deployment.addresses[name];
		const key = address.toLowerCase();
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		addresses.push(address);
	}
	return addresses;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function compareRawLogs(left: Log, right: Log): number {
	const leftBlock = left.blockNumber ?? ZERO_BIGINT;
	const rightBlock = right.blockNumber ?? ZERO_BIGINT;
	if (leftBlock !== rightBlock) {
		return leftBlock < rightBlock ? -1 : 1;
	}
	const leftIndex = left.logIndex ?? 0;
	const rightIndex = right.logIndex ?? 0;
	return leftIndex - rightIndex;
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
	const contractAddresses = uniqueDeploymentAddresses(deployment);
	const resolveTimestamp =
		options.resolveBlockTimestamp ?? createRpcBlockTimestampResolver(client);

	let nextBlockToScan = deploymentBlock;
	let running = false;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let activeSync: Promise<ChainFollowerSyncResult> | null = null;

	async function requireBlockTimestamp(blockNumber: bigint): Promise<bigint> {
		const timestamp = await resolveTimestamp(deploymentId, blockNumber);
		if (timestamp === null) {
			throw new Error(
				`Block ${blockNumber.toString()} timestamp unavailable from RPC`,
			);
		}
		return timestamp;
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

			while (fromBlock <= chainHeadBlock) {
				if (store.isFollowPaused()) {
					return pausedResult(chainHeadBlock, eventsIndexed);
				}

				const spanEnd = fromBlock + maxBlockRange - ONE_BIGINT;
				const toBlock = spanEnd < chainHeadBlock ? spanEnd : chainHeadBlock;

				const rawLogs = await client.getLogs({
					address: contractAddresses,
					fromBlock,
					toBlock,
				});
				rawLogs.sort(compareRawLogs);

				const blockNumbers = new Set<bigint>([toBlock]);
				for (const log of rawLogs) {
					if (log.blockNumber !== null) {
						blockNumbers.add(log.blockNumber);
					}
				}
				const timestamps = new Map<bigint, bigint>();
				await Promise.all(
					Array.from(blockNumbers, async (blockNumber) => {
						timestamps.set(
							blockNumber,
							await requireBlockTimestamp(blockNumber),
						);
					}),
				);

				const decoded: DecodedLogEvent[] = [];
				for (const rawLog of rawLogs) {
					if (rawLog.blockNumber === null) {
						continue;
					}
					const blockTimestamp =
						timestamps.get(rawLog.blockNumber) ?? ZERO_BIGINT;
					const event = decodeRawContractLog(
						deployment,
						rawLog,
						blockTimestamp,
					);
					if (event !== null) {
						decoded.push(event);
					}
				}
				decoded.sort(compareLogOrder);

				if (store.isFollowPaused()) {
					return pausedResult(chainHeadBlock, eventsIndexed);
				}

				store.recordLogs(
					deploymentId,
					decoded,
					toBlock,
					timestamps.get(toBlock) ?? ZERO_BIGINT,
					chainHeadBlock,
				);
				eventsIndexed += decoded.length;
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
			resolveTimestamp.clear?.();
			store.resetDeployment(deploymentId);
			nextBlockToScan = deploymentBlock;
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
