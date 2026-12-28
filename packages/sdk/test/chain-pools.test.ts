import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { poolRegistryAbi } from "@truth-post/sdk/abis";
import {
	MAX_CHAIN_PAGE,
	readClaim,
	readClaimsOfPool,
	readPool,
	readPools,
} from "../src/chain/index.ts";
import {
	CHAIN_SUITE,
	type LocalChain,
	NEWS_POOL,
	SECOND_POOL,
	startLocalChain,
} from "./chain-harness.ts";

const ABSENT_POOL = 3n;
const FIRST_CLAIM = 1n;
const ONE_BLOCK = 1n;

describe("direct-chain pool reads", CHAIN_SUITE, () => {
	let local: LocalChain;
	let beforeChangesBlock: bigint;
	let secondCreatedAt: bigint;

	before(async () => {
		local = await startLocalChain();
		const { client, config } = local.source;
		const registry = config.addresses.poolRegistry;
		const news = await client.readContract({
			address: registry,
			abi: poolRegistryAbi,
			functionName: "pool",
			args: [NEWS_POOL],
		});
		const send = async (write: {
			functionName: string;
			args: readonly unknown[];
		}) => {
			const hash = await local.wallet.writeContract({
				address: registry,
				abi: poolRegistryAbi,
				chain: null,
				...write,
			} as never);
			const receipt = await client.waitForTransactionReceipt({ hash });
			assert.equal(receipt.status, "success", write.functionName);
			return receipt;
		};
		beforeChangesBlock = await client.getBlockNumber();
		const creation = await send({
			functionName: "createPool",
			args: [{ ...news.config, slug: "second", name: "Second pool" }],
		});
		await send({ functionName: "deprecatePool", args: [NEWS_POOL] });
		await send({
			functionName: "setSuccessor",
			args: [NEWS_POOL, SECOND_POOL],
		});
		secondCreatedAt = (
			await client.getBlock({ blockNumber: creation.blockNumber })
		).timestamp;
	});

	after(() => local.stop());

	it("round-trips a created pool and its discovery changes", async () => {
		const [news, second] = await readPools(local.source, {
			fromId: NEWS_POOL,
			count: MAX_CHAIN_PAGE,
		});
		assert.ok(news && second);
		assert.equal(news.status, "Deprecated");
		assert.equal(news.successorPoolId, SECOND_POOL);
		assert.deepEqual(second, {
			...news,
			poolId: SECOND_POOL,
			slug: "second",
			name: "Second pool",
			status: "Active",
			successorPoolId: null,
			createdAt: secondCreatedAt,
		});
		assert.equal(
			news.roundRewardFloorWei,
			BigInt(news.relevanceParams.roundTargetSize) *
				news.relevanceParams.ethFeePerSeatWei,
		);
	});

	it("answers as of the pinned block and returns null for an absent id", async () => {
		const pinned = await readPool(local.source, NEWS_POOL, beforeChangesBlock);
		assert.equal(pinned?.status, "Active");
		assert.equal(pinned?.successorPoolId, null);
		assert.equal(
			await readPool(local.source, SECOND_POOL, beforeChangesBlock),
			null,
		);
		assert.equal(await readPool(local.source, ABSENT_POOL), null);
	});

	it("bounds a page and clips it to existing ids", async () => {
		assert.deepEqual(
			(await readPools(local.source, { fromId: 0n, count: 2 })).map(
				(pool) => pool.poolId,
			),
			[NEWS_POOL],
		);
		await assert.rejects(
			readPools(local.source, { fromId: NEWS_POOL, count: MAX_CHAIN_PAGE + 1 }),
			RangeError,
		);
	});

	it("finds nothing at a block before the deployment", async () => {
		const beforeDeployment =
			BigInt(local.source.config.deploymentBlock) - ONE_BLOCK;
		const page = { fromId: NEWS_POOL, count: MAX_CHAIN_PAGE };
		assert.equal(
			await readPool(local.source, NEWS_POOL, beforeDeployment),
			null,
		);
		assert.deepEqual(await readPools(local.source, page, beforeDeployment), []);
		assert.equal(
			await readClaim(local.source, FIRST_CLAIM, beforeDeployment),
			null,
		);
		assert.deepEqual(
			await readClaimsOfPool(local.source, NEWS_POOL, page, beforeDeployment),
			[],
		);
	});
});
