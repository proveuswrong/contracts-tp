import type { Address } from "viem";
import {
	expectAddress,
	expectArray,
	expectBigInt,
	expectBoolean,
	expectHex,
	expectNullable,
	expectNumber,
	expectOneOf,
	expectPositiveBigInt,
	expectString,
	type InferSchema,
	objectSchema,
} from "./schema.ts";

export const exactFractionSchema = objectSchema("ExactFraction", {
	numerator: expectBigInt,
	denominator: expectPositiveBigInt,
});
export type ExactFraction = InferSchema<typeof exactFractionSchema>;

export const DEVELOPMENT_ADAPTER_KEYS = [
	"arbitrator",
	"randomness",
	"utilityToken",
] as const;

export type DevelopmentAdapterKey = (typeof DEVELOPMENT_ADAPTER_KEYS)[number];
export type DevelopmentAdapters = Readonly<
	Record<DevelopmentAdapterKey, boolean>
>;

export const DEPLOYMENT_ADDRESS_KEYS = [
	"utilityToken",
	"randomness",
	"arbitrator",
	"poolRegistry",
	"reputationLedger",
	"claimRegistry",
	"challengeManager",
	"stakeLedger",
	"poolBudgetLedger",
	"ordinaryRoundScheduler",
	"relevanceEngine",
	"appealChains",
] as const;

export type DeploymentAddressKey = (typeof DEPLOYMENT_ADDRESS_KEYS)[number];
export type DeploymentAddresses = Readonly<
	Record<DeploymentAddressKey, Address>
>;

export const DEPLOYMENT_PROFILES = ["reference", "development"] as const;
export type DeploymentProfile = (typeof DEPLOYMENT_PROFILES)[number];

export const deploymentSummarySchema = objectSchema("DeploymentSummary", {
	deploymentId: expectString,
	chainId: expectNumber,
	label: expectNullable(expectString),
	deprecated: expectBoolean,
	headBlock: expectBigInt,
	deploymentBlock: expectNumber,
});
export type DeploymentSummary = InferSchema<typeof deploymentSummarySchema>;

export const policyRefSchema = objectSchema("PolicyRef", {
	version: expectNumber,
	contentHash: expectHex,
	cid: expectString,
});
export type PolicyRef = InferSchema<typeof policyRefSchema>;

export const challengeParamsSchema = objectSchema("ChallengeParams", {
	minChallengeStakeWei: expectBigInt,
	challengeTaxBps: expectNumber,
	counterStakeAuthorSplitBps: expectNumber,
	ddrTimeoutSeconds: expectBigInt,
	arbitrator: expectAddress,
	arbitratorExtraData: expectHex,
	ddrProviderId: expectHex,
});
export type ChallengeParams = InferSchema<typeof challengeParamsSchema>;

export const relevanceParamsSchema = objectSchema("RelevanceParams", {
	seatSize: expectBigInt,
	roundTargetSize: expectNumber,
	cadenceSeconds: expectBigInt,
	commitWindowSeconds: expectBigInt,
	revealWindowSeconds: expectBigInt,
	proofWindowSeconds: expectBigInt,
	randomnessDeadlineSeconds: expectBigInt,
	coherenceKWad: expectBigInt,
	epsilonSigmaWad: expectBigInt,
	leakSlashMultiplier: expectNumber,
	ethFeePerSeatWei: expectBigInt,
	appealAdmissionSeconds: expectBigInt,
	appealFundingSeconds: expectBigInt,
	appealContributionMultiplierWad: expectBigInt,
});
export type RelevanceParams = InferSchema<typeof relevanceParamsSchema>;

export const reputationParamsSchema = objectSchema("ReputationParams", {
	authorReputationDecayBpsPerEpoch: expectNumber,
	authorReputationDecayEpochSeconds: expectBigInt,
	authorBustSlashBps: expectNumber,
	authorChallengeFailedRepReward: expectBigInt,
});
export type ReputationParams = InferSchema<typeof reputationParamsSchema>;

export const POOL_STATUSES = ["Active", "Deprecated"] as const;
export type PoolStatus = (typeof POOL_STATUSES)[number];

