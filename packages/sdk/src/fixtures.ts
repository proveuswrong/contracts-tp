import { type Address, type Hex, parseEther } from "viem";
import {
	PROPOSAL_GRID,
	REFERENCE_NEWS_POOL_DEFAULTS,
	REPORT_GRID,
	SECONDS_PER_DAY,
	SECONDS_PER_HOUR,
	WAD,
} from "./constants.ts";
import { deriveDeploymentId } from "./deployment.ts";
import {
	deriveRoundRewardFloorWei,
	fraction,
	quoteChallengePricing,
} from "./math.ts";
import {
	createInMemoryReadSource,
	type InMemoryDataset,
	type ReadSource,
} from "./read-source.ts";
import type {
	AppealChain,
	AuthorReputation,
	Challenge,
	ChallengeReasonType,
	Claim,
	ClaimRevision,
	CuratorStake,
	Dispute,
	Entitlement,
	EvidenceItem,
	ExactFraction,
	Pool,
	PoolBudget,
	RelevanceRound,
} from "./types.ts";

const FIXTURE_CHAIN_ID = 31337;
const FIXTURE_POOL_ID = 1n;
const FIXTURE_CURRENT_BLOCK = 500n;
const FIXTURE_TIMESTAMP = 1_750_000_000n;
const POOL_REGISTRY = "0x5FbDB2315678afecb367f032d93F642f64180aa3" as Address;
const ARBITRATOR = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512" as Address;
const AUTHOR_A = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as Address;
const AUTHOR_B = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as Address;
const CHALLENGER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as Address;
const CURATOR_1 = "0x90F79bf6EB2c4f870365E785982E1f101E93b906" as Address;
const CURATOR_2 = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65" as Address;
const BACKER_1 = "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc" as Address;
const BACKER_2 = "0x976EA74026E726554dB657fA54763abd0C3a0aa9" as Address;

const FIXTURE_DEPLOYMENT_ID = deriveDeploymentId(
	FIXTURE_CHAIN_ID,
	POOL_REGISTRY,
);
const REPORT_DENOMINATOR = BigInt(REPORT_GRID);
const PROPOSAL_DENOMINATOR = BigInt(PROPOSAL_GRID);
const BYTES32_BYTE_LENGTH = 32;
const BYTES32_HEX_DIGITS = BYTES32_BYTE_LENGTH * 2;
const ZERO_HASH = `0x${"00".repeat(BYTES32_BYTE_LENGTH)}` as Hex;
const SAMPLE_HASH = `0x${"12".repeat(BYTES32_BYTE_LENGTH)}` as Hex;
const DDR_PROVIDER_ID =
	`0x${"4d4f434b5f444452".padEnd(BYTES32_HEX_DIGITS, "0")}` as Hex;
const ONE_ETH = parseEther("1");
const HALF_ETH = ONE_ETH / 2n;
const TENTH_ETH = ONE_ETH / 10n;

function makeFixturePool(): Pool {
	const d = REFERENCE_NEWS_POOL_DEFAULTS;
	return {
		deploymentId: FIXTURE_DEPLOYMENT_ID,
		poolId: FIXTURE_POOL_ID,
		slug: "general-news",
		name: "General News",
		status: "Active",
		topicDescription:
			"Reference news pool covering falsifiable public-interest reporting.",
		packageHash: SAMPLE_HASH,
		claimTemplate: {
			version: 1,
			contentHash: SAMPLE_HASH,
			cid: "bafyfixturetemplatev1",
		},
		evidencePolicy: {
			version: 1,
			contentHash: SAMPLE_HASH,
			cid: "bafyfixtureevidencev1",
		},
		relevancePolicy: {
			version: 1,
			contentHash: SAMPLE_HASH,
			cid: "bafyfixturerelevancev1",
		},
		withdrawalCooldownSeconds: d.withdrawalCooldownSeconds,
		protocolGracePeriodSeconds: d.protocolGracePeriodSeconds,
		challengeParams: {
			minChallengeStakeWei: d.minChallengeStakeWei,
			challengeTaxBps: d.challengeTaxBps,
			counterStakeAuthorSplitBps: d.counterStakeAuthorSplitBps,
			ddrTimeoutSeconds: d.ddrTimeoutSeconds,
			arbitrator: ARBITRATOR,
			arbitratorExtraData: "0x" as Hex,
			ddrProviderId: DDR_PROVIDER_ID,
		},
		relevanceParams: {
			seatSize: d.seatSize,
			roundTargetSize: d.roundTargetSize,
			cadenceSeconds: d.cadenceSeconds,
			commitWindowSeconds: d.commitWindowSeconds,
			revealWindowSeconds: d.revealWindowSeconds,
			proofWindowSeconds: d.proofWindowSeconds,
			randomnessDeadlineSeconds: d.randomnessDeadlineSeconds,
			coherenceKWad: d.coherenceKWad,
			epsilonSigmaWad: d.epsilonSigmaWad,
			leakSlashMultiplier: d.leakSlashMultiplier,
			ethFeePerSeatWei: d.ethFeePerSeatWei,
			appealAdmissionSeconds: d.appealAdmissionSeconds,
			appealFundingSeconds: d.appealFundingSeconds,
			appealContributionMultiplierWad: d.appealContributionMultiplierWad,
		},
		reputationParams: {
			authorReputationDecayBpsPerEpoch: d.authorReputationDecayBpsPerEpoch,
			authorReputationDecayEpochSeconds: d.authorReputationDecayEpochSeconds,
			authorBustSlashBps: d.authorBustSlashBps,
			authorChallengeFailedRepReward: d.authorChallengeFailedRepReward,
		},
		roundRewardFloorWei: deriveRoundRewardFloorWei(
			d.roundTargetSize,
			d.ethFeePerSeatWei,
		),
		successorPoolId: null,
		createdBy: AUTHOR_A,
		createdAt: FIXTURE_TIMESTAMP - 1_000_000n,
	};
}

