import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type DeploymentConfig, parseDeploymentConfig } from "@truth-post/sdk";
import { inflowCode } from "@truth-post/sdk/abis";
import { type Address, createPublicClient, http } from "viem";
import {
	createChainFollower,
	createProjectionStore,
	createRpcBlockTimestampResolver,
} from "../src/projection/index.ts";
import {
	buildFixtureDeploymentAddresses,
	buildFixtureDevelopmentAdapters,
	buildPoolConfig,
	encodeRpcLogRecord,
	fixtureBlockTimestamp,
	LOCAL_ANVIL_CHAIN_ID,
	startStubJsonRpcServer,
} from "./helpers/rpc-fixtures.ts";

const BASE_ADDRESS_PREFIX = 0x5000;
const DEPLOYMENT_BLOCK = 10;
const AUTHOR_ADDRESS = "0x1000000000000000000000000000000000000001" as Address;
const TEST_POLL_INTERVAL_MS = 50;
const POLL_WAIT_STEP_MS = 20;
const POLL_WAIT_TIMEOUT_MS = 2_000;
const BACKGROUND_POLL_TARGET_BLOCK = 16n;

function makeDeployment(): DeploymentConfig {
	return parseDeploymentConfig({
		deploymentId: "dep-follower",
		label: "Follower Test",
		profile: "development",
		chainId: LOCAL_ANVIL_CHAIN_ID,
		deploymentBlock: DEPLOYMENT_BLOCK,
		newsPoolId: 1,
		developmentAdapters: buildFixtureDevelopmentAdapters(),
		addresses: buildFixtureDeploymentAddresses(BASE_ADDRESS_PREFIX),
	});
}