export const poolSchema = objectSchema("Pool", {
	deploymentId: expectString,
	poolId: expectBigInt,
	slug: expectString,
	name: expectString,
	status: expectOneOf(POOL_STATUSES),
	topicDescription: expectString,
	packageHash: expectHex,
	claimTemplate: policyRefSchema,
	evidencePolicy: policyRefSchema,
	relevancePolicy: policyRefSchema,
	withdrawalCooldownSeconds: expectBigInt,
	protocolGracePeriodSeconds: expectBigInt,
	challengeParams: challengeParamsSchema,
	relevanceParams: relevanceParamsSchema,
	reputationParams: reputationParamsSchema,
	roundRewardFloorWei: expectBigInt,
	successorPoolId: expectNullable(expectBigInt),
	createdBy: expectAddress,
	createdAt: expectBigInt,
});
export type Pool = InferSchema<typeof poolSchema>;

export const poolBudgetSchema = objectSchema("PoolBudget", {
	deploymentId: expectString,
	poolId: expectBigInt,
	balanceWei: expectBigInt,
	reservedWei: expectBigInt,
	unencumberedWei: expectBigInt,
	utilityTokenBalance: expectBigInt,
	lastCreditedAt: expectNullable(expectBigInt),
	lastDebitedAt: expectNullable(expectBigInt),
	pausedForInsufficientFunds: expectBoolean,
});
export type PoolBudget = InferSchema<typeof poolBudgetSchema>;

export const poolHealthSchema = objectSchema("PoolHealth", {
	deploymentId: expectString,
	poolId: expectBigInt,
	budget: poolBudgetSchema,
	activeCuratorCount: expectNumber,
	eligibleSeatCount: expectBigInt,
	roundCadenceSeconds: expectBigInt,
	activeRoundCount: expectNumber,
	lastRoundFinalizedAt: expectNullable(expectBigInt),
	indexerHeadBlock: expectBigInt,
	chainHeadBlock: expectBigInt,
	lagBlocks: expectBigInt,
});
export type PoolHealth = InferSchema<typeof poolHealthSchema>;

export const OPERATIONAL_STATES = [
	"Draft",
	"Live",
	"PendingEdit",
	"WithdrawPending",
	"Challenged",
	"Closed",
	"Withdrawn",
] as const;
export type OperationalState = (typeof OPERATIONAL_STATES)[number];

export const FINAL_DISPUTE_RULINGS = ["ChallengeFailed", "Debunked"] as const;
export type FinalDisputeRuling = (typeof FINAL_DISPUTE_RULINGS)[number];

export const ADJUDICATION_OUTCOMES = [
	"Unchallenged",
	...FINAL_DISPUTE_RULINGS,
] as const;
export type AdjudicationOutcome = (typeof ADJUDICATION_OUTCOMES)[number];

export const ADJUDICATION_SOURCES = ["None", "DDR", "Timeout"] as const;
export type AdjudicationSource = (typeof ADJUDICATION_SOURCES)[number];

export const CONFIDENCE_ACCRUAL_STATES = [
	"Accruing",
	"Paused",
	"Terminated",
] as const;
export type ConfidenceAccrualState = (typeof CONFIDENCE_ACCRUAL_STATES)[number];

export const CHALLENGE_REASON_TYPES = [
	"Debunking",
	"NonFalsifiable",
	"ScopeViolation",
	"TemplateViolation",
] as const;
export type ChallengeReasonType = (typeof CHALLENGE_REASON_TYPES)[number];

export const CHALLENGE_STATUSES = [
	"Queued",
	"Active",
	"Cancelled",
	"Refunded",
	"Finalized",
] as const;
export type ChallengeStatus = (typeof CHALLENGE_STATUSES)[number];

export const DISPUTE_PHASES = [
	"Open",
	"Evidence",
	"Commit",
	"Reveal",
	"Appeal",
	"Executable",
	"Finalized",
] as const;
export type DisputePhase = (typeof DISPUTE_PHASES)[number];

export const RELEVANCE_ROUND_STATUSES = [
	"Scheduled",
	"CommitOpen",
	"RevealOpen",
	"Scoring",
	"Finalized",
	"Cancelled",
] as const;
export type RelevanceRoundStatus = (typeof RELEVANCE_ROUND_STATUSES)[number];

export const CURATOR_STAKE_STATUSES = ["Pending", "Active", "Exited"] as const;
export type CuratorStakeStatus = (typeof CURATOR_STAKE_STATUSES)[number];

export const SCORE_ORIGINS = ["Jury", "Forfeiture"] as const;
export type ScoreOrigin = (typeof SCORE_ORIGINS)[number];

