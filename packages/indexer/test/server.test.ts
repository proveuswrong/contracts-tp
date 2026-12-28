import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
	type ArticleBody,
	type ClaimManifest,
	createContentClient,
} from "@truth-post/content";
import { createGatewayServer } from "@truth-post/content/gateway";
import {
	API_VERSION,
	buildRouteUrl,
	createIndexerClient,
	createInMemoryReadSource,
	INDEXER_ROUTES,
	IndexerHttpError,
	type IndexerRouteKey,
	type InMemoryDataset,
	type ReadSource,
} from "@truth-post/sdk";
import { createContentSearchResolver } from "../src/server/content-search.ts";
import {
	createIndexerServer,
	IndexerFaultSwitchesDisabledError,
	type IndexerServerHandle,
} from "../src/server/http-server.ts";
import type { ReadModel } from "../src/server/read-model.ts";

const FIXTURE_EVM_CHAIN_ID = 31337;
const DEPLOYMENT_ID = `${FIXTURE_EVM_CHAIN_ID}:0x0000000000000000000000000000000000000001`;
const FIXTURE_CORS_ORIGIN = "http://127.0.0.1:28570";
const AUTHOR = "0x1111111111111111111111111111111111111111" as const;
const CURATOR = "0x2222222222222222222222222222222222222222" as const;
const ARBITRATOR = "0x3333333333333333333333333333333333333333" as const;
const ZERO_HASH =
	"0x0000000000000000000000000000000000000000000000000000000000000000" as const;
const SAMPLE_CID =
	"bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const HTTP_FORBIDDEN = 403;
const HTTP_SERVICE_UNAVAILABLE = 503;
const FIXTURE_POOL_ID = 1n;
const FIXTURE_CLAIM_ID = 1n;
const FIXTURE_ROUND_ID = 1n;
const FIXTURE_CHAIN_ID = 1n;
const MISSING_RESOURCE_ID = 999n;

