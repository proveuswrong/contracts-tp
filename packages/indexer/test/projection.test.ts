import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	createIndexerClient,
	DEVELOPMENT_NEWS_POOL_DEFAULTS,
	type DeploymentConfig,
	parseDeploymentConfig,
	unixSecondsToIso,
	WAD,
} from "@truth-post/sdk";
import {
	adjudicationOutcomeCode,
	adjudicationSourceCode,
	cancelReasonCode,
	challengeStatusCode,
	disputePhaseCode,
	inflowCode,
	operationalStateCode,
	reasonTypeCode,
	roundKindCode,
	scheduleStateCode,
	seatOutcomeCode,
} from "@truth-post/sdk/abis";
import { type Address, type Hex, type Log, zeroAddress, zeroHash } from "viem";
import {
	bigintSqrtFloor,
	createProjectionStore,
	type DecodedLogEvent,
	decodeRawContractLog,
	type IndexedContractName,
	projectDeploymentEvents,
} from "../src/projection/index.ts";
import { createIndexerServer } from "../src/server/index.ts";
import {
	buildFixtureDeploymentAddresses,
	buildFixtureDevelopmentAdapters,
	buildPoolConfig,
	encodeContractEventPayload,
	LOCAL_ANVIL_CHAIN_ID,
} from "./helpers/rpc-fixtures.ts";

const ADDRESSES = {
	author: "0x1000000000000000000000000000000000000001" as Address,
	challenger: "0x1000000000000000000000000000000000000002" as Address,
	curator1: "0x1000000000000000000000000000000000000003" as Address,
	curator2: "0x1000000000000000000000000000000000000004" as Address,
	backer1: "0x1000000000000000000000000000000000000005" as Address,
	backer2: "0x1000000000000000000000000000000000000006" as Address,
	receiver1: "0x1000000000000000000000000000000000000007" as Address,
} as const;

const BASE_DEPLOYMENT_ADDRESS_PREFIX = 0x2000;
const DEPLOYMENT_ADDRESS_STRIDE = 0x100;

function makeDeployment(
	deploymentId: string,
	offset: number,
	deploymentBlock = 10,
): DeploymentConfig {
	return parseDeploymentConfig({
		deploymentId,
		label: `Test ${deploymentId}`,
		profile: "development",
		chainId: LOCAL_ANVIL_CHAIN_ID,
		deploymentBlock,
		newsPoolId: 1,
		developmentAdapters: buildFixtureDevelopmentAdapters(),
		addresses: buildFixtureDeploymentAddresses(
			BASE_DEPLOYMENT_ADDRESS_PREFIX + offset * DEPLOYMENT_ADDRESS_STRIDE,
		),
	});
}

function makeRawLog(
	deployment: DeploymentConfig,
	contract: IndexedContractName,
	eventName: string,
	args: Record<string, unknown>,
	blockNumber: bigint,
	logIndex: number,
): Log {
	const { topics, data } = encodeContractEventPayload(
		contract,
		eventName,
		args,
	);
	return {
		address: deployment.addresses[contract],
		blockHash: zeroHash,
		blockNumber,
		data,
		logIndex,
		removed: false,
		topics,
		transactionHash: zeroHash,
		transactionIndex: 0,
	};
}

const makePoolConfig = buildPoolConfig;

function decodeOrThrow(
	deployment: DeploymentConfig,
	contract: IndexedContractName,
	eventName: string,
	args: Record<string, unknown>,
	blockNumber: bigint,
	blockTimestamp: bigint,
	logIndex: number,
): DecodedLogEvent {
	const raw = makeRawLog(
		deployment,
		contract,
		eventName,
		args,
		blockNumber,
		logIndex,
	);
	const decoded = decodeRawContractLog(deployment, raw, blockTimestamp);
	assert.ok(decoded !== null, `Expected ${contract}.${eventName} to decode`);
	return decoded;
}