const expectOperationalState = expectOneOf(OPERATIONAL_STATES);
const expectAdjudicationOutcome = expectOneOf(ADJUDICATION_OUTCOMES);
const expectAdjudicationSource = expectOneOf(ADJUDICATION_SOURCES);
const expectConfidenceAccrualState = expectOneOf(CONFIDENCE_ACCRUAL_STATES);
const expectChallengeReasonType = expectOneOf(CHALLENGE_REASON_TYPES);
const expectRelevanceRoundStatus = expectOneOf(RELEVANCE_ROUND_STATUSES);
const expectScoreOrigin = expectOneOf(SCORE_ORIGINS);

export const claimRevisionSchema = objectSchema("ClaimRevision", {
	revision: expectNumber,
	targetId: expectHex,
	articleBodyCid: expectString,
	claimManifestCid: expectString,
	initialEvidenceCids: expectArray(expectString),
	revisionHistoryCid: expectString,
	claimTemplateVersion: expectNumber,
	evidencePolicyVersion: expectNumber,
	publishedAt: expectBigInt,
	publishedAtBlock: expectBigInt,
	adoptedScore: expectNullable(exactFractionSchema),
	adoptedScoreOrigin: expectNullable(expectScoreOrigin),
	adoptedRoundId: expectNullable(expectBigInt),
	finalizedRoundCount: expectNumber,
});
export type ClaimRevision = InferSchema<typeof claimRevisionSchema>;

export const claimSchema = objectSchema("Claim", {
	deploymentId: expectString,
	poolId: expectBigInt,
	claimId: expectBigInt,
	author: expectAddress,
	claimTemplateVersion: expectNumber,
	evidencePolicyVersion: expectNumber,
	articleBodyCid: expectString,
	claimManifestCid: expectString,
	initialEvidenceCids: expectArray(expectString),
	revisionHistoryCid: expectString,
	currentRevision: expectNumber,
	revisions: expectArray(claimRevisionSchema),
	authorBondWei: expectBigInt,
	pendingBondAdjustmentWei: expectNullable(expectBigInt),
	bondAdjustmentEffectiveAt: expectNullable(expectBigInt),
	withdrawalAvailableAt: expectNullable(expectBigInt),
	operationalState: expectOperationalState,
	preChallengeOperationalState: expectNullable(expectOperationalState),
	adjudicationOutcome: expectAdjudicationOutcome,
	adjudicationSource: expectAdjudicationSource,
	lastResolvedAdjudicationOutcome: expectNullable(expectAdjudicationOutcome),
	lastResolvedChallengeId: expectNullable(expectBigInt),
	lastResolvedRevision: expectNullable(expectNumber),
	winningChallengeReason: expectNullable(expectChallengeReasonType),
	confidenceIntegral: expectBigInt,
	lastConfidenceAccrualBlock: expectBigInt,
	confidenceAccrualState: expectConfidenceAccrualState,
	activeChallengeId: expectNullable(expectBigInt),
	queuedChallengeCount: expectNumber,
	relevanceScore: expectNullable(exactFractionSchema),
	hasFinalizedRoundForCurrentRevision: expectBoolean,
	nextRelevanceRoundAt: expectNullable(expectBigInt),
	createdAtBlock: expectBigInt,
	updatedAtBlock: expectBigInt,
});
export type Claim = InferSchema<typeof claimSchema>;

export const evidenceItemSchema = objectSchema("EvidenceItem", {
	deploymentId: expectString,
	itemId: expectBigInt,
	claimId: expectBigInt,
	challengeId: expectNullable(expectBigInt),
	submittedBy: expectAddress,
	submittedAt: expectBigInt,
	label: expectNullable(expectString),
	sourceClass: expectNullable(expectString),
	uriOrCid: expectString,
	contentHash: expectHex,
	publishedAt: expectNullable(expectString),
	retrievedAt: expectNullable(expectString),
	authorStatement: expectNullable(expectString),
});
export type EvidenceItem = InferSchema<typeof evidenceItemSchema>;

