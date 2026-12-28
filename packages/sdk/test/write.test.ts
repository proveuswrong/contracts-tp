import assert from "node:assert/strict";
import test from "node:test";
import {
	createPublicClient,
	createWalletClient,
	custom,
	numberToHex,
	zeroHash,
} from "viem";
import { foundry } from "viem/chains";
import { hashSchemas } from "../src/write/generateHashes.ts";
import {
	computeCommitmentHash,
	computeLeakSealHash,
} from "../src/write/hashes.ts";
import { hashSchema } from "../src/write/hashSchema.generated.ts";
import { submitPreparedCall } from "../src/write/submit.ts";

test("commitment and sealed leak match Foundry abi.encode vectors for RelevanceHashes.sol", () => {
	assert.deepEqual(hashSchema, hashSchemas());
	const opening = {
		chainId: foundry.id,
		engine: "0x0000000000000000000000000000000000000002",
		roundId: 22n,
		reportThousandths: 735,
		salt: "0x1230000000000000000000000000000000000000000000000000000000000000",
	} as const;
	const curator = "0x0000000000000000000000000000000000000001";
	assert.equal(
		computeCommitmentHash({ ...opening, curator }),
		"0x39626ea1d839e94815a1de9a27fc39f3d2dd98a969c251a9c47f7115cf63aae5",
	);
	assert.equal(
		computeLeakSealHash({
			...opening,
			accused: curator,
			reporter: "0x0000000000000000000000000000000000000003",
			sealNonce:
				"0x4560000000000000000000000000000000000000000000000000000000000000",
		}),
		"0x58412444f7e56d1a415500d3b550fb39513d3cb22bde38af59be78fc0c8997ca",
	);
});

test("a prepared write reaches the signer only after deployment, network and preflight verification", async () => {
	const account = "0x0000000000000000000000000000000000000001";
	const call = {
		chainId: foundry.id,
		address: "0x0000000000000000000000000000000000000002",
		value: 41n,
		data: "0xaabbccdd",
	} as const;
	let code = "0x";
	let accepts = false;
	let cancelled = false;
	const blockNumber = "0x1";
	const cancellationHash = numberToHex(1, { size: 32 });
	const original = {
		from: account,
		to: call.address,
		nonce: "0x3",
		hash: zeroHash,
		value: numberToHex(call.value),
		input: call.data,
		blockNumber: null,
	};
	const sent: unknown[] = [];
	const transport = (network: number) =>
		custom(
			{
				async request({
					method,
					params,
				}: {
					method: string;
					params?: unknown[];
				}) {
					if (method === "eth_chainId") return numberToHex(network);
					if (method === "eth_blockNumber") return blockNumber;
					if (method === "eth_getTransactionByHash") return original;
					if (method === "eth_getBlockByNumber")
						return {
							number: blockNumber,
							transactions: [
								{
									...original,
									hash: cancellationHash,
									to: account,
									value: "0x0",
									input: "0x",
									blockNumber,
								},
							],
						};
					if (method === "eth_getTransactionReceipt") {
						if (cancelled && params?.[0] === zeroHash) return null;
						return {
							transactionHash: params?.[0],
							blockNumber,
							status: "0x1",
							logs: [],
						};
					}
					if (method === "eth_getCode") return code;
					if (method === "eth_call") {
						if (!accepts) throw new Error("Rejected by contract");
						return "0x";
					}
					if (method === "eth_sendTransaction") {
						sent.push(params?.[0]);
						return zeroHash;
					}
					throw new Error(`Unexpected request: ${method}`);
				},
			},
			{ retryCount: 0 },
		);
	const pollingIntervalMs = 10;
	const publicClient = createPublicClient({
		chain: foundry,
		transport: transport(foundry.id),
		pollingInterval: pollingIntervalMs,
	});
	const walletClient = createWalletClient({
		chain: foundry,
		transport: transport(foundry.id),
		account,
	});
	const request = { call, publicClient, walletClient };
	const wrongNetwork = foundry.id + 1;
	const mismatched = { chain: foundry, transport: transport(wrongNetwork) };
	await assert.rejects(
		submitPreparedCall({
			...request,
			publicClient: createPublicClient(mismatched),
		}),
		/network/,
	);
	await assert.rejects(
		submitPreparedCall({
			...request,
			walletClient: createWalletClient({ ...mismatched, account }),
		}),
		/network/,
	);
	await assert.rejects(
		submitPreparedCall({
			...request,
			call: { ...call, chainId: wrongNetwork },
		}),
		/network/,
	);
	await assert.rejects(submitPreparedCall(request), /No contract/);
	code = "0x6000";
	await assert.rejects(submitPreparedCall(request), /Rejected by contract/);
	assert.deepEqual(sent, []);
	accepts = true;
	const tx = await submitPreparedCall(request);
	assert.equal(tx.hash, zeroHash);
	assert.equal(sent.length, 1);
	assert.deepEqual(sent[0], {
		from: account,
		to: call.address,
		data: call.data,
		value: numberToHex(call.value),
	});
	const mined = await tx.waitForReceipt();
	assert.equal(mined.transactionHash, tx.hash);
	assert.equal(mined.status, "success");
	cancelled = true;
	const pending = await submitPreparedCall(request);
	await assert.rejects(pending.waitForReceipt(), /replaced or cancelled/);
});