function createTestDataset(
	currentBlock: bigint,
	claimManifestCid = SAMPLE_CID,
): InMemoryDataset {
	const pool = {
		deploymentId: DEPLOYMENT_ID,
		poolId: FIXTURE_POOL_ID,
		slug: "news",
		name: "Truth Post News",
		status: "Active" as const,
		topicDescription: "Public-interest news claims.",
		packageHash: ZERO_HASH,
		claimTemplate: { version: 1, contentHash: ZERO_HASH, cid: SAMPLE_CID },
		evidencePolicy: { version: 1, contentHash: ZERO_HASH, cid: SAMPLE_CID },
		relevancePolicy: { version: 1, contentHash: ZERO_HASH, cid: SAMPLE_CID },
		withdrawalCooldownSeconds: 3600n,
		protocolGracePeriodSeconds: 600n,
		challengeParams: {
			minChallengeStakeWei: 1_000_000_000_000_000n,
			challengeTaxBps: 500,
			counterStakeAuthorSplitBps: 5000,
			ddrTimeoutSeconds: 86_400n,
			arbitrator: ARBITRATOR,
			arbitratorExtraData: "0x" as const,
			ddrProviderId: ZERO_HASH,
		},
		relevanceParams: {
			seatSize: 100n,
			roundTargetSize: 3,
			cadenceSeconds: 3600n,
			commitWindowSeconds: 600n,
			revealWindowSeconds: 600n,
			proofWindowSeconds: 300n,
			randomnessDeadlineSeconds: 300n,
			coherenceKWad: 1_000_000_000_000_000_000n,
			epsilonSigmaWad: 100_000_000_000_000_000n,
			leakSlashMultiplier: 2,
			ethFeePerSeatWei: 1_000_000_000_000_000n,
			appealAdmissionSeconds: 600n,
			appealFundingSeconds: 600n,
			appealContributionMultiplierWad: 2_000_000_000_000_000_000n,
		},
		reputationParams: {
			authorReputationDecayBpsPerEpoch: 100,
			authorReputationDecayEpochSeconds: 86_400n,
			authorBustSlashBps: 2500,
			authorChallengeFailedRepReward: 10n,
		},
		roundRewardFloorWei: 1_000_000_000_000_000n,
		successorPoolId: null,
		createdBy: AUTHOR,
		createdAt: 1_700_000_000n,
	};

	const currentRevision = {
		revision: 1,
		targetId: ZERO_HASH,
		articleBodyCid: SAMPLE_CID,
		claimManifestCid,
		initialEvidenceCids: [SAMPLE_CID],
		revisionHistoryCid: SAMPLE_CID,
		claimTemplateVersion: 1,
		evidencePolicyVersion: 1,
		publishedAt: 1_700_000_100n,
		publishedAtBlock: 10n,
		adoptedScore: { numerator: 75n, denominator: 100n },
		adoptedScoreOrigin: "Jury" as const,
		adoptedRoundId: FIXTURE_ROUND_ID,
		finalizedRoundCount: 1,
	};

	const claim = {
		deploymentId: DEPLOYMENT_ID,
		poolId: FIXTURE_POOL_ID,
		claimId: FIXTURE_CLAIM_ID,
		author: AUTHOR,
		claimTemplateVersion: currentRevision.claimTemplateVersion,
		evidencePolicyVersion: currentRevision.evidencePolicyVersion,
		articleBodyCid: currentRevision.articleBodyCid,
		claimManifestCid: currentRevision.claimManifestCid,
		initialEvidenceCids: currentRevision.initialEvidenceCids,
		revisionHistoryCid: currentRevision.revisionHistoryCid,
		currentRevision: currentRevision.revision,
		revisions: [currentRevision],
		authorBondWei: 5_000_000_000_000_000n,
		pendingBondAdjustmentWei: null,
		bondAdjustmentEffectiveAt: null,
		withdrawalAvailableAt: null,
		operationalState: "Live" as const,
		preChallengeOperationalState: null,
		adjudicationOutcome: "Unchallenged" as const,
		adjudicationSource: "None" as const,
		lastResolvedAdjudicationOutcome: null,
		lastResolvedChallengeId: null,
		lastResolvedRevision: null,
		winningChallengeReason: null,
		confidenceIntegral: 500n,
		lastConfidenceAccrualBlock: currentBlock,
		confidenceAccrualState: "Accruing" as const,
		activeChallengeId: null,
		queuedChallengeCount: 0,
		relevanceScore: currentRevision.adoptedScore,
		hasFinalizedRoundForCurrentRevision:
			currentRevision.finalizedRoundCount > 0,
		nextRelevanceRoundAt: null,
		createdAtBlock: currentRevision.publishedAtBlock,
		updatedAtBlock: currentBlock,
	};

	const draftAllocation = { curator: CURATOR, seats: 3, weight: 300n };

	const settlement = {
		curator: draftAllocation.curator,
		distanceSlashedTokens: 0n,
		nonParticipationSlashedTokens: 0n,
		leakConfiscatedTokens: 0n,
		returnedTokens: draftAllocation.weight,
		tokenReward: 0n,
		ethFeeWei: 3_000_000_000_000_000n,
		feeRecipient: draftAllocation.curator,
	};

	const round = {
		deploymentId: DEPLOYMENT_ID,
		roundId: FIXTURE_ROUND_ID,
		poolId: FIXTURE_POOL_ID,
		claimId: FIXTURE_CLAIM_ID,
		revision: currentRevision.revision,
		targetId: ZERO_HASH,
		isAppeal: false,
		appealChainId: null,
		appealLevel: null,
		snapshotBlock: 10n,
		targetRoundSize: pool.relevanceParams.roundTargetSize,
		actualDraftSize: draftAllocation.seats,
		draftedCurators: [draftAllocation],
		commitments: [
			{ curator: draftAllocation.curator, commitmentHash: ZERO_HASH },
		],
		commitClosesAt: 1_700_000_800n,
		revealClosesAt: 1_700_001_400n,
		proofClosesAt: 1_700_001_700n,
		finalizedAt: 1_700_001_800n,
		revealedScores: [
			{
				...draftAllocation,
				reportThousandths: 750,
			},
		],
		settlements: [settlement],
		meanScore: currentRevision.adoptedScore,
		stdDevWad: 0n,
		epsilonSigmaWad: pool.relevanceParams.epsilonSigmaWad,
		coherentCurators: [CURATOR],
		preRevealLeakReports: [],
		relevanceScore: currentRevision.adoptedScore,
		slashSummary: {
			totalDistanceSlashedTokens: settlement.distanceSlashedTokens,
			totalNonParticipationSlashedTokens:
				settlement.nonParticipationSlashedTokens,
			totalLeakConfiscatedTokens: settlement.leakConfiscatedTokens,
		},
		rewardSummary: {
			totalTokenRewardsDistributed: settlement.tokenReward,
			tokenRemainderToPool: 0n,
			totalEthServiceFeesWei: settlement.ethFeeWei,
			unusedEthReserveReturnedWei: 0n,
		},
		reservedRoundRewardWei: settlement.ethFeeWei,
		status: "Finalized" as const,
		cancelReason: null,
	};

	const appealChain = {
		deploymentId: DEPLOYMENT_ID,
		chainId: FIXTURE_CHAIN_ID,
		poolId: FIXTURE_POOL_ID,
		claimId: FIXTURE_CLAIM_ID,
		revision: currentRevision.revision,
		targetId: ZERO_HASH,
		originRoundId: FIXTURE_ROUND_ID,
		status: "Finalized" as const,
		terminalScore: currentRevision.adoptedScore,
		terminalScoreOrigin: "Jury" as const,
		terminalAdjudicatedRoundId: FIXTURE_ROUND_ID,
		finalizedAt: 1_700_002_000n,
		levels: [],
	};

	const budgetBalanceWei = 10_000_000_000_000_000n;
	const budgetReservedWei = 1_000_000_000_000_000n;

	return {
		indexerId: "fixture-indexer",
		currentBlock,
		deployments: [
			{
				deploymentId: DEPLOYMENT_ID,
				chainId: FIXTURE_EVM_CHAIN_ID,
				label: "local",
				deprecated: false,
				headBlock: currentBlock,
				deploymentBlock: 1,
			},
		],
		pools: [pool],
		budgets: [
			{
				deploymentId: DEPLOYMENT_ID,
				poolId: FIXTURE_POOL_ID,
				balanceWei: budgetBalanceWei,
				reservedWei: budgetReservedWei,
				unencumberedWei: budgetBalanceWei - budgetReservedWei,
				utilityTokenBalance: 1_000n,
				lastCreditedAt: 1_700_000_000n,
				lastDebitedAt: null,
				pausedForInsufficientFunds: false,
			},
		],
		claims: [claim],
		evidence: [],
		challenges: [],
		disputes: [],
		stakes: [
			{
				deploymentId: DEPLOYMENT_ID,
				poolId: FIXTURE_POOL_ID,
				curator: CURATOR,
				depositedTokens: 300n,
				lockedTokens: 0n,
				availableTokens: 300n,
				seatCount: 3n,
				status: "Active",
				joinedAt: 1_700_000_000n,
				lastSlashedAt: null,
				missedRoundsIn30Days: 0,
			},
		],
		rounds: [round],
		appealChains: [appealChain],
		reputations: [
			{
				deploymentId: DEPLOYMENT_ID,
				poolId: FIXTURE_POOL_ID,
				author: AUTHOR,
				repWad: 1_000_000_000_000_000_000n,
				lastDecayEpoch: 0n,
				lastUpdatedAt: 1_700_000_000n,
			},
		],
		entitlements: [],
		manifests: [
			{
				deploymentId: DEPLOYMENT_ID,
				poolId: FIXTURE_POOL_ID,
				claimId: FIXTURE_CLAIM_ID,
				headline: "Grid Reliability Report",
				summary: "Regional grid uptime exceeded target.",
			},
		],
	};
}