export const challengeSchema = objectSchema("Challenge", {
	deploymentId: expectString,
	poolId: expectBigInt,
	challengeId: expectBigInt,
	claimId: expectBigInt,
	challenger: expectAddress,
	challengedProposition: expectString,
	challengedRevision: expectNumber,
	challengedManifestCid: expectString,
	bondAtChallengeOpenWei: expectBigInt,
	reasonType: expectChallengeReasonType,
	counterStakeWei: expectBigInt,
	challengeTaxWei: expectBigInt,
	arbitrationFeeWei: expectBigInt,
	counterEvidenceId: expectNullable(expectBigInt),
	queuePosition: expectNumber,
	status: expectOneOf(CHALLENGE_STATUSES),
	queuedAt: expectBigInt,
	activatedAt: expectNullable(expectBigInt),
	cancellationWindowEndsAt: expectNullable(expectBigInt),
	linkedDisputeId: expectNullable(expectBigInt),
	outcome: expectAdjudicationOutcome,
	source: expectAdjudicationSource,
});
export type Challenge = InferSchema<typeof challengeSchema>;

export const disputeSchema = objectSchema("Dispute", {
	deploymentId: expectString,
	disputeId: expectBigInt,
	claimId: expectBigInt,
	challengeId: expectBigInt,
	ddrProviderId: expectHex,
	arbitrator: expectAddress,
	externalDisputeId: expectBigInt,
	metaEvidenceId: expectBigInt,
	phase: expectOneOf(DISPUTE_PHASES),
	currentRound: expectNumber,
	appealDeadline: expectNullable(expectBigInt),
	finalRuling: expectNullable(expectOneOf(FINAL_DISPUTE_RULINGS)),
	finalizedAt: expectNullable(expectBigInt),
	adjudicationSource: expectAdjudicationSource,
});
export type Dispute = InferSchema<typeof disputeSchema>;

export const curatorStakeSchema = objectSchema("CuratorStake", {
	deploymentId: expectString,
	poolId: expectBigInt,
	curator: expectAddress,
	depositedTokens: expectBigInt,
	lockedTokens: expectBigInt,
	availableTokens: expectBigInt,
	seatCount: expectBigInt,
	status: expectOneOf(CURATOR_STAKE_STATUSES),
	joinedAt: expectBigInt,
	lastSlashedAt: expectNullable(expectBigInt),
	missedRoundsIn30Days: expectNumber,
});
export type CuratorStake = InferSchema<typeof curatorStakeSchema>;

export const draftedSeatSchema = objectSchema("DraftedSeat", {
	curator: expectAddress,
	seats: expectNumber,
	weight: expectBigInt,
});
export type DraftedSeat = InferSchema<typeof draftedSeatSchema>;

export const revealedScoreSchema = objectSchema("RevealedScore", {
	curator: expectAddress,
	reportThousandths: expectNumber,
	seats: expectNumber,
	weight: expectBigInt,
});
export type RevealedScore = InferSchema<typeof revealedScoreSchema>;

export const preRevealLeakReportSchema = objectSchema("PreRevealLeakReport", {
	violator: expectAddress,
	reporter: expectAddress,
	confiscatedTokens: expectBigInt,
	redirectedEthFeeWei: expectBigInt,
});
export type PreRevealLeakReport = InferSchema<typeof preRevealLeakReportSchema>;

export const roundSlashSummarySchema = objectSchema("RoundSlashSummary", {
	totalDistanceSlashedTokens: expectBigInt,
	totalNonParticipationSlashedTokens: expectBigInt,
	totalLeakConfiscatedTokens: expectBigInt,
});
export type RoundSlashSummary = InferSchema<typeof roundSlashSummarySchema>;

export const roundRewardSummarySchema = objectSchema("RoundRewardSummary", {
	totalTokenRewardsDistributed: expectBigInt,
	tokenRemainderToPool: expectBigInt,
	totalEthServiceFeesWei: expectBigInt,
	unusedEthReserveReturnedWei: expectBigInt,
});
export type RoundRewardSummary = InferSchema<typeof roundRewardSummarySchema>;

export const roundCommitmentSchema = objectSchema("RoundCommitment", {
	curator: expectAddress,
	commitmentHash: expectHex,
});
export type RoundCommitment = InferSchema<typeof roundCommitmentSchema>;

export const curatorRoundSettlementSchema = objectSchema(
	"CuratorRoundSettlement",
	{
		curator: expectAddress,
		distanceSlashedTokens: expectBigInt,
		nonParticipationSlashedTokens: expectBigInt,
		leakConfiscatedTokens: expectBigInt,
		returnedTokens: expectBigInt,
		tokenReward: expectBigInt,
		ethFeeWei: expectBigInt,
		feeRecipient: expectAddress,
	},
);
export type CuratorRoundSettlement = InferSchema<
	typeof curatorRoundSettlementSchema
