import type { Address, PublicClient } from "viem";
import type { DeploymentConfig } from "../deployment.ts";
import {
	compareLogOrder,
	type DecodedLogEvent,
	decodeRawContractLog,
	INDEXED_CONTRACTS,
} from "./reducer.ts";

const ZERO_BIGINT = 0n;

export type DeploymentEventRpcClient = Pick<
	PublicClient,
	"getLogs" | "getBlock"
>;

export type BlockTimestampLookup = (
	blockNumber: bigint,
) => Promise<bigint | null>;

export interface ReadDeploymentEventsOptions {
	readonly addresses?: readonly Address[];
	readonly resolveBlockTimestamp?: BlockTimestampLookup;
}

export interface ReadDeploymentEventsResult {
	readonly events: readonly DecodedLogEvent[];
	readonly toBlockTimestamp: bigint;
}

export function indexedDeploymentAddresses(
	deployment: DeploymentConfig,
): Address[] {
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

async function resolveRequiredTimestamp(
	client: Pick<PublicClient, "getBlock">,
	blockNumber: bigint,
	lookup?: BlockTimestampLookup,
): Promise<bigint> {
	if (lookup !== undefined) {
		const resolved = await lookup(blockNumber);
		if (resolved === null) {
			throw new Error(
				`Block ${blockNumber.toString()} timestamp unavailable from RPC`,
			);
		}
		return resolved;
	}
	const block = await client.getBlock({ blockNumber });
	return block.timestamp;
}

export async function readDeploymentEvents(
	client: DeploymentEventRpcClient,
	deployment: DeploymentConfig,
	fromBlock: bigint,
	toBlock: bigint,
	options?: ReadDeploymentEventsOptions,
): Promise<ReadDeploymentEventsResult> {
	const addresses = options?.addresses
		? [...options.addresses]
		: indexedDeploymentAddresses(deployment);
	const rawLogs = await client.getLogs({
		address: addresses,
		fromBlock,
		toBlock,
	});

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
				await resolveRequiredTimestamp(
					client,
					blockNumber,
					options?.resolveBlockTimestamp,
				),
			);
		}),
	);

	const events: DecodedLogEvent[] = [];
	for (const rawLog of rawLogs) {
		if (rawLog.blockNumber === null) {
			continue;
		}
		const blockTimestamp = timestamps.get(rawLog.blockNumber) ?? ZERO_BIGINT;
		const event = decodeRawContractLog(deployment, rawLog, blockTimestamp);
		if (event !== null) {
			events.push(event);
		}
	}
	events.sort(compareLogOrder);

	return {
		events,
		toBlockTimestamp: timestamps.get(toBlock) ?? ZERO_BIGINT,
	};
}
