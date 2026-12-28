import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { type Address, parseEther } from "viem";
import {
	createChainSourceHandle,
	IndexerRequiredError,
	readPool,
	readPoolBudget,
} from "../src/chain/index.ts";
import {
	prepareTopUp,
	ReadUnavailableError,
	readWithFailover,
	type SourceHandle,
} from "../src/index.ts";
import type { ReadSource } from "../src/read-source.ts";
import {
	CHAIN_SUITE,
	type LocalChain,
	NEWS_POOL,
	startLocalChain,
} from "./chain-harness.ts";
import { driveProtocol } from "./chain-protocol.ts";

const TOP_UP = parseEther("3");
const ABSENT_POOL = 99n;
const OTHER_DEPLOYMENT = "another-deployment";
const SINGLE_RECORD = { indexerOnly: false } as const;

describe("direct-chain source handle", CHAIN_SUITE, () => {
	let local: LocalChain;
	let handle: SourceHandle<ReadSource>;
	let beforeTopUp: bigint;
	let toppedUpAt: bigint;

	before(async () => {
		local = await startLocalChain();
		const accounts = (await local.wallet.getAddresses()) as Address[];
		const protocol = driveProtocol(local, accounts);
		beforeTopUp = await local.source.client.getBlockNumber();
		const receipt = await protocol.send(
			prepareTopUp({
				deployment: protocol.deployment,
				poolId: NEWS_POOL,
				value: TOP_UP,
			}),
		);
		toppedUpAt = (
			await local.source.client.getBlock({ blockNumber: receipt.blockNumber })
		).timestamp;
		handle = createChainSourceHandle(local.source);
	});

	after(() => local.stop());

	it("answers a pool through failover as the chain, with its ledger budget and no health", async () => {
		const { data, provenance } = await readWithFailover(
			[handle],
			(source) => source.getPool(NEWS_POOL),
			SINGLE_RECORD,
		);
		assert.deepEqual(
			[provenance.kind, provenance.label, provenance.stale],
			["chain", "Chain (direct)", false],
		);
		assert.ok(data);
		assert.deepEqual(data.pool, await readPool(local.source, NEWS_POOL));
		assert.equal(data.health, null);
		const earlier = await readPoolBudget(local.source, NEWS_POOL, beforeTopUp);
		assert.ok(earlier);
		assert.deepEqual(
			[
				data.budget.unencumberedWei - earlier.unencumberedWei,
				data.budget.balanceWei - earlier.balanceWei,
				data.budget.lastCreditedAt,
			],
			[TOP_UP, TOP_UP, toppedUpAt],
		);
	});

	it("has no pool for an unknown id or another deployment", async () => {
		assert.equal(await handle.source.getPool(ABSENT_POOL), null);
		assert.equal(
			await handle.source.getPool(NEWS_POOL, OTHER_DEPLOYMENT),
			null,
		);
	});

	it("reports the chain head as its freshness", async () => {
		const head = await local.source.client.getBlockNumber({ cacheTime: 0 });
		assert.deepEqual(await handle.freshness(), {
			headBlock: head,
			chainHeadBlock: head,
		});
	});

	it("leaves indexer-only reads to indexers", async () => {
		await assert.rejects(
			handle.source.getFeed(NEWS_POOL, "main"),
			IndexerRequiredError,
		);
		await assert.rejects(
			readWithFailover(
				[handle],
				(source) => source.getFeed(NEWS_POOL, "main"),
				{ indexerOnly: true },
			),
			ReadUnavailableError,
		);
	});
});
