import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
	DEPLOYMENT_ADDRESS_KEYS,
	DEVELOPMENT_ADAPTER_KEYS,
	DEVELOPMENT_NEWS_POOL_DEFAULTS,
} from "@truth-post/sdk";
import { contracts } from "@truth-post/sdk/abis";
import {
	type Abi,
	type AbiEvent,
	type Address,
	encodeAbiParameters,
	encodeEventTopics,
	type Hex,
	toHex,
	zeroHash,
} from "viem";
import type { IndexedContractName } from "../../src/projection/index.ts";

const GENESIS_BLOCK_NUMBER = 0n;
const ONE_BLOCK = 1n;
const HEX_RADIX = 16;
const HEX_ADDRESS_WIDTH = 40;
const LOCALHOST = "127.0.0.1";
const JSON_RPC_VERSION = "2.0";
const JSON_RPC_SERVER_ERROR_CODE = -32000;
const DEFAULT_JSON_RPC_ID = 1;
export const LOCAL_ANVIL_CHAIN_ID = 31337;
export const FIXTURE_BASE_TIMESTAMP = 1_700_000_000n;
export const FIXTURE_SECONDS_PER_BLOCK = 12n;

export function fixtureBlockTimestamp(blockNumber: bigint): bigint {
	return FIXTURE_BASE_TIMESTAMP + blockNumber * FIXTURE_SECONDS_PER_BLOCK;
}

export function buildFixtureDeploymentAddresses(
	baseOffset = 0,
): Record<string, Address> {
	const addresses: Record<string, Address> = {};
	for (const [index, key] of DEPLOYMENT_ADDRESS_KEYS.entries()) {
		addresses[key] =
			`0x${(baseOffset + index + 1).toString(HEX_RADIX).padStart(HEX_ADDRESS_WIDTH, "0")}`;
	}
	return addresses;
}

export function buildFixtureDevelopmentAdapters(): Record<string, boolean> {
	const adapters: Record<string, boolean> = {};
	for (const key of DEVELOPMENT_ADAPTER_KEYS) {
		adapters[key] = true;
	}
	return adapters;
}

export interface RpcLogRecord {
	readonly address: Address;
	readonly blockHash: Hex;
	readonly blockNumber: Hex;
	readonly data: Hex;
	readonly logIndex: Hex;
	readonly removed: boolean;
	readonly topics: readonly Hex[];
	readonly transactionHash: Hex;
	readonly transactionIndex: Hex;
}

export function buildPoolConfig(arbitrator: Address, slug = "truth-post-news") {
	const d = DEVELOPMENT_NEWS_POOL_DEFAULTS;
	const policy = (cid: string) => ({
		version: 1,
		contentHash: zeroHash,
		cid,
	});
	return {
		slug,
		name: "Truth Post News",
		topicDescription: "Reference news pool",
		packageHash: zeroHash,
		claimTemplate: policy("bafkreitemplate"),
		evidencePolicy: policy("bafkreievidence"),
		relevancePolicy: policy("bafkreirelevance"),
		withdrawalCooldownSeconds: d.withdrawalCooldownSeconds,
		protocolGracePeriodSeconds: d.protocolGracePeriodSeconds,
		challenge: {
			minChallengeStakeWei: d.minChallengeStakeWei,
			challengeTaxBps: d.challengeTaxBps,
			counterStakeAuthorSplitBps: d.counterStakeAuthorSplitBps,
			ddrTimeoutSeconds: d.ddrTimeoutSeconds,
			arbitrator,
			arbitratorExtraData: "0x" as Hex,
			ddrProviderId: zeroHash,
		},
		relevance: {
			seatSize: d.seatSize,
			roundTargetSize: d.roundTargetSize,
			cadenceSeconds: d.cadenceSeconds,
			commitWindowSeconds: d.commitWindowSeconds,
			revealWindowSeconds: d.revealWindowSeconds,
			proofWindowSeconds: d.proofWindowSeconds,
			randomnessDeadlineSeconds: d.randomnessDeadlineSeconds,
			coherenceKWad: d.coherenceKWad,
			epsilonSigmaWad: d.epsilonSigmaWad,
			leakSlashMultiplier: d.leakSlashMultiplier,
			ethFeePerSeatWei: d.ethFeePerSeatWei,
			appealAdmissionSeconds: d.appealAdmissionSeconds,
			appealFundingSeconds: d.appealFundingSeconds,
			appealContributionMultiplierWad: d.appealContributionMultiplierWad,
		},
		reputation: {
			authorReputationDecayBpsPerEpoch: d.authorReputationDecayBpsPerEpoch,
			authorReputationDecayEpochSeconds: d.authorReputationDecayEpochSeconds,
			authorBustSlashBps: d.authorBustSlashBps,
			authorChallengeFailedRepReward: d.authorChallengeFailedRepReward,
		},
	};
}

export function encodeContractEventPayload(
	contract: IndexedContractName,
	eventName: string,
	args: Record<string, unknown>,
): { readonly topics: [Hex, ...Hex[]]; readonly data: Hex } {
	const abi = contracts[contract] as Abi;
	const eventAbi = abi.find(
		(item): item is AbiEvent =>
			item.type === "event" && item.name === eventName,
	);
	if (eventAbi === undefined) {
		throw new Error(`Missing event ${contract}.${eventName}`);
	}
	const topics = encodeEventTopics({
		abi: [eventAbi],
		eventName,
		args,
	}) as [Hex, ...Hex[]];
	const nonIndexed = eventAbi.inputs.filter((input) => !input.indexed);
	const data =
		nonIndexed.length > 0
			? encodeAbiParameters(
					nonIndexed,
					nonIndexed.map((input) => args[input.name ?? ""]),
				)
			: ("0x" as Hex);
	return { topics, data };
}