const INITIAL_BLOCK = 100n;

describe("Indexer HTTP server conformance and fault switches", () => {
	let liveBlock = INITIAL_BLOCK;
	let chainHead = INITIAL_BLOCK;
	let followPaused = false;
	let snapshotRequestedBlock: bigint | null = null;
	let server: IndexerServerHandle;
	let readModel: ReadModel;

	before(async () => {
		const liveSource = createInMemoryReadSource(createTestDataset(liveBlock));
		readModel = {
			...liveSource,
			async getHealth() {
				const h = await liveSource.getHealth();
				return {
					...h,
					headBlock: liveBlock,
					chainHeadBlock: liveBlock,
					lagBlocks: 0n,
				};
			},
			setFollowPaused(paused: boolean) {
				followPaused = paused;
			},
			getSnapshotAt(block: bigint): ReadSource {
				snapshotRequestedBlock = block;
				return createInMemoryReadSource(createTestDataset(block));
			},
		};
		server = await createIndexerServer({
			readModel,
			port: 0,
			indexerId: "idx-1",
			corsOrigin: FIXTURE_CORS_ORIGIN,
			enableFaultSwitches: true,
			getChainHeadBlock: async () => chainHead,
		});
	});

	after(async () => {
		await server.close();
	});

	it("serves every route in INDEXER_ROUTES with valid wire encoding and response schema", async () => {
		const client = createIndexerClient({ baseUrl: server.baseUrl });
		const covered = new Set<IndexerRouteKey>();

		const health = await client.getHealth();
		covered.add("health");
		assert.equal(health.indexerId, "idx-1");
		assert.equal(health.apiVersion, API_VERSION);
		assert.equal(health.healthy, true);

		const deployments = await client.listDeployments();
		covered.add("listDeployments");
		assert.equal(deployments.length, 1);

		const pools = await client.getPools(DEPLOYMENT_ID);
		covered.add("listPools");
		assert.equal(pools.length, 1);

		const pool = await client.getPool(FIXTURE_POOL_ID, DEPLOYMENT_ID);
		covered.add("getPool");
		assert.equal(pool?.pool.slug, "news");

		const poolHealth = await client.getPoolHealth(
			FIXTURE_POOL_ID,
			DEPLOYMENT_ID,
		);
		covered.add("getPoolHealth");
		assert.equal(poolHealth?.poolId, FIXTURE_POOL_ID);

		const feed = await client.getFeed(
			FIXTURE_POOL_ID,
			"main",
			"relevance_only",
			DEPLOYMENT_ID,
		);
		covered.add("getFeed");
		assert.equal(feed.items.length, 1);
		assert.equal(feed.order, "relevance_only");

		const claim = await client.getClaim(
			FIXTURE_POOL_ID,
			FIXTURE_CLAIM_ID,
			DEPLOYMENT_ID,
		);
		covered.add("getClaim");
		assert.equal(claim?.claim.claimId, FIXTURE_CLAIM_ID);

		const rounds = await client.listPoolRounds(FIXTURE_POOL_ID, DEPLOYMENT_ID);
		covered.add("listPoolRounds");
		assert.equal(rounds.length, 1);

		const round = await client.getRound(
			FIXTURE_POOL_ID,
			FIXTURE_ROUND_ID,
			DEPLOYMENT_ID,
		);
		covered.add("getRound");
		assert.equal(round?.roundId, FIXTURE_ROUND_ID);

		const appealChain = await client.getAppealChain(
			FIXTURE_POOL_ID,
			FIXTURE_CHAIN_ID,
			DEPLOYMENT_ID,
		);
		covered.add("getAppealChain");
		assert.equal(appealChain?.chainId, FIXTURE_CHAIN_ID);

		const curator = await client.getCurator(
			FIXTURE_POOL_ID,
			CURATOR,
			DEPLOYMENT_ID,
		);
		covered.add("getCurator");
		assert.equal(curator.curator, CURATOR);

		const author = await client.getAuthor(
			FIXTURE_POOL_ID,
			AUTHOR,
			DEPLOYMENT_ID,
		);
		covered.add("getAuthor");
		assert.equal(author.author, AUTHOR);

		const search = await client.searchClaims("reliability", {
			poolId: FIXTURE_POOL_ID,
			deploymentId: DEPLOYMENT_ID,
		});
		covered.add("searchClaims");
		assert.equal(search.length, 1);

		const faults = await client.setFaults({ serveStaleBlocks: 0 });
		covered.add("setFaults");
		assert.equal(faults.serveStaleBlocks, 0);

		assert.deepEqual(
			Array.from(covered).sort(),
			Object.keys(INDEXER_ROUTES).sort(),
		);
	});

	it("returns 404 (null in client) for missing single-entity resources", async () => {
		const client = createIndexerClient({ baseUrl: server.baseUrl });
		assert.equal(await client.getPool(MISSING_RESOURCE_ID), null);
		assert.equal(await client.getPoolHealth(MISSING_RESOURCE_ID), null);
		assert.equal(
			await client.getClaim(FIXTURE_POOL_ID, MISSING_RESOURCE_ID),
			null,
		);
		assert.equal(
			await client.getRound(FIXTURE_POOL_ID, MISSING_RESOURCE_ID),
			null,
		);
		assert.equal(
			await client.getAppealChain(FIXTURE_POOL_ID, MISSING_RESOURCE_ID),
			null,
		);
	});

	it("reports lag accurately when chain head advances past headBlock", async () => {
		const client = createIndexerClient({ baseUrl: server.baseUrl });
		chainHead = 112n;
		try {
			const health = await client.getHealth();
			assert.equal(health.headBlock, INITIAL_BLOCK);
			assert.equal(health.chainHeadBlock, 112n);
			assert.equal(health.lagBlocks, 12n);
		} finally {
			chainHead = INITIAL_BLOCK;
		}
	});

	it("preserves readModel base.lagBlocks across multi-deployment heads and adds serveStaleBlocks delta", async () => {
		const baseLag = 3n;
		const staleBlocks = 2;
		const multiDepHead = 1322n;
		const staleHead = multiDepHead - BigInt(staleBlocks);
		const liveSource = createInMemoryReadSource(
			createTestDataset(multiDepHead),
		);
		const staleSource = createInMemoryReadSource(createTestDataset(staleHead));
		const multiDepReadModel: ReadModel = {
			...liveSource,
			async getHealth() {
				const base = await liveSource.getHealth();
				return {
					...base,
					headBlock: multiDepHead,
					chainHeadBlock: multiDepHead,
					lagBlocks: baseLag,
				};
			},
			getSnapshotAt(blockNumber: bigint): ReadSource | null {
				return blockNumber === staleHead ? staleSource : null;
			},
		};

		const multiServer = await createIndexerServer({
			readModel: multiDepReadModel,
			port: 0,
			enableFaultSwitches: true,
		});
		try {
			const client = createIndexerClient({ baseUrl: multiServer.baseUrl });
			const baseHealth = await client.getHealth();
			assert.equal(baseHealth.headBlock, multiDepHead);
			assert.equal(baseHealth.chainHeadBlock, multiDepHead);
			assert.equal(baseHealth.lagBlocks, baseLag);

			await client.setFaults({ serveStaleBlocks: staleBlocks });
			const staleHealth = await client.getHealth();
			assert.equal(staleHealth.headBlock, staleHead);
			assert.equal(staleHealth.lagBlocks, baseLag + BigInt(staleBlocks));
		} finally {
			await multiServer.close();
		}
	});

	it("enforces failRequests, stopFollowing, and serveStaleBlocks fault switches", async () => {
		const client = createIndexerClient({ baseUrl: server.baseUrl });

		await client.setFaults({ failRequests: true });
		const degradedHealth = await client.getHealth();
		assert.equal(degradedHealth.healthy, false);
		assert.equal(degradedHealth.faults.failRequests, true);
		await assert.rejects(
			() => client.getPools(),
			(err: unknown) =>
				err instanceof IndexerHttpError &&
				err.status === HTTP_SERVICE_UNAVAILABLE,
		);
		await client.setFaults({ failRequests: false });

		await client.setFaults({ stopFollowing: true });
		assert.equal(followPaused, true);
		liveBlock = 108n;
		chainHead = 110n;
		const pausedHealth = await client.getHealth();
		assert.equal(pausedHealth.headBlock, INITIAL_BLOCK);
		assert.equal(pausedHealth.lagBlocks, 10n);
		await client.setFaults({ stopFollowing: false });
		assert.equal(followPaused, false);
		liveBlock = INITIAL_BLOCK;
		chainHead = INITIAL_BLOCK;

		snapshotRequestedBlock = null;
		await client.setFaults({ serveStaleBlocks: 5 });
		const staleHealth = await client.getHealth();
		assert.equal(staleHealth.headBlock, 95n);
		assert.equal(staleHealth.lagBlocks, 5n);
		const staleFeed = await client.getFeed(FIXTURE_POOL_ID, "main");
		assert.equal(snapshotRequestedBlock, 95n);
		assert.equal(staleFeed.asOfBlock, 95n);
		await client.setFaults({ serveStaleBlocks: 0 });
	});

	it("rejects unsupported fault switches with 501 and reports missing snapshots as unhealthy/503", async () => {
		const bareSource = createInMemoryReadSource(createTestDataset(liveBlock));
		const bareServer = await createIndexerServer({
			readModel: bareSource,
			port: 0,
			enableFaultSwitches: true,
		});
		try {
			const faultUrl = buildRouteUrl(
				bareServer.baseUrl,
				INDEXER_ROUTES.setFaults.path,
			);
			const stopRes = await fetch(faultUrl, {
				method: INDEXER_ROUTES.setFaults.method,
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ stopFollowing: true }),
			});
			assert.equal(stopRes.status, 501);

			const staleRes = await fetch(faultUrl, {
				method: INDEXER_ROUTES.setFaults.method,
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ serveStaleBlocks: 2 }),
			});
			assert.equal(staleRes.status, 501);
		} finally {
			await bareServer.close();
		}

		const nullSnapshotModel: ReadModel = {
			...bareSource,
			getSnapshotAt() {
				return null;
			},
		};
		const snapshotServer = await createIndexerServer({
			readModel: nullSnapshotModel,
			port: 0,
			enableFaultSwitches: true,
		});
		try {
			await snapshotServer.setFaults({ serveStaleBlocks: 5 });
			const client = createIndexerClient({ baseUrl: snapshotServer.baseUrl });
			const health = await client.getHealth();
			assert.equal(health.healthy, false);
			assert.ok(health.lastError?.includes("95"));

			const poolsRes = await fetch(
				buildRouteUrl(snapshotServer.baseUrl, INDEXER_ROUTES.listPools.path),
			);
			assert.equal(poolsRes.status, HTTP_SERVICE_UNAVAILABLE);
		} finally {
			await snapshotServer.close();
		}
	});

	it("rejects fault mutations with 403 when fault switches are disabled", async () => {
		const locked = await createIndexerServer({
			readModel,
			port: 0,
			enableFaultSwitches: false,
		});
		try {
			const client = createIndexerClient({ baseUrl: locked.baseUrl });
			await assert.rejects(
				() => client.setFaults({ failRequests: true }),
				(err: unknown) =>
					err instanceof IndexerHttpError && err.status === HTTP_FORBIDDEN,
			);
			await assert.rejects(
				() => locked.setFaults({ failRequests: true }),
				IndexerFaultSwitchesDisabledError,
			);
		} finally {
			await locked.close();
		}
	});

	it("serves CORS headers and handles OPTIONS preflight", async () => {
		const healthUrl = buildRouteUrl(server.baseUrl, INDEXER_ROUTES.health.path);
		const preflight = await fetch(healthUrl, { method: "OPTIONS" });
		assert.equal(preflight.status, 204);
		assert.equal(
			preflight.headers.get("access-control-allow-origin"),
			FIXTURE_CORS_ORIGIN,
		);
		const getRes = await fetch(healthUrl);
		assert.equal(getRes.status, 200);
		assert.equal(
			getRes.headers.get("access-control-allow-origin"),
			FIXTURE_CORS_ORIGIN,
		);
	});

	it("rejects unknown routes (404), wrong methods (405), and bad parameters (400)", async () => {
		const unknown = await fetch(`${server.baseUrl}/v1/does-not-exist`);
		assert.equal(unknown.status, 404);

		const wrongMethod = await fetch(
			buildRouteUrl(server.baseUrl, INDEXER_ROUTES.health.path),
			{ method: "POST" },
		);
		assert.equal(wrongMethod.status, 405);
		assert.ok(wrongMethod.headers.get("allow")?.includes("GET"));

		const badPoolId = await fetch(
			buildRouteUrl(server.baseUrl, INDEXER_ROUTES.getPool.path, {
				poolId: "not-a-number",
			}),
		);
		assert.equal(badPoolId.status, 400);

		const badView = await fetch(
			buildRouteUrl(server.baseUrl, INDEXER_ROUTES.getFeed.path, {
				poolId: "1",
				view: "bogus",
			}),
		);
		assert.equal(badView.status, 400);

		const badOrder = await fetch(
			buildRouteUrl(
				server.baseUrl,
				INDEXER_ROUTES.getFeed.path,
				{ poolId: "1", view: "main" },
				{ order: "bogus" },
			),
		);
		assert.equal(badOrder.status, 400);

		const badAddress = await fetch(
			buildRouteUrl(server.baseUrl, INDEXER_ROUTES.getCurator.path, {
				poolId: "1",
				address: "0x1234",
			}),
		);
		assert.equal(badAddress.status, 400);

		const missingQuery = await fetch(
			buildRouteUrl(server.baseUrl, INDEXER_ROUTES.searchClaims.path),
		);
		assert.equal(missingQuery.status, 400);

		const badFault = await fetch(
			buildRouteUrl(server.baseUrl, INDEXER_ROUTES.setFaults.path),
			{
				method: INDEXER_ROUTES.setFaults.method,
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ serveStaleBlocks: -1 }),
			},
		);
		assert.equal(badFault.status, 400);
	});

	it("augments /v1/search with verified ClaimManifest resolution over local gateway", async () => {
		const tempDir = await mkdtemp(join(tmpdir(), "tp-indexer-http-search-"));
		const gw = await createGatewayServer({
			host: "127.0.0.1",
			port: 0,
			storeDir: tempDir,
			gatewayId: "gw-search",
		});
		try {
			const contentClient = createContentClient({
				gateways: [{ id: gw.gatewayId, baseUrl: gw.baseUrl }],
			});
			const article: ArticleBody = {
				schema: "truth-post/article-body/v1",
				format: "markdown",
				title: "Water Quality",
				body: "Sensor readings.",
			};
			const articlePub = await contentClient.publishJson(article);
			const manifest: ClaimManifest = {
				schema: "truth-post/claim-manifest/v1",
				poolSlug: "news",
				claimTemplateVersion: 1,
				evidencePolicyVersion: 1,
				headline: "Tagus Estuary Sensor Reading",
				summary: "Dissolved oxygen rose.",
				language: "en",
				propositions: [
					{
						id: "p1",
						statement: "Almada monitoring buoy recorded 8.2 mg/L.",
					},
				],
				timeframe: { description: "December 2026" },
				articleBodyCid: articlePub.cid,
				initialEvidenceCids: [articlePub.cid],
				revision: 1,
				previousManifestCid: null,
				publishedAt: "2026-12-28T12:00:00Z",
			};
			const manifestPub = await contentClient.publishJson(manifest);
			const dataset = createTestDataset(100n, manifestPub.cid);
			const base = createInMemoryReadSource({ ...dataset, manifests: [] });
			const searchServer = await createIndexerServer({
				readModel: {
					...base,
					async listClaims() {
						return dataset.claims;
					},
				},
				port: 0,
				contentSearch: createContentSearchResolver(contentClient),
			});
			try {
				const client = createIndexerClient({ baseUrl: searchServer.baseUrl });
				const results = await client.searchClaims("almada");
				assert.equal(results.length, 1);
				assert.equal(results[0]?.headline, manifest.headline);
				assert.deepEqual(results[0]?.matchedFields, ["propositions"]);
			} finally {
				await searchServer.close();
			}
		} finally {
			await gw.close();
			await rm(tempDir, { recursive: true, force: true });
		}
	});
});
