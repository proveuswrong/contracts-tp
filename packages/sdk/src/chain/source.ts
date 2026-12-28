import type { PublicClient } from "viem";
import type { DeploymentConfig } from "../deployment.ts";

/** A deployment plus an RPC client: everything a direct-chain read needs, with no indexer. */
export interface ChainSource {
	readonly config: DeploymentConfig;
	readonly client: PublicClient;
}

/** Upper bound on the ids one paged read accepts. */
export const MAX_CHAIN_PAGE = 100;
const MIN_CHAIN_PAGE = 0;

const FIRST_ID = 1n;
/** The id a contract stores where a record links to nothing. */
export const NO_ID = 0n;
const UNSET_TIME = 0n;

export interface IdRange {
	readonly fromId: bigint;
	readonly count: number;
}

export function blockOrHead(source: ChainSource, at?: bigint): Promise<bigint> {
	return at === undefined
		? source.client.getBlockNumber({ cacheTime: 0 })
		: Promise.resolve(at);
}

const NOTHING_DEPLOYED = 0n;

/**
 * The number of ids `readCount` reports at `blockNumber`; zero before the deployment block, where
 * the registries have no code to call.
 */
export function idCountAt(
	source: ChainSource,
	blockNumber: bigint,
	readCount: () => Promise<bigint>,
): Promise<bigint> {
	return blockNumber < BigInt(source.config.deploymentBlock)
		? Promise.resolve(NOTHING_DEPLOYED)
		: readCount();
}

/** The ids of `range` that exist when ids run from 1 to `idCount`. */
export function existingIds(range: IdRange, idCount: bigint): bigint[] {
	if (
		!Number.isSafeInteger(range.count) ||
		range.count < MIN_CHAIN_PAGE ||
		range.count > MAX_CHAIN_PAGE
	) {
		throw new RangeError(
			`A chain page holds ${String(MIN_CHAIN_PAGE)} to ${String(MAX_CHAIN_PAGE)} ids, received ${String(range.count)}`,
		);
	}
	const first = range.fromId < FIRST_ID ? FIRST_ID : range.fromId;
	const ids: bigint[] = [];
	for (
		let id = first;
		id < range.fromId + BigInt(range.count) && id <= idCount;
		id++
	) {
		ids.push(id);
	}
	return ids;
}

export function optionalId(id: bigint): bigint | null {
	return id === NO_ID ? null : id;
}

export function optionalTime(timestamp: bigint): bigint | null {
	return timestamp === UNSET_TIME ? null : timestamp;
}

/** The name of enum ordinal `code` in a generated `<enum>Names` table. */
export function decodeEnum<Name extends string>(
	names: readonly Name[],
	code: number,
	label: string,
): Name {
	const name = names[code];
	if (name === undefined)
		throw new RangeError(`Unknown ${label} ${String(code)}`);
	return name;
}

/** Block span of one event query; RPC providers cap the span `eth_getLogs` accepts. */
export const LOG_WINDOW_BLOCKS = 10_000n;

export interface BlockWindow {
	readonly fromBlock: bigint;
	readonly toBlock: bigint;
}

/**
 * Everything `query` returns over consecutive windows from the deployment block through
 * `toBlock`, concatenated in window order.
 */
export async function collectFromDeployment<Item>(
	source: ChainSource,
	toBlock: bigint,
	query: (window: BlockWindow) => Promise<readonly Item[]>,
): Promise<Item[]> {
	const items: Item[] = [];
	for (
		let from = BigInt(source.config.deploymentBlock);
		from <= toBlock;
		from += LOG_WINDOW_BLOCKS
	) {
		const end = from + LOG_WINDOW_BLOCKS - 1n;
		const batch = await query({
			fromBlock: from,
			toBlock: end < toBlock ? end : toBlock,
		});
		for (const item of batch) items.push(item);
	}
	return items;
}
