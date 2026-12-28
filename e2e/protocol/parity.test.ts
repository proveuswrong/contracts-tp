import assert from "node:assert/strict";
import { test } from "node:test";
import * as sdk from "@truth-post/sdk";
import { protocolStack } from "./stack.ts";
import { contractViews } from "./views.ts";

const SUITE_TIMEOUT_MS = 120_000;

test("news protocol on Anvil", { timeout: SUITE_TIMEOUT_MS }, async (t) => {
	const stack = await protocolStack(t);
	const { source, seed } = stack;
	assert.equal(seed.deploymentId, source.config.deploymentId);
	const initial = await source.client.getBlockNumber();
	const views = contractViews(source, initial);
	await t.test(
		"deployed news parameters match the development profile in the SDK",
		async () => {
			const { illustrativeOnly, ...parameters } =
				sdk.DEVELOPMENT_NEWS_POOL_DEFAULTS;
			assert.equal(illustrativeOnly, true);
			assert.deepEqual(await views.newsParameters(), parameters);
		},
	);
	await t.test(
		"direct pool reads match the registry, including deprecation and frozen policies",
		async () => {
			const poolIds = Object.values(seed.poolIds).map(BigInt);
			assert(poolIds.length);
			assert.equal(await views.poolCount(), BigInt(new Set(poolIds).size));
			for (const id of poolIds) {
				const pool = await sdk.readPool(source, id, initial);
				assert(pool);
				assert.equal(pool.poolId, id);
				await views.checkPool(pool);
			}
		},
	);
	await t.test(
		"direct claim reads match every revision, bond, queue, state and score",
		async () => {
			const claimIds = Object.values(seed.claimIds).map(BigInt);
			assert(claimIds.length);
			assert.equal(await views.claimCount(), BigInt(new Set(claimIds).size));
			for (const id of claimIds) {
				const claim = await sdk.readClaim(source, id, initial);
				assert(claim);
				assert.equal(claim.claimId, id);
				await views.checkClaim(claim);
			}
		},
	);
	await t.test(
		"publication and next-block withdrawal stay distinguishable by block",
		async () => {
			const { claimId, author, blockNumber } = await stack.publish();
			const withdrawn = await stack.withdraw(claimId);
			assert.equal(withdrawn.blockNumber, blockNumber + 1n);
			assert.equal(await sdk.readClaim(source, claimId, initial), null);
			const posted = await sdk.readClaim(source, claimId, blockNumber);
			const pending = await sdk.readClaim(
				source,
				claimId,
				withdrawn.blockNumber,
			);
			assert(posted && pending);
			assert.partialDeepStrictEqual(posted, {
				author,
				createdAtBlock: blockNumber,
				updatedAtBlock: blockNumber,
				operationalState: "Live",
			});
			assert.partialDeepStrictEqual(pending, {
				author,
				createdAtBlock: blockNumber,
				updatedAtBlock: withdrawn.blockNumber,
				operationalState: "WithdrawPending",
			});
			await contractViews(source, blockNumber).checkClaim(posted);
			await contractViews(source, withdrawn.blockNumber).checkClaim(pending);
		},
	);
});