>;

export const relevanceRoundSchema = objectSchema("RelevanceRound", {
	deploymentId: expectString,
	roundId: expectBigInt,
	poolId: expectBigInt,
	claimId: expectBigInt,
	revision: expectNumber,
	targetId: expectHex,
	isAppeal: expectBoolean,
	appealChainId: expectNullable(expectBigInt),
	appealLevel: expectNullable(expectNumber),
	snapshotBlock: expectBigInt,
	targetRoundSize: expectNumber,
	actualDraftSize: expectNumber,
	draftedCurators: expectArray(draftedSeatSchema),
	commitments: expectArray(roundCommitmentSchema),
	commitClosesAt: expectBigInt,
	revealClosesAt: expectBigInt,
	proofClosesAt: expectBigInt,
	finalizedAt: expectNullable(expectBigInt),
	revealedScores: expectArray(revealedScoreSchema),
	settlements: expectArray(curatorRoundSettlementSchema),
	meanScore: expectNullable(exactFractionSchema),
	stdDevWad: expectNullable(expectBigInt),
	epsilonSigmaWad: expectBigInt,
	coherentCurators: expectArray(expectAddress),
	preRevealLeakReports: expectArray(preRevealLeakReportSchema),
	relevanceScore: expectNullable(exactFractionSchema),
	slashSummary: roundSlashSummarySchema,
	rewardSummary: roundRewardSummarySchema,
	reservedRoundRewardWei: expectBigInt,
	status: expectRelevanceRoundStatus,
	cancelReason: expectNullable(expectString),
});
export type RelevanceRound = InferSchema<typeof relevanceRoundSchema>;

export const appealContributionSchema = objectSchema("AppealContribution", {
	contributionId: expectBigInt,
	backer: expectAddress,
	amountWei: expectBigInt,
	intervalStart: expectBigInt,
	intervalEnd: expectBigInt,
	claimed: expectBoolean,
	entitlementWei: expectNullable(expectBigInt),
});
export type AppealContribution = InferSchema<typeof appealContributionSchema>;

export const appealPositionSchema = objectSchema("AppealPosition", {
	positionId: expectBigInt,
	proposedScoreHundredths: expectNumber,
	proposedScore: exactFractionSchema,
	fundedWei: expectBigInt,
	targetWei: expectBigInt,
	fullyFunded: expectBoolean,
	cancelled: expectBoolean,
	payoutAllocationWei: expectNullable(expectBigInt),
	contributions: expectArray(appealContributionSchema),
});
export type AppealPosition = InferSchema<typeof appealPositionSchema>;

export const APPEAL_LEVEL_STATUSES = [
	"Admitting",
	"Funding",
	"FinalNoProposal",
	"FinalUnfunded",
	"FinalForfeiture",
	"ContestedAwaitingJury",
	"JuryActive",
	"Adjudicated",
	"CancelledByExit",
] as const;
export type AppealLevelStatus = (typeof APPEAL_LEVEL_STATUSES)[number];

export const APPEAL_LEVEL_OUTCOMES = [
	"Open",
	"Contested",
	"ZeroFunded",
	"Forfeiture",
	"CancelledPreContest",
	"Adjudicated",
] as const;
export type AppealLevelOutcome = (typeof APPEAL_LEVEL_OUTCOMES)[number];

export const appealLevelSchema = objectSchema("AppealLevel", {
	levelId: expectBigInt,
	level: expectNumber,
	levelStatus: expectOneOf(APPEAL_LEVEL_STATUSES),
	referencedRoundId: expectBigInt,
	plannedJurySize: expectNumber,
	maxFeeWei: expectBigInt,
	positionTargetWei: expectBigInt,
	admissionClosesAt: expectBigInt,
	fundingClosesAt: expectBigInt,
	poolReservedWei: expectBigInt,
	contestReservedWei: expectBigInt,
	poolChargedWei: expectBigInt,
	contestChargedWei: expectBigInt,
	netPotWei: expectNullable(expectBigInt),
	dustToPoolWei: expectNullable(expectBigInt),
	positions: expectArray(appealPositionSchema),
	juryRoundIds: expectArray(expectBigInt),
	issuedRoundId: expectNullable(expectBigInt),
	outcome: expectOneOf(APPEAL_LEVEL_OUTCOMES),
});
export type AppealLevel = InferSchema<typeof appealLevelSchema>;

