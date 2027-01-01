#!/usr/bin/env node
// Records the past of two accounts for the faucet's tests, with Foundry's `anvil` and `cast`:
// `local.json`, a short chain on which a test account passes each limit of the faucet, one block at a time, and
// `mainnet.json`, a well-known account of Ethereum at blocks with differently long headers.
// Usage: node fixtures/ethereum/record.mjs <url of an Ethereum archive node>
import { execFileSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const MAINNET = process.argv[2];
const LOCAL_PORT = "18777";
const LOCAL = `http://127.0.0.1:${LOCAL_PORT}`;
const ANVIL_STARTUP_MS = 2_000;
const GENESIS_TIME = "1700000000";
const FUNDER = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const HALF_ETHER = "500000000000000000";
const ONE_ETHER = 10n ** 18n;
const ENOUGH_TRANSACTIONS = 10;
const PRIVATE_KEY_DIGITS = 64;
const SHARED_START = "0x00".length;
const MAINNET_ACCOUNT = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const MAINNET_BLOCKS = [10_000_000, 18_000_000, 24_000_000];

const cast = (...args) => execFileSync("cast", args, { encoding: "utf8" }).trim();
const save = (name, content) =>
	writeFileSync(new URL(name, import.meta.url), `${JSON.stringify(content, null, "\t")}\n`);

function moment(rpc, account, block) {
	const proof = JSON.parse(cast("proof", account, "--block", String(block), "--rpc-url", rpc));
	return {
		number: block,
		nonce: Number(proof.nonce),
		balanceWei: proof.balance,
		header: cast("block", String(block), "--raw", "--rpc-url", rpc),
		accountProof: proof.accountProof,
	};
}

/** Two keys whose accounts start alike in the state trie, so that one of its shortened paths leads to them. */
function neighbours() {
	const seen = new Map();
	for (let key = 1; ; key++) {
		const privateKey = `0x${key.toString(16).padStart(PRIVATE_KEY_DIGITS, "0")}`;
		const account = cast("wallet", "address", "--private-key", privateKey);
		const start = cast("keccak", account).slice(0, SHARED_START);
		if (seen.has(start)) return [seen.get(start), { privateKey, account }];
		seen.set(start, { privateKey, account });
	}
}

async function recordLocal() {
	const anvil = spawn("anvil", ["--port", LOCAL_PORT, "--accounts", "1", "--timestamp", GENESIS_TIME, "--silent"]);
	try {
		await sleep(ANVIL_STARTUP_MS);
		const [claimer, neighbour] = neighbours();
		const moments = {};
		const currentBlock = () => Number(cast("block-number", "--rpc-url", LOCAL));
		const record = (name) => {
			moments[name] = moment(LOCAL, claimer.account, currentBlock());
		};
		const send = (key, to, wei) =>
			cast("send", to, "--value", wei, "--private-key", key, "--rpc-url", LOCAL);
		const setBalance = (wei) => {
			cast("rpc", "anvil_setBalance", claimer.account, `0x${wei.toString(16)}`, "--rpc-url", LOCAL);
			cast("rpc", "anvil_mine", "--rpc-url", LOCAL);
		};
		const sendOnce = () => send(claimer.privateKey, neighbour.account, "1");
		send(FUNDER, neighbour.account, HALF_ETHER);
		send(FUNDER, claimer.account, HALF_ETHER);
		record("unused");
		sendOnce();
		record("firstSent");
		for (let sent = 2; sent < ENOUGH_TRANSACTIONS; sent++) sendOnce();
		setBalance(ONE_ETHER);
		record("nineSentWithOneEther");
		sendOnce();
		setBalance(ONE_ETHER - 1n);
		record("tenSentWithLess");
		setBalance(ONE_ETHER);
		record("tenSentWithOneEther");
		const blockHashes = [];
		for (let block = 0; block <= currentBlock(); block++)
			blockHashes.push(cast("block", String(block), "-f", "hash", "--rpc-url", LOCAL));
		save("local.json", { privateKey: claimer.privateKey, blockHashes, ...moments });
	} finally {
		anvil.kill();
	}
}

await recordLocal();
save("mainnet.json", {
	account: MAINNET_ACCOUNT,
	moments: MAINNET_BLOCKS.map((block) => moment(MAINNET, MAINNET_ACCOUNT, block)),
});
