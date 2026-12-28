import type { Address, Hex } from "viem";

export interface ExactFraction {
	readonly numerator: bigint;
	readonly denominator: bigint;
}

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

export interface DeploymentSummary {
	readonly deploymentId: string;
	readonly chainId: number;
	readonly label: string | null;
	readonly deprecated: boolean;
	readonly headBlock: bigint;
	readonly deploymentBlock: number;
}

export interface PolicyRef {
	readonly version: number;
	readonly contentHash: Hex;
	readonly cid: string;
}

export interface ChallengeParams {
	readonly minChallengeStakeWei: bigint;
	readonly challengeTaxBps: number;
	readonly counterStakeAuthorSplitBps: number;
	readonly ddrTimeoutSeconds: bigint;
	readonly arbitrator: Address;
	readonly arbitratorExtraData: Hex;
	readonly ddrProviderId: Hex;
}

export interface RelevanceParams {
	readonly seatSize: bigint;
	readonly roundTargetSize: number;
	readonly cadenceSeconds: bigint;
	readonly commitWindowSeconds: bigint;
	readonly revealWindowSeconds: bigint;
	readonly proofWindowSeconds: bigint;
	readonly randomnessDeadlineSeconds: bigint;
	readonly coherenceKWad: bigint;
	readonly epsilonSigmaWad: bigint;
	readonly leakSlashMultiplier: number;
	readonly ethFeePerSeatWei: bigint;
	readonly appealAdmissionSeconds: bigint;
	readonly appealFundingSeconds: bigint;
	readonly appealContributionMultiplierWad: bigint;
}

export interface ReputationParams {
	readonly authorReputationDecayBpsPerEpoch: number;
	readonly authorReputationDecayEpochSeconds: bigint;
	readonly authorBustSlashBps: number;
	readonly authorChallengeFailedRepReward: bigint;
}

export type PoolStatus = "Active" | "Deprecated";

export interface Pool {
	readonly deploymentId: string;
	readonly poolId: bigint;
	readonly slug: string;
	readonly name: string;
	readonly status: PoolStatus;
	readonly topicDescription: string;
	readonly packageHash: Hex;
	readonly claimTemplate: PolicyRef;
	readonly evidencePolicy: PolicyRef;
	readonly relevancePolicy: PolicyRef;
	readonly withdrawalCooldownSeconds: bigint;
	readonly protocolGracePeriodSeconds: bigint;
	readonly challengeParams: ChallengeParams;
	readonly relevanceParams: RelevanceParams;
	readonly reputationParams: ReputationParams;
	readonly roundRewardFloorWei: bigint;
	readonly successorPoolId: bigint | null;
	readonly createdBy: Address;
	readonly createdAt: bigint;
}

export interface PoolBudget {
	readonly deploymentId: string;
	readonly poolId: bigint;
	readonly balanceWei: bigint;
	readonly reservedWei: bigint;
	readonly unencumberedWei: bigint;
	readonly utilityTokenBalance: bigint;
	readonly lastCreditedAt: bigint | null;
	readonly lastDebitedAt: bigint | null;
	readonly pausedForInsufficientFunds: boolean;
}

export interface PoolHealth {
	readonly deploymentId: string;
	readonly poolId: bigint;
	readonly budget: PoolBudget;
	readonly activeCuratorCount: number;
	readonly eligibleSeatCount: bigint;
	readonly roundCadenceSeconds: bigint;
	readonly activeRoundCount: number;
	readonly lastRoundFinalizedAt: bigint | null;
	readonly indexerHeadBlock: bigint;
	readonly chainHeadBlock: bigint;
	readonly lagBlocks: bigint;
}

export type OperationalState =
	| "Draft"
	| "Live"
	| "PendingEdit"
	| "WithdrawPending"
	| "Challenged"
	| "Closed"
	| "Withdrawn";

export type AdjudicationOutcome =
	"Unchallenged" | "ChallengeFailed" | "Debunked";