export const APPEAL_CHAIN_STATUSES = [
	"Open",
	"Finalized",
	"CancelledPreContest",
] as const;
export type AppealChainStatus = (typeof APPEAL_CHAIN_STATUSES)[number];

export const appealChainSchema = objectSchema("AppealChain", {
	deploymentId: expectString,
	chainId: expectBigInt,
	poolId: expectBigInt,
	claimId: expectBigInt,
	revision: expectNumber,
	targetId: expectHex,
	originRoundId: expectBigInt,
	status: expectOneOf(APPEAL_CHAIN_STATUSES),
	terminalScore: expectNullable(exactFractionSchema),
	terminalScoreOrigin: expectNullable(expectScoreOrigin),
	terminalAdjudicatedRoundId: expectNullable(expectBigInt),
	finalizedAt: expectNullable(expectBigInt),
	levels: expectArray(appealLevelSchema),
});
export type AppealChain = InferSchema<typeof appealChainSchema>;

export const ENTITLEMENT_KINDS = [
	"EthJuryFee",
	"EthAppealPayout",
	"EthAppealRefund",
	"UtilityTokenReward",
	"AccuracyCredit",
] as const;
export type EntitlementKind = (typeof ENTITLEMENT_KINDS)[number];

export const ENTITLEMENT_ASSETS = ["ETH", "UTILITY_TOKEN"] as const;
export type EntitlementAsset = (typeof ENTITLEMENT_ASSETS)[number];

export const entitlementSchema = objectSchema("Entitlement", {
	deploymentId: expectString,
	entitlementId: expectString,
	kind: expectOneOf(ENTITLEMENT_KINDS),
	asset: expectOneOf(ENTITLEMENT_ASSETS),
	owner: expectAddress,
	currentReceiver: expectAddress,
	amount: expectBigInt,
	claimable: expectBoolean,
	claimed: expectBoolean,
	sourceId: expectString,
});
export type Entitlement = InferSchema<typeof entitlementSchema>;

export const authorReputationSchema = objectSchema("AuthorReputation", {
	deploymentId: expectString,
	poolId: expectBigInt,
	author: expectAddress,
	repWad: expectBigInt,
	lastDecayEpoch: expectBigInt,
	lastUpdatedAt: expectBigInt,
});
export type AuthorReputation = InferSchema<typeof authorReputationSchema>;

export const confidenceScoreViewSchema = objectSchema("ConfidenceScoreView", {
	claimId: expectBigInt,
	confidenceIntegral: expectBigInt,
	lastAccrualBlock: expectBigInt,
	accrualState: expectConfidenceAccrualState,
	displayPercentile: expectNullable(exactFractionSchema),
});
export type ConfidenceScoreView = InferSchema<typeof confidenceScoreViewSchema>;

export const claimDetailSchema = objectSchema("ClaimDetail", {
	claim: claimSchema,
	pool: poolSchema,
	evidence: expectArray(evidenceItemSchema),
	challenges: expectArray(challengeSchema),
	disputes: expectArray(disputeSchema),
	rounds: expectArray(relevanceRoundSchema),
	appealChains: expectArray(appealChainSchema),
	confidence: confidenceScoreViewSchema,
	currentBlock: expectBigInt,
});
export type ClaimDetail = InferSchema<typeof claimDetailSchema>;

export const curatorAssignmentSchema = objectSchema("CuratorAssignment", {
	roundId: expectBigInt,
	claimId: expectBigInt,
	revision: expectNumber,
	seats: expectNumber,
	status: expectRelevanceRoundStatus,
	commitClosesAt: expectBigInt,
	revealClosesAt: expectBigInt,
	commitmentHash: expectNullable(expectHex),
	hasCommitted: expectBoolean,
	hasRevealed: expectBoolean,
});
export type CuratorAssignment = InferSchema<typeof curatorAssignmentSchema>;

