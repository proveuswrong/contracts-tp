import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";
import {
	API_VERSION,
	CHALLENGE_REASON_TYPES,
	createFixtureDataset,
	createFixtureReadSource,
	createIndexerClient,
	createIndexerSourceHandle,
	createInMemoryReadSource,
	encodeWireJson,
	INDEXER_ROUTES,
	matchRoutePath,
	poolRecordSchema,
	readWithFailover,
} from "../src/index.ts";

const LOOPBACK_HOST = "127.0.0.1";
const INITIAL_REVISION = 1;
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_INTERNAL_ERROR = 500;
const HTTP_SERVICE_UNAVAILABLE = 503;

function writeWireJson(res: http.ServerResponse, payload: unknown): void {
	res.writeHead(HTTP_OK, { "content-type": "application/json" });
	res.end(encodeWireJson(payload));
}

async function listenLoopback(server: http.Server): Promise<string> {
	await new Promise<void>((resolve) =>
		server.listen(0, LOOPBACK_HOST, resolve),
	);
	const address = server.address();
	if (address === null || typeof address === "string") {
		throw new Error("Expected TCP server address");
	}
	return `http://${LOOPBACK_HOST}:${address.port}`;
}

describe("fixture ReadSource", () => {
	it("serves fixture data covering claim views, challenge reasons, finalized and cancelled rounds, and appeal chains", async () => {
		const source = createFixtureReadSource();
		const health = await source.getHealth();
		assert.equal(health.apiVersion, API_VERSION);
		assert.equal(health.healthy, true);

		const pools = await source.getPools();
		assert.equal(pools.length, 1);
		const firstPool = pools[0];
		assert.ok(firstPool !== undefined);
		const poolId = firstPool.poolId;

		const main = await source.getFeed(poolId, "main");
		const dispute = await source.getFeed(poolId, "dispute");
		const archive = await source.getFeed(poolId, "archive");
		const pending = await source.getFeed(poolId, "pending");

		assert.ok(
			main.items.some((i) => i.claim.adjudicationOutcome === "Unchallenged"),
		);
		assert.ok(
			main.items.some((i) => i.claim.adjudicationOutcome === "ChallengeFailed"),
		);
		assert.ok(
			main.items.some(
				(i) => i.relevanceScore !== null && i.relevanceScore.numerator === 0n,
			),
		);
		assert.ok(dispute.items.length >= 1);
		assert.ok(
			archive.items.some((i) => i.claim.operationalState === "Withdrawn"),
		);
		assert.ok(
			archive.items.some(
				(i) =>
					i.claim.adjudicationOutcome === "Debunked" &&
					i.claim.adjudicationSource === "Timeout",
			),
		);
		for (const reason of CHALLENGE_REASON_TYPES) {
			assert.ok(
				archive.items.some(
					(i) =>
						i.claim.adjudicationSource === "DDR" &&
						i.winningChallengeReason === reason,
				),
				`expected archive fixture for ${reason}`,
			);
		}
		assert.ok(
			pending.items.some((i) => i.claim.operationalState === "PendingEdit"),
		);
		assert.ok(
			pending.items.some((i) => i.claim.operationalState === "WithdrawPending"),
		);
		assert.ok(
			pending.items.some(
				(i) =>
					i.claim.operationalState === "Live" &&
					i.claim.relevanceScore === null,
			),
		);
		assert.ok(
			pending.items.some(
				(i) =>
					i.claim.currentRevision > INITIAL_REVISION &&
					i.claim.relevanceScore === null &&
					i.claim.revisions.some(
						(r) => r.revision === INITIAL_REVISION && r.adoptedScore !== null,
					),
			),
		);

		const firstMain = main.items[0];
		assert.ok(firstMain !== undefined);
		const baseDataset = createFixtureDataset();
		const primaryDeployment = baseDataset.deployments[0];
		assert.ok(primaryDeployment !== undefined);
		const secondDeploymentHead = primaryDeployment.headBlock + 1_000n;
		const multiDepSource = createInMemoryReadSource({
			...baseDataset,
			currentBlock: secondDeploymentHead,
			deployments: [
				primaryDeployment,
				{
					deploymentId: "100:0x9999999999999999999999999999999999999999",
					chainId: 100,
					label: "other-chain",
					deprecated: false,
					headBlock: secondDeploymentHead,
					deploymentBlock: 1,
				},
			],
		});
		const baselineClaim = await source.getClaim(
			poolId,
			firstMain.claim.claimId,
			primaryDeployment.deploymentId,
		);
		const isolatedClaim = await multiDepSource.getClaim(
			poolId,
			firstMain.claim.claimId,
			primaryDeployment.deploymentId,
		);
		assert.deepEqual(isolatedClaim?.confidence, baselineClaim?.confidence);
		assert.equal(isolatedClaim?.currentBlock, primaryDeployment.headBlock);
		const isolatedFeed = await multiDepSource.getFeed(
			poolId,
			"main",
			undefined,
			primaryDeployment.deploymentId,
		);
		assert.equal(isolatedFeed.asOfBlock, primaryDeployment.headBlock);
		const isolatedPoolHealth = await multiDepSource.getPoolHealth(
			poolId,
			primaryDeployment.deploymentId,
		);
		assert.equal(
			isolatedPoolHealth?.indexerHeadBlock,
			primaryDeployment.headBlock,
		);

		const detail = await source.getClaim(poolId, firstMain.claim.claimId);
		assert.ok(detail !== null);
		assert.ok(detail.rounds.some((r) => r.status === "Finalized"));
		const cancelledRound = detail.rounds.find((r) => r.status === "Cancelled");
		assert.ok(cancelledRound !== undefined);
		assert.equal(cancelledRound.cancelReason, "QuorumFailed");
		assert.ok(detail.appealChains.length >= 1);

		const poolRecord = await source.getPool(poolId);
		assert.ok(poolRecord !== null);
		const parsedWithoutHealth = poolRecordSchema(
			{
				pool: poolRecord.pool,
				budget: poolRecord.budget,
				health: null,
			},
			"PoolRecord",
		);
		assert.equal(parsedWithoutHealth.health, null);

		const poolRounds = await source.listPoolRounds(poolId);
		const roundIds = new Set(poolRounds.map((r) => r.roundId));
		let resolvedRoundReferences = 0;
		let resolvedChallengeReferences = 0;
		for (const item of [
			...main.items,
			...pending.items,
			...dispute.items,
			...archive.items,
		]) {
			for (const revision of item.claim.revisions) {
				if (revision.adoptedScore !== null) {
					assert.notEqual(revision.adoptedRoundId, null);
					assert.ok(roundIds.has(revision.adoptedRoundId as bigint));
					resolvedRoundReferences += 1;
				}
			}
			if (item.claim.adjudicationOutcome !== "Unchallenged") {
				assert.notEqual(item.claim.lastResolvedChallengeId, null);
				const claimDetail = await source.getClaim(poolId, item.claim.claimId);
				assert.ok(
					claimDetail?.challenges.some(
						(c) => c.challengeId === item.claim.lastResolvedChallengeId,
					),
				);
				resolvedChallengeReferences += 1;
			}
		}
		assert.ok(resolvedRoundReferences > 0);
		assert.ok(resolvedChallengeReferences > 0);

		const searchHits = await source.searchClaims("central bank");
		assert.ok(searchHits.length >= 1);
	});
});