const CLAIM_PUBLISHED_AT = FIXTURE_TIMESTAMP - 500_000n;
const CLAIM_CREATED_BLOCK = 100n;
const ROUND_SNAPSHOT_BLOCK_OFFSET = 10n;
const DEFAULT_ACCRUAL_BLOCK = 300n;
const DEBUNKED_UPDATE_BLOCK_OFFSET = 420n;
const AMENDMENT_PUBLISHED_BLOCK = 450n;
const DEBUNKED_OUTCOME = "Debunked" as const;
const INITIAL_REVISION = 1;
const PRIMARY_ROUND_CLAIM_ID = 1n;
const CHALLENGE_FAILED_CLAIM_ID = 2n;
const AMENDED_CLAIM_ID = 5n;
const ACTIVE_CHALLENGE_CLAIM_ID = 6n;
const FIXTURE_ARBITRATION_FEE_WEI = 10_000_000_000_000_000n;
const FINALIZED_CHALLENGE_ID = 1n;
const ACTIVE_CHALLENGE_ID = 2n;
const QUEUED_CHALLENGE_ID = 3n;
const FINALIZED_DISPUTE_ID = 1n;
const ACTIVE_DISPUTE_ID = 2n;
const FINALIZED_EVIDENCE_ID = 1n;
const ACTIVE_EVIDENCE_ID = 2n;
const QUEUED_EVIDENCE_ID = 3n;
const PRIMARY_ROUND_ID = 1n;
const PRIMARY_APPEAL_CHAIN_ID = 1n;
const SYNTHETIC_ROUND_ID_OFFSET = 100n;
const MS_PER_SECOND = 1_000;
const FINALIZED_CHALLENGE_RESULT = {
	outcome: "ChallengeFailed",
	source: "DDR",
} as const;

function unixSecondsToIso(seconds: bigint): string {
	return new Date(Number(seconds) * MS_PER_SECOND).toISOString();
}

function seatWeight(pool: Pool, seats: number): bigint {
	return BigInt(seats) * pool.relevanceParams.seatSize;
}

function seatFeeWei(pool: Pool, seats: number): bigint {
	return BigInt(seats) * pool.relevanceParams.ethFeePerSeatWei;
}

function integerSqrt(value: bigint): bigint {
	if (value <= 1n) {
		return value;
	}
	let estimate = value;
	for (;;) {
		const next = (estimate + value / estimate) / 2n;
		if (next >= estimate) {
			return estimate;
		}
		estimate = next;
	}
}

function makeEvidenceItem(spec: {
	itemId: bigint;
	claimId: bigint;
	challengeId: bigint;
	submittedBy: Address;
	submittedAt: bigint;
	label: string;
	sourceClass: string;
	uriOrCid: string;
}): EvidenceItem {
	return {
		deploymentId: FIXTURE_DEPLOYMENT_ID,
		itemId: spec.itemId,
		claimId: spec.claimId,
		challengeId: spec.challengeId,
		submittedBy: spec.submittedBy,
		submittedAt: spec.submittedAt,
		label: spec.label,
		sourceClass: spec.sourceClass,
		uriOrCid: spec.uriOrCid,
		contentHash: SAMPLE_HASH,
		publishedAt: unixSecondsToIso(spec.submittedAt - SECONDS_PER_DAY),
		retrievedAt: unixSecondsToIso(spec.submittedAt - SECONDS_PER_HOUR),
		authorStatement: null,
	};
}

function makeRoundSchedule(revealClosesAt: bigint, pool: Pool) {
	const proofClosesAt =
		revealClosesAt + pool.relevanceParams.proofWindowSeconds;
	return {
		commitClosesAt: revealClosesAt - pool.relevanceParams.revealWindowSeconds,
		revealClosesAt,
		proofClosesAt,
		finalizedAt: proofClosesAt + SECONDS_PER_HOUR,
	};
}

function makeRewardSummary(pool: Pool, totalEthServiceFeesWei: bigint) {
	return {
		totalTokenRewardsDistributed: 0n,
		tokenRemainderToPool: 0n,
		totalEthServiceFeesWei,
		unusedEthReserveReturnedWei:
			pool.roundRewardFloorWei - totalEthServiceFeesWei,
	};
}

function makeCuratorStake(
	pool: Pool,
	spec: {
		curator: Address;
		depositedTokens: bigint;
		lockedTokens: bigint;
		joinedAt: bigint;
		lastSlashedAt: bigint | null;
		missedRoundsIn30Days: number;
	},
): CuratorStake {
	return {
		deploymentId: FIXTURE_DEPLOYMENT_ID,
		poolId: FIXTURE_POOL_ID,
		curator: spec.curator,
		depositedTokens: spec.depositedTokens,
		lockedTokens: spec.lockedTokens,
		availableTokens: spec.depositedTokens - spec.lockedTokens,
		seatCount: spec.depositedTokens / pool.relevanceParams.seatSize,
		status: "Active",
		joinedAt: spec.joinedAt,
		lastSlashedAt: spec.lastSlashedAt,
		missedRoundsIn30Days: spec.missedRoundsIn30Days,
	};
}

function fixtureAdoptedRoundId(claimId: bigint): bigint {
	return claimId === PRIMARY_ROUND_CLAIM_ID
		? PRIMARY_ROUND_ID
		: SYNTHETIC_ROUND_ID_OFFSET + claimId;
}

