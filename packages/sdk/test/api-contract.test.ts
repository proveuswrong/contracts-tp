import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";
import type { Address } from "viem";
import {
	API_VERSION,
	buildRouteUrl,
	createIndexerClient,
	createInMemoryReadSource,
	decodeWireJson,
	deriveDeploymentId,
	encodeWireJson,
	INDEXER_ROUTES,
	IndexerHttpError,
	matchRoutePath,
	REFERENCE_NEWS_POOL_DEFAULTS,
	type RelevanceRound,
} from "../src/index.ts";

describe("wire JSON codec and route helpers", () => {
	it("round-trips bigints, reserved tag keys and __proto__ while rejecting unsupported values", () => {
		const protoContainer: Record<string, unknown> = {};
		Object.defineProperty(protoContainer, "__proto__", {
			value: 99n,
			enumerable: true,
			writable: true,
			configurable: true,
		});
		const original = {
			poolId: 1n,
			score: { numerator: 750n, denominator: 1000n },
			missing: null,
			list: [0n, 10n ** 18n],
			literalTag: { $bigint: "42" },
			literalEscaped: { $escaped: { nested: 7n } },
			protoContainer,
		};
		const parsed = decodeWireJson(encodeWireJson(original)) as typeof original;
		assert.deepEqual(parsed, original);
		assert.equal(Object.hasOwn(parsed.protoContainer, "__proto__"), true);
		assert.equal(
			Object.getOwnPropertyDescriptor(parsed.protoContainer, "__proto__")
				?.value,
			99n,
		);
		assert.throws(() => encodeWireJson(undefined), TypeError);
		assert.throws(() => encodeWireJson(new Date()), TypeError);
	});

	it("builds and matches typed route URLs while skipping undefined query entries", () => {
		const url = buildRouteUrl(
			"http://127.0.0.1:4100/",
			INDEXER_ROUTES.getFeed.path,
			{ poolId: "1", view: "main" },
			{ order: "relevance_only", deploymentId: undefined },
		);
		assert.equal(
			url,
			"http://127.0.0.1:4100/v1/pools/1/feeds/main?order=relevance_only",
		);
		assert.deepEqual(
			matchRoutePath(INDEXER_ROUTES.getFeed.path, "/v1/pools/1/feeds/main"),
			{ poolId: "1", view: "main" },
		);
		assert.equal(
			matchRoutePath(INDEXER_ROUTES.getFeed.path, "/v1/pools/1/claims/2"),
			null,
		);
		assert.throws(
			() =>
				buildRouteUrl("http://127.0.0.1:4100", INDEXER_ROUTES.getFeed.path, {
					poolId: "1",
				}),
			/Missing route parameter :view/,
		);
		assert.throws(
			() =>
				buildRouteUrl("http://127.0.0.1:4100", INDEXER_ROUTES.getFeed.path, {
					poolId: "1",
					view: "",
				}),
			/Missing route parameter :view/,
		);
		assert.throws(
			() =>
				buildRouteUrl("http://127.0.0.1:4100", INDEXER_ROUTES.getFeed.path, {
					poolId: "..",
					view: "main",
				}),
			/Invalid dot-segment route parameter :poolId/,
		);
		assert.equal(
			matchRoutePath(INDEXER_ROUTES.getFeed.path, "/v1/pools/%/claims/2"),
			null,
		);
		assert.equal(
			matchRoutePath(INDEXER_ROUTES.getFeed.path, "/v1/pools/%/feeds/main"),
			null,
		);
	});
});

const SAMPLE_ADDR = "0x1111111111111111111111111111111111111111" as Address;
const LOCAL_CHAIN_ID = 31337;
const SAMPLE_HASH =
	"0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as const;
const SAMPLE_DEPLOYMENT_ID = deriveDeploymentId(LOCAL_CHAIN_ID, SAMPLE_ADDR);

function makeSampleRound(roundId: bigint): RelevanceRound {
	return {
		deploymentId: SAMPLE_DEPLOYMENT_ID,
		poolId: 1n,
		roundId,
		claimId: 1n,
		revision: 1,
		targetId: SAMPLE_HASH,
		isAppeal: false,
		appealChainId: null,
		appealLevel: null,
		snapshotBlock: 10n,
		targetRoundSize: 15,
		actualDraftSize: 0,
		draftedCurators: [],
		commitments: [],
		commitClosesAt: 1_700_010_000n,
		revealClosesAt: 1_700_020_000n,
		proofClosesAt: 1_700_030_000n,
		finalizedAt: 1_700_025_000n,
		revealedScores: [],
		settlements: [],
		meanScore: null,
		stdDevWad: null,
		epsilonSigmaWad: REFERENCE_NEWS_POOL_DEFAULTS.epsilonSigmaWad,
		coherentCurators: [],
		preRevealLeakReports: [],
		relevanceScore: { numerator: 700n, denominator: 1000n },
		slashSummary: {
			totalDistanceSlashedTokens: 0n,
			totalNonParticipationSlashedTokens: 0n,
			totalLeakConfiscatedTokens: 0n,
		},
		rewardSummary: {
			totalTokenRewardsDistributed: 0n,
			tokenRemainderToPool: 0n,
			totalEthServiceFeesWei: 0n,
			unusedEthReserveReturnedWei: 0n,
		},
		reservedRoundRewardWei: 0n,
		status: "Finalized",
		cancelReason: null,
	};
}