export type AdjudicationSource = "None" | "DDR" | "Timeout";
export type ConfidenceAccrualState = "Accruing" | "Paused" | "Terminated";
export type ChallengeReasonType =
	"Debunking" | "NonFalsifiable" | "ScopeViolation" | "TemplateViolation";
export type ChallengeStatus =
	"Queued" | "Active" | "Cancelled" | "Refunded" | "Finalized";
export type DisputePhase =
	| "Open"
	| "Evidence"
	| "Commit"
	| "Reveal"
	| "Appeal"
	| "Executable"
	| "Finalized";
export type RelevanceRoundStatus =
	| "Scheduled"
	| "CommitOpen"
	| "RevealOpen"
	| "Scoring"
	| "Finalized"
	| "Cancelled";
export type CuratorStakeStatus = "Pending" | "Active" | "Exited";
export type ScoreOrigin = "Jury" | "Forfeiture";

export interface ClaimRevision {
	readonly revision: number;
	readonly targetId: Hex;
	readonly articleBodyCid: string;
	readonly claimManifestCid: string;
	readonly initialEvidenceCids: readonly string[];
	readonly revisionHistoryCid: string;
	readonly claimTemplateVersion: number;
	readonly evidencePolicyVersion: number;
	readonly publishedAt: bigint;
	readonly publishedAtBlock: bigint;
	readonly adoptedScore: ExactFraction | null;
	readonly adoptedScoreOrigin: ScoreOrigin | null;
	readonly adoptedRoundId: bigint | null;
	readonly finalizedRoundCount: number;
}

export interface Claim {
	readonly deploymentId: string;
	readonly poolId: bigint;
	readonly claimId: bigint;
	readonly author: Address;
	readonly claimTemplateVersion: number;
	readonly evidencePolicyVersion: number;
	readonly articleBodyCid: string;
	readonly claimManifestCid: string;
	readonly initialEvidenceCids: readonly string[];
	readonly revisionHistoryCid: string;
	readonly currentRevision: number;
	readonly revisions: readonly ClaimRevision[];
	readonly authorBondWei: bigint;
	readonly pendingBondAdjustmentWei: bigint | null;
	readonly bondAdjustmentEffectiveAt: bigint | null;
	readonly withdrawalAvailableAt: bigint | null;
	readonly operationalState: OperationalState;
	readonly preChallengeOperationalState: OperationalState | null;
	readonly adjudicationOutcome: AdjudicationOutcome;
	readonly adjudicationSource: AdjudicationSource;
	readonly lastResolvedAdjudicationOutcome: AdjudicationOutcome | null;
	readonly lastResolvedChallengeId: bigint | null;
	readonly lastResolvedRevision: number | null;
	readonly winningChallengeReason: ChallengeReasonType | null;
	readonly confidenceIntegral: bigint;
	readonly lastConfidenceAccrualBlock: bigint;
	readonly confidenceAccrualState: ConfidenceAccrualState;
	readonly activeChallengeId: bigint | null;
	readonly queuedChallengeCount: number;
	readonly relevanceScore: ExactFraction | null;
	readonly hasFinalizedRoundForCurrentRevision: boolean;
	readonly nextRelevanceRoundAt: bigint | null;
	readonly createdAtBlock: bigint;
	readonly updatedAtBlock: bigint;
}

export interface EvidenceItem {
	readonly deploymentId: string;
	readonly itemId: bigint;
	readonly claimId: bigint;
	readonly challengeId: bigint | null;
	readonly submittedBy: Address;
	readonly submittedAt: bigint;
	readonly label: string | null;
	readonly sourceClass: string | null;
	readonly uriOrCid: string;
	readonly contentHash: Hex;
	readonly publishedAt: string | null;
	readonly retrievedAt: string | null;
	readonly authorStatement: string | null;
}