function makeBaseClaim(
	pool: Pool,
	claimId: bigint,
	author: Address,
	bondWei: bigint,
	scoreInput: ExactFraction | bigint | null,
	overrides: Partial<Claim> = {},
): Claim {
	const score =
		scoreInput === null
			? null
			: typeof scoreInput === "bigint"
				? fraction(scoreInput, REPORT_DENOMINATOR)
				: scoreInput;
	const finalized = score !== null;
	const idStr = claimId.toString();
	const defaultRevision: ClaimRevision = {
		revision: INITIAL_REVISION,
		targetId: SAMPLE_HASH,
		articleBodyCid: `bafybody${idStr}`,
		claimManifestCid: `bafymanifest${idStr}`,
		initialEvidenceCids: [`bafyev${idStr}`],
		revisionHistoryCid: `bafyhist${idStr}`,
		claimTemplateVersion: pool.claimTemplate.version,
		evidencePolicyVersion: pool.evidencePolicy.version,
		publishedAt: CLAIM_PUBLISHED_AT,
		publishedAtBlock: CLAIM_CREATED_BLOCK,
		adoptedScore: score,
		adoptedScoreOrigin: finalized ? "Jury" : null,
		adoptedRoundId: finalized ? fixtureAdoptedRoundId(claimId) : null,
		finalizedRoundCount: finalized ? 1 : 0,
	};
	const revisions = overrides.revisions ?? [defaultRevision];
	const activeRevision = revisions[revisions.length - 1] ?? defaultRevision;
	const defaultUpdatedBlock =
		activeRevision.publishedAtBlock > DEFAULT_ACCRUAL_BLOCK
			? activeRevision.publishedAtBlock
			: DEFAULT_ACCRUAL_BLOCK;
	return {
		deploymentId: FIXTURE_DEPLOYMENT_ID,
		poolId: FIXTURE_POOL_ID,
		claimId,
		author,
		claimTemplateVersion: activeRevision.claimTemplateVersion,
		evidencePolicyVersion: activeRevision.evidencePolicyVersion,
		articleBodyCid: activeRevision.articleBodyCid,
		claimManifestCid: activeRevision.claimManifestCid,
		initialEvidenceCids: activeRevision.initialEvidenceCids,
		revisionHistoryCid: activeRevision.revisionHistoryCid,
		currentRevision: activeRevision.revision,
		revisions,
		authorBondWei: bondWei,
		pendingBondAdjustmentWei: null,
		bondAdjustmentEffectiveAt: null,
		withdrawalAvailableAt: null,
		operationalState: "Live",
		preChallengeOperationalState: null,
		adjudicationOutcome: "Unchallenged",
		adjudicationSource: "None",
		lastResolvedAdjudicationOutcome: null,
		lastResolvedChallengeId: null,
		lastResolvedRevision: null,
		winningChallengeReason: null,
		confidenceIntegral: bondWei * (DEFAULT_ACCRUAL_BLOCK - CLAIM_CREATED_BLOCK),
		lastConfidenceAccrualBlock: DEFAULT_ACCRUAL_BLOCK,
		confidenceAccrualState: "Accruing",
		activeChallengeId: null,
		queuedChallengeCount: 0,
		relevanceScore: activeRevision.adoptedScore,
		hasFinalizedRoundForCurrentRevision: activeRevision.finalizedRoundCount > 0,
		nextRelevanceRoundAt:
			FIXTURE_TIMESTAMP + pool.relevanceParams.cadenceSeconds,
		createdAtBlock: CLAIM_CREATED_BLOCK,
		updatedAtBlock: defaultUpdatedBlock,
		...overrides,
	};
}

function makeDebunkedClaim(
	pool: Pool,
	claimId: bigint,
	challengeId: bigint,
	reason: ChallengeReasonType,
	source: "DDR" | "Timeout",
): Claim {
	return makeBaseClaim(pool, claimId, AUTHOR_B, TENTH_ETH, 400n, {
		operationalState: "Closed",
		adjudicationOutcome: DEBUNKED_OUTCOME,
		adjudicationSource: source,
		lastResolvedAdjudicationOutcome: DEBUNKED_OUTCOME,
		lastResolvedChallengeId: challengeId,
		lastResolvedRevision: INITIAL_REVISION,
		winningChallengeReason: reason,
		confidenceAccrualState: "Terminated",
		updatedAtBlock: DEBUNKED_UPDATE_BLOCK_OFFSET + claimId,
	});
}