describe("createInMemoryReadSource", () => {
	it("throws when no deployment is configured and returns null for missing records", async () => {
		const empty = createInMemoryReadSource({
			indexerId: "empty",
			currentBlock: 10n,
			deployments: [],
			pools: [],
			budgets: [],
			claims: [],
			evidence: [],
			challenges: [],
			disputes: [],
			stakes: [],
			rounds: [],
			appealChains: [],
			reputations: [],
			entitlements: [],
			manifests: [],
		});
		await assert.rejects(
			empty.getPool(1n),
			/No deployment configured in read source/,
		);

		const sampleRounds = [makeSampleRound(1n), makeSampleRound(2n)];
		const populated = createInMemoryReadSource({
			indexerId: "mem",
			currentBlock: 25n,
			deployments: [
				{
					deploymentId: SAMPLE_DEPLOYMENT_ID,
					chainId: LOCAL_CHAIN_ID,
					label: "Local dev",
					deprecated: false,
					deploymentBlock: 1,
					headBlock: 25n,
				},
			],
			pools: [
				{
					deploymentId: SAMPLE_DEPLOYMENT_ID,
					poolId: 1n,
					slug: "news",
					name: "News",
					status: "Active",
					topicDescription: "Reference news pool",
					packageHash: SAMPLE_HASH,
					claimTemplate: {
						version: 1,
						contentHash: SAMPLE_HASH,
						cid: "bafytemplate",
					},
					evidencePolicy: {
						version: 1,
						contentHash: SAMPLE_HASH,
						cid: "bafyevidence",
					},
					relevancePolicy: {
						version: 1,
						contentHash: SAMPLE_HASH,
						cid: "bafyrelevance",
					},
					withdrawalCooldownSeconds:
						REFERENCE_NEWS_POOL_DEFAULTS.withdrawalCooldownSeconds,
					protocolGracePeriodSeconds:
						REFERENCE_NEWS_POOL_DEFAULTS.protocolGracePeriodSeconds,
					challengeParams: {
						minChallengeStakeWei:
							REFERENCE_NEWS_POOL_DEFAULTS.minChallengeStakeWei,
						challengeTaxBps: REFERENCE_NEWS_POOL_DEFAULTS.challengeTaxBps,
						counterStakeAuthorSplitBps:
							REFERENCE_NEWS_POOL_DEFAULTS.counterStakeAuthorSplitBps,
						ddrTimeoutSeconds: REFERENCE_NEWS_POOL_DEFAULTS.ddrTimeoutSeconds,
						arbitrator: SAMPLE_ADDR,
						arbitratorExtraData: "0x",
						ddrProviderId: SAMPLE_HASH,
					},
					relevanceParams: {
						seatSize: REFERENCE_NEWS_POOL_DEFAULTS.seatSize,
						roundTargetSize: REFERENCE_NEWS_POOL_DEFAULTS.roundTargetSize,
						cadenceSeconds: REFERENCE_NEWS_POOL_DEFAULTS.cadenceSeconds,
						commitWindowSeconds:
							REFERENCE_NEWS_POOL_DEFAULTS.commitWindowSeconds,
						revealWindowSeconds:
							REFERENCE_NEWS_POOL_DEFAULTS.revealWindowSeconds,
						proofWindowSeconds: REFERENCE_NEWS_POOL_DEFAULTS.proofWindowSeconds,
						randomnessDeadlineSeconds:
							REFERENCE_NEWS_POOL_DEFAULTS.randomnessDeadlineSeconds,
						coherenceKWad: REFERENCE_NEWS_POOL_DEFAULTS.coherenceKWad,
						epsilonSigmaWad: REFERENCE_NEWS_POOL_DEFAULTS.epsilonSigmaWad,
						leakSlashMultiplier:
							REFERENCE_NEWS_POOL_DEFAULTS.leakSlashMultiplier,
						ethFeePerSeatWei: REFERENCE_NEWS_POOL_DEFAULTS.ethFeePerSeatWei,
						appealAdmissionSeconds:
							REFERENCE_NEWS_POOL_DEFAULTS.appealAdmissionSeconds,
						appealFundingSeconds:
							REFERENCE_NEWS_POOL_DEFAULTS.appealFundingSeconds,
						appealContributionMultiplierWad:
							REFERENCE_NEWS_POOL_DEFAULTS.appealContributionMultiplierWad,
					},
					reputationParams: {
						authorReputationDecayBpsPerEpoch:
							REFERENCE_NEWS_POOL_DEFAULTS.authorReputationDecayBpsPerEpoch,
						authorReputationDecayEpochSeconds:
							REFERENCE_NEWS_POOL_DEFAULTS.authorReputationDecayEpochSeconds,
						authorBustSlashBps: REFERENCE_NEWS_POOL_DEFAULTS.authorBustSlashBps,
						authorChallengeFailedRepReward:
							REFERENCE_NEWS_POOL_DEFAULTS.authorChallengeFailedRepReward,
					},
					roundRewardFloorWei:
						BigInt(REFERENCE_NEWS_POOL_DEFAULTS.roundTargetSize) *
						REFERENCE_NEWS_POOL_DEFAULTS.ethFeePerSeatWei,
					successorPoolId: null,
					createdBy: SAMPLE_ADDR,
					createdAt: 1_700_000_000n,
				},
			],
			budgets: [],
			claims: [],
			evidence: [],
			challenges: [],
			disputes: [],
			stakes: [],
			rounds: sampleRounds,
			appealChains: [],
			reputations: [],
			entitlements: [],
			manifests: [],
		});

		const health = await populated.getHealth();
		assert.equal(health.apiVersion, API_VERSION);
		assert.equal((await populated.getPools()).length, 1);
		assert.equal((await populated.getPool(1n))?.pool.name, "News");
		assert.equal(await populated.getPool(99n), null);
		assert.equal(await populated.getClaim(1n, 99n), null);
		assert.equal(await populated.getRound(1n, 99n), null);
		assert.equal(await populated.getAppealChain(1n, 99n), null);
		assert.deepEqual(
			(await populated.listPoolRounds(1n)).map((r) => r.roundId),
			[2n, 1n],
		);
	});
});