describe("HTTP IndexerClient with readWithFailover", () => {
	it("fails over across a rejecting primary and an unhealthy secondary to a healthy indexer or chain", async () => {
		const fixture = createFixtureReadSource();
		const healthyHealth = await fixture.getHealth();
		const STALE_LAG_BLOCKS = 50n;
		const unhealthyHealth = {
			...healthyHealth,
			healthy: false,
			lagBlocks: STALE_LAG_BLOCKS,
			headBlock: healthyHealth.chainHeadBlock - STALE_LAG_BLOCKS,
		};

		const failingReadServer = http.createServer((req, res) => {
			if (req.url?.startsWith(INDEXER_ROUTES.health.path)) {
				writeWireJson(res, healthyHealth);
				return;
			}
			res.writeHead(HTTP_INTERNAL_ERROR);
			res.end("injected read failure");
		});

		let unhealthyDataRequests = 0;
		const unhealthyServer = http.createServer((req, res) => {
			if (req.url?.startsWith(INDEXER_ROUTES.health.path)) {
				writeWireJson(res, unhealthyHealth);
				return;
			}
			unhealthyDataRequests += 1;
			res.writeHead(HTTP_SERVICE_UNAVAILABLE);
			res.end("unhealthy");
		});

		const healthyServer = http.createServer(async (req, res) => {
			const url = new URL(req.url ?? "/", `http://${LOOPBACK_HOST}`);
			if (url.pathname === INDEXER_ROUTES.health.path) {
				writeWireJson(res, healthyHealth);
				return;
			}
			if (url.pathname === INDEXER_ROUTES.listPools.path) {
				writeWireJson(res, { pools: await fixture.getPools() });
				return;
			}
			const claimParams = matchRoutePath(
				INDEXER_ROUTES.getClaim.path,
				url.pathname,
			);
			if (claimParams !== null) {
				const claim = await fixture.getClaim(
					BigInt(claimParams.poolId ?? "0"),
					BigInt(claimParams.claimId ?? "0"),
				);
				if (claim !== null) {
					writeWireJson(res, claim);
					return;
				}
			}
			res.writeHead(HTTP_NOT_FOUND);
			res.end("not found");
		});

		try {
			const [failingBaseUrl, unhealthyBaseUrl, healthyBaseUrl] =
				await Promise.all([
					listenLoopback(failingReadServer),
					listenLoopback(unhealthyServer),
					listenLoopback(healthyServer),
				]);

			const failingClient = createIndexerClient({ baseUrl: failingBaseUrl });
			const unhealthyClient = createIndexerClient({
				baseUrl: unhealthyBaseUrl,
			});
			const healthyClient = createIndexerClient({ baseUrl: healthyBaseUrl });
			const failingHandle = createIndexerSourceHandle(
				"failing",
				"Failing Indexer",
				failingClient,
			);
			const unhealthyHandle = createIndexerSourceHandle(
				"unhealthy",
				"Unhealthy Indexer",
				unhealthyClient,
			);
			const healthyHandle = createIndexerSourceHandle(
				"healthy",
				"Healthy Indexer",
				healthyClient,
			);

			const sourced = await readWithFailover(
				[failingHandle, unhealthyHandle, healthyHandle],
				(source) => source.getPools(),
				{ indexerOnly: true },
			);
			assert.equal(sourced.data.length, 1);
			assert.equal(sourced.provenance.id, "healthy");
			assert.equal(sourced.provenance.stale, false);
			const failedIds = sourced.provenance.failures.map((f) => f.id).sort();
			assert.deepEqual(failedIds, ["failing", "unhealthy"]);
			assert.equal(unhealthyDataRequests, 0);

			const foundClaim = await healthyClient.getClaim(1n, 1n);
			assert.ok(foundClaim !== null);
			assert.equal(foundClaim.claim.claimId, 1n);

			const missingClaim = await healthyClient.getClaim(1n, 999n);
			assert.equal(missingClaim, null);

			const chainFallback = await readWithFailover(
				[
					unhealthyHandle,
					{
						id: "chain",
						label: "Direct chain",
						kind: "chain",
						source: fixture,
						freshness: async () => ({
							headBlock: healthyHealth.chainHeadBlock,
							chainHeadBlock: healthyHealth.chainHeadBlock,
						}),
					},
				],
				(source) => source.getPools(),
				{ indexerOnly: false },
			);
			assert.equal(chainFallback.data.length, 1);
			assert.equal(chainFallback.provenance.kind, "chain");
		} finally {
			failingReadServer.close();
			unhealthyServer.close();
			healthyServer.close();
		}
	});
});