export interface Challenge {
	readonly deploymentId: string;
	readonly poolId: bigint;
	readonly challengeId: bigint;
	readonly claimId: bigint;
	readonly challenger: Address;
	readonly challengedProposition: string;
	readonly challengedRevision: number;
	readonly challengedManifestCid: string;
	readonly bondAtChallengeOpenWei: bigint;
	readonly reasonType: ChallengeReasonType;
	readonly counterStakeWei: bigint;
	readonly challengeTaxWei: bigint;
	readonly arbitrationFeeWei: bigint;
	readonly counterEvidenceId: bigint | null;
	readonly queuePosition: number;
	readonly status: ChallengeStatus;
	readonly queuedAt: bigint;
	readonly activatedAt: bigint | null;
	readonly cancellationWindowEndsAt: bigint | null;
	readonly linkedDisputeId: bigint | null;
	readonly outcome: AdjudicationOutcome;
	readonly source: AdjudicationSource;
}

export interface Dispute {
	readonly deploymentId: string;
	readonly disputeId: bigint;
	readonly claimId: bigint;
	readonly challengeId: bigint;
	readonly ddrProviderId: Hex;
	readonly arbitrator: Address;
	readonly externalDisputeId: bigint;
	readonly metaEvidenceId: bigint;
	readonly phase: DisputePhase;
	readonly currentRound: number;
	readonly appealDeadline: bigint | null;
	readonly finalRuling: "ChallengeFailed" | "Debunked" | null;
	readonly finalizedAt: bigint | null;
	readonly adjudicationSource: AdjudicationSource;
}

export interface CuratorStake {
	readonly deploymentId: string;
	readonly poolId: bigint;
	readonly curator: Address;
	readonly depositedTokens: bigint;
	readonly lockedTokens: bigint;
	readonly availableTokens: bigint;
	readonly seatCount: bigint;
	readonly status: CuratorStakeStatus;
	readonly joinedAt: bigint;
	readonly lastSlashedAt: bigint | null;
	readonly missedRoundsIn30Days: number;
}

export interface DraftedSeat {
	readonly curator: Address;
	readonly seats: number;
	readonly weight: bigint;
}

export interface RevealedScore {
	readonly curator: Address;
	readonly reportThousandths: number;
	readonly seats: number;
	readonly weight: bigint;
}

export interface PreRevealLeakReport {
	readonly violator: Address;
	readonly reporter: Address;
	readonly confiscatedTokens: bigint;
	readonly redirectedEthFeeWei: bigint;
}

export interface RoundSlashSummary {
	readonly totalDistanceSlashedTokens: bigint;
	readonly totalNonParticipationSlashedTokens: bigint;
	readonly totalLeakConfiscatedTokens: bigint;
}

export interface RoundRewardSummary {
	readonly totalTokenRewardsDistributed: bigint;
	readonly tokenRemainderToPool: bigint;
	readonly totalEthServiceFeesWei: bigint;
	readonly unusedEthReserveReturnedWei: bigint;
}

export interface RoundCommitment {
	readonly curator: Address;
	readonly commitmentHash: Hex;
}

export interface CuratorRoundSettlement {
	readonly curator: Address;
	readonly distanceSlashedTokens: bigint;
	readonly nonParticipationSlashedTokens: bigint;
	readonly leakConfiscatedTokens: bigint;
	readonly returnedTokens: bigint;
	readonly tokenReward: bigint;
	readonly ethFeeWei: bigint;
	readonly feeRecipient: Address;
}