describe("event-driven projection reducer and store", () => {
	it("keeps a confiscated leak pending through quorum failure until the seat settles", () => {
		const deployment = makeDeployment("dep-leak", 1);
		const roundId = 18n;
		const juryId = 5n;
		const poolId = 1n;
		const curator = ADDRESSES.curator1;
		const reporter = ADDRESSES.curator2;
		const penalty = 12n * WAD;
		const failureBlock = 20n;
		const settlementBlock = failureBlock + 1n;
		const events: DecodedLogEvent[] = [];
		function log(
			block: bigint,
			contract: IndexedContractName,
			event: string,
			args: Record<string, unknown>,
		) {
			events.push(
				decodeOrThrow(
					deployment,
					contract,
					event,
					args,
					block,
					block,
					events.length,
				),
			);
		}
		log(11n, "relevanceEngine", "RoundOpened", {
			roundId,
			juryId,
			poolId,
			itemId: 1n,
			target: { revision: 1, targetId: zeroHash },
			snapshotBlock: 10n,
			randomnessDeadline: 14n,
		});
		log(12n, "relevanceEngine", "SeatsDrawn", {
			roundId,
			curator,
			seats: 4n,
			lockedWeight: 4n * WAD,
		});
		log(13n, "relevanceEngine", "LeakProofAccepted", {
			roundId,
			accused: curator,
			registrationSeq: 1n,
			reporter,
		});
		log(13n, "stakeLedger", "LeakPenaltyConfiscated", {
			poolId,
			roundId,
			curator,
			fromUnlocked: penalty,
			fromRoundLock: 0n,
		});
		log(failureBlock, "relevanceEngine", "RoundCancelled", {
			roundId,
			juryId,
			reason: cancelReasonCode.QuorumFailed,
		});
		log(settlementBlock, "stakeLedger", "LeakPenaltyPaid", {
			poolId,
			roundId,
			curator,
			reporter,
			amount: penalty,
		});
		log(settlementBlock, "relevanceEngine", "SeatSettled", {
			roundId,
			curator,
			outcome: seatOutcomeCode.NonParticipant,
			leakConfiscated: penalty,
			feeRecipient: zeroAddress,
			feeWei: 0n,
		});
		const at = (block: bigint) =>
			projectDeploymentEvents(deployment, events, {
				asOfBlock: block,
				asOfTimestamp: block,
			}).rounds[0];
		const pending = at(failureBlock);
		assert.equal(pending?.draftedCurators[0]?.curator, curator);
		assert.equal(pending?.preRevealLeakReports[0]?.confiscatedTokens, penalty);
		assert.deepEqual(pending?.settlements, []);
		const settled = at(settlementBlock)?.settlements;
		assert.equal(settled?.length, 1);
		assert.equal(settled[0]?.curator, curator);
		assert.equal(settled[0]?.leakConfiscatedTokens, penalty);
		assert.equal(settled[0]?.ethFeeWei, 0n);
	});

	it("replays protocol events deterministically regardless of input order or duplicate logs", async () => {
		const deployment = makeDeployment("dep-replay", 1);
		const poolId = 1n;
		const claimId = 1n;
		const roundId = 1n;
		const juryId = 1n;
		const chainId = 1n;
		const levelId = 1n;
		const t0 = 1_700_000_000n;
		const targetId =
			"0x1111111111111111111111111111111111111111111111111111111111111111" as Hex;
		const feeWei = 2n * DEVELOPMENT_NEWS_POOL_DEFAULTS.ethFeePerSeatWei;

		const events: DecodedLogEvent[] = [
			decodeOrThrow(
				deployment,
				"poolRegistry",
				"PoolCreated",
				{
					poolId,
					createdBy: ADDRESSES.author,
					createdAt: t0,
					config: makePoolConfig(deployment.addresses.arbitrator),
				},
				11n,
				t0,
				0,
			),
			decodeOrThrow(
				deployment,
				"poolBudgetLedger",
				"BudgetCredited",
				{
					poolId,
					inflow: inflowCode.TopUp,
					from: ADDRESSES.author,
					amount: 5n * WAD,
					unencumberedAfter: 5n * WAD,
				},
				11n,
				t0,
				1,
			),
			decodeOrThrow(
				deployment,
				"stakeLedger",
				"StakeDeposited",
				{
					poolId,
					curator: ADDRESSES.curator1,
					stakeId: 1n,
					amount: 10n * WAD,
					depositedAfter: 10n * WAD,
				},
				12n,
				t0 + 10n,
				0,
			),
			decodeOrThrow(
				deployment,
				"stakeLedger",
				"TicketsChanged",
				{
					poolId,
					curator: ADDRESSES.curator1,
					tickets: 10n,
					poolTickets: 10n,
				},
				12n,
				t0 + 10n,
				1,
			),
			decodeOrThrow(
				deployment,
				"claimRegistry",
				"RevisionPublished",
				{
					claimId,
					revisionNumber: 1,
					data: {
						content: {
							articleBodyCid: "bafkreibody1",
							claimManifestCid: "bafkreimanifest1",
							initialEvidenceCids: ["bafkreiev1"],
							revisionHistoryCid: "bafkreihist1",
							claimTemplateVersion: 1,
							evidencePolicyVersion: 1,
						},
						targetId,
						publishedAt: t0 + 20n,
						publishedAtBlock: 13n,
					},
				},
				13n,
				t0 + 20n,
				0,
			),
			decodeOrThrow(
				deployment,
				"claimRegistry",
				"ClaimUpdated",
				{
					claimId,
					poolId,
					author: ADDRESSES.author,
					data: {
						poolId,
						author: ADDRESSES.author,
						currentRevision: 1,
						authorBondWei: WAD,
						pendingBondAdjustmentWei: 0n,
						bondAdjustmentEffectiveAt: 0n,
						withdrawalAvailableAt: 0n,
						operationalState: operationalStateCode.Live,
						preChallengeOperationalState: operationalStateCode.Draft,
						adjudicationOutcome: adjudicationOutcomeCode.Unchallenged,
						adjudicationSource: adjudicationSourceCode.None,
						lastResolvedAdjudicationOutcome:
							adjudicationOutcomeCode.Unchallenged,
						lastResolvedChallengeId: 0n,
						lastResolvedRevision: 0,
						confidenceIntegral: 0n,
						lastConfidenceAccrualBlock: 13n,
						createdAtBlock: 13n,
						updatedAtBlock: 13n,
					},
				},
				13n,
				t0 + 20n,
				1,
			),
			decodeOrThrow(
				deployment,
				"ordinaryRoundScheduler",
				"ItemQueued",
				{ poolId, itemId: claimId, nextRelevanceRoundAt: t0 + 500n },
				13n,
				t0 + 20n,
				2,
			),
			decodeOrThrow(
				deployment,
				"ordinaryRoundScheduler",
				"ItemStateChanged",
				{ poolId, itemId: claimId, state: scheduleStateCode.Queued },
				13n,
				t0 + 20n,
				3,
			),
			decodeOrThrow(
				deployment,
				"relevanceEngine",
				"JuryOpened",
				{
					juryId,
					poolId,
					itemId: claimId,
					kind: roundKindCode.Ordinary,
					levelId: 0n,
					plannedSeats: 2n,
					poolReservedWei: feeWei,
				},
				14n,
				t0 + 30n,
				0,
			),
			decodeOrThrow(
				deployment,
				"poolBudgetLedger",
				"FeeReserved",
				{
					poolId,
					juryId,
					amount: feeWei,
					unencumberedAfter: 5n * WAD - feeWei,
				},
				14n,
				t0 + 30n,
				1,
			),
			decodeOrThrow(
				deployment,
				"relevanceEngine",
				"RoundOpened",
				{
					roundId,
					juryId,
					poolId,
					itemId: claimId,
					target: { revision: 1, targetId },
					snapshotBlock: 13n,
					randomnessDeadline: t0 + 90n,
				},
				14n,
				t0 + 30n,
				2,
			),
			decodeOrThrow(
				deployment,
				"stakeLedger",
				"SeatLocked",
				{
					poolId,
					roundId,
					curator: ADDRESSES.curator1,
					amount: 2n * WAD,
				},
				15n,
				t0 + 40n,
				0,
			),
			decodeOrThrow(
				deployment,
				"relevanceEngine",
				"SeatsDrawn",
				{
					roundId,
					curator: ADDRESSES.curator1,
					seats: 2n,
					lockedWeight: 2n * WAD,
				},
				15n,
				t0 + 40n,
				1,
			),
			decodeOrThrow(
				deployment,
				"relevanceEngine",
				"RoundDrafted",
				{
					roundId,
					seed: zeroHash,
					drawnSeats: 2n,
					ticketsVisited: 2n,
					commitDeadline: t0 + 100n,
					revealDeadline: t0 + 200n,
					proofCutoff: t0 + 260n,
				},
				15n,
				t0 + 40n,
				2,
			),
			decodeOrThrow(
				deployment,
				"relevanceEngine",
				"Committed",
				{
					roundId,
					curator: ADDRESSES.curator1,
					commitment: targetId,
				},
				16n,
				t0 + 50n,
				0,
			),
			decodeOrThrow(
				deployment,
				"relevanceEngine",
				"Revealed",
				{
					roundId,
					curator: ADDRESSES.curator1,
					reportThousandths: 750,
					seats: 2n,
				},
				17n,
				t0 + 120n,
				0,
			),
			decodeOrThrow(
				deployment,
				"poolBudgetLedger",
				"ReservationEarned",
				{ poolId, juryId, roundId, amount: feeWei },
				18n,
				t0 + 270n,
				0,
			),
			decodeOrThrow(
				deployment,
				"poolBudgetLedger",
				"ReservationReleased",
				{
					poolId,
					juryId,
					amount: 0n,
					unencumberedAfter: 5n * WAD - feeWei,
				},
				18n,
				t0 + 270n,
				1,
			),
			decodeOrThrow(
				deployment,
				"relevanceEngine",
				"RulingIssued",
				{
					roundId,
					juryId,
					validSeats: 2n,
					drawnSeats: 2n,
					weightedReportSum: 1500n,
					weightedSquareSum: 2n * 750n * 750n,
					feeWei,
					poolFeeWei: feeWei,
					contestFeeWei: 0n,
				},
				18n,
				t0 + 270n,
				2,
			),
			decodeOrThrow(
				deployment,
				"appealChains",
				"ChainOpened",
				{
					chainId,
					poolId,
					itemId: claimId,
					revision: 1,
					targetId,
					originRoundId: roundId,
				},
				18n,
				t0 + 270n,
				3,
			),
			decodeOrThrow(
				deployment,
				"appealChains",
				"LevelOpened",
				{
					levelId,
					chainId,
					depth: 0,
					referencedRoundId: roundId,
					scoreNumerator: 1500n,
					scoreDenominator: 2000n,
					issuedAt: t0 + 270n,
					admissionClosesAt: t0 + 370n,
					fundingClosesAt: t0 + 470n,
					plannedSeats: 4n,
					feeCeilingWei: 2n * feeWei,
					positionTargetWei: 2n * feeWei,
				},
				18n,
				t0 + 270n,
				4,
			),
			decodeOrThrow(
				deployment,
				"poolBudgetLedger",
				"FeeAssigned",
				{
					roundId,
					recipient: ADDRESSES.curator1,
					seatHolder: ADDRESSES.curator1,
					amount: feeWei,
				},
				19n,
				t0 + 280n,
				0,
			),
			decodeOrThrow(
				deployment,
				"relevanceEngine",
				"SeatSettled",
				{
					roundId,
					curator: ADDRESSES.curator1,
					outcome: seatOutcomeCode.AwaitingChainFinality,
					leakConfiscated: 0n,
					feeRecipient: ADDRESSES.curator1,
					feeWei,
				},
				19n,
				t0 + 280n,
				1,
			),
		];

		const ordered = projectDeploymentEvents(deployment, events, {
			asOfBlock: 25n,
			asOfTimestamp: t0 + 400n,
		});
		const shuffledAndDuplicated = projectDeploymentEvents(
			deployment,
			[...events].reverse().concat(events.slice(0, 6)),
			{
				asOfBlock: 25n,
				asOfTimestamp: t0 + 400n,
			},
		);

		assert.deepEqual(shuffledAndDuplicated, ordered);
		assert.equal(ordered.claims.length, 1);
		const claim = ordered.claims[0];
		assert.ok(claim !== undefined);
		assert.deepEqual(claim.relevanceScore, {
			numerator: 1500n,
			denominator: 2000n,
		});
		assert.equal(claim.confidenceIntegral, 12n * WAD);
		assert.equal(claim.lastConfidenceAccrualBlock, 25n);
		const orderedPool = ordered.pools[0];
		assert.ok(orderedPool !== undefined);
		assert.equal(
			claim.nextRelevanceRoundAt,
			t0 + 370n + orderedPool.relevanceParams.cadenceSeconds,
		);
		assert.equal(claim.revisions[0]?.adoptedRoundId, roundId);
		assert.equal(claim.revisions[0]?.adoptedScoreOrigin, "Jury");
		assert.equal(claim.revisions[0]?.finalizedRoundCount, 1);
		assert.equal(ordered.appealChains[0]?.status, "Finalized");
		assert.equal(
			ordered.entitlements.find(
				(e) =>
					e.entitlementId ===
					`eth-jury-fee:${ADDRESSES.curator1.toLowerCase()}`,
			)?.amount,
			feeWei,
		);
	});

	it("isolates deployments with colliding ids and ignores logs from unrelated contracts", async () => {
		const depA = makeDeployment("dep-a", 1);
		const depB = makeDeployment("dep-b", 2);
		const t0 = 1_700_000_000n;

		const foreignLog = makeRawLog(
			depB,
			"poolRegistry",
			"PoolCreated",
			{
				poolId: 1n,
				createdBy: ADDRESSES.author,
				createdAt: t0,
				config: makePoolConfig(depB.addresses.arbitrator),
			},
			11n,
			0,
		);
		assert.equal(decodeRawContractLog(depA, foreignLog, t0), null);

		const store = createProjectionStore({
			indexerId: "multi-dep",
			deployments: [depA, depB],
		});
		store.recordLogs(
			depA.deploymentId,
			[
				decodeOrThrow(
					depA,
					"poolRegistry",
					"PoolCreated",
					{
						poolId: 1n,
						createdBy: ADDRESSES.author,
						createdAt: t0,
						config: {
							...makePoolConfig(depA.addresses.arbitrator),
							slug: "alpha-pool",
						},
					},
					11n,
					t0,
					0,
				),
			],
			15n,
			t0 + 10n,
			15n,
		);
		store.recordLogs(
			depB.deploymentId,
			[
				decodeOrThrow(
					depB,
					"poolRegistry",
					"PoolCreated",
					{
						poolId: 1n,
						createdBy: ADDRESSES.challenger,
						createdAt: t0,
						config: {
							...makePoolConfig(depB.addresses.arbitrator),
							slug: "beta-pool",
						},
					},
					12n,
					t0 + 5n,
					0,
				),
			],
			20n,
			t0 + 20n,
			20n,
		);

		assert.equal(
			(await store.getPool(1n, depA.deploymentId))?.pool.slug,
			"alpha-pool",
		);
		assert.equal(
			(await store.getPool(1n, depB.deploymentId))?.pool.slug,
			"beta-pool",
		);
		assert.equal(await store.getPool(1n, "missing-deployment"), null);
		assert.equal((await store.listDeployments()).length, 2);

		const malformedPoolLog: Log = {
			address: depA.addresses.poolRegistry,
			blockHash: zeroHash,
			blockNumber: 21n,
			data: "0xdeadbeef",
			logIndex: 0,
			removed: false,
			topics: [
				"0x1111111111111111111111111111111111111111111111111111111111111111",
			],
			transactionHash: zeroHash,
			transactionIndex: 0,
		};
		assert.equal(decodeRawContractLog(depA, malformedPoolLog, t0), null);
		assert.throws(() => bigintSqrtFloor(-1n), RangeError);
	});

	it("clears scores on amendment, routes challenged/debunked claims, and serves historical snapshots via HTTP", async () => {
		const deployment = makeDeployment("dep-lifecycle", 3);
		const poolId = 1n;
		const claimId = 1n;
		const initialRevision = 1;
		const roundId = 1n;
		const juryId = 1n;
		const t0 = 1_700_000_000n;
		const scoredBlock = 12n;
		const scoredAt = t0 + 10n;
		const target1 =
			"0x2222222222222222222222222222222222222222222222222222222222222222" as Hex;
		const target2 =
			"0x3333333333333333333333333333333333333333333333333333333333333333" as Hex;

		const store = createProjectionStore({
			indexerId: "lifecycle-indexer",
			deployments: [deployment],
		});

		const baseClaimData = {
			poolId,
			author: ADDRESSES.author,
			currentRevision: initialRevision,
			authorBondWei: WAD,
			pendingBondAdjustmentWei: 0n,
			bondAdjustmentEffectiveAt: 0n,
			withdrawalAvailableAt: 0n,
			operationalState: operationalStateCode.Live,
			preChallengeOperationalState: operationalStateCode.Draft,
			adjudicationOutcome: adjudicationOutcomeCode.Unchallenged,
			adjudicationSource: adjudicationSourceCode.None,
			lastResolvedAdjudicationOutcome: adjudicationOutcomeCode.Unchallenged,
			lastResolvedChallengeId: 0n,
			lastResolvedRevision: 0,
			confidenceIntegral: 0n,
			lastConfidenceAccrualBlock: 12n,
			createdAtBlock: 12n,
			updatedAtBlock: 12n,
		};

		store.recordLogs(
			deployment.deploymentId,
			[
				decodeOrThrow(
					deployment,
					"poolRegistry",
					"PoolCreated",
					{
						poolId,
						createdBy: ADDRESSES.author,
						createdAt: t0,
						config: makePoolConfig(deployment.addresses.arbitrator),
					},
					11n,
					t0,
					0,
				),
				decodeOrThrow(
					deployment,
					"claimRegistry",
					"RevisionPublished",
					{
						claimId,
						revisionNumber: initialRevision,
						data: {
							content: {
								articleBodyCid: "bafkreibody1",
								claimManifestCid: "bafkreimanifest1",
								initialEvidenceCids: [],
								revisionHistoryCid: "bafkreihist1",
								claimTemplateVersion: 1,
								evidencePolicyVersion: 1,
							},
							targetId: target1,
							publishedAt: scoredAt,
							publishedAtBlock: scoredBlock,
						},
					},
					scoredBlock,
					scoredAt,
					0,
				),
				decodeOrThrow(
					deployment,
					"claimRegistry",
					"ClaimUpdated",
					{
						claimId,
						poolId,
						author: ADDRESSES.author,
						data: baseClaimData,
					},
					scoredBlock,
					scoredAt,
					1,
				),
				decodeOrThrow(
					deployment,
					"ordinaryRoundScheduler",
					"ItemQueued",
					{ poolId, itemId: claimId, nextRelevanceRoundAt: t0 + 999n },
					scoredBlock,
					scoredAt,
					2,
				),
				decodeOrThrow(
					deployment,
					"ordinaryRoundScheduler",
					"ItemStateChanged",
					{ poolId, itemId: claimId, state: scheduleStateCode.Queued },
					scoredBlock,
					scoredAt,
					3,
				),
				decodeOrThrow(
					deployment,
					"appealChains",
					"ChainOpened",
					{
						chainId: 1n,
						poolId,
						itemId: claimId,
						revision: initialRevision,
						targetId: target1,
						originRoundId: roundId,
					},
					scoredBlock,
					scoredAt,
					4,
				),
				decodeOrThrow(
					deployment,
					"appealChains",
					"LevelOpened",
					{
						levelId: 1n,
						chainId: 1n,
						depth: 0,
						referencedRoundId: roundId,
						scoreNumerator: 800n,
						scoreDenominator: 1000n,
						issuedAt: scoredAt,
						admissionClosesAt: t0 + 200n,
						fundingClosesAt: t0 + 400n,
						plannedSeats: 4n,
						feeCeilingWei: WAD,
						positionTargetWei: WAD,
					},
					scoredBlock,
					scoredAt,
					5,
				),
			],
			scoredBlock,
			scoredAt,
			scoredBlock,
		);

		const claimWithoutRound = await store.getClaim(poolId, claimId);
		assert.equal(
			claimWithoutRound?.claim.hasFinalizedRoundForCurrentRevision,
			false,
		);
		const mainWithoutRound = await store.getFeed(poolId, "main");
		assert.equal(mainWithoutRound.items.length, 0);

		store.recordLogs(
			deployment.deploymentId,
			[
				decodeOrThrow(
					deployment,
					"relevanceEngine",
					"RoundOpened",
					{
						roundId,
						juryId,
						poolId,
						itemId: claimId,
						target: { revision: initialRevision, targetId: target1 },
						snapshotBlock: 11n,
						randomnessDeadline: t0 + 90n,
					},
					scoredBlock,
					scoredAt,
					6,
				),
				decodeOrThrow(
					deployment,
					"relevanceEngine",
					"RulingIssued",
					{
						roundId,
						juryId,
						validSeats: 1n,
						drawnSeats: 1n,
						weightedReportSum: 800n,
						weightedSquareSum: 640_000n,
						feeWei: 0n,
						poolFeeWei: 0n,
						contestFeeWei: 0n,
					},
					scoredBlock,
					scoredAt,
					7,
				),
			],
			scoredBlock,
			scoredAt,
			scoredBlock,
		);

		const mainAt12 = await store.getFeed(poolId, "main");
		assert.equal(mainAt12.items.length, 1);

		store.recordLogs(
			deployment.deploymentId,
			[
				decodeOrThrow(
					deployment,
					"claimRegistry",
					"RevisionPublished",
					{
						claimId,
						revisionNumber: 2,
						data: {
							content: {
								articleBodyCid: "bafkreibody2",
								claimManifestCid: "bafkreimanifest2",
								initialEvidenceCids: [],
								revisionHistoryCid: "bafkreihist2",
								claimTemplateVersion: 1,
								evidencePolicyVersion: 1,
							},
							targetId: target2,
							publishedAt: t0 + 30n,
							publishedAtBlock: 15n,
						},
					},
					15n,
					t0 + 30n,
					0,
				),
				decodeOrThrow(
					deployment,
					"claimRegistry",
					"ClaimUpdated",
					{
						claimId,
						poolId,
						author: ADDRESSES.author,
						data: {
							...baseClaimData,
							currentRevision: 2,
							operationalState: operationalStateCode.PendingEdit,
							updatedAtBlock: 15n,
						},
					},
					15n,
					t0 + 30n,
					1,
				),
				decodeOrThrow(
					deployment,
					"ordinaryRoundScheduler",
					"ItemStateChanged",
					{ poolId, itemId: claimId, state: scheduleStateCode.Dormant },
					15n,
					t0 + 30n,
					2,
				),
			],
			15n,
			t0 + 30n,
			15n,
		);

		const detailAt15 = await store.getClaim(poolId, claimId);
		assert.equal(detailAt15?.claim.relevanceScore, null);
		assert.equal(detailAt15?.claim.nextRelevanceRoundAt, null);
		assert.equal((await store.getFeed(poolId, "main")).items.length, 0);

		const challengeBase = {
			claimId,
			poolId,
			challenger: ADDRESSES.challenger,
			reasonType: reasonTypeCode.ScopeViolation,
			challengedProposition: "P1",
			challengedRevision: 2,
			challengedManifestCid: "bafkreimanifest2",
			quote: {
				bondAtChallengeOpenWei: WAD,
				counterStakeWei: WAD / 4n,
				challengeTaxWei: WAD / 100n,
				arbitrationFeeWei: WAD / 10n,
			},
			counterEvidenceId: 0n,
			queuePosition: 0n,
			status: challengeStatusCode.Active,
			queuedAt: t0 + 40n,
			activatedAt: t0 + 40n,
			cancellationWindowEndsAt: 0n,
			linkedDisputeId: 1n,
			outcome: adjudicationOutcomeCode.Unchallenged,
			source: adjudicationSourceCode.None,
		};

		store.recordLogs(
			deployment.deploymentId,
			[
				decodeOrThrow(
					deployment,
					"challengeManager",
					"ChallengeUpdated",
					{ challengeId: 1n, claimId, data: challengeBase },
					18n,
					t0 + 40n,
					0,
				),
				decodeOrThrow(
					deployment,
					"challengeManager",
					"DisputeUpdated",
					{
						disputeId: 1n,
						challengeId: 1n,
						data: {
							claimId,
							challengeId: 1n,
							ddrProviderId: zeroHash,
							arbitrator: deployment.addresses.arbitrator,
							externalDisputeId: 9n,
							metaEvidenceId: 1n,
							phase: disputePhaseCode.Evidence,
							currentRound: 1n,
							appealDeadline: 0n,
							finalRuling: adjudicationOutcomeCode.Unchallenged,
							finalizedAt: 0n,
						},
					},
					18n,
					t0 + 40n,
					1,
				),
				decodeOrThrow(
					deployment,
					"claimRegistry",
					"ClaimUpdated",
					{
						claimId,
						poolId,
						author: ADDRESSES.author,
						data: {
							...baseClaimData,
							currentRevision: 2,
							operationalState: operationalStateCode.Challenged,
							preChallengeOperationalState: operationalStateCode.Live,
							updatedAtBlock: 18n,
						},
					},
					18n,
					t0 + 40n,
					2,
				),
			],
			18n,
			t0 + 40n,
			18n,
		);

		const detailAt18 = await store.getClaim(poolId, claimId);
		assert.equal(detailAt18?.claim.preChallengeOperationalState, "Live");
		assert.equal((await store.getFeed(poolId, "dispute")).items.length, 1);

		store.recordLogs(
			deployment.deploymentId,
			[
				decodeOrThrow(
					deployment,
					"challengeManager",
					"ChallengeUpdated",
					{
						challengeId: 1n,
						claimId,
						data: {
							...challengeBase,
							status: challengeStatusCode.Finalized,
							outcome: adjudicationOutcomeCode.Debunked,
							source: adjudicationSourceCode.DDR,
						},
					},
					22n,
					t0 + 80n,
					0,
				),
				decodeOrThrow(
					deployment,
					"claimRegistry",
					"ClaimUpdated",
					{
						claimId,
						poolId,
						author: ADDRESSES.author,
						data: {
							...baseClaimData,
							currentRevision: 2,
							operationalState: operationalStateCode.Closed,
							preChallengeOperationalState: operationalStateCode.Live,
							adjudicationOutcome: adjudicationOutcomeCode.Debunked,
							adjudicationSource: adjudicationSourceCode.DDR,
							lastResolvedAdjudicationOutcome: adjudicationOutcomeCode.Debunked,
							lastResolvedChallengeId: 1n,
							lastResolvedRevision: 2,
							updatedAtBlock: 22n,
						},
					},
					22n,
					t0 + 80n,
					1,
				),
			],
			22n,
			t0 + 80n,
			22n,
		);

		const detailAt22 = await store.getClaim(poolId, claimId);
		assert.equal(detailAt22?.claim.preChallengeOperationalState, null);
		assert.equal(detailAt22?.claim.winningChallengeReason, "ScopeViolation");
		assert.equal((await store.getFeed(poolId, "main")).items.length, 0);
		assert.equal((await store.getFeed(poolId, "archive")).items.length, 1);

		assert.equal(await store.getSnapshotAt(5n), null);
		assert.equal(await store.getSnapshotAt(13n), null);

		const server = await createIndexerServer({
			readModel: store,
			port: 0,
			enableFaultSwitches: true,
		});
		try {
			const client = createIndexerClient({ baseUrl: server.baseUrl });
			assert.equal((await client.getFeed(poolId, "main")).items.length, 0);
			await server.setFaults({ serveStaleBlocks: 10 });
			const staleHealth = await client.getHealth();
			assert.equal(staleHealth.headBlock, 12n);
			assert.equal(staleHealth.lagBlocks, 10n);
			const staleMain = await client.getFeed(poolId, "main");
			assert.equal(staleMain.items.length, 1);
			assert.equal(staleMain.items[0]?.claim.currentRevision, 1);
		} finally {
			await server.close();
		}
	});

	it("projects forfeiture, contested inverse-distance payouts, refunds, and canonical entitlements", async () => {
		const deployment = makeDeployment("dep-appeals", 4);
		const poolId = 1n;
		const claimId = 1n;
		const t0 = 1_700_000_000n;
		const targetId =
			"0x4444444444444444444444444444444444444444444444444444444444444444" as Hex;
		const targetWei = WAD;

		const baseEvents: DecodedLogEvent[] = [
			decodeOrThrow(
				deployment,
				"poolRegistry",
				"PoolCreated",
				{
					poolId,
					createdBy: ADDRESSES.author,
					createdAt: t0,
					config: makePoolConfig(deployment.addresses.arbitrator),
				},
				11n,
				t0,
				0,
			),
			decodeOrThrow(
				deployment,
				"claimRegistry",
				"RevisionPublished",
				{
					claimId,
					revisionNumber: 1,
					data: {
						content: {
							articleBodyCid: "bafkreibody",
							claimManifestCid: "bafkreimanifest",
							initialEvidenceCids: [],
							revisionHistoryCid: "bafkreihist",
							claimTemplateVersion: 1,
							evidencePolicyVersion: 1,
						},
						targetId,
						publishedAt: t0,
						publishedAtBlock: 11n,
					},
				},
				11n,
				t0,
				1,
			),
			decodeOrThrow(
				deployment,
				"claimRegistry",
				"ClaimUpdated",
				{
					claimId,
					poolId,
					author: ADDRESSES.author,
					data: {
						poolId,
						author: ADDRESSES.author,
						currentRevision: 1,
						authorBondWei: WAD,
						pendingBondAdjustmentWei: 0n,
						bondAdjustmentEffectiveAt: 0n,
						withdrawalAvailableAt: 0n,
						operationalState: operationalStateCode.Live,
						preChallengeOperationalState: operationalStateCode.Draft,
						adjudicationOutcome: adjudicationOutcomeCode.Unchallenged,
						adjudicationSource: adjudicationSourceCode.None,
						lastResolvedAdjudicationOutcome:
							adjudicationOutcomeCode.Unchallenged,
						lastResolvedChallengeId: 0n,
						lastResolvedRevision: 0,
						confidenceIntegral: 0n,
						lastConfidenceAccrualBlock: 11n,
						createdAtBlock: 11n,
						updatedAtBlock: 11n,
					},
				},
				11n,
				t0,
				2,
			),
			decodeOrThrow(
				deployment,
				"appealChains",
				"ChainOpened",
				{
					chainId: 1n,
					poolId,
					itemId: claimId,
					revision: 1,
					targetId,
					originRoundId: 1n,
				},
				12n,
				t0 + 10n,
				0,
			),
			decodeOrThrow(
				deployment,
				"appealChains",
				"LevelOpened",
				{
					levelId: 1n,
					chainId: 1n,
					depth: 0,
					referencedRoundId: 1n,
					scoreNumerator: 500n,
					scoreDenominator: 1000n,
					issuedAt: t0 + 10n,
					admissionClosesAt: t0 + 110n,
					fundingClosesAt: t0 + 210n,
					plannedSeats: 4n,
					feeCeilingWei: targetWei,
					positionTargetWei: targetWei,
				},
				12n,
				t0 + 10n,
				1,
			),
			decodeOrThrow(
				deployment,
				"appealChains",
				"PositionAdmitted",
				{
					positionId: 1n,
					levelId: 1n,
					proposalHundredths: 75,
					admittedAt: t0 + 20n,
				},
				13n,
				t0 + 20n,
				0,
			),
			decodeOrThrow(
				deployment,
				"appealChains",
				"ContributionAccepted",
				{
					contributionId: 1n,
					positionId: 1n,
					backer: ADDRESSES.backer1,
					acceptedWei: targetWei,
					intervalStart: 0n,
					intervalEnd: targetWei,
					returnedExcessWei: 0n,
				},
				13n,
				t0 + 20n,
				1,
			),
			decodeOrThrow(
				deployment,
				"appealChains",
				"PositionFullyFunded",
				{
					positionId: 1n,
					levelId: 1n,
					fundedAt: t0 + 20n,
				},
				13n,
				t0 + 20n,
				2,
			),
			decodeOrThrow(
				deployment,
				"stakeLedger",
				"CoherenceRewardAssigned",
				{
					poolId,
					roundId: 1n,
					curator: ADDRESSES.curator1,
					amount: 3n * WAD,
				},
				14n,
				t0 + 30n,
				0,
			),
			decodeOrThrow(
				deployment,
				"challengeManager",
				"AccuracyCredit",
				{ recipient: ADDRESSES.challenger, amountWei: WAD / 2n },
				14n,
				t0 + 30n,
				1,
			),
			decodeOrThrow(
				deployment,
				"appealChains",
				"ReceivingAddressSet",
				{ recipient: ADDRESSES.backer1, receiver: ADDRESSES.receiver1 },
				14n,
				t0 + 30n,
				2,
			),
		];

		const admitting = projectDeploymentEvents(deployment, baseEvents, {
			asOfBlock: 14n,
			asOfTimestamp: t0 + 50n,
		});
		assert.equal(
			admitting.appealChains[0]?.levels[0]?.levelStatus,
			"Admitting",
		);
		assert.equal(
			admitting.entitlements.some(
				(e) => e.entitlementId === "appeal-contribution:1",
			),
			false,
		);

		const forfeited = projectDeploymentEvents(deployment, baseEvents, {
			asOfBlock: 20n,
			asOfTimestamp: t0 + 120n,
		});
		const forfeitedClaim = forfeited.claims[0];
		assert.deepEqual(forfeitedClaim?.relevanceScore, {
			numerator: 75n,
			denominator: 100n,
		});
		assert.equal(
			forfeitedClaim?.revisions[0]?.adoptedScoreOrigin,
			"Forfeiture",
		);
		assert.equal(forfeitedClaim?.revisions[0]?.adoptedRoundId, null);
		const refund = forfeited.entitlements.find(
			(e) => e.entitlementId === "appeal-contribution:1",
		);
		assert.equal(refund?.kind, "EthAppealRefund");
		assert.equal(refund?.amount, targetWei);
		assert.equal(refund?.sourceId, "contribution:1");
		assert.equal(refund?.currentReceiver, ADDRESSES.receiver1);
		assert.equal(
			forfeited.entitlements.find(
				(e) =>
					e.entitlementId ===
					`utility-token-reward:1:${ADDRESSES.curator1.toLowerCase()}`,
			)?.amount,
			3n * WAD,
		);
		assert.equal(
			forfeited.entitlements.find(
				(e) =>
					e.entitlementId ===
					`accuracy-credit:${ADDRESSES.challenger.toLowerCase()}`,
			)?.amount,
			WAD / 2n,
		);

		const contestedEvents: DecodedLogEvent[] = [
			...baseEvents.slice(0, 3),
			decodeOrThrow(
				deployment,
				"appealChains",
				"ChainOpened",
				{
					chainId: 2n,
					poolId,
					itemId: claimId,
					revision: 1,
					targetId,
					originRoundId: 10n,
				},
				12n,
				t0 + 10n,
				0,
			),
			decodeOrThrow(
				deployment,
				"appealChains",
				"LevelOpened",
				{
					levelId: 2n,
					chainId: 2n,
					depth: 0,
					referencedRoundId: 10n,
					scoreNumerator: 500n,
					scoreDenominator: 1000n,
					issuedAt: t0 + 10n,
					admissionClosesAt: t0 + 110n,
					fundingClosesAt: t0 + 210n,
					plannedSeats: 4n,
					feeCeilingWei: targetWei,
					positionTargetWei: targetWei,
				},
				12n,
				t0 + 10n,
				1,
			),
			decodeOrThrow(
				deployment,
				"appealChains",
				"PositionAdmitted",
				{
					positionId: 10n,
					levelId: 2n,
					proposalHundredths: 60,
					admittedAt: t0 + 20n,
				},
				13n,
				t0 + 20n,
				0,
			),
			decodeOrThrow(
				deployment,
				"appealChains",
				"ContributionAccepted",
				{
					contributionId: 10n,
					positionId: 10n,
					backer: ADDRESSES.backer1,
					acceptedWei: targetWei,
					intervalStart: 0n,
					intervalEnd: targetWei,
					returnedExcessWei: 0n,
				},
				13n,
				t0 + 20n,
				1,
			),
			decodeOrThrow(
				deployment,
				"appealChains",
				"PositionFullyFunded",
				{ positionId: 10n, levelId: 2n, fundedAt: t0 + 20n },
				13n,
				t0 + 20n,
				2,
			),
			decodeOrThrow(
				deployment,
				"appealChains",
				"PositionAdmitted",
				{
					positionId: 11n,
					levelId: 2n,
					proposalHundredths: 90,
					admittedAt: t0 + 25n,
				},
				13n,
				t0 + 25n,
				3,
			),
			decodeOrThrow(
				deployment,
				"appealChains",
				"ContributionAccepted",
				{
					contributionId: 11n,
					positionId: 11n,
					backer: ADDRESSES.backer2,
					acceptedWei: targetWei,
					intervalStart: 0n,
					intervalEnd: targetWei,
					returnedExcessWei: 0n,
				},
				13n,
				t0 + 25n,
				4,
			),
			decodeOrThrow(
				deployment,
				"appealChains",
				"PositionFullyFunded",
				{ positionId: 11n, levelId: 2n, fundedAt: t0 + 25n },
				13n,
				t0 + 25n,
				5,
			),
			decodeOrThrow(
				deployment,
				"appealChains",
				"AppealJuryCommitted",
				{
					levelId: 2n,
					juryId: 2n,
					includedPositions: 2n,
					grossPotWei: 2n * targetWei,
					poolReservedWei: targetWei / 2n,
					potReservedWei: targetWei / 2n,
				},
				14n,
				t0 + 120n,
				0,
			),
			decodeOrThrow(
				deployment,
				"appealChains",
				"LevelOpened",
				{
					levelId: 3n,
					chainId: 2n,
					depth: 1,
					referencedRoundId: 11n,
					scoreNumerator: 700n,
					scoreDenominator: 1000n,
					issuedAt: t0 + 150n,
					admissionClosesAt: t0 + 250n,
					fundingClosesAt: t0 + 350n,
					plannedSeats: 8n,
					feeCeilingWei: 2n * targetWei,
					positionTargetWei: 2n * targetWei,
				},
				15n,
				t0 + 150n,
				0,
			),
			decodeOrThrow(
				deployment,
				"appealChains",
				"AppealRulingRecorded",
				{
					levelId: 2n,
					nextLevelId: 3n,
					roundId: 11n,
					contestFeeShareWei: WAD / 2n,
				},
				15n,
				t0 + 150n,
				1,
			),
			decodeOrThrow(
				deployment,
				"ordinaryRoundScheduler",
				"ItemQueued",
				{
					poolId: 1n,
					itemId: 1n,
					nextRelevanceRoundAt: t0 + 160n,
				},
				15n,
				t0 + 150n,
				2,
			),
			decodeOrThrow(
				deployment,
				"ordinaryRoundScheduler",
				"ItemStateChanged",
				{
					poolId: 1n,
					itemId: 1n,
					state: scheduleStateCode.AwaitingHold,
				},
				15n,
				t0 + 150n,
				3,
			),
		];

		const held = projectDeploymentEvents(deployment, contestedEvents, {
			asOfBlock: 16n,
			asOfTimestamp: t0 + 200n,
		});
		assert.equal(held.claims[0]?.nextRelevanceRoundAt, null);

		const settled = projectDeploymentEvents(deployment, contestedEvents, {
			asOfBlock: 25n,
			asOfTimestamp: t0 + 300n,
		});
		assert.equal(settled.appealChains[0]?.status, "Finalized");
		const settledPool = settled.pools[0];
		assert.ok(settledPool !== undefined);
		assert.equal(
			settled.claims[0]?.nextRelevanceRoundAt,
			t0 + 250n + settledPool.relevanceParams.cadenceSeconds,
		);
		const payout10 = settled.entitlements.find(
			(e) => e.entitlementId === "appeal-contribution:10",
		);
		const payout11 = settled.entitlements.find(
			(e) => e.entitlementId === "appeal-contribution:11",
		);
		assert.equal(payout10?.kind, "EthAppealPayout");
		assert.equal(payout10?.amount, WAD);
		assert.equal(payout11?.kind, "EthAppealPayout");
		assert.equal(payout11?.amount, WAD / 2n);
	});

	it("validates store config, tracks sync errors and pause callbacks, and resets deployment state", async () => {
		assert.throws(
			() => createProjectionStore({ deployments: [] }),
			/at least one deployment/,
		);
		const deployment = makeDeployment("dep-store", 6, 10);
		assert.throws(
			() => createProjectionStore({ deployments: [deployment, deployment] }),
			/Duplicate deploymentId/,
		);

		const pausedTransitions: boolean[] = [];
		const store = createProjectionStore({
			indexerId: "store-lifecycle",
			deployments: [deployment],
			onFollowPausedChanged(paused) {
				pausedTransitions.push(paused);
			},
			async resolveBlockTimestamp(_deploymentId, blockNumber) {
				return 1_700_000_000n + blockNumber;
			},
		});

		assert.throws(
			() => store.recordLogs("missing-dep", [], 11n, 100n),
			/Unknown deploymentId/,
		);
		assert.equal(await store.getSnapshotAt(9n), null);
		assert.notEqual(await store.getSnapshotAt(10n), null);
		assert.equal(await store.getSnapshotAt(11n), null);

		const poolEvent = decodeOrThrow(
			deployment,
			"poolRegistry",
			"PoolCreated",
			{
				poolId: 1n,
				createdBy: ADDRESSES.author,
				createdAt: 1_700_000_012n,
				config: makePoolConfig(deployment.addresses.arbitrator),
			},
			12n,
			1_700_000_012n,
			0,
		);
		store.recordLogs(
			deployment.deploymentId,
			[poolEvent],
			12n,
			1_700_000_012n,
			15n,
		);
		store.recordSyncError("rpc timeout");
		const degraded = await store.getHealth();
		assert.equal(degraded.healthy, false);
		assert.equal(degraded.lastError, "rpc timeout");
		assert.equal(degraded.lagBlocks, 3n);

		store.clearSyncError();
		await store.setFollowPaused(true);
		await store.setFollowPaused(false);
		assert.deepEqual(pausedTransitions, [true, false]);
		assert.equal((await store.getHealth()).healthy, true);

		assert.equal((await store.getPools(deployment.deploymentId)).length, 1);
		store.resetDeployment(deployment.deploymentId);
		assert.equal((await store.getPools(deployment.deploymentId)).length, 0);
		assert.equal(store.getDeploymentHeadBlock(deployment.deploymentId), 10n);
		assert.equal((await store.getHealth()).lagBlocks, 0n);
	});

	it("recomputes queued challenge positions after cancellation and activation", async () => {
		const deployment = makeDeployment("dep-queue", 0, 10);
		const poolId = 1n;
		const claimId = 1n;
		const t0 = 1_700_000_000n;
		const makeChallengeData = (
			status: number,
			queuePosition: bigint,
			outcome = adjudicationOutcomeCode.Unchallenged,
			source = adjudicationSourceCode.None,
		) => ({
			claimId,
			poolId,
			challenger: ADDRESSES.challenger,
			reasonType: reasonTypeCode.ScopeViolation,
			challengedProposition: "P1",
			challengedRevision: 1,
			challengedManifestCid: "bafkreimanifest1",
			quote: {
				bondAtChallengeOpenWei: WAD,
				counterStakeWei: WAD / 4n,
				challengeTaxWei: WAD / 100n,
				arbitrationFeeWei: WAD / 10n,
			},
			counterEvidenceId: 0n,
			queuePosition,
			status,
			queuedAt: t0 + 10n,
			activatedAt: status === challengeStatusCode.Active ? t0 + 10n : 0n,
			cancellationWindowEndsAt: 0n,
			linkedDisputeId: status === challengeStatusCode.Active ? 1n : 0n,
			outcome,
			source,
		});

		const store = createProjectionStore({
			indexerId: "queue-positions",
			deployments: [deployment],
		});

		store.recordLogs(
			deployment.deploymentId,
			[
				decodeOrThrow(
					deployment,
					"poolRegistry",
					"PoolCreated",
					{
						poolId,
						createdBy: ADDRESSES.author,
						createdAt: t0,
						config: makePoolConfig(deployment.addresses.arbitrator),
					},
					10n,
					t0,
					0,
				),
				decodeOrThrow(
					deployment,
					"claimRegistry",
					"ClaimUpdated",
					{
						claimId,
						poolId,
						author: ADDRESSES.author,
						data: {
							poolId,
							author: ADDRESSES.author,
							currentRevision: 1,
							authorBondWei: WAD,
							pendingBondAdjustmentWei: 0n,
							bondAdjustmentEffectiveAt: 0n,
							withdrawalAvailableAt: 0n,
							operationalState: operationalStateCode.Live,
							preChallengeOperationalState: operationalStateCode.Draft,
							adjudicationOutcome: adjudicationOutcomeCode.Unchallenged,
							adjudicationSource: adjudicationSourceCode.None,
							lastResolvedAdjudicationOutcome:
								adjudicationOutcomeCode.Unchallenged,
							lastResolvedChallengeId: 0n,
							lastResolvedRevision: 0,
							confidenceIntegral: 0n,
							lastConfidenceAccrualBlock: 11n,
							createdAtBlock: 11n,
							updatedAtBlock: 11n,
						},
					},
					11n,
					t0 + 10n,
					0,
				),
				decodeOrThrow(
					deployment,
					"challengeManager",
					"ChallengeUpdated",
					{
						challengeId: 1n,
						claimId,
						data: makeChallengeData(challengeStatusCode.Active, 0n),
					},
					12n,
					t0 + 20n,
					0,
				),
				decodeOrThrow(
					deployment,
					"challengeManager",
					"ChallengeUpdated",
					{
						challengeId: 2n,
						claimId,
						data: makeChallengeData(challengeStatusCode.Queued, 1n),
					},
					12n,
					t0 + 20n,
					1,
				),
				decodeOrThrow(
					deployment,
					"challengeManager",
					"ChallengeUpdated",
					{
						challengeId: 3n,
						claimId,
						data: makeChallengeData(challengeStatusCode.Queued, 2n),
					},
					12n,
					t0 + 20n,
					2,
				),
				decodeOrThrow(
					deployment,
					"challengeManager",
					"ChallengeUpdated",
					{
						challengeId: 4n,
						claimId,
						data: makeChallengeData(challengeStatusCode.Queued, 3n),
					},
					12n,
					t0 + 20n,
					3,
				),
			],
			12n,
			t0 + 20n,
			12n,
		);

		const beforeCancel = await store.getClaim(poolId, claimId);
		assert.deepEqual(
			beforeCancel?.challenges
				.slice()
				.sort((a, b) => Number(a.challengeId - b.challengeId))
				.map((c) => c.queuePosition),
			[0, 1, 2, 3],
		);

		store.recordLogs(
			deployment.deploymentId,
			[
				decodeOrThrow(
					deployment,
					"challengeManager",
					"ChallengeUpdated",
					{
						challengeId: 1n,
						claimId,
						data: makeChallengeData(
							challengeStatusCode.Finalized,
							0n,
							adjudicationOutcomeCode.ChallengeFailed,
							adjudicationSourceCode.DDR,
						),
					},
					13n,
					t0 + 30n,
					0,
				),
				decodeOrThrow(
					deployment,
					"challengeManager",
					"ChallengeUpdated",
					{
						challengeId: 2n,
						claimId,
						data: makeChallengeData(challengeStatusCode.Cancelled, 0n),
					},
					14n,
					t0 + 40n,
					0,
				),
				decodeOrThrow(
					deployment,
					"challengeManager",
					"ChallengeUpdated",
					{
						challengeId: 3n,
						claimId,
						data: makeChallengeData(challengeStatusCode.Queued, 1n),
					},
					14n,
					t0 + 40n,
					1,
				),
			],
			14n,
			t0 + 40n,
			14n,
		);

		const afterCancel = await store.getClaim(poolId, claimId);
		assert.deepEqual(
			afterCancel?.challenges
				.slice()
				.sort((a, b) => Number(a.challengeId - b.challengeId))
				.map((c) => c.queuePosition),
			[0, 0, 1, 2],
		);

		store.recordLogs(
			deployment.deploymentId,
			[
				decodeOrThrow(
					deployment,
					"challengeManager",
					"ChallengeUpdated",
					{
						challengeId: 3n,
						claimId,
						data: makeChallengeData(challengeStatusCode.Active, 0n),
					},
					15n,
					t0 + 50n,
					0,
				),
			],
			15n,
			t0 + 50n,
			15n,
		);

		const afterActivate = await store.getClaim(poolId, claimId);
		assert.deepEqual(
			afterActivate?.challenges
				.slice()
				.sort((a, b) => Number(a.challengeId - b.challengeId))
				.map((c) => c.queuePosition),
			[0, 0, 0, 1],
		);
	});

	it("isolates mixed-head deployments, propagates real timestamps and pool lag, and skips undeployed snapshots", async () => {
		const depA = makeDeployment("dep-mixed-a", 0, 10);
		const depB = makeDeployment("dep-mixed-b", 1, 500);
		const poolId = 1n;
		const claimId = 1n;
		const tA = 1_700_000_322n;
		const tB = 1_700_001_322n;

		const store = createProjectionStore({
			indexerId: "mixed-heads",
			deployments: [depA, depB],
			async resolveBlockTimestamp(_deploymentId, blockNumber) {
				return 1_700_000_000n + blockNumber;
			},
		});

		store.recordLogs(
			depA.deploymentId,
			[
				decodeOrThrow(
					depA,
					"poolRegistry",
					"PoolCreated",
					{
						poolId,
						createdBy: ADDRESSES.author,
						createdAt: tA,
						config: makePoolConfig(depA.addresses.arbitrator),
					},
					10n,
					1_700_000_010n,
					0,
				),
				decodeOrThrow(
					depA,
					"claimRegistry",
					"ClaimUpdated",
					{
						claimId,
						poolId,
						author: ADDRESSES.author,
						data: {
							poolId,
							author: ADDRESSES.author,
							currentRevision: 1,
							authorBondWei: WAD,
							pendingBondAdjustmentWei: 0n,
							bondAdjustmentEffectiveAt: 0n,
							withdrawalAvailableAt: 0n,
							operationalState: operationalStateCode.Live,
							preChallengeOperationalState: operationalStateCode.Draft,
							adjudicationOutcome: adjudicationOutcomeCode.Unchallenged,
							adjudicationSource: adjudicationSourceCode.None,
							lastResolvedAdjudicationOutcome:
								adjudicationOutcomeCode.Unchallenged,
							lastResolvedChallengeId: 0n,
							lastResolvedRevision: 0,
							confidenceIntegral: 0n,
							lastConfidenceAccrualBlock: 300n,
							createdAtBlock: 300n,
							updatedAtBlock: 300n,
						},
					},
					300n,
					1_700_000_300n,
					0,
				),
			],
			322n,
			tA,
			325n,
		);
		store.recordLogs(depB.deploymentId, [], 1_322n, tB, 1_322n);

		const claimA = await store.getClaim(poolId, claimId, depA.deploymentId);
		assert.equal(claimA?.currentBlock, 322n);
		assert.equal(claimA?.confidence.lastAccrualBlock, 322n);
		assert.equal(claimA?.confidence.confidenceIntegral, 22n * WAD);

		const feedA = await store.getFeed(
			poolId,
			"main",
			undefined,
			depA.deploymentId,
		);
		assert.equal(feedA.asOfBlock, 322n);
		assert.equal(feedA.generatedAt, unixSecondsToIso(tA));

		const poolA = await store.getPool(poolId, depA.deploymentId);
		const poolHealthA = await store.getPoolHealth(poolId, depA.deploymentId);
		assert.equal(poolHealthA?.indexerHeadBlock, 322n);
		assert.equal(poolHealthA?.chainHeadBlock, 325n);
		assert.equal(poolHealthA?.lagBlocks, 3n);
		assert.deepEqual(poolA?.health, poolHealthA);

		const overallHealth = await store.getHealth();
		assert.equal(overallHealth.lagBlocks, 3n);

		const snapshotAt310 = await store.getSnapshotAt(310n);
		assert.ok(snapshotAt310 !== null);
		const snapshotDeps = await snapshotAt310.listDeployments();
		assert.deepEqual(
			snapshotDeps.map((d) => d.deploymentId),
			[depA.deploymentId],
		);
		const snapshotClaimA = await snapshotAt310.getClaim(
			poolId,
			claimId,
			depA.deploymentId,
		);
		assert.equal(snapshotClaimA?.currentBlock, 310n);
		assert.equal(snapshotClaimA?.confidence.confidenceIntegral, 10n * WAD);
		const snapshotPoolHealthA = await snapshotAt310.getPoolHealth(
			poolId,
			depA.deploymentId,
		);
		assert.equal(snapshotPoolHealthA?.indexerHeadBlock, 310n);
		assert.equal(snapshotPoolHealthA?.chainHeadBlock, 325n);
		assert.equal(snapshotPoolHealthA?.lagBlocks, 15n);
		const snapshotPoolA = await snapshotAt310.getPool(
			poolId,
			depA.deploymentId,
		);
		assert.deepEqual(snapshotPoolA?.health, snapshotPoolHealthA);
	});
});