export const curatorViewSchema = objectSchema("CuratorView", {
	deploymentId: expectString,
	poolId: expectBigInt,
	curator: expectAddress,
	stake: expectNullable(curatorStakeSchema),
	activeAssignments: expectArray(curatorAssignmentSchema),
	pastRoundIds: expectArray(expectBigInt),
	entitlements: expectArray(entitlementSchema),
	receivingAddress: expectAddress,
});
export type CuratorView = InferSchema<typeof curatorViewSchema>;

export const pendingBondAdjustmentSchema = objectSchema(
	"PendingBondAdjustment",
	{
		claimId: expectBigInt,
		pendingBondAdjustmentWei: expectBigInt,
		effectiveAt: expectBigInt,
	},
);
export type PendingBondAdjustment = InferSchema<
	typeof pendingBondAdjustmentSchema
>;

export const authorViewSchema = objectSchema("AuthorView", {
	deploymentId: expectString,
	poolId: expectBigInt,
	author: expectAddress,
	reputation: expectNullable(authorReputationSchema),
	claims: expectArray(claimSchema),
	totalBondedWei: expectBigInt,
	pendingAdjustments: expectArray(pendingBondAdjustmentSchema),
	entitlements: expectArray(entitlementSchema),
});
export type AuthorView = InferSchema<typeof authorViewSchema>;

export const FEED_VIEWS = ["main", "dispute", "archive", "pending"] as const;
export type FeedView = (typeof FEED_VIEWS)[number];

export const FEED_ORDER_LABELS = {
	relevance_weighted_by_confidence: "Relevance weighted by confidence",
	relevance_only: "Relevance only",
} as const;

export type FeedOrder = keyof typeof FEED_ORDER_LABELS;
export const FEED_ORDERS = Object.keys(
	FEED_ORDER_LABELS,
) as readonly FeedOrder[];

export const feedItemSchema = objectSchema("FeedItem", {
	claim: claimSchema,
	rawConfidence: expectBigInt,
	confidencePercentile: expectNullable(exactFractionSchema),
	relevanceScore: expectNullable(exactFractionSchema),
	feedScore: expectNullable(exactFractionSchema),
	winningChallengeReason: expectNullable(expectChallengeReasonType),
});
export type FeedItem = InferSchema<typeof feedItemSchema>;

export const feedResponseSchema = objectSchema("FeedResponse", {
	feedId: expectString,
	deploymentId: expectString,
	poolId: expectBigInt,
	view: expectOneOf(FEED_VIEWS),
	order: expectOneOf(FEED_ORDERS),
	orderLabel: expectString,
	filterPolicyVersion: expectString,
	rankingPolicyVersion: expectString,
	asOfBlock: expectBigInt,
	generatedAt: expectString,
	eligibleCount: expectNumber,
	items: expectArray(feedItemSchema),
});
export type FeedResponse = InferSchema<typeof feedResponseSchema>;

export const searchResultSchema = objectSchema("SearchResult", {
	deploymentId: expectString,
	poolId: expectBigInt,
	claimId: expectBigInt,
	claim: claimSchema,
	headline: expectNullable(expectString),
	summary: expectNullable(expectString),
	matchedFields: expectArray(expectString),
});
export type SearchResult = InferSchema<typeof searchResultSchema>;

export const searchClaimsResponseSchema = objectSchema("searchClaims", {
	query: expectString,
	results: expectArray(searchResultSchema),
});
export type SearchClaimsResponse = InferSchema<
	typeof searchClaimsResponseSchema
>;

export const faultConfigSchema = objectSchema("FaultConfig", {
	stopFollowing: expectBoolean,
	serveStaleBlocks: expectNumber,
	failRequests: expectBoolean,
});
export type FaultConfig = InferSchema<typeof faultConfigSchema>;

export const indexerHealthSchema = objectSchema("IndexerHealth", {
	indexerId: expectString,
	apiVersion: expectString,
	healthy: expectBoolean,
	headBlock: expectBigInt,
	chainHeadBlock: expectBigInt,
	lagBlocks: expectBigInt,
	lastError: expectNullable(expectString),
	lastSyncedAt: expectNullable(expectString),
	deployments: expectArray(deploymentSummarySchema),
	faults: faultConfigSchema,
});
export type IndexerHealth = InferSchema<typeof indexerHealthSchema>;

export const poolRecordSchema = objectSchema("PoolRecord", {
	pool: poolSchema,
	budget: poolBudgetSchema,
	health: expectNullable(poolHealthSchema),
});
export type PoolRecord = InferSchema<typeof poolRecordSchema>;