export interface RelevanceRound {
	readonly deploymentId: string;
	readonly roundId: bigint;
	readonly poolId: bigint;
	readonly claimId: bigint;
	readonly revision: number;
	readonly targetId: Hex;
	readonly isAppeal: boolean;
	readonly appealChainId: bigint | null;
	readonly appealLevel: number | null;
	readonly snapshotBlock: bigint;
	readonly targetRoundSize: number;
	readonly actualDraftSize: number;
	readonly draftedCurators: readonly DraftedSeat[];
	readonly commitments: readonly RoundCommitment[];
	readonly commitClosesAt: bigint;
	readonly revealClosesAt: bigint;
	readonly proofClosesAt: bigint;
	readonly finalizedAt: bigint | null;
	readonly revealedScores: readonly RevealedScore[];
	readonly settlements: readonly CuratorRoundSettlement[];
	readonly meanScore: ExactFraction | null;
	readonly stdDevWad: bigint | null;
	readonly epsilonSigmaWad: bigint;
	readonly coherentCurators: readonly Address[];
	readonly preRevealLeakReports: readonly PreRevealLeakReport[];
	readonly relevanceScore: ExactFraction | null;
	readonly slashSummary: RoundSlashSummary;
	readonly rewardSummary: RoundRewardSummary;
	readonly reservedRoundRewardWei: bigint;
	readonly status: RelevanceRoundStatus;
	readonly cancelReason: string | null;
}

export interface AppealContribution {
	readonly contributionId: bigint;
	readonly backer: Address;
	readonly amountWei: bigint;
	readonly intervalStart: bigint;
	readonly intervalEnd: bigint;
	readonly claimed: boolean;
	readonly entitlementWei: bigint | null;
}

export interface AppealPosition {
	readonly positionId: bigint;
	readonly proposedScoreHundredths: number;
	readonly proposedScore: ExactFraction;
	readonly fundedWei: bigint;
	readonly targetWei: bigint;
	readonly fullyFunded: boolean;
	readonly cancelled: boolean;
	readonly payoutAllocationWei: bigint | null;
	readonly contributions: readonly AppealContribution[];
}

export type AppealLevelStatus =
	| "Admitting"
	| "Funding"
	| "FinalNoProposal"
	| "FinalUnfunded"
	| "FinalForfeiture"
	| "ContestedAwaitingJury"
	| "JuryActive"
	| "Adjudicated"
	| "CancelledByExit";

export type AppealLevelOutcome =
	| "Open"
	| "Contested"
	| "ZeroFunded"
	| "Forfeiture"
	| "CancelledPreContest"
	| "Adjudicated";

export interface AppealLevel {
	readonly levelId: bigint;
	readonly level: number;
	readonly levelStatus: AppealLevelStatus;
	readonly referencedRoundId: bigint;
	readonly plannedJurySize: number;
	readonly maxFeeWei: bigint;
	readonly positionTargetWei: bigint;
	readonly admissionClosesAt: bigint;
	readonly fundingClosesAt: bigint;
	readonly poolReservedWei: bigint;
	readonly contestReservedWei: bigint;
	readonly poolChargedWei: bigint;
	readonly contestChargedWei: bigint;
	readonly netPotWei: bigint | null;
	readonly dustToPoolWei: bigint | null;
	readonly positions: readonly AppealPosition[];
	readonly juryRoundIds: readonly bigint[];
	readonly issuedRoundId: bigint | null;
	readonly outcome: AppealLevelOutcome;
}

export type AppealChainStatus = "Open" | "Finalized" | "CancelledPreContest";

export interface AppealChain {
	readonly deploymentId: string;
	readonly chainId: bigint;
	readonly poolId: bigint;
	readonly claimId: bigint;
	readonly revision: number;
	readonly targetId: Hex;
	readonly originRoundId: bigint;
	readonly status: AppealChainStatus;
	readonly terminalScore: ExactFraction | null;
	readonly terminalScoreOrigin: ScoreOrigin | null;
	readonly terminalAdjudicatedRoundId: bigint | null;
	readonly finalizedAt: bigint | null;
	readonly levels: readonly AppealLevel[];
}

export type EntitlementKind =
	| "EthJuryFee"
	| "EthAppealPayout"
	| "EthAppealRefund"
	| "UtilityTokenReward"
	| "AccuracyCredit";

export interface Entitlement {
	readonly deploymentId: string;
	readonly entitlementId: string;
	readonly kind: EntitlementKind;
	readonly asset: "ETH" | "UTILITY_TOKEN";
	readonly owner: Address;
	readonly currentReceiver: Address;
	readonly amount: bigint;
	readonly claimable: boolean;
	readonly claimed: boolean;
	readonly sourceId: string;
}