describe("eth_getLogs chain follower", () => {
	it("syncs bounded block chunks, tracks incremental blocks, and resolves empty-block snapshots via RPC", async () => {
		const deployment = makeDeployment();
		const pool1Log = encodeRpcLogRecord(
			deployment.addresses.poolRegistry,
			"poolRegistry",
			"PoolCreated",
			{
				poolId: 1n,
				createdBy: AUTHOR_ADDRESS,
				createdAt: fixtureBlockTimestamp(11n),
				config: buildPoolConfig(
					deployment.addresses.arbitrator,
					"follower-news",
				),
			},
			11n,
			0,
		);
		const creditLog = encodeRpcLogRecord(
			deployment.addresses.poolBudgetLedger,
			"poolBudgetLedger",
			"BudgetCredited",
			{
				poolId: 1n,
				inflow: inflowCode.TopUp,
				from: AUTHOR_ADDRESS,
				amount: 500_000_000_000_000_000n,
				unencumberedAfter: 500_000_000_000_000_000n,
			},
			16n,
			0,
		);

		const rpc = await startStubJsonRpcServer(16n, [pool1Log, creditLog]);
		try {
			const client = createPublicClient({ transport: http(rpc.url) });
			const store = createProjectionStore({
				indexerId: "follower-chunk-test",
				deployments: [deployment],
				resolveBlockTimestamp: createRpcBlockTimestampResolver(client),
			});
			const follower = createChainFollower({
				deployment,
				store,
				client,
				maxBlockRange: 3n,
			});

			const firstStep = await follower.syncOnce();
			assert.equal(firstStep.error, null);
			assert.equal(firstStep.synced, true);
			assert.equal(firstStep.headBlock, 16n);
			assert.equal(firstStep.chainHeadBlock, 16n);
			assert.equal(firstStep.eventsIndexed, 2);
			assert.deepEqual(rpc.getLogsRanges, [
				{ fromBlock: 10n, toBlock: 12n },
				{ fromBlock: 13n, toBlock: 15n },
				{ fromBlock: 16n, toBlock: 16n },
			]);

			const pool = await store.getPool(1n);
			assert.equal(pool?.pool.slug, "follower-news");
			assert.equal(pool?.budget.unencumberedWei, 500_000_000_000_000_000n);

			const snapshotAt14 = await store.getSnapshotAt(14n);
			assert.notEqual(snapshotAt14, null);
			const poolAt14 = await snapshotAt14?.getPool(1n);
			assert.equal(poolAt14?.pool.slug, "follower-news");
			assert.equal(poolAt14?.budget.unencumberedWei, 0n);

			const pool2Log = encodeRpcLogRecord(
				deployment.addresses.poolRegistry,
				"poolRegistry",
				"PoolCreated",
				{
					poolId: 2n,
					createdBy: AUTHOR_ADDRESS,
					createdAt: fixtureBlockTimestamp(18n),
					config: buildPoolConfig(
						deployment.addresses.arbitrator,
						"second-pool",
					),
				},
				18n,
				0,
			);
			rpc.logs.push(pool2Log);
			rpc.headBlock = 18n;

			const secondStep = await follower.syncOnce();
			assert.equal(secondStep.error, null);
			assert.equal(secondStep.headBlock, 18n);
			assert.equal(secondStep.eventsIndexed, 1);
			assert.equal((await store.getPools()).length, 2);
			assert.deepEqual(rpc.getLogsRanges.at(-1), {
				fromBlock: 17n,
				toBlock: 18n,
			});
		} finally {
			await rpc.close();
		}
	});

	it("records RPC failures, respects follow pause and resume, replays cleanly, and validates options", async () => {
		const deployment = makeDeployment();
		const poolLog = encodeRpcLogRecord(
			deployment.addresses.poolRegistry,
			"poolRegistry",
			"PoolCreated",
			{
				poolId: 1n,
				createdBy: AUTHOR_ADDRESS,
				createdAt: fixtureBlockTimestamp(12n),
				config: buildPoolConfig(
					deployment.addresses.arbitrator,
					"follower-news",
				),
			},
			12n,
			0,
		);
		const rpc = await startStubJsonRpcServer(12n, [poolLog]);
		try {
			const client = createPublicClient({ transport: http(rpc.url) });
			const store = createProjectionStore({
				indexerId: "follower-fault-test",
				deployments: [deployment],
				resolveBlockTimestamp: createRpcBlockTimestampResolver(client),
			});

			assert.throws(
				() =>
					createChainFollower({
						deployment,
						store,
						client,
						pollIntervalMs: 0,
					}),
				RangeError,
			);
			assert.throws(
				() =>
					createChainFollower({
						deployment,
						store,
						client,
						maxBlockRange: 0n,
					}),
				RangeError,
			);

			const follower = createChainFollower({
				deployment,
				store,
				client,
				pollIntervalMs: TEST_POLL_INTERVAL_MS,
			});

			rpc.failNextCalls = 1;
			const failedStep = await follower.syncOnce();
			assert.equal(failedStep.synced, false);
			assert.ok(failedStep.error?.includes("simulated rpc outage"));
			const unhealthy = await store.getHealth();
			assert.equal(unhealthy.healthy, false);
			assert.ok(unhealthy.lastError?.includes("simulated rpc outage"));

			const recovered = await follower.syncOnce();
			assert.equal(recovered.error, null);
			assert.equal(recovered.headBlock, 12n);
			assert.equal((await store.getHealth()).healthy, true);

			await store.setFollowPaused(true);
			rpc.headBlock = 15n;
			const pausedStep = await follower.syncOnce();
			assert.equal(pausedStep.paused, true);
			assert.equal(pausedStep.headBlock, 12n);
			assert.equal(pausedStep.chainHeadBlock, 15n);
			const laggingHealth = await store.getHealth();
			assert.equal(laggingHealth.headBlock, 12n);
			assert.equal(laggingHealth.chainHeadBlock, 15n);
			assert.equal(laggingHealth.lagBlocks, 3n);
			await assert.rejects(
				() => follower.resetAndReplay(),
				/Cannot reset and replay while following is paused/,
			);
			assert.equal((await store.getPool(1n))?.pool.slug, "follower-news");

			await store.setFollowPaused(false);
			const resumedStep = await follower.syncOnce();
			assert.equal(resumedStep.paused, false);
			assert.equal(resumedStep.headBlock, 15n);
			assert.equal((await store.getHealth()).lagBlocks, 0n);

			const beforeReplay = await store.getPool(1n);
			assert.equal(beforeReplay?.pool.slug, "follower-news");
			const rangesBeforeReplay = rpc.getLogsRanges.length;
			const replayed = await follower.resetAndReplay();
			assert.equal(replayed.error, null);
			assert.equal(replayed.headBlock, 15n);
			assert.equal(replayed.eventsIndexed, 1);
			assert.deepEqual(rpc.getLogsRanges.slice(rangesBeforeReplay), [
				{ fromBlock: 10n, toBlock: 15n },
			]);
			assert.deepEqual(await store.getPool(1n), beforeReplay);

			assert.equal(follower.isRunning(), false);
			follower.start();
			follower.start();
			assert.equal(follower.isRunning(), true);
			rpc.headBlock = BACKGROUND_POLL_TARGET_BLOCK;
			const pollDeadline = Date.now() + POLL_WAIT_TIMEOUT_MS;
			await new Promise<void>((resolveWait, rejectWait) => {
				const check = async (): Promise<void> => {
					if (
						(await store.getHealth()).headBlock === BACKGROUND_POLL_TARGET_BLOCK
					) {
						resolveWait();
						return;
					}
					if (Date.now() >= pollDeadline) {
						rejectWait(new Error("Background poll did not advance headBlock"));
						return;
					}
					setTimeout(() => {
						void check();
					}, POLL_WAIT_STEP_MS);
				};
				void check();
			});
			assert.equal(
				(await store.getHealth()).headBlock,
				BACKGROUND_POLL_TARGET_BLOCK,
			);
			await follower.stop();
			assert.equal(follower.isRunning(), false);
		} finally {
			await rpc.close();
		}
	});

	it("detects chain rollback on height drop and fork hash change and replays from deploymentBlock", async () => {
		const deployment = makeDeployment();
		const poolLog = encodeRpcLogRecord(
			deployment.addresses.poolRegistry,
			"poolRegistry",
			"PoolCreated",
			{
				poolId: 1n,
				createdBy: AUTHOR_ADDRESS,
				createdAt: fixtureBlockTimestamp(11n),
				config: buildPoolConfig(deployment.addresses.arbitrator),
			},
			11n,
			0,
		);
		const rolledBackPoolLog = encodeRpcLogRecord(
			deployment.addresses.poolRegistry,
			"poolRegistry",
			"PoolCreated",
			{
				poolId: 25n,
				createdBy: AUTHOR_ADDRESS,
				createdAt: fixtureBlockTimestamp(13n),
				config: buildPoolConfig(deployment.addresses.arbitrator),
			},
			13n,
			0,
		);

		const rpc = await startStubJsonRpcServer(13n, [poolLog, rolledBackPoolLog]);
		try {
			const client = createPublicClient({ transport: http(rpc.url) });
			const store = createProjectionStore({
				indexerId: "follower-reorg",
				deployments: [deployment],
			});
			const follower = createChainFollower({
				deployment,
				store,
				client,
				maxBlockRange: 5n,
			});

			const initial = await follower.syncOnce();
			assert.equal(initial.synced, true);
			assert.equal(initial.headBlock, 13n);
			assert.notEqual(await store.getPool(25n), null);

			rpc.failNextCalls = 1;
			const transientFailure = await follower.syncOnce();
			assert.equal(transientFailure.synced, false);
			assert.notEqual(await store.getPool(25n), null);

			rpc.revertTo(12n, 16n);
			const afterFork = await follower.syncOnce();
			assert.equal(afterFork.synced, true);
			assert.equal(afterFork.headBlock, 16n);
			assert.equal(afterFork.chainHeadBlock, 16n);
			assert.notEqual(await store.getPool(1n), null);
			assert.equal(await store.getPool(25n), null);
			assert.equal((await store.getHealth()).lagBlocks, 0n);

			rpc.revertTo(12n, 12n);
			const afterDrop = await follower.syncOnce();
			assert.equal(afterDrop.synced, true);
			assert.equal(afterDrop.headBlock, 12n);
			assert.equal(afterDrop.chainHeadBlock, 12n);
			assert.equal((await store.getHealth()).lagBlocks, 0n);
			assert.notEqual(await store.getPool(1n), null);
			assert.equal(await store.getPool(25n), null);
		} finally {
			await rpc.close();
		}
	});
});
