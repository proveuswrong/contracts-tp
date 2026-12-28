import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import * as sdk from "@truth-post/sdk";
import { protocolStack } from "./stack.ts";
import { contractViews } from "./views.ts";

type Stack = Awaited<ReturnType<typeof protocolStack>>;
const SUITE_TIMEOUT_MS = 120_000;

function checkSeedCoverage(seed: Stack["seed"], details: sdk.ClaimDetail[]) {
	function checkIds(actual: bigint[], expected: Record<string, string>) {
		assert(actual.length > 0);
		assert.deepEqual(actual.map(String).sort(), Object.values(expected).sort());
	}
	const challenges = details.flatMap((d) => d.challenges);
	const rounds = details.flatMap((d) => d.rounds);
	const levels = details
		.flatMap((d) => d.appealChains)
		.flatMap((chain) => chain.levels);
	const contributions = levels
		.flatMap((level) => level.positions)
		.flatMap((position) => position.contributions);
	checkIds(
		challenges.map((c) => c.challengeId),
		seed.challengeIds,
	);
	checkIds(
		rounds.map((r) => r.roundId),
		seed.roundIds,
	);
	checkIds(
		levels.map((l) => l.levelId),
		seed.levelIds,
	);
	checkIds(
		contributions.map((c) => c.contributionId),
		seed.contributionIds,
	);
}

async function compareSnapshot(
	t: TestContext,
	stack: Stack,
	block: bigint,
	additionalIds: readonly bigint[] = [],
) {
	const { source, indexer, seed } = stack;
	const { deploymentId } = source.config;
	const views = contractViews(source, block);
	const poolIds = Object.values(seed.poolIds).map(BigInt);
	const claimIds = [
		...Object.values(seed.claimIds).map(BigInt),
		...additionalIds,
	];
	assert.equal(await views.poolCount(), BigInt(new Set(poolIds).size));
	assert.equal(await views.claimCount(), BigInt(new Set(claimIds).size));
	assert(poolIds.length && claimIds.length);

	await t.test(
		"direct pool reads match the registry, including deprecation and frozen policies",
		async () => {
			const listed = await indexer.getPools(deploymentId);
			assert.equal(listed.length, poolIds.length);
			for (const id of poolIds) {
				const [pool, budget, record] = await Promise.all([
					sdk.readPool(source, id, block),
					sdk.readPoolBudget(source, id, block),
					indexer.getPool(id, deploymentId),
				]);
				assert(record && pool && budget);
				assert.equal(pool.poolId, id);
				assert.deepEqual(record.pool, pool);
				assert.deepEqual(record.budget, budget);
				assert.deepEqual(
					listed.find((p) => p.poolId === id),
					pool,
				);
				await views.checkPool(record);
			}
		},
	);

	const claims = await Promise.all(
		claimIds.map(async (id) => {
			const claim = await sdk.readClaim(source, id, block);
			assert(claim);
			assert.equal(claim.claimId, id);
			return claim;
		}),
	);
	await t.test(
		"direct claim reads match every revision, bond, queue, state and score",
		async () => {
			const details: sdk.ClaimDetail[] = [];
			for (const claim of claims) {
				const { poolId, claimId } = claim;
				await views.checkClaim(claim);
				const served = await indexer.getClaim(poolId, claimId, deploymentId);
				assert(served);
				details.push(served);
				assert.deepEqual(served.claim, claim);
				assert.equal(served.currentBlock, block);
				const adjudication = await sdk.readClaimAdjudication(
					source,
					claimId,
					block,
				);
				const { challenges, disputes, evidence } = served;
				assert.deepEqual({ challenges, disputes, evidence }, adjudication);
				assert.deepEqual(
					served.pool,
					await sdk.readPool(source, poolId, block),
				);
				const { percentiles } = sdk.computePoolConfidenceCohort(
					claims,
					deploymentId,
					poolId,
					block,
				);
				const displayPercentile = percentiles.get(claimId) ?? null;
				assert.deepEqual(served.confidence, {
					claimId,
					confidenceIntegral: claim.confidenceIntegral,
					lastAccrualBlock: claim.lastConfidenceAccrualBlock,
					accrualState: claim.confidenceAccrualState,
					displayPercentile,
				});
			}
			checkSeedCoverage(seed, details);
		},
	);

	await t.test(
		"every feed has the same membership, order and scores as the direct chain cohort",
		async () => {
			const { timestamp } = await source.client.getBlock({
				blockNumber: block,
			});
			const generatedAt = sdk.unixSecondsToIso(timestamp);
			const newsId = BigInt(source.config.newsPoolId);
			const newsRankings = new Set<string>();
			for (const poolId of poolIds) {
				for (const view of sdk.FEED_VIEWS) {
					for (const order of sdk.FEED_ORDERS) {
						const expected = sdk.buildPoolFeed({
							deploymentId,
							poolId,
							claims,
							view,
							order,
							asOfBlock: block,
							generatedAt,
						});
						if (poolId === newsId && view === "main") {
							newsRankings.add(
								expected.items.map(({ claim }) => claim.claimId).join(","),
							);
						}
						assert.deepEqual(
							await indexer.getFeed(poolId, view, order, deploymentId),
							expected,
						);
					}
				}
			}
			assert(
				newsRankings.size > 1,
				"seed must distinguish confidence-weighted and relevance-only ordering",
			);
		},
	);
}

test("news protocol on Anvil", { timeout: SUITE_TIMEOUT_MS }, async (t) => {
	const stack = await protocolStack(t);
	const { source, seed, indexer } = stack;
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
	const { deploymentId } = source.config;
	await stack.start();
	await stack.checkHead(initial);
	await t.test("seed replay", async (ctx) =>
		compareSnapshot(ctx, stack, initial),
	);
	await indexer.setFaults({ stopFollowing: true });
	const { claimId, author, poolId, blockNumber } = await stack.publish();
	await t.test(
		"paused indexer reports actual lag and does not leak later claims",
		async () => {
			assert(blockNumber > initial);
			await stack.checkHead(initial, blockNumber);
			assert.equal(await indexer.getClaim(poolId, claimId, deploymentId), null);
			const pending = await indexer.getFeed(
				poolId,
				"pending",
				undefined,
				deploymentId,
			);
			assert.equal(pending.asOfBlock, initial);
			assert(!pending.items.some((item) => item.claim.claimId === claimId));
		},
	);
	await stack.stop();
	const withdrawn = await stack.withdraw(claimId);
	await t.test(
		"publication and next-block withdrawal stay distinguishable by block",
		async () => {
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
	await stack.start();
	await t.test(
		"restart catches both the missed publication and the offline withdrawal",
		async (ctx) => {
			await stack.checkHead(withdrawn.blockNumber);
			const caughtUp = await indexer.getClaim(poolId, claimId, deploymentId);
			assert.equal(caughtUp?.claim.operationalState, "WithdrawPending");
			await compareSnapshot(ctx, stack, withdrawn.blockNumber, [claimId]);
		},
	);
	await t.test(
		"the restarted indexer continues following new publications",
		async () => {
			const fresh = await stack.publish();
			assert(fresh.blockNumber > withdrawn.blockNumber);
			await stack.checkHead(fresh.blockNumber);
			const claim = await sdk.readClaim(
				source,
				fresh.claimId,
				fresh.blockNumber,
			);
			assert(claim);
			const served = await indexer.getClaim(
				fresh.poolId,
				fresh.claimId,
				deploymentId,
			);
			assert.deepEqual(served?.claim, claim);
		},
	);
});