export interface AuthorReputation {
	readonly deploymentId: string;
	readonly poolId: bigint;
	readonly author: Address;
	readonly repWad: bigint;
	readonly lastDecayEpoch: bigint;
	readonly lastUpdatedAt: bigint;
}

export interface ConfidenceScoreView {
	readonly claimId: bigint;
	readonly confidenceIntegral: bigint;
	readonly lastAccrualBlock: bigint;
	readonly accrualState: ConfidenceAccrualState;
	readonly displayPercentile: ExactFraction | null;
}

export interface ClaimDetail {
	readonly claim: Claim;
	readonly pool: Pool;
	readonly evidence: readonly EvidenceItem[];
	readonly challenges: readonly Challenge[];
	readonly disputes: readonly Dispute[];
	readonly rounds: readonly RelevanceRound[];
	readonly appealChains: readonly AppealChain[];
	readonly confidence: ConfidenceScoreView;
	readonly currentBlock: bigint;
}

export interface CuratorAssignment {
	readonly roundId: bigint;
	readonly claimId: bigint;
	readonly revision: number;
	readonly seats: number;
	readonly status: RelevanceRoundStatus;
	readonly commitClosesAt: bigint;
	readonly revealClosesAt: bigint;
	readonly commitmentHash: Hex | null;
	readonly hasCommitted: boolean;
	readonly hasRevealed: boolean;
}

export interface CuratorView {
	readonly deploymentId: string;
	readonly poolId: bigint;
	readonly curator: Address;
	readonly stake: CuratorStake | null;
	readonly activeAssignments: readonly CuratorAssignment[];
	readonly pastRoundIds: readonly bigint[];
	readonly entitlements: readonly Entitlement[];
	readonly receivingAddress: Address;
}

export interface PendingBondAdjustment {
	readonly claimId: bigint;
	readonly pendingBondAdjustmentWei: bigint;
	readonly effectiveAt: bigint;
}

export interface AuthorView {
	readonly deploymentId: string;
	readonly poolId: bigint;
	readonly author: Address;
	readonly reputation: AuthorReputation | null;
	readonly claims: readonly Claim[];
	readonly totalBondedWei: bigint;
	readonly pendingAdjustments: readonly PendingBondAdjustment[];
	readonly entitlements: readonly Entitlement[];
}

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

export interface FeedItem {
	readonly claim: Claim;
	readonly rawConfidence: bigint;
	readonly confidencePercentile: ExactFraction | null;
	readonly relevanceScore: ExactFraction | null;
	readonly feedScore: ExactFraction | null;
	readonly winningChallengeReason: ChallengeReasonType | null;
}

export interface FeedResponse {
	readonly deploymentId: string;
	readonly poolId: bigint;
	readonly view: FeedView;
	readonly order: FeedOrder;
	readonly orderLabel: string;
	readonly asOfBlock: bigint;
	readonly eligibleCount: number;
	readonly items: readonly FeedItem[];
}

export interface SearchResult {
	readonly deploymentId: string;
	readonly poolId: bigint;
	readonly claimId: bigint;
	readonly claim: Claim;
	readonly headline: string | null;
	readonly summary: string | null;
	readonly matchedFields: readonly string[];
}

export interface FaultConfig {
	readonly stopFollowing: boolean;
	readonly serveStaleBlocks: number;
	readonly failRequests: boolean;
}

export interface IndexerHealth {
	readonly indexerId: string;
	readonly apiVersion: string;
	readonly healthy: boolean;
	readonly headBlock: bigint;
	readonly chainHeadBlock: bigint;
	readonly lagBlocks: bigint;
	readonly lastError: string | null;
	readonly lastSyncedAt: string | null;
	readonly deployments: readonly DeploymentSummary[];
	readonly faults: FaultConfig;
}

export interface PoolRecord {
	readonly pool: Pool;
	readonly budget: PoolBudget;
	readonly health: PoolHealth;
}
