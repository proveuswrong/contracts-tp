const JSON_RPC_VERSION = "2.0" as const;
const HEX_RADIX = 16;
const HEX_QUANTITY_PATTERN = /^0x[0-9a-fA-F]+$/;
const DEFAULT_RPC_TIMEOUT_MS = 10_000;
const DEFAULT_BLOCKS_TO_MINE = 1;

let nextRequestId = 1;

interface JsonRpcResponse<T> {
	readonly jsonrpc?: unknown;
	readonly id?: unknown;
	readonly result?: T;
	readonly error?: {
		readonly code: number;
		readonly message: string;
	};
}

interface HexBlockHeader {
	readonly number: string;
	readonly timestamp: string;
}

export async function rpcCall<T>(
	rpcUrl: string,
	method: string,
	params: readonly unknown[] = [],
	timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS,
): Promise<T> {
	const id = nextRequestId++;
	const response = await fetch(rpcUrl, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			jsonrpc: JSON_RPC_VERSION,
			id,
			method,
			params,
		}),
		signal: AbortSignal.timeout(timeoutMs),
	});

	if (!response.ok) {
		throw new Error(
			`JSON-RPC ${method} at ${rpcUrl} failed with HTTP ${response.status}`,
		);
	}

	const payload = (await response.json()) as JsonRpcResponse<T>;
	if (payload.jsonrpc !== JSON_RPC_VERSION || payload.id !== id) {
		throw new Error(
			`JSON-RPC ${method} returned invalid envelope (jsonrpc=${String(payload.jsonrpc)}, id=${String(payload.id)})`,
		);
	}
	if (payload.error !== undefined) {
		throw new Error(
			`JSON-RPC ${method} error (${payload.error.code}): ${payload.error.message}`,
		);
	}
	if (payload.result === undefined) {
		throw new Error(`JSON-RPC ${method} returned no result`);
	}
	return payload.result;
}

function parseHexQuantity(hex: unknown, label: string): number {
	if (typeof hex !== "string" || !HEX_QUANTITY_PATTERN.test(hex)) {
		throw new Error(`Invalid hex quantity for ${label}: ${String(hex)}`);
	}
	const parsed = Number.parseInt(hex, HEX_RADIX);
	if (!Number.isSafeInteger(parsed) || parsed < 0) {
		throw new Error(`Invalid hex quantity for ${label}: ${hex}`);
	}
	return parsed;
}

interface DecodedBlockHeader {
	readonly blockNumber: number;
	readonly timestamp: number;
}

async function getLatestBlockHeader(
	rpcUrl: string,
): Promise<DecodedBlockHeader> {
	const block = await rpcCall<HexBlockHeader>(rpcUrl, "eth_getBlockByNumber", [
		"latest",
		false,
	]);
	return {
		blockNumber: parseHexQuantity(block.number, "block.number"),
		timestamp: parseHexQuantity(block.timestamp, "block.timestamp"),
	};
}

async function callHexQuantity(
	rpcUrl: string,
	method: string,
	timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS,
): Promise<number> {
	const hex = await rpcCall<string>(rpcUrl, method, [], timeoutMs);
	return parseHexQuantity(hex, method);
}

export async function getChainId(
	rpcUrl: string,
	timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS,
): Promise<number> {
	return callHexQuantity(rpcUrl, "eth_chainId", timeoutMs);
}

export async function getBlockNumber(rpcUrl: string): Promise<number> {
	return callHexQuantity(rpcUrl, "eth_blockNumber");
}

export async function getBlockTimestamp(rpcUrl: string): Promise<number> {
	const block = await getLatestBlockHeader(rpcUrl);
	return block.timestamp;
}

export async function advanceChainTime(
	rpcUrl: string,
	seconds: number,
	blocks: number = DEFAULT_BLOCKS_TO_MINE,
): Promise<DecodedBlockHeader> {
	if (!Number.isInteger(seconds) || seconds < 0) {
		throw new Error(
			`advanceChainTime requires a non-negative integer seconds value, got ${seconds}`,
		);
	}
	if (!Number.isInteger(blocks) || blocks < 0) {
		throw new Error(
			`advanceChainTime requires a non-negative integer blocks value, got ${blocks}`,
		);
	}
	if (seconds > 0) {
		await rpcCall<unknown>(rpcUrl, "evm_increaseTime", [seconds]);
	}
	if (blocks > 0) {
		await rpcCall<unknown>(rpcUrl, "anvil_mine", [blocks]);
	}
	return getLatestBlockHeader(rpcUrl);
}

export async function snapshotChain(rpcUrl: string): Promise<string> {
	return rpcCall<string>(rpcUrl, "evm_snapshot");
}

export async function revertChain(
	rpcUrl: string,
	snapshotId: string,
): Promise<boolean> {
	return rpcCall<boolean>(rpcUrl, "evm_revert", [snapshotId]);
}