export function createFixtureDataset(): InMemoryDataset {
	const pool = makeFixturePool();
	const budgetBalanceWei = 2n * ONE_ETH;
	const budgetReservedWei = pool.roundRewardFloorWei;
	const budget: PoolBudget = {
		deploymentId: FIXTURE_DEPLOYMENT_ID,
		poolId: FIXTURE_POOL_ID,
		balanceWei: budgetBalanceWei,
		reservedWei: budgetReservedWei,
		unencumberedWei: budgetBalanceWei - budgetReservedWei,
		utilityTokenBalance: 5n * WAD,
		lastCreditedAt: FIXTURE_TIMESTAMP - SECONDS_PER_HOUR,
		lastDebitedAt: FIXTURE_TIMESTAMP - SECONDS_PER_HOUR / 2n,
		pausedForInsufficientFunds: false,
	};

	const round1DraftSpec = [
		{ curator: CURATOR_1, seats: 6, reportThousandths: 800 },
		{ curator: CURATOR_2, seats: 4, reportThousandths: 850 },
	] as const;
	const round1DraftEntries = round1DraftSpec.map((entry) => ({
		...entry,
		weight: seatWeight(pool, entry.seats),
		ethFeeWei: seatFeeWei(pool, entry.seats),
	}));
	const round1ActualDraftSize = round1DraftEntries.reduce(
		(total, entry) => total + entry.seats,
		0,
	);
	const round1MeanThousandths =
		round1DraftEntries.reduce(
			(total, entry) =>
				total + BigInt(entry.seats) * BigInt(entry.reportThousandths),
			0n,
		) / BigInt(round1ActualDraftSize);
	const round1Score = fraction(round1MeanThousandths, REPORT_DENOMINATOR);
	const round1VarianceWadSquared =
		round1DraftEntries.reduce((total, entry) => {
			const diffWad =
				((BigInt(entry.reportThousandths) - round1MeanThousandths) * WAD) /
				REPORT_DENOMINATOR;
			return total + BigInt(entry.seats) * diffWad * diffWad;
		}, 0n) / BigInt(round1ActualDraftSize);
	const round1StdDevWad = integerSqrt(round1VarianceWadSquared);
	const round1TotalEthFeesWei = round1DraftEntries.reduce(
		(total, entry) => total + entry.ethFeeWei,
		0n,
	);

	const claimUnchallenged = makeBaseClaim(
		pool,
		PRIMARY_ROUND_CLAIM_ID,
		AUTHOR_A,
		ONE_ETH,
		round1Score,
	);
	const claimChallengeFailed = makeBaseClaim(
		pool,
		CHALLENGE_FAILED_CLAIM_ID,
		AUTHOR_A,
		HALF_ETH,
		760n,
		{
			adjudicationOutcome: FINALIZED_CHALLENGE_RESULT.outcome,
			adjudicationSource: FINALIZED_CHALLENGE_RESULT.source,
			lastResolvedAdjudicationOutcome: FINALIZED_CHALLENGE_RESULT.outcome,
			lastResolvedChallengeId: FINALIZED_CHALLENGE_ID,
			lastResolvedRevision: INITIAL_REVISION,
			pendingBondAdjustmentWei: ONE_ETH,
			bondAdjustmentEffectiveAt:
				FIXTURE_TIMESTAMP + pool.withdrawalCooldownSeconds,
		},
	);
	const claimZeroScore = makeBaseClaim(pool, 3n, AUTHOR_B, TENTH_ETH, 0n);
	const claimAwaitingScore = makeBaseClaim(pool, 4n, AUTHOR_A, HALF_ETH, null);
	const claimAmendedNoScore = makeBaseClaim(
		pool,
		AMENDED_CLAIM_ID,
		AUTHOR_A,
		HALF_ETH,
		null,
		{
			confidenceIntegral: 0n,
			lastConfidenceAccrualBlock: AMENDMENT_PUBLISHED_BLOCK,
			revisions: [
				{
					revision: INITIAL_REVISION,
					targetId: SAMPLE_HASH,
					articleBodyCid: "bafybody5rev1",
					claimManifestCid: "bafymanifest5rev1",
					initialEvidenceCids: ["bafyev5r1"],
					revisionHistoryCid: "bafyhist5r1",
					claimTemplateVersion: pool.claimTemplate.version,
					evidencePolicyVersion: pool.evidencePolicy.version,
					publishedAt: CLAIM_PUBLISHED_AT,
					publishedAtBlock: 120n,
					adoptedScore: fraction(880n, REPORT_DENOMINATOR),
					adoptedScoreOrigin: "Jury",
					adoptedRoundId: fixtureAdoptedRoundId(AMENDED_CLAIM_ID),
					finalizedRoundCount: 1,
				},
				{
					revision: 2,
					targetId: ZERO_HASH,
					articleBodyCid: "bafybody5rev2",
					claimManifestCid: "bafymanifest5rev2",
					initialEvidenceCids: ["bafyev5r2"],
					revisionHistoryCid: "bafyhist5r2",
					claimTemplateVersion: pool.claimTemplate.version,
					evidencePolicyVersion: pool.evidencePolicy.version,
					publishedAt: FIXTURE_TIMESTAMP - 1_000n,
					publishedAtBlock: AMENDMENT_PUBLISHED_BLOCK,
					adoptedScore: null,
					adoptedScoreOrigin: null,
					adoptedRoundId: null,
					finalizedRoundCount: 0,
				},
			],
		},
	);
	const halfEthChallengeQuote = quoteChallengePricing(
		HALF_ETH,
		pool.challengeParams,
		FIXTURE_ARBITRATION_FEE_WEI,
	);
	const queuedChallengesForActiveClaim = [
		{
			challengeId: QUEUED_CHALLENGE_ID,
			challenger: BACKER_2,
			challengedProposition:
				"Primary source citation lacks retrieval timestamp.",
			reasonType: "TemplateViolation" as const,
			counterEvidenceId: QUEUED_EVIDENCE_ID,
			queuePosition: 1,
			queuedAt: FIXTURE_TIMESTAMP - 4_000n,
		},
	] as const;

	const claimChallenged = makeBaseClaim(
		pool,
		ACTIVE_CHALLENGE_CLAIM_ID,
		AUTHOR_B,
		HALF_ETH,
		640n,
		{
			operationalState: "Challenged",
			preChallengeOperationalState: "Live",
			confidenceAccrualState: "Paused",
			activeChallengeId: ACTIVE_CHALLENGE_ID,
			queuedChallengeCount: queuedChallengesForActiveClaim.length,
			updatedAtBlock: 460n,
		},
	);
	const claimPendingEdit = makeBaseClaim(pool, 7n, AUTHOR_A, TENTH_ETH, 550n, {
		operationalState: "PendingEdit",
		confidenceAccrualState: "Paused",
		updatedAtBlock: 470n,
	});
	const claimWithdrawPending = makeBaseClaim(
		pool,
		8n,
		AUTHOR_A,
		TENTH_ETH,
		500n,
		{
			operationalState: "WithdrawPending",
			withdrawalAvailableAt: FIXTURE_TIMESTAMP + pool.withdrawalCooldownSeconds,
			confidenceAccrualState: "Paused",
			updatedAtBlock: 475n,
		},
	);
	const claimWithdrawn = makeBaseClaim(pool, 9n, AUTHOR_B, 0n, 610n, {
		operationalState: "Withdrawn",
		confidenceIntegral: 45n * ONE_ETH,
		confidenceAccrualState: "Terminated",
		updatedAtBlock: 440n,
	});
	const claimDebunkedFacts = makeDebunkedClaim(
		pool,
		10n,
		4n,
		"Debunking",
		"DDR",
	);
	const claimDebunkedNonFalsifiable = makeDebunkedClaim(
		pool,
		11n,
		5n,
		"NonFalsifiable",
		"DDR",
	);
	const claimDebunkedScope = makeDebunkedClaim(
		pool,
		12n,
		6n,
		"ScopeViolation",
		"DDR",
	);
	const claimDebunkedTemplate = makeDebunkedClaim(
		pool,
		13n,
		7n,
		"TemplateViolation",
		"DDR",
	);
	const claimDebunkedTimeout = makeDebunkedClaim(
		pool,
		14n,
		8n,
		"Debunking",
		"Timeout",
	);

	const debunkedClaims: readonly Claim[] = [
		claimDebunkedFacts,
		claimDebunkedNonFalsifiable,
		claimDebunkedScope,
		claimDebunkedTemplate,
		claimDebunkedTimeout,
	];

	const claims: readonly Claim[] = [
		claimUnchallenged,
		claimChallengeFailed,
		claimZeroScore,
		claimAwaitingScore,
		claimAmendedNoScore,
		claimChallenged,
		claimPendingEdit,
		claimWithdrawPending,
		claimWithdrawn,
		...debunkedClaims,
	];

	const claim2Revision = claimChallengeFailed.revisions[0];
	const claim6Revision = claimChallenged.revisions[0];
	if (claim2Revision === undefined || claim6Revision === undefined) {
		throw new Error("Fixture claims must include an initial revision");
	}
	const finalizedChallengeOpenedAt = FIXTURE_TIMESTAMP - 50_000n;
	const activeChallengeOpenedAt = FIXTURE_TIMESTAMP - 5_000n;

	const tenthEthChallengeQuote = quoteChallengePricing(
		TENTH_ETH,
		pool.challengeParams,
		FIXTURE_ARBITRATION_FEE_WEI,
	);
	const debunkedChallengeOpenedAt = FIXTURE_TIMESTAMP - 40_000n;
	const debunkedChallengeDisputeOffset = 100n;
	const debunkedChallengeEvidenceOffset = 200n;
	const debunkedChallenges: readonly Challenge[] = debunkedClaims.map(
		(debunkedClaim): Challenge => {
			const revision = debunkedClaim.revisions[0];
			const challengeId = debunkedClaim.lastResolvedChallengeId;
			const reasonType = debunkedClaim.winningChallengeReason;
			if (
				revision === undefined ||
				challengeId === null ||
				reasonType === null
			) {
				throw new Error("Debunked fixture claims require resolved challenge");
			}
			return {
				deploymentId: FIXTURE_DEPLOYMENT_ID,
				poolId: FIXTURE_POOL_ID,
				challengeId,
				claimId: debunkedClaim.claimId,
				challenger: CHALLENGER,
				challengedProposition: `Challenge ${challengeId.toString()} (${reasonType})`,
				challengedRevision: revision.revision,
				challengedManifestCid: revision.claimManifestCid,
				bondAtChallengeOpenWei: tenthEthChallengeQuote.bondAtChallengeOpenWei,
				reasonType,
				counterStakeWei: tenthEthChallengeQuote.counterStakeWei,
				challengeTaxWei: tenthEthChallengeQuote.challengeTaxWei,
				arbitrationFeeWei: tenthEthChallengeQuote.arbitrationFeeWei,
				counterEvidenceId: debunkedChallengeEvidenceOffset + challengeId,
				queuePosition: 0,
				status: "Finalized",
				queuedAt: debunkedChallengeOpenedAt,
				activatedAt: debunkedChallengeOpenedAt,
				cancellationWindowEndsAt: null,
				linkedDisputeId: debunkedChallengeDisputeOffset + challengeId,
				outcome: debunkedClaim.adjudicationOutcome,
				source: debunkedClaim.adjudicationSource,
			};
		},
	);

	const challenges: readonly Challenge[] = [
		{
			deploymentId: FIXTURE_DEPLOYMENT_ID,
			poolId: FIXTURE_POOL_ID,
			challengeId: FINALIZED_CHALLENGE_ID,
			claimId: claimChallengeFailed.claimId,
			challenger: CHALLENGER,
			challengedProposition: "Quarter-over-quarter inflation fell below 2.0%.",
			challengedRevision: claim2Revision.revision,
			challengedManifestCid: claim2Revision.claimManifestCid,
			bondAtChallengeOpenWei: halfEthChallengeQuote.bondAtChallengeOpenWei,
			reasonType: "Debunking",
			counterStakeWei: halfEthChallengeQuote.counterStakeWei,
			challengeTaxWei: halfEthChallengeQuote.challengeTaxWei,
			arbitrationFeeWei: halfEthChallengeQuote.arbitrationFeeWei,
			counterEvidenceId: FINALIZED_EVIDENCE_ID,
			queuePosition: 0,
			status: "Finalized",
			queuedAt: finalizedChallengeOpenedAt,
			activatedAt: finalizedChallengeOpenedAt,
			cancellationWindowEndsAt: null,
			linkedDisputeId: FINALIZED_DISPUTE_ID,
			outcome: FINALIZED_CHALLENGE_RESULT.outcome,
			source: FINALIZED_CHALLENGE_RESULT.source,
		},
		{
			deploymentId: FIXTURE_DEPLOYMENT_ID,
			poolId: FIXTURE_POOL_ID,
			challengeId: ACTIVE_CHALLENGE_ID,
			claimId: claimChallenged.claimId,
			challenger: CHALLENGER,
			challengedProposition:
				"Grid operator restored 100% capacity before midnight UTC.",
			challengedRevision: claim6Revision.revision,
			challengedManifestCid: claim6Revision.claimManifestCid,
			bondAtChallengeOpenWei: halfEthChallengeQuote.bondAtChallengeOpenWei,
			reasonType: "Debunking",
			counterStakeWei: halfEthChallengeQuote.counterStakeWei,
			challengeTaxWei: halfEthChallengeQuote.challengeTaxWei,
			arbitrationFeeWei: halfEthChallengeQuote.arbitrationFeeWei,
			counterEvidenceId: ACTIVE_EVIDENCE_ID,
			queuePosition: 0,
			status: "Active",
			queuedAt: activeChallengeOpenedAt,
			activatedAt: activeChallengeOpenedAt,
			cancellationWindowEndsAt: null,
			linkedDisputeId: ACTIVE_DISPUTE_ID,
			outcome: "Unchallenged",
			source: "None",
		},
		...queuedChallengesForActiveClaim.map(
			(queued): Challenge => ({
				deploymentId: FIXTURE_DEPLOYMENT_ID,
				poolId: FIXTURE_POOL_ID,
				challengeId: queued.challengeId,
				claimId: claimChallenged.claimId,
				challenger: queued.challenger,
				challengedProposition: queued.challengedProposition,
				challengedRevision: claim6Revision.revision,
				challengedManifestCid: claim6Revision.claimManifestCid,
				bondAtChallengeOpenWei: halfEthChallengeQuote.bondAtChallengeOpenWei,
				reasonType: queued.reasonType,
				counterStakeWei: halfEthChallengeQuote.counterStakeWei,
				challengeTaxWei: halfEthChallengeQuote.challengeTaxWei,
				arbitrationFeeWei: halfEthChallengeQuote.arbitrationFeeWei,
				counterEvidenceId: queued.counterEvidenceId,
				queuePosition: queued.queuePosition,
				status: "Queued",
				queuedAt: queued.queuedAt,
				activatedAt: null,
				cancellationWindowEndsAt: null,
				linkedDisputeId: null,
				outcome: "Unchallenged",
				source: "None",
			}),
		),
		...debunkedChallenges,
	];

	const disputes: readonly Dispute[] = [
		{
			deploymentId: FIXTURE_DEPLOYMENT_ID,
			disputeId: FINALIZED_DISPUTE_ID,
			claimId: claimChallengeFailed.claimId,
			challengeId: FINALIZED_CHALLENGE_ID,
			ddrProviderId: DDR_PROVIDER_ID,
			arbitrator: ARBITRATOR,
			externalDisputeId: 0n,
			metaEvidenceId: 1n,
			phase: "Finalized",
			currentRound: 1,
			appealDeadline: null,
			finalRuling: FINALIZED_CHALLENGE_RESULT.outcome,
			finalizedAt: FIXTURE_TIMESTAMP - 25_000n,
			adjudicationSource: FINALIZED_CHALLENGE_RESULT.source,
		},
		{
			deploymentId: FIXTURE_DEPLOYMENT_ID,
			disputeId: ACTIVE_DISPUTE_ID,
			claimId: claimChallenged.claimId,
			challengeId: ACTIVE_CHALLENGE_ID,
			ddrProviderId: DDR_PROVIDER_ID,
			arbitrator: ARBITRATOR,
			externalDisputeId: 1n,
			metaEvidenceId: 1n,
			phase: "Evidence",
			currentRound: 1,
			appealDeadline: FIXTURE_TIMESTAMP + SECONDS_PER_DAY,
			finalRuling: null,
			finalizedAt: null,
			adjudicationSource: "None",
		},
		...debunkedChallenges.map(
			(challenge): Dispute => ({
				deploymentId: FIXTURE_DEPLOYMENT_ID,
				disputeId: challenge.linkedDisputeId ?? debunkedChallengeDisputeOffset,
				claimId: challenge.claimId,
				challengeId: challenge.challengeId,
				ddrProviderId: DDR_PROVIDER_ID,
				arbitrator: ARBITRATOR,
				externalDisputeId: challenge.challengeId,
				metaEvidenceId: 1n,
				phase: "Finalized",
				currentRound: 1,
				appealDeadline: null,
				finalRuling: DEBUNKED_OUTCOME,
				finalizedAt: debunkedChallengeOpenedAt + SECONDS_PER_HOUR,
				adjudicationSource: challenge.source,
			}),
		),
	];

	const finalizedEvidenceSubmittedAt = FIXTURE_TIMESTAMP - 49_000n;
	const activeEvidenceSubmittedAt = FIXTURE_TIMESTAMP - 4_500n;
	const queuedEvidenceSubmittedAt = FIXTURE_TIMESTAMP - 3_500n;
	const evidence: readonly EvidenceItem[] = [
		makeEvidenceItem({
			itemId: FINALIZED_EVIDENCE_ID,
			claimId: claimChallengeFailed.claimId,
			challengeId: FINALIZED_CHALLENGE_ID,
			submittedBy: CHALLENGER,
			submittedAt: finalizedEvidenceSubmittedAt,
			label: "Statistical bulletin table 4",
			sourceClass: "official-record",
			uriOrCid: "bafycounterev1",
		}),
		makeEvidenceItem({
			itemId: ACTIVE_EVIDENCE_ID,
			claimId: claimChallenged.claimId,
			challengeId: ACTIVE_CHALLENGE_ID,
			submittedBy: CHALLENGER,
			submittedAt: activeEvidenceSubmittedAt,
			label: "Substation outage log",
			sourceClass: "primary-dataset",
			uriOrCid: "bafycounterev2",
		}),
		makeEvidenceItem({
			itemId: QUEUED_EVIDENCE_ID,
			claimId: claimChallenged.claimId,
			challengeId: QUEUED_CHALLENGE_ID,
			submittedBy: BACKER_2,
			submittedAt: queuedEvidenceSubmittedAt,
			label: "Template checklist comparison",
			sourceClass: "secondary-analysis",
			uriOrCid: "bafycounterev3",
		}),
		...debunkedChallenges.map((challenge): EvidenceItem => {
			if (challenge.counterEvidenceId === null) {
				throw new Error("Debunked fixture challenge missing counterEvidenceId");
			}
			return makeEvidenceItem({
				itemId: challenge.counterEvidenceId,
				claimId: challenge.claimId,
				challengeId: challenge.challengeId,
				submittedBy: challenge.challenger,
				submittedAt: debunkedChallengeOpenedAt,
				label: `Counter-evidence for challenge ${challenge.challengeId.toString()}`,
				sourceClass: "official-record",
				uriOrCid: `bafycounterev${challenge.challengeId.toString()}`,
			});
		}),
	];

	const round1Schedule = makeRoundSchedule(FIXTURE_TIMESTAMP - 220_000n, pool);

	const round2DraftEntries = [{ curator: CURATOR_2, seats: 5 }].map(
		(entry) => ({
			...entry,
			weight: seatWeight(pool, entry.seats),
		}),
	);
	const round2ActualDraftSize = round2DraftEntries.reduce(
		(total, entry) => total + entry.seats,
		0,
	);
	const round2TotalSlashedTokens = round2DraftEntries.reduce(
		(total, entry) => total + entry.weight,
		0n,
	);

	const syntheticRoundSeats = pool.relevanceParams.roundTargetSize;
	const syntheticRoundWeight = seatWeight(pool, syntheticRoundSeats);
	const syntheticRoundFeeWei = seatFeeWei(pool, syntheticRoundSeats);
	const syntheticRounds: readonly RelevanceRound[] = claims.flatMap((claim) =>
		claim.revisions.flatMap((revision): readonly RelevanceRound[] => {
			if (
				revision.adoptedRoundId === null ||
				revision.adoptedRoundId === PRIMARY_ROUND_ID ||
				revision.adoptedScore === null
			) {
				return [];
			}
			const reportThousandths = Number(
				(revision.adoptedScore.numerator * REPORT_DENOMINATOR) /
					revision.adoptedScore.denominator,
			);
			const schedule = makeRoundSchedule(
				revision.publishedAt +
					pool.relevanceParams.commitWindowSeconds +
					pool.relevanceParams.revealWindowSeconds,
				pool,
			);
			return [
				{
					deploymentId: FIXTURE_DEPLOYMENT_ID,
					roundId: revision.adoptedRoundId,
					poolId: claim.poolId,
					claimId: claim.claimId,
					revision: revision.revision,
					targetId: revision.targetId,
					isAppeal: false,
					appealChainId: null,
					appealLevel: null,
					snapshotBlock:
						revision.publishedAtBlock + ROUND_SNAPSHOT_BLOCK_OFFSET,
					targetRoundSize: pool.relevanceParams.roundTargetSize,
					actualDraftSize: syntheticRoundSeats,
					draftedCurators: [
						{
							curator: CURATOR_1,
							seats: syntheticRoundSeats,
							weight: syntheticRoundWeight,
						},
					],
					commitments: [{ curator: CURATOR_1, commitmentHash: SAMPLE_HASH }],
					...schedule,
					revealedScores: [
						{
							curator: CURATOR_1,
							reportThousandths,
							seats: syntheticRoundSeats,
							weight: syntheticRoundWeight,
						},
					],
					settlements: [
						{
							curator: CURATOR_1,
							distanceSlashedTokens: 0n,
							nonParticipationSlashedTokens: 0n,
							leakConfiscatedTokens: 0n,
							returnedTokens: syntheticRoundWeight,
							tokenReward: 0n,
							ethFeeWei: syntheticRoundFeeWei,
							feeRecipient: CURATOR_1,
						},
					],
					meanScore: revision.adoptedScore,
					stdDevWad: 0n,
					epsilonSigmaWad: pool.relevanceParams.epsilonSigmaWad,
					coherentCurators: [CURATOR_1],
					preRevealLeakReports: [],
					relevanceScore: revision.adoptedScore,
					slashSummary: {
						totalDistanceSlashedTokens: 0n,
						totalNonParticipationSlashedTokens: 0n,
						totalLeakConfiscatedTokens: 0n,
					},
					rewardSummary: makeRewardSummary(pool, syntheticRoundFeeWei),
					reservedRoundRewardWei: pool.roundRewardFloorWei,
					status: "Finalized",
					cancelReason: null,
				},
			];
		}),
	);

	const primaryRound: RelevanceRound = {
		deploymentId: FIXTURE_DEPLOYMENT_ID,
		roundId: PRIMARY_ROUND_ID,
		poolId: FIXTURE_POOL_ID,
		claimId: PRIMARY_ROUND_CLAIM_ID,
		revision: INITIAL_REVISION,
		targetId: SAMPLE_HASH,
		isAppeal: false,
		appealChainId: PRIMARY_APPEAL_CHAIN_ID,
		appealLevel: null,
		snapshotBlock: CLAIM_CREATED_BLOCK + ROUND_SNAPSHOT_BLOCK_OFFSET,
		targetRoundSize: pool.relevanceParams.roundTargetSize,
		actualDraftSize: round1ActualDraftSize,
		draftedCurators: round1DraftEntries.map(({ curator, seats, weight }) => ({
			curator,
			seats,
			weight,
		})),
		commitments: round1DraftEntries.map(({ curator }) => ({
			curator,
			commitmentHash: SAMPLE_HASH,
		})),
		...round1Schedule,
		revealedScores: round1DraftEntries.map(
			({ curator, reportThousandths, seats, weight }) => ({
				curator,
				reportThousandths,
				seats,
				weight,
			}),
		),
		settlements: round1DraftEntries.map(({ curator, weight, ethFeeWei }) => ({
			curator,
			distanceSlashedTokens: 0n,
			nonParticipationSlashedTokens: 0n,
			leakConfiscatedTokens: 0n,
			returnedTokens: weight,
			tokenReward: 0n,
			ethFeeWei,
			feeRecipient: curator,
		})),
		meanScore: round1Score,
		stdDevWad: round1StdDevWad,
		epsilonSigmaWad: pool.relevanceParams.epsilonSigmaWad,
		coherentCurators: round1DraftEntries.map(({ curator }) => curator),
		preRevealLeakReports: [],
		relevanceScore: round1Score,
		slashSummary: {
			totalDistanceSlashedTokens: 0n,
			totalNonParticipationSlashedTokens: 0n,
			totalLeakConfiscatedTokens: 0n,
		},
		rewardSummary: makeRewardSummary(pool, round1TotalEthFeesWei),
		reservedRoundRewardWei: pool.roundRewardFloorWei,
		status: "Finalized",
		cancelReason: null,
	};

	const rounds: readonly RelevanceRound[] = [
		primaryRound,
		{
			deploymentId: FIXTURE_DEPLOYMENT_ID,
			roundId: 2n,
			poolId: FIXTURE_POOL_ID,
			claimId: PRIMARY_ROUND_CLAIM_ID,
			revision: INITIAL_REVISION,
			targetId: SAMPLE_HASH,
			isAppeal: false,
			appealChainId: null,
			appealLevel: null,
			snapshotBlock: 250n,
			targetRoundSize: pool.relevanceParams.roundTargetSize,
			actualDraftSize: round2ActualDraftSize,
			draftedCurators: round2DraftEntries.map(({ curator, seats, weight }) => ({
				curator,
				seats,
				weight,
			})),
			commitments: [],
			...makeRoundSchedule(FIXTURE_TIMESTAMP - 10_000n, pool),
			finalizedAt: null,
			revealedScores: [],
			settlements: round2DraftEntries.map(({ curator, weight }) => ({
				curator,
				distanceSlashedTokens: 0n,
				nonParticipationSlashedTokens: weight,
				leakConfiscatedTokens: 0n,
				returnedTokens: 0n,
				tokenReward: 0n,
				ethFeeWei: 0n,
				feeRecipient: curator,
			})),
			meanScore: null,
			stdDevWad: null,
			epsilonSigmaWad: pool.relevanceParams.epsilonSigmaWad,
			coherentCurators: [],
			preRevealLeakReports: [],
			relevanceScore: null,
			slashSummary: {
				totalDistanceSlashedTokens: 0n,
				totalNonParticipationSlashedTokens: round2TotalSlashedTokens,
				totalLeakConfiscatedTokens: 0n,
			},
			rewardSummary: makeRewardSummary(pool, 0n),
			reservedRoundRewardWei: pool.roundRewardFloorWei,
			status: "Cancelled",
			cancelReason: "QuorumFailed",
		},
		...syntheticRounds,
	];

	const APPEAL_JURY_SIZE_MULTIPLIER = 2;
	const appealPlannedJurySize =
		pool.relevanceParams.roundTargetSize * APPEAL_JURY_SIZE_MULTIPLIER;
	const appealMaxFeeWei = seatFeeWei(pool, appealPlannedJurySize);
	const appealPositionTargetWei =
		(appealMaxFeeWei * pool.relevanceParams.appealContributionMultiplierWad) /
		WAD;
	const appealAdmissionClosesAt = FIXTURE_TIMESTAMP + 100_000n;
	const appealFundingClosesAt =
		appealAdmissionClosesAt + pool.relevanceParams.appealFundingSeconds;
	const appealPositionSpecs = [
		{
			positionId: 1n,
			proposedScoreHundredths: 82,
			contributionId: 1n,
			backer: BACKER_1,
			amountWei: appealPositionTargetWei,
		},
		{
			positionId: 2n,
			proposedScoreHundredths: 40,
			contributionId: 2n,
			backer: BACKER_2,
			amountWei: appealPositionTargetWei / 2n,
		},
	] as const;

	const appealChains: readonly AppealChain[] = [
		{
			deploymentId: primaryRound.deploymentId,
			chainId: PRIMARY_APPEAL_CHAIN_ID,
			poolId: primaryRound.poolId,
			claimId: primaryRound.claimId,
			revision: primaryRound.revision,
			targetId: primaryRound.targetId,
			originRoundId: primaryRound.roundId,
			status: "Open",
			terminalScore: null,
			terminalScoreOrigin: null,
			terminalAdjudicatedRoundId: null,
			finalizedAt: null,
			levels: [
				{
					levelId: 1n,
					level: 1,
					levelStatus: "Admitting",
					referencedRoundId: primaryRound.roundId,
					plannedJurySize: appealPlannedJurySize,
					maxFeeWei: appealMaxFeeWei,
					positionTargetWei: appealPositionTargetWei,
					admissionClosesAt: appealAdmissionClosesAt,
					fundingClosesAt: appealFundingClosesAt,
					poolReservedWei: 0n,
					contestReservedWei: 0n,
					poolChargedWei: 0n,
					contestChargedWei: 0n,
					netPotWei: null,
					dustToPoolWei: null,
					positions: appealPositionSpecs.map((spec) => ({
						positionId: spec.positionId,
						proposedScoreHundredths: spec.proposedScoreHundredths,
						proposedScore: fraction(
							BigInt(spec.proposedScoreHundredths),
							PROPOSAL_DENOMINATOR,
						),
						fundedWei: spec.amountWei,
						targetWei: appealPositionTargetWei,
						fullyFunded: spec.amountWei >= appealPositionTargetWei,
						cancelled: false,
						payoutAllocationWei: null,
						contributions: [
							{
								contributionId: spec.contributionId,
								backer: spec.backer,
								amountWei: spec.amountWei,
								intervalStart: 0n,
								intervalEnd: spec.amountWei,
								claimed: false,
								entitlementWei: null,
							},
						],
					})),
					juryRoundIds: [],
					issuedRoundId: null,
					outcome: "Open",
				},
			],
		},
	];

	const curator1Round1 = round1DraftEntries.find(
		(entry) => entry.curator === CURATOR_1,
	);
	const stakes: readonly CuratorStake[] = [
		makeCuratorStake(pool, {
			curator: CURATOR_1,
			depositedTokens: 1_000n * WAD,
			lockedTokens: 0n,
			joinedAt: FIXTURE_TIMESTAMP - 500_000n,
			lastSlashedAt: null,
			missedRoundsIn30Days: 0,
		}),
		makeCuratorStake(pool, {
			curator: CURATOR_2,
			depositedTokens: 800n * WAD,
			lockedTokens: 0n,
			joinedAt: FIXTURE_TIMESTAMP - 400_000n,
			lastSlashedAt: FIXTURE_TIMESTAMP - 5_000n,
			missedRoundsIn30Days: 1,
		}),
	];

	const reputations: readonly AuthorReputation[] = [
		{
			deploymentId: FIXTURE_DEPLOYMENT_ID,
			poolId: FIXTURE_POOL_ID,
			author: AUTHOR_A,
			repWad: 3n * WAD,
			lastDecayEpoch: 0n,
			lastUpdatedAt: FIXTURE_TIMESTAMP - 25_000n,
		},
		{
			deploymentId: FIXTURE_DEPLOYMENT_ID,
			poolId: FIXTURE_POOL_ID,
			author: AUTHOR_B,
			repWad: WAD / 2n,
			lastDecayEpoch: 0n,
			lastUpdatedAt: FIXTURE_TIMESTAMP - 10_000n,
		},
	];

	const entitlements: readonly Entitlement[] = [
		{
			deploymentId: FIXTURE_DEPLOYMENT_ID,
			entitlementId: `eth-jury-fee:${PRIMARY_ROUND_ID.toString()}:curator1`,
			kind: "EthJuryFee",
			asset: "ETH",
			owner: CURATOR_1,
			currentReceiver: CURATOR_1,
			amount: curator1Round1?.ethFeeWei ?? 0n,
			claimable: true,
			claimed: false,
			sourceId: `round:${PRIMARY_ROUND_ID.toString()}`,
		},
	];

	return {
		indexerId: "fixture-in-memory",
		currentBlock: FIXTURE_CURRENT_BLOCK,
		deployments: [
			{
				deploymentId: FIXTURE_DEPLOYMENT_ID,
				chainId: FIXTURE_CHAIN_ID,
				label: "Local Reference Fixture",
				deprecated: false,
				headBlock: FIXTURE_CURRENT_BLOCK,
				deploymentBlock: 1,
			},
		],
		pools: [pool],
		budgets: [budget],
		claims,
		evidence,
		challenges,
		disputes,
		stakes,
		rounds,
		appealChains,
		reputations,
		entitlements,
		manifests: [
			{
				deploymentId: FIXTURE_DEPLOYMENT_ID,
				poolId: FIXTURE_POOL_ID,
				claimId: PRIMARY_ROUND_CLAIM_ID,
				headline: "Central bank reserves report Q4 liquidity increase",
				summary:
					"Official quarterly ledger confirms a 4.2% rise in liquid reserve assets.",
			},
			{
				deploymentId: FIXTURE_DEPLOYMENT_ID,
				poolId: FIXTURE_POOL_ID,
				claimId: claimChallengeFailed.claimId,
				headline:
					"Annual inflation drops to 1.9% in national statistical release",
				summary:
					"Challenged and upheld via DDR after statistical bulletin verification.",
			},
			{
				deploymentId: FIXTURE_DEPLOYMENT_ID,
				poolId: FIXTURE_POOL_ID,
				claimId: claimChallenged.claimId,
				headline:
					"Regional power grid restored to full capacity before midnight",
				summary:
					"Disputed with substation outage logs currently in evidence phase.",
			},
		],
		deploymentTimestamps: {
			[FIXTURE_DEPLOYMENT_ID]: FIXTURE_TIMESTAMP,
		},
	};
}

export function createFixtureReadSource(): ReadSource {
	return createInMemoryReadSource(createFixtureDataset());
}
