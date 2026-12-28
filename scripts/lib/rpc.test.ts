import assert from "node:assert/strict";
import http from "node:http";
import { constants as http2Constants } from "node:http2";
import { describe, it } from "node:test";
import { STACK_CHAIN_ID, STACK_HOST } from "../stack-config.ts";
import { EPHEMERAL_PORT } from "./ports.ts";
import {
	advanceChainTime,
	getBlockNumber,
	getChainId,
	rpcCall,
} from "./rpc.ts";

const CHAIN_ID_HEX = `0x${STACK_CHAIN_ID.toString(16)}`;
const RPC_METHOD_NOT_FOUND = -32601;

function writeJsonRpc(
	res: http.ServerResponse,
	id: number,
	body: Record<string, unknown>,
): void {
	res.writeHead(http2Constants.HTTP_STATUS_OK, {
		"content-type": "application/json",
	});
	res.end(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
}

describe("rpc", () => {
	it("advances chain time via JSON-RPC and surfaces HTTP, RPC and validation errors", async () => {
		let blockNumber = 1;
		let timestamp = 1_700_000_000;
		const server = http.createServer((req, res) => {
			let body = "";
			req.on("data", (chunk) => {
				body += chunk;
			});
			req.on("end", () => {
				const parsed = JSON.parse(body) as {
					id: number;
					method: string;
					params: number[];
				};
				if (parsed.method === "http_fail") {
					res.writeHead(http2Constants.HTTP_STATUS_INTERNAL_SERVER_ERROR);
					res.end("server error");
					return;
				}
				if (parsed.method === "bad_envelope") {
					res.writeHead(http2Constants.HTTP_STATUS_OK, {
						"content-type": "application/json",
					});
					res.end(JSON.stringify({ result: "0x1" }));
					return;
				}
				if (parsed.method === "no_result") {
					writeJsonRpc(res, parsed.id, {});
					return;
				}
				if (parsed.method === "eth_chainId") {
					writeJsonRpc(res, parsed.id, { result: CHAIN_ID_HEX });
					return;
				}
				if (parsed.method === "eth_blockNumber") {
					writeJsonRpc(res, parsed.id, { result: "0x10z" });
					return;
				}
				if (parsed.method === "evm_increaseTime") {
					timestamp += parsed.params[0] ?? 0;
					writeJsonRpc(res, parsed.id, { result: 0 });
					return;
				}
				if (parsed.method === "anvil_mine") {
					blockNumber += parsed.params[0] ?? 1;
					writeJsonRpc(res, parsed.id, { result: null });
					return;
				}
				if (parsed.method === "eth_getBlockByNumber") {
					writeJsonRpc(res, parsed.id, {
						result: {
							number: `0x${blockNumber.toString(16)}`,
							timestamp: `0x${timestamp.toString(16)}`,
						},
					});
					return;
				}
				writeJsonRpc(res, parsed.id, {
					error: { code: RPC_METHOD_NOT_FOUND, message: "method not found" },
				});
			});
		});

		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(EPHEMERAL_PORT, STACK_HOST, () => resolve());
		});
		const address = server.address();
		assert.ok(address !== null && typeof address !== "string");

		const url = `http://${STACK_HOST}:${address.port}`;
		try {
			assert.equal(await getChainId(url), STACK_CHAIN_ID);
			const advanced = await advanceChainTime(url, 3600, 2);
			assert.equal(advanced.blockNumber, 3);
			assert.equal(advanced.timestamp, 1_700_003_600);

			await assert.rejects(() => rpcCall(url, "http_fail"), /HTTP 500/);
			await assert.rejects(
				() => rpcCall(url, "bad_envelope"),
				/invalid envelope/,
			);
			await assert.rejects(
				() => rpcCall(url, "no_result"),
				/returned no result/,
			);
			await assert.rejects(
				() => getBlockNumber(url),
				/Invalid hex quantity for eth_blockNumber: 0x10z/,
			);
			await assert.rejects(
				() => rpcCall(url, "unknown_method"),
				new RegExp(String(RPC_METHOD_NOT_FOUND)),
			);
			await assert.rejects(
				() => advanceChainTime(url, -1, 1),
				/non-negative integer/,
			);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});