export function encodeRpcLogRecord(
	address: Address,
	contract: IndexedContractName,
	eventName: string,
	args: Record<string, unknown>,
	blockNumber: bigint,
	logIndex: number,
): RpcLogRecord {
	const { topics, data } = encodeContractEventPayload(
		contract,
		eventName,
		args,
	);
	return {
		address,
		blockHash: zeroHash,
		blockNumber: toHex(blockNumber),
		data,
		logIndex: toHex(logIndex),
		removed: false,
		topics,
		transactionHash: zeroHash,
		transactionIndex: toHex(0),
	};
}

export interface BlockRange {
	readonly fromBlock: bigint;
	readonly toBlock: bigint;
}

export interface StubJsonRpcServer {
	headBlock: bigint;
	failNextCalls: number;
	readonly logs: RpcLogRecord[];
	readonly getLogsRanges: BlockRange[];
	readonly url: string;
	revertTo(
		revertBlock: bigint,
		newHeadBlock: bigint,
		replacementLogs?: readonly RpcLogRecord[],
	): void;
	close(): Promise<void>;
}

const FORK_HASH_STRIDE = 1_000_000n;
const BLOCK_HASH_BYTES = 32;

function stubBlockHash(blockNumber: bigint, forkGeneration: number): Hex {
	const value = blockNumber + BigInt(forkGeneration) * FORK_HASH_STRIDE + 1n;
	return toHex(value, { size: BLOCK_HASH_BYTES });
}

export async function startStubJsonRpcServer(
	initialHeadBlock: bigint,
	initialLogs: readonly RpcLogRecord[],
): Promise<StubJsonRpcServer> {
	let headBlock = initialHeadBlock;
	let failNextCalls = 0;
	let forkGeneration = 0;
	const blockHashes = new Map<bigint, Hex>();
	const logs = [...initialLogs];
	const getLogsRanges: BlockRange[] = [];

	function blockHashFor(blockNumber: bigint): Hex {
		const existing = blockHashes.get(blockNumber);
		if (existing !== undefined) {
			return existing;
		}
		const computed = stubBlockHash(blockNumber, forkGeneration);
		blockHashes.set(blockNumber, computed);
		return computed;
	}

	const server: Server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
				id?: number;
				method?: string;
				params?: unknown[];
			};
			const responseId = payload.id ?? DEFAULT_JSON_RPC_ID;
			res.setHeader("content-type", "application/json");
			if (failNextCalls > 0) {
				failNextCalls -= 1;
				res.end(
					JSON.stringify({
						jsonrpc: JSON_RPC_VERSION,
						id: responseId,
						error: {
							code: JSON_RPC_SERVER_ERROR_CODE,
							message: "simulated rpc outage",
						},
					}),
				);
				return;
			}
			let result: unknown = null;
			if (payload.method === "eth_blockNumber") {
				result = toHex(headBlock);
			} else if (payload.method === "eth_getLogs") {
				const filter = (payload.params?.[0] ?? {}) as {
					fromBlock?: Hex;
					toBlock?: Hex;
				};
				const fromBlock = BigInt(filter.fromBlock ?? "0x0");
				const toBlock = BigInt(filter.toBlock ?? "0x0");
				getLogsRanges.push({ fromBlock, toBlock });
				result = logs.filter((entry) => {
					const block = BigInt(entry.blockNumber);
					return block >= fromBlock && block <= toBlock;
				});
			} else if (payload.method === "eth_getBlockByNumber") {
				const requested = payload.params?.[0] as Hex | "latest";
				const number = requested === "latest" ? headBlock : BigInt(requested);
				if (number <= headBlock) {
					result = {
						number: toHex(number),
						hash: blockHashFor(number),
						parentHash:
							number > GENESIS_BLOCK_NUMBER
								? blockHashFor(number - ONE_BLOCK)
								: zeroHash,
						timestamp: toHex(fixtureBlockTimestamp(number)),
						transactions: [],
					};
				}
			}
			res.end(
				JSON.stringify({
					jsonrpc: JSON_RPC_VERSION,
					id: responseId,
					result,
				}),
			);
		});
	});

	await new Promise<void>((resolveReady) => {
		server.listen(0, LOCALHOST, () => resolveReady());
	});
	const port = (server.address() as AddressInfo).port;
	return {
		get headBlock() {
			return headBlock;
		},
		set headBlock(value: bigint) {
			headBlock = value;
		},
		get failNextCalls() {
			return failNextCalls;
		},
		set failNextCalls(value: number) {
			failNextCalls = value;
		},
		logs,
		getLogsRanges,
		url: `http://${LOCALHOST}:${String(port)}`,
		revertTo(revertBlock, newHeadBlock, replacementLogs = []) {
			for (let b = GENESIS_BLOCK_NUMBER; b <= revertBlock; b += ONE_BLOCK) {
				blockHashFor(b);
			}
			for (const blockNumber of Array.from(blockHashes.keys())) {
				if (blockNumber > revertBlock) {
					blockHashes.delete(blockNumber);
				}
			}
			forkGeneration += 1;
			headBlock = newHeadBlock;
			const kept = logs.filter(
				(entry) => BigInt(entry.blockNumber) <= revertBlock,
			);
			logs.length = 0;
			logs.push(...kept, ...replacementLogs);
		},
		close: () =>
			new Promise<void>((resolveClose) => {
				server.close(() => resolveClose());
			}),
	};
}