describe("IndexerClient HTTP contract", () => {
	const HTTP_OK = 200;
	const HTTP_NOT_FOUND = 404;
	const HTTP_INTERNAL_ERROR = 500;

	it("decodes round lists, rejects malformed payloads, returns null on 404 and propagates non-404 errors", async () => {
		const sampleRounds = [makeSampleRound(2n), makeSampleRound(1n)];
		const server = http.createServer((req, res) => {
			const url = new URL(req.url ?? "/", "http://127.0.0.1");
			if (url.pathname === "/v1/health") {
				res.writeHead(HTTP_OK, { "content-type": "application/json" });
				res.end('{"healthy":true}');
				return;
			}
			if (url.pathname === "/v1/pools") {
				res.writeHead(HTTP_OK, { "content-type": "application/json" });
				res.end("{}");
				return;
			}
			if (url.pathname === "/v1/pools/1/rounds") {
				res.writeHead(HTTP_OK, { "content-type": "application/json" });
				res.end(encodeWireJson({ rounds: sampleRounds }));
				return;
			}
			if (url.pathname === "/v1/pools/1/rounds/999") {
				res.writeHead(HTTP_OK, { "content-type": "application/json" });
				const { draftedCurators: _omit, ...incompleteRound } =
					makeSampleRound(999n);
				res.end(encodeWireJson({ round: incompleteRound }));
				return;
			}
			if (url.pathname === "/v1/pools/1/feeds/main") {
				res.writeHead(HTTP_OK, { "content-type": "application/json" });
				res.end(
					encodeWireJson({
						deploymentId: SAMPLE_DEPLOYMENT_ID,
						poolId: 1n,
						view: "bogus_view",
						order: "relevance_only",
						orderLabel: "Relevance only",
						asOfBlock: 10n,
						eligibleCount: 0,
						items: [],
					}),
				);
				return;
			}
			if (url.pathname === "/v1/pools/1/claims/404") {
				res.writeHead(HTTP_NOT_FOUND, { "content-type": "text/plain" });
				res.end("claim not found");
				return;
			}
			if (url.pathname === "/v1/pools/1/claims/500") {
				res.writeHead(HTTP_INTERNAL_ERROR, { "content-type": "text/plain" });
				res.end("internal error");
				return;
			}
			res.writeHead(HTTP_NOT_FOUND);
			res.end("unknown");
		});
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		try {
			const port = (server.address() as { port: number }).port;
			const client = createIndexerClient({
				baseUrl: `http://127.0.0.1:${port}`,
			});
			assert.deepEqual(
				(await client.listPoolRounds(1n)).map((r) => r.roundId),
				[2n, 1n],
			);
			assert.equal(await client.getClaim(1n, 404n), null);
			await assert.rejects(client.getHealth(), TypeError);
			await assert.rejects(client.getPools(), TypeError);
			await assert.rejects(client.getRound(1n, 999n), TypeError);
			await assert.rejects(client.getFeed(1n, "main"), TypeError);
			await assert.rejects(
				client.getClaim(1n, 500n),
				(error: unknown) =>
					error instanceof IndexerHttpError &&
					error.status === HTTP_INTERNAL_ERROR,
			);
		} finally {
			server.close();
		}
	});
});
