import {
	adjudicationOutcomeNames,
	adjudicationSourceNames,
	cancelReasonNames,
	challengeStatusNames,
	contracts,
	disputePhaseNames,
	levelStatusNames,
	operationalStateNames,
	poolStatusNames,
	reasonTypeNames,
	roundKindNames,
	scheduleStateNames,
} from "@truth-post/sdk/abis";
import {
	type Address,
	type DecodeEventLogReturnType,
	decodeEventLog,
	type Hex,
	isAddressEqual,
	type Log,
	zeroAddress,
} from "viem";
import { appealEntitlementIds, juryFeeEntitlementIds } from "../chain/index.ts";
import { budgetBalanceWei } from "../chain/pools.ts";
import { PROPOSAL_GRID, SECONDS_PER_30_DAYS } from "../constants.ts";
import type { DeploymentConfig } from "../deployment.ts";
import { evaluateConfidenceAtBlock } from "../feed.ts";
import { deriveRoundRewardFloorWei } from "../math.ts";
import type { InMemoryDataset } from "../read-source.ts";
import type {
	AdjudicationOutcome,
	AdjudicationSource,
	AppealChain,
	AppealChainStatus,
	AppealContribution,
	AppealLevel,
	AppealLevelOutcome,
	AppealLevelStatus,
	AppealPosition,
	AuthorReputation,
	Challenge,
	ChallengeReasonType,
	ChallengeStatus,
	Claim,
	ClaimRevision,
	ConfidenceAccrualState,
	CuratorRoundSettlement,
	CuratorStake,
	Dispute,
	DisputePhase,
	Entitlement,
	EvidenceItem,
	ExactFraction,
	FinalDisputeRuling,
	OperationalState,
	Pool,
	PoolBudget,
	PoolStatus,
	RelevanceRound,
	RelevanceRoundStatus,
	ScoreOrigin,
} from "../types.ts";
import {
	computeStdDevWad,
	cumulativeContributionShare,
	inverseDistanceAllocations,
	reportMeanDenominator,
	scaledAppealDistance,
} from "./appeal-math.ts";

const ZERO_BIGINT = 0n;

function maxBigInt(a: bigint, b: bigint): bigint {
	if (a >= b) {
		return a;
	}
	return b;
}
const CONTESTED_POSITION_COUNT = 2;

export const INDEXED_CONTRACTS = [
	"poolRegistry",
	"reputationLedger",
	"claimRegistry",
	"challengeManager",
	"arbitrator",
	"stakeLedger",
	"poolBudgetLedger",
	"ordinaryRoundScheduler",
	"relevanceEngine",
	"appealChains",
] as const;

export type IndexedContractName = (typeof INDEXED_CONTRACTS)[number];

interface DecodedLogMetadata<K extends IndexedContractName> {
	readonly deploymentId: string;
	readonly contract: K;
	readonly address: Address;
	readonly blockNumber: bigint;
	readonly blockTimestamp: bigint;
	readonly logIndex: number;
	readonly transactionIndex: number;
	readonly transactionHash: Hex;
}

type ContractDecodedLogEvent<K extends IndexedContractName> =
	DecodedLogMetadata<K> & DecodeEventLogReturnType<(typeof contracts)[K]>;

export type DecodedLogEvent = {
	[K in IndexedContractName]: ContractDecodedLogEvent<K>;
}[IndexedContractName];

function decodeContractLog<K extends IndexedContractName>(
	contract: K,
	deployment: DeploymentConfig,
	rawLog: Log & {
		readonly blockNumber: bigint;
		readonly logIndex: number;
		readonly transactionIndex: number;
		readonly transactionHash: Hex;
	},
	blockTimestamp: bigint,
): DecodedLogEvent | null {
	try {
		const decoded = decodeEventLog({
			abi: contracts[contract],
			data: rawLog.data,
			topics: rawLog.topics,
			strict: true,
		});
		return {
			...decoded,
			deploymentId: deployment.deploymentId,
			contract,
			address: rawLog.address,
			blockNumber: rawLog.blockNumber,
			blockTimestamp,
			logIndex: rawLog.logIndex,
			transactionIndex: rawLog.transactionIndex,
			transactionHash: rawLog.transactionHash,
		} as DecodedLogEvent;
	} catch {
		return null;
	}
}

export function compareLogOrder(
	a: Pick<DecodedLogEvent, "blockNumber" | "logIndex">,
	b: Pick<DecodedLogEvent, "blockNumber" | "logIndex">,
): number {
	if (a.blockNumber < b.blockNumber) {
		return -1;
	}
	if (a.blockNumber > b.blockNumber) {
		return 1;
	}
	return a.logIndex - b.logIndex;
}

export function logEventKey(
	event: Pick<DecodedLogEvent, "blockNumber" | "logIndex">,
): string {
	return `${event.blockNumber.toString()}:${String(event.logIndex)}`;
}

export function recordDeploymentLog(
	target: Map<string, DecodedLogEvent>,
	deploymentId: string,
	event: DecodedLogEvent,
): boolean {
	if (event.deploymentId !== deploymentId) {
		return false;
	}
	target.set(logEventKey(event), event);
	return true;
}

export function decodeRawContractLog(
	deployment: DeploymentConfig,
	rawLog: Log,
	blockTimestamp: bigint,
): DecodedLogEvent | null {
	if (
		rawLog.removed ||
		rawLog.blockNumber === null ||
		rawLog.logIndex === null ||
		rawLog.transactionIndex === null ||
		rawLog.transactionHash === null
	) {
		return null;
	}
	const minedLog = {
		...rawLog,
		blockNumber: rawLog.blockNumber,
		logIndex: rawLog.logIndex,
		transactionIndex: rawLog.transactionIndex,
		transactionHash: rawLog.transactionHash,
	};
	const matched = INDEXED_CONTRACTS.find((name) =>
		isAddressEqual(rawLog.address, deployment.addresses[name]),
	);
	if (matched === undefined) {
		return null;
	}
	return decodeContractLog(matched, deployment, minedLog, blockTimestamp);
}

function enumName<T extends string>(
	table: readonly [T, ...T[]],
	code: number | bigint,
): T {
	const index = Number(code);
	return table[index] ?? table[0];
}

function addressKey(address: Address): string {
	return address.toLowerCase();
}

function pairKey(a: bigint, b: string | bigint): string {
	return `${a.toString()}:${typeof b === "bigint" ? b.toString() : b}`;
}

function revisionKey(
	poolId: bigint,
	claimId: bigint,
	revision: number,
): string {
	return `${poolId.toString()}:${claimId.toString()}:${String(revision)}`;
}

function mapConfidenceAccrualState(
	state: OperationalState,
): ConfidenceAccrualState {
	if (state === "Live") {
		return "Accruing";
	}
	if (state === "Closed" || state === "Withdrawn") {
		return "Terminated";
	}
	return "Paused";
}

function mapSolidityLevelStatus(name: string): AppealLevelStatus {
	if (name === "AwaitingFundingOutcomes") {
		return "Funding";
	}
	return name as AppealLevelStatus;
}

function mapLevelOutcome(status: AppealLevelStatus): AppealLevelOutcome {
	switch (status) {
		case "Admitting":
		case "Funding":
			return "Open";
		case "ContestedAwaitingJury":
		case "JuryActive":
			return "Contested";
		case "FinalNoProposal":
		case "FinalUnfunded":
			return "ZeroFunded";
		case "FinalForfeiture":
			return "Forfeiture";
		case "CancelledByExit":
			return "CancelledPreContest";
		case "Adjudicated":
			return "Adjudicated";
	}
}

function isChainTerminalLevelStatus(status: AppealLevelStatus): boolean {
	const outcome = mapLevelOutcome(status);
	return (
		outcome === "ZeroFunded" ||
		outcome === "Forfeiture" ||
		outcome === "CancelledPreContest"
	);
}

function isContestedLevelStatus(status: AppealLevelStatus): boolean {
	const outcome = mapLevelOutcome(status);
	return outcome === "Contested" || outcome === "Adjudicated";
}

function deriveChainStatus(latestStatus: AppealLevelStatus): AppealChainStatus {
	const outcome = mapLevelOutcome(latestStatus);
	if (outcome === "CancelledPreContest") {
		return "CancelledPreContest";
	}
	if (isChainTerminalLevelStatus(latestStatus)) {
		return "Finalized";
	}
	return "Open";
}

interface MutableBudget {
	poolId: bigint;
	reservedWei: bigint;
	unencumberedWei: bigint;
	utilityTokenBalance: bigint;
	lastCreditedAt: bigint | null;
	lastDebitedAt: bigint | null;
	pausedForInsufficientFunds: boolean;
}

interface MutableClaim {
	claimId: bigint;
	poolId: bigint;
	author: Address;
	currentRevision: number;
	authorBondWei: bigint;
	pendingBondAdjustmentWei: bigint;
	bondAdjustmentEffectiveAt: bigint;
	withdrawalAvailableAt: bigint;
	operationalState: OperationalState;
	preChallengeOperationalState: OperationalState;
	adjudicationOutcome: AdjudicationOutcome;
	adjudicationSource: AdjudicationSource;
	lastResolvedAdjudicationOutcome: AdjudicationOutcome;
	lastResolvedChallengeId: bigint;
	lastResolvedRevision: number;
	confidenceIntegral: bigint;
	lastConfidenceAccrualBlock: bigint;
	createdAtBlock: bigint;
	updatedAtBlock: bigint;
}

interface MutableRevision {
	revision: number;
	targetId: Hex;
	articleBodyCid: string;
	claimManifestCid: string;
	initialEvidenceCids: readonly string[];
	revisionHistoryCid: string;
	claimTemplateVersion: number;
	evidencePolicyVersion: number;
	publishedAt: bigint;
	publishedAtBlock: bigint;
}

interface MutableQueue {
	activeChallengeId: bigint;
	queuedChallengeCount: number;
	firstQueuedChallengeId: bigint;
}

interface MutableStake {
	poolId: bigint;
	curator: Address;
	depositedTokens: bigint;
	lockedTokens: bigint;
	tickets: bigint;
	status: "Active" | "Exited";
	joinedAt: bigint;
	lastSlashedAt: bigint | null;
	roundLocks: Map<bigint, bigint>;
	missedDeadlines: bigint[];
}

interface MutableJury {
	juryId: bigint;
	poolId: bigint;
	itemId: bigint;
	kind: "Ordinary" | "Appeal";
	levelId: bigint;
	plannedSeats: number;
	poolReservedWei: bigint;
}

interface MutableRoundSettlement {
	curator: Address;
	distanceSlashedTokens: bigint;
	nonParticipationSlashedTokens: bigint;
	leakConfiscatedTokens: bigint;
	returnedTokens: bigint;
	tokenReward: bigint;
	settledSeat: Pick<
		CuratorRoundSettlement,
		"ethFeeWei" | "feeRecipient"
	> | null;
}

interface MutableRound {
	roundId: bigint;
	juryId: bigint;
	poolId: bigint;
	claimId: bigint;
	revision: number;
	targetId: Hex;
	snapshotBlock: bigint;
	commitClosesAt: bigint;
	revealClosesAt: bigint;
	proofClosesAt: bigint;
	finalizedAt: bigint | null;
	actualDraftSize: number;
	draftedSeats: Map<
		string,
		{ curator: Address; seats: number; weight: bigint }
	>;
	commitments: Map<string, { curator: Address; commitmentHash: Hex }>;
	revealedScores: Map<
		string,
		{
			curator: Address;
			reportThousandths: number;
			seats: number;
			weight: bigint;
		}
	>;
	settlements: Map<string, MutableRoundSettlement>;
	coherentCurators: Map<string, Address>;
	leakReports: Map<
		string,
		{
			violator: Address;
			reporter: Address;
			bestSeq: bigint;
			confiscatedTokens: bigint;
			redirectedEthFeeWei: bigint;
		}
	>;
	meanScore: ExactFraction | null;
	stdDevWad: bigint | null;
	relevanceScore: ExactFraction | null;
	totalDistanceSlashedTokens: bigint;
	totalNonParticipationSlashedTokens: bigint;
	totalLeakConfiscatedTokens: bigint;
	totalTokenRewardsDistributed: bigint;
	tokenRemainderToPool: bigint;
	totalEthServiceFeesWei: bigint;
	unusedEthReserveReturnedWei: bigint;
	reservedRoundRewardWei: bigint;
	poolFeeWei: bigint;
	contestFeeWei: bigint;
	storedStatus: RelevanceRoundStatus;
	cancelReason: string | null;
}

interface MutableContribution {
	contributionId: bigint;
	positionId: bigint;
	backer: Address;
	amountWei: bigint;
	intervalStart: bigint;
	intervalEnd: bigint;
	claimed: boolean;
}

interface MutablePosition {
	positionId: bigint;
	levelId: bigint;
	proposalHundredths: number;
	fundedWei: bigint;
	fullyFundedAt: bigint | null;
	payoutAllocationWei: bigint | null;
	contributionIds: bigint[];
}

interface MutableLevel {
	levelId: bigint;
	chainId: bigint;
	depth: number;
	referencedRoundId: bigint;
	scoreNumerator: bigint;
	scoreDenominator: bigint;
	issuedAt: bigint;
	admissionClosesAt: bigint;
	fundingClosesAt: bigint;
	plannedSeats: number;
	feeCeilingWei: bigint;
	positionTargetWei: bigint;
	firstFullyFundedPositionId: bigint;
	lastFullyFundedAt: bigint;
	juryId: bigint;
	juryCommittedAt: bigint;
	nextLevelId: bigint;
	cancelledAt: bigint;
	poolReservedWei: bigint;
	contestReservedWei: bigint;
	poolChargedWei: bigint;
	contestChargedWei: bigint;
	settled: boolean;
	netPotWei: bigint | null;
	dustToPoolWei: bigint | null;
	positionIds: bigint[];
	juryRoundIds: bigint[];
	issuedRoundId: bigint | null;
}

interface MutableChain {
	chainId: bigint;
	poolId: bigint;
	claimId: bigint;
	revision: number;
	targetId: Hex;
	originRoundId: bigint;
	levelIds: bigint[];
}

export interface DeploymentProjectionState {
	readonly deployment: DeploymentConfig;
	readonly pools: Map<bigint, Pool>;
	readonly budgets: Map<bigint, MutableBudget>;
	readonly claims: Map<bigint, MutableClaim>;
	readonly revisions: Map<bigint, Map<number, MutableRevision>>;
	readonly evidence: Map<bigint, EvidenceItem>;
	readonly challenges: Map<bigint, Challenge>;
	readonly disputes: Map<bigint, Dispute>;
	readonly queues: Map<bigint, MutableQueue>;
	readonly mootedClaims: Set<bigint>;
	readonly schedulerNextAt: Map<string, bigint>;
	readonly schedulerState: Map<string, string>;
	readonly stakes: Map<string, MutableStake>;
	readonly juries: Map<bigint, MutableJury>;
	readonly rounds: Map<bigint, MutableRound>;
	readonly chains: Map<bigint, MutableChain>;
	readonly latestChainByItem: Map<string, bigint>;
	readonly latestChainByRevision: Map<string, bigint>;
	readonly levels: Map<bigint, MutableLevel>;
	readonly positions: Map<bigint, MutablePosition>;
	readonly contributions: Map<bigint, MutableContribution>;
	readonly reputations: Map<string, AuthorReputation>;
	readonly budgetEntitlements: Map<string, { owner: Address; amount: bigint }>;
	readonly rewardBalances: Map<
		string,
		{ poolId: bigint; owner: Address; amount: bigint }
	>;
	readonly accuracyCredits: Map<string, { owner: Address; amount: bigint }>;
	readonly budgetReceivers: Map<string, Address>;
	readonly appealReceivers: Map<string, Address>;
	readonly reservations: Map<bigint, { poolId: bigint; amount: bigint }>;
}

export function createEmptyProjectionState(
	deployment: DeploymentConfig,
): DeploymentProjectionState {
	return {
		deployment,
		pools: new Map(),
		budgets: new Map(),
		claims: new Map(),
		revisions: new Map(),
		evidence: new Map(),
		challenges: new Map(),
		disputes: new Map(),
		queues: new Map(),
		mootedClaims: new Set(),
		schedulerNextAt: new Map(),
		schedulerState: new Map(),
		stakes: new Map(),
		juries: new Map(),
		rounds: new Map(),
		chains: new Map(),
		latestChainByItem: new Map(),
		latestChainByRevision: new Map(),
		levels: new Map(),
		positions: new Map(),
		contributions: new Map(),
		reputations: new Map(),
		budgetEntitlements: new Map(),
		rewardBalances: new Map(),
		accuracyCredits: new Map(),
		budgetReceivers: new Map(),
		appealReceivers: new Map(),
		reservations: new Map(),
	};
}

function getOrCreateBudget(
	state: DeploymentProjectionState,
	poolId: bigint,
): MutableBudget {
	let budget = state.budgets.get(poolId);
	if (budget === undefined) {
		budget = {
			poolId,
			reservedWei: ZERO_BIGINT,
			unencumberedWei: ZERO_BIGINT,
			utilityTokenBalance: ZERO_BIGINT,
			lastCreditedAt: null,
			lastDebitedAt: null,
			pausedForInsufficientFunds: false,
		};
		state.budgets.set(poolId, budget);
	}
	return budget;
}

function getOrCreateStake(
	state: DeploymentProjectionState,
	poolId: bigint,
	curator: Address,
	timestamp: bigint,
): MutableStake {
	const key = pairKey(poolId, addressKey(curator));
	let stake = state.stakes.get(key);
	if (stake === undefined) {
		stake = {
			poolId,
			curator,
			depositedTokens: ZERO_BIGINT,
			lockedTokens: ZERO_BIGINT,
			tickets: ZERO_BIGINT,
			status: "Active",
			joinedAt: timestamp,
			lastSlashedAt: null,
			roundLocks: new Map(),
			missedDeadlines: [],
		};
		state.stakes.set(key, stake);
	}
	return stake;
}

function getOrCreateSettlement(
	round: MutableRound,
	curator: Address,
): MutableRoundSettlement {
	const key = addressKey(curator);
	let entry = round.settlements.get(key);
	if (entry === undefined) {
		entry = {
			curator,
			distanceSlashedTokens: ZERO_BIGINT,
			nonParticipationSlashedTokens: ZERO_BIGINT,
			leakConfiscatedTokens: ZERO_BIGINT,
			returnedTokens: ZERO_BIGINT,
			tokenReward: ZERO_BIGINT,
			settledSeat: null,
		};
		round.settlements.set(key, entry);
	}
	return entry;
}

function addRewardBalance(
	state: DeploymentProjectionState,
	poolId: bigint,
	owner: Address,
	delta: bigint,
): void {
	const key = pairKey(poolId, addressKey(owner));
	const existing = state.rewardBalances.get(key);
	const next = (existing?.amount ?? ZERO_BIGINT) + delta;
	state.rewardBalances.set(key, {
		poolId,
		owner,
		amount: next > ZERO_BIGINT ? next : ZERO_BIGINT,
	});
}

function applyPoolRegistryEvent(
	state: DeploymentProjectionState,
	event: ContractDecodedLogEvent<"poolRegistry">,
): void {
	if (event.eventName === "PoolCreated") {
		const { poolId, createdBy, createdAt, config } = event.args;
		const relevanceParams = {
			seatSize: config.relevance.seatSize,
			roundTargetSize: Number(config.relevance.roundTargetSize),
			cadenceSeconds: BigInt(config.relevance.cadenceSeconds),
			commitWindowSeconds: BigInt(config.relevance.commitWindowSeconds),
			revealWindowSeconds: BigInt(config.relevance.revealWindowSeconds),
			proofWindowSeconds: BigInt(config.relevance.proofWindowSeconds),
			randomnessDeadlineSeconds: BigInt(
				config.relevance.randomnessDeadlineSeconds,
			),
			coherenceKWad: BigInt(config.relevance.coherenceKWad),
			epsilonSigmaWad: BigInt(config.relevance.epsilonSigmaWad),
			leakSlashMultiplier: Number(config.relevance.leakSlashMultiplier),
			ethFeePerSeatWei: BigInt(config.relevance.ethFeePerSeatWei),
			appealAdmissionSeconds: BigInt(config.relevance.appealAdmissionSeconds),
			appealFundingSeconds: BigInt(config.relevance.appealFundingSeconds),
			appealContributionMultiplierWad: BigInt(
				config.relevance.appealContributionMultiplierWad,
			),
		};
		const pool: Pool = {
			deploymentId: state.deployment.deploymentId,
			poolId,
			slug: config.slug,
			name: config.name,
			status: "Active",
			topicDescription: config.topicDescription,
			packageHash: config.packageHash,
			claimTemplate: {
				version: Number(config.claimTemplate.version),
				contentHash: config.claimTemplate.contentHash,
				cid: config.claimTemplate.cid,
			},
			evidencePolicy: {
				version: Number(config.evidencePolicy.version),
				contentHash: config.evidencePolicy.contentHash,
				cid: config.evidencePolicy.cid,
			},
			relevancePolicy: {
				version: Number(config.relevancePolicy.version),
				contentHash: config.relevancePolicy.contentHash,
				cid: config.relevancePolicy.cid,
			},
			withdrawalCooldownSeconds: BigInt(config.withdrawalCooldownSeconds),
			protocolGracePeriodSeconds: BigInt(config.protocolGracePeriodSeconds),
			challengeParams: {
				minChallengeStakeWei: BigInt(config.challenge.minChallengeStakeWei),
				challengeTaxBps: Number(config.challenge.challengeTaxBps),
				counterStakeAuthorSplitBps: Number(
					config.challenge.counterStakeAuthorSplitBps,
				),
				ddrTimeoutSeconds: BigInt(config.challenge.ddrTimeoutSeconds),
				arbitrator: config.challenge.arbitrator,
				arbitratorExtraData: config.challenge.arbitratorExtraData,
				ddrProviderId: config.challenge.ddrProviderId,
			},
			relevanceParams,
			reputationParams: {
				authorReputationDecayBpsPerEpoch: Number(
					config.reputation.authorReputationDecayBpsPerEpoch,
				),
				authorReputationDecayEpochSeconds: BigInt(
					config.reputation.authorReputationDecayEpochSeconds,
				),
				authorBustSlashBps: Number(config.reputation.authorBustSlashBps),
				authorChallengeFailedRepReward: BigInt(
					config.reputation.authorChallengeFailedRepReward,
				),
			},
			roundRewardFloorWei: deriveRoundRewardFloorWei(
				relevanceParams.roundTargetSize,
				relevanceParams.ethFeePerSeatWei,
			),
			successorPoolId: null,
			createdBy,
			createdAt,
		};
		state.pools.set(poolId, pool);
		getOrCreateBudget(state, poolId);
		return;
	}
	if (event.eventName === "PoolDiscoveryChanged") {
		const { poolId, status: statusCode, successorPoolId } = event.args;
		const existing = state.pools.get(poolId);
		if (existing === undefined) {
			return;
		}
		const status = enumName(
			poolStatusNames as readonly [PoolStatus, ...PoolStatus[]],
			statusCode,
		);
		state.pools.set(poolId, {
			...existing,
			status,
			successorPoolId: successorPoolId === ZERO_BIGINT ? null : successorPoolId,
		});
	}
}

function applyReputationEvent(
	state: DeploymentProjectionState,
	event: ContractDecodedLogEvent<"reputationLedger">,
): void {
	if (event.eventName !== "ReputationUpdated") {
		return;
	}
	const { poolId, author, balance } = event.args;
	state.reputations.set(pairKey(poolId, addressKey(author)), {
		deploymentId: state.deployment.deploymentId,
		poolId,
		author,
		repWad: balance.repWad,
		lastDecayEpoch: balance.lastDecayEpoch,
		lastUpdatedAt: balance.lastUpdatedAt,
	});
}

function applyClaimRegistryEvent(
	state: DeploymentProjectionState,
	event: ContractDecodedLogEvent<"claimRegistry">,
): void {
	if (event.eventName === "RevisionPublished") {
		const { claimId, revisionNumber: rawRevision, data } = event.args;
		const revisionNumber = Number(rawRevision);
		let claimRevisions = state.revisions.get(claimId);
		if (claimRevisions === undefined) {
			claimRevisions = new Map();
			state.revisions.set(claimId, claimRevisions);
		}
		claimRevisions.set(revisionNumber, {
			revision: revisionNumber,
			targetId: data.targetId,
			articleBodyCid: data.content.articleBodyCid,
			claimManifestCid: data.content.claimManifestCid,
			initialEvidenceCids: [...data.content.initialEvidenceCids],
			revisionHistoryCid: data.content.revisionHistoryCid,
			claimTemplateVersion: Number(data.content.claimTemplateVersion),
			evidencePolicyVersion: Number(data.content.evidencePolicyVersion),
			publishedAt: data.publishedAt,
			publishedAtBlock: data.publishedAtBlock,
		});
		return;
	}
	if (event.eventName === "ClaimUpdated") {
		const { claimId, data } = event.args;
		state.claims.set(claimId, {
			claimId,
			poolId: data.poolId,
			author: data.author,
			currentRevision: Number(data.currentRevision),
			authorBondWei: data.authorBondWei,
			pendingBondAdjustmentWei: data.pendingBondAdjustmentWei,
			bondAdjustmentEffectiveAt: data.bondAdjustmentEffectiveAt,
			withdrawalAvailableAt: data.withdrawalAvailableAt,
			operationalState: enumName(
				operationalStateNames as readonly [
					OperationalState,
					...OperationalState[],
				],
				data.operationalState,
			),
			preChallengeOperationalState: enumName(
				operationalStateNames as readonly [
					OperationalState,
					...OperationalState[],
				],
				data.preChallengeOperationalState,
			),
			adjudicationOutcome: enumName(
				adjudicationOutcomeNames as readonly [
					AdjudicationOutcome,
					...AdjudicationOutcome[],
				],
				data.adjudicationOutcome,
			),
			adjudicationSource: enumName(
				adjudicationSourceNames as readonly [
					AdjudicationSource,
					...AdjudicationSource[],
				],
				data.adjudicationSource,
			),
			lastResolvedAdjudicationOutcome: enumName(
				adjudicationOutcomeNames as readonly [
					AdjudicationOutcome,
					...AdjudicationOutcome[],
				],
				data.lastResolvedAdjudicationOutcome,
			),
			lastResolvedChallengeId: data.lastResolvedChallengeId,
			lastResolvedRevision: Number(data.lastResolvedRevision),
			confidenceIntegral: data.confidenceIntegral,
			lastConfidenceAccrualBlock: data.lastConfidenceAccrualBlock,
			createdAtBlock: data.createdAtBlock,
			updatedAtBlock: data.updatedAtBlock,
		});
	}
}

function applyChallengeManagerEvent(
	state: DeploymentProjectionState,
	event: ContractDecodedLogEvent<"challengeManager">,
): void {
	if (event.eventName === "ChallengeUpdated") {
		const { challengeId, data } = event.args;
		const status = enumName(
			challengeStatusNames as readonly [ChallengeStatus, ...ChallengeStatus[]],
			data.status,
		);
		state.challenges.set(challengeId, {
			deploymentId: state.deployment.deploymentId,
			poolId: data.poolId,
			challengeId,
			claimId: data.claimId,
			challenger: data.challenger,
			challengedProposition: data.challengedProposition,
			challengedRevision: Number(data.challengedRevision),
			challengedManifestCid: data.challengedManifestCid,
			bondAtChallengeOpenWei: data.quote.bondAtChallengeOpenWei,
			reasonType: enumName(
				reasonTypeNames as readonly [
					ChallengeReasonType,
					...ChallengeReasonType[],
				],
				data.reasonType,
			),
			counterStakeWei: data.quote.counterStakeWei,
			challengeTaxWei: data.quote.challengeTaxWei,
			arbitrationFeeWei: data.quote.arbitrationFeeWei,
			counterEvidenceId:
				data.counterEvidenceId === ZERO_BIGINT ? null : data.counterEvidenceId,
			queuePosition: Number(data.queuePosition),
			status,
			queuedAt: data.queuedAt,
			activatedAt: data.activatedAt === ZERO_BIGINT ? null : data.activatedAt,
			cancellationWindowEndsAt:
				data.cancellationWindowEndsAt === ZERO_BIGINT
					? null
					: data.cancellationWindowEndsAt,
			linkedDisputeId:
				data.linkedDisputeId === ZERO_BIGINT ? null : data.linkedDisputeId,
			outcome: enumName(
				adjudicationOutcomeNames as readonly [
					AdjudicationOutcome,
					...AdjudicationOutcome[],
				],
				data.outcome,
			),
			source: enumName(
				adjudicationSourceNames as readonly [
					AdjudicationSource,
					...AdjudicationSource[],
				],
				data.source,
			),
		});
		return;
	}
	if (event.eventName === "DisputeUpdated") {
		const { disputeId, data } = event.args;
		const rulingOutcome = enumName(
			adjudicationOutcomeNames as readonly [
				AdjudicationOutcome,
				...AdjudicationOutcome[],
			],
			data.finalRuling,
		);
		const finalRuling: FinalDisputeRuling | null =
			rulingOutcome === "Unchallenged" ? null : rulingOutcome;
		const linkedChallenge = state.challenges.get(data.challengeId);
		state.disputes.set(disputeId, {
			deploymentId: state.deployment.deploymentId,
			disputeId,
			claimId: data.claimId,
			challengeId: data.challengeId,
			ddrProviderId: data.ddrProviderId,
			arbitrator: data.arbitrator,
			externalDisputeId: data.externalDisputeId,
			metaEvidenceId: data.metaEvidenceId,
			phase: enumName(
				disputePhaseNames as readonly [DisputePhase, ...DisputePhase[]],
				data.phase,
			),
			currentRound: Number(data.currentRound),
			appealDeadline:
				data.appealDeadline === ZERO_BIGINT ? null : data.appealDeadline,
			finalRuling,
			finalizedAt: data.finalizedAt === ZERO_BIGINT ? null : data.finalizedAt,
			adjudicationSource: linkedChallenge?.source ?? "None",
		});
		return;
	}
	if (event.eventName === "EvidenceAdded") {
		const { itemId, data } = event.args;
		state.evidence.set(itemId, {
			deploymentId: state.deployment.deploymentId,
			itemId,
			claimId: data.claimId,
			challengeId: data.challengeId === ZERO_BIGINT ? null : data.challengeId,
			submittedBy: data.submittedBy,
			submittedAt: data.submittedAt,
			label: null,
			sourceClass: null,
			uriOrCid: data.evidence.uriOrCid,
			contentHash: data.evidence.contentHash,
			publishedAt: null,
			retrievedAt: null,
			authorStatement: null,
		});
		return;
	}
	if (event.eventName === "QueueUpdated") {
		const { claimId, queue } = event.args;
		state.queues.set(claimId, {
			activeChallengeId: queue.activeChallengeId,
			queuedChallengeCount: Number(queue.queuedChallengeCount),
			firstQueuedChallengeId: queue.firstQueuedChallengeId,
		});
		return;
	}
	if (event.eventName === "QueueRefunded") {
		state.mootedClaims.add(event.args.claimId);
		return;
	}
	if (event.eventName === "AccuracyCredit") {
		const { recipient, amountWei } = event.args;
		const key = addressKey(recipient);
		const prev = state.accuracyCredits.get(key)?.amount ?? ZERO_BIGINT;
		state.accuracyCredits.set(key, {
			owner: recipient,
			amount: prev + amountWei,
		});
		return;
	}
	if (event.eventName === "AccuracyWithdrawal") {
		const { recipient, amountWei } = event.args;
		const key = addressKey(recipient);
		const prev = state.accuracyCredits.get(key)?.amount ?? ZERO_BIGINT;
		const next = prev > amountWei ? prev - amountWei : ZERO_BIGINT;
		state.accuracyCredits.set(key, { owner: recipient, amount: next });
	}
}

function applyArbitratorEvent(
	state: DeploymentProjectionState,
	event: ContractDecodedLogEvent<"arbitrator">,
): void {
	if (event.eventName !== "MockPhaseChanged") {
		return;
	}
	const externalDisputeId = event.args.disputeId;
	const phase = enumName(
		disputePhaseNames as readonly [DisputePhase, ...DisputePhase[]],
		event.args.phase,
	);
	const currentRound = Number(event.args.round);
	const appealEnd = event.args.appealEnd;
	for (const [disputeId, dispute] of state.disputes.entries()) {
		const linkedChallenge = state.challenges.get(dispute.challengeId);
		if (
			dispute.externalDisputeId === externalDisputeId &&
			isAddressEqual(dispute.arbitrator, event.address) &&
			linkedChallenge?.status === "Active" &&
			dispute.finalRuling === null
		) {
			state.disputes.set(disputeId, {
				...dispute,
				phase,
				currentRound,
				appealDeadline: appealEnd === ZERO_BIGINT ? null : appealEnd,
			});
		}
	}
}

function applyPoolBudgetEvent(
	state: DeploymentProjectionState,
	event: ContractDecodedLogEvent<"poolBudgetLedger">,
): void {
	switch (event.eventName) {
		case "BudgetCredited": {
			const { poolId, unencumberedAfter } = event.args;
			const budget = getOrCreateBudget(state, poolId);
			budget.unencumberedWei = unencumberedAfter;
			budget.lastCreditedAt = event.blockTimestamp;
			return;
		}
		case "FeeReserved": {
			const { poolId, juryId, amount, unencumberedAfter } = event.args;
			const budget = getOrCreateBudget(state, poolId);
			budget.reservedWei += amount;
			budget.unencumberedWei = unencumberedAfter;
			budget.lastDebitedAt = event.blockTimestamp;
			state.reservations.set(juryId, { poolId, amount });
			return;
		}
		case "ReservationEarned": {
			const { poolId, juryId, amount } = event.args;
			const budget = getOrCreateBudget(state, poolId);
			budget.reservedWei =
				budget.reservedWei > amount ? budget.reservedWei - amount : ZERO_BIGINT;
			budget.lastDebitedAt = event.blockTimestamp;
			const held = state.reservations.get(juryId);
			if (held !== undefined) {
				held.amount = held.amount > amount ? held.amount - amount : ZERO_BIGINT;
			}
			return;
		}
		case "ReservationReleased": {
			const { poolId, juryId, amount, unencumberedAfter } = event.args;
			const budget = getOrCreateBudget(state, poolId);
			budget.reservedWei =
				budget.reservedWei > amount ? budget.reservedWei - amount : ZERO_BIGINT;
			budget.unencumberedWei = unencumberedAfter;
			const held = state.reservations.get(juryId);
			if (held !== undefined) {
				held.amount = held.amount > amount ? held.amount - amount : ZERO_BIGINT;
			}
			for (const round of state.rounds.values()) {
				if (round.juryId === juryId) {
					round.unusedEthReserveReturnedWei += amount;
				}
			}
			return;
		}
		case "OrdinaryReservationUnfunded": {
			const { poolId, unencumbered } = event.args;
			const budget = getOrCreateBudget(state, poolId);
			budget.pausedForInsufficientFunds = true;
			budget.unencumberedWei = unencumbered;
			return;
		}
		case "FundingPauseCleared": {
			getOrCreateBudget(state, event.args.poolId).pausedForInsufficientFunds =
				false;
			return;
		}
		case "FeeAssigned": {
			const { recipient, amount } = event.args;
			const key = addressKey(recipient);
			const prev = state.budgetEntitlements.get(key)?.amount ?? ZERO_BIGINT;
			state.budgetEntitlements.set(key, {
				owner: recipient,
				amount: prev + amount,
			});
			return;
		}
		case "EntitlementCollected": {
			const { owner, amount } = event.args;
			const key = addressKey(owner);
			const prev = state.budgetEntitlements.get(key)?.amount ?? ZERO_BIGINT;
			const next = prev > amount ? prev - amount : ZERO_BIGINT;
			state.budgetEntitlements.set(key, { owner, amount: next });
			return;
		}
		case "ReceivingAddressSet": {
			const { owner, receiver } = event.args;
			state.budgetReceivers.set(
				addressKey(owner),
				isAddressEqual(receiver, zeroAddress) ? owner : receiver,
			);
			return;
		}
	}
}

function debitStakeLock(
	stake: MutableStake,
	roundId: bigint,
	amount: bigint,
): void {
	stake.lockedTokens =
		stake.lockedTokens > amount ? stake.lockedTokens - amount : ZERO_BIGINT;
	const current = stake.roundLocks.get(roundId) ?? ZERO_BIGINT;
	const next = current > amount ? current - amount : ZERO_BIGINT;
	if (next === ZERO_BIGINT) {
		stake.roundLocks.delete(roundId);
	} else {
		stake.roundLocks.set(roundId, next);
	}
}

function debitStakePenalty(
	stake: MutableStake,
	amount: bigint,
	timestamp: bigint,
): void {
	stake.depositedTokens =
		stake.depositedTokens > amount
			? stake.depositedTokens - amount
			: ZERO_BIGINT;
	if (amount > ZERO_BIGINT) {
		stake.lastSlashedAt = timestamp;
	}
}

function isPositionFullyFunded(
	position: MutablePosition | undefined,
): position is MutablePosition {
	return position !== undefined && position.fullyFundedAt !== null;
}

function applyStakeLedgerEvent(
	state: DeploymentProjectionState,
	event: ContractDecodedLogEvent<"stakeLedger">,
): void {
	switch (event.eventName) {
		case "StakeDeposited": {
			const { poolId, curator, depositedAfter } = event.args;
			const key = pairKey(poolId, addressKey(curator));
			const existing = state.stakes.get(key);
			const stake = getOrCreateStake(
				state,
				poolId,
				curator,
				event.blockTimestamp,
			);
			if (existing === undefined || existing.status !== "Active") {
				stake.status = "Active";
				stake.joinedAt = event.blockTimestamp;
				stake.lastSlashedAt = null;
			}
			stake.depositedTokens = depositedAfter;
			return;
		}
		case "StakeWithdrawn": {
			const { poolId, curator, depositedAfter } = event.args;
			const stake = getOrCreateStake(
				state,
				poolId,
				curator,
				event.blockTimestamp,
			);
			stake.depositedTokens = depositedAfter;
			return;
		}
		case "StakeExited": {
			const { poolId, curator } = event.args;
			const stake = getOrCreateStake(
				state,
				poolId,
				curator,
				event.blockTimestamp,
			);
			stake.status = "Exited";
			stake.depositedTokens = ZERO_BIGINT;
			stake.lockedTokens = ZERO_BIGINT;
			stake.tickets = ZERO_BIGINT;
			stake.roundLocks.clear();
			return;
		}
		case "TicketsChanged": {
			const { poolId, curator, tickets } = event.args;
			const stake = state.stakes.get(pairKey(poolId, addressKey(curator)));
			if (stake !== undefined) {
				stake.tickets = tickets;
			}
			return;
		}
		case "SeatLocked": {
			const { poolId, roundId, curator, amount } = event.args;
			const stake = getOrCreateStake(
				state,
				poolId,
				curator,
				event.blockTimestamp,
			);
			stake.lockedTokens += amount;
			stake.roundLocks.set(
				roundId,
				(stake.roundLocks.get(roundId) ?? ZERO_BIGINT) + amount,
			);
			return;
		}
		case "LockReleased": {
			const { poolId, roundId, curator, amount } = event.args;
			const stake = state.stakes.get(pairKey(poolId, addressKey(curator)));
			if (stake !== undefined) {
				debitStakeLock(stake, roundId, amount);
			}
			const round = state.rounds.get(roundId);
			if (round !== undefined) {
				getOrCreateSettlement(round, curator).returnedTokens += amount;
			}
			return;
		}
		case "LockForfeitedToPool": {
			const { poolId, roundId, curator, amount } = event.args;
			const stake = state.stakes.get(pairKey(poolId, addressKey(curator)));
			if (stake !== undefined) {
				debitStakeLock(stake, roundId, amount);
				debitStakePenalty(stake, amount, event.blockTimestamp);
			}
			getOrCreateBudget(state, poolId).utilityTokenBalance += amount;
			const round = state.rounds.get(roundId);
			if (round !== undefined) {
				round.totalNonParticipationSlashedTokens += amount;
				getOrCreateSettlement(round, curator).nonParticipationSlashedTokens +=
					amount;
			}
			return;
		}
		case "LeakPenaltyConfiscated": {
			const { poolId, roundId, curator, fromUnlocked, fromRoundLock } =
				event.args;
			const total = fromUnlocked + fromRoundLock;
			const stake = state.stakes.get(pairKey(poolId, addressKey(curator)));
			if (stake !== undefined) {
				debitStakeLock(stake, roundId, fromRoundLock);
				debitStakePenalty(stake, total, event.blockTimestamp);
			}
			const round = state.rounds.get(roundId);
			if (round !== undefined) {
				round.totalLeakConfiscatedTokens += total;
				getOrCreateSettlement(round, curator).leakConfiscatedTokens += total;
				const leak = round.leakReports.get(addressKey(curator));
				if (leak !== undefined) {
					leak.confiscatedTokens += total;
				}
			}
			return;
		}
		case "LeakPenaltyPaid": {
			const { poolId, reporter, amount } = event.args;
			addRewardBalance(state, poolId, reporter, amount);
			return;
		}
		case "CoherencePenaltyCollected": {
			const { poolId, roundId, curator, slashed, returned } = event.args;
			const stake = state.stakes.get(pairKey(poolId, addressKey(curator)));
			if (stake !== undefined) {
				debitStakeLock(stake, roundId, slashed + returned);
				debitStakePenalty(stake, slashed, event.blockTimestamp);
			}
			const round = state.rounds.get(roundId);
			if (round !== undefined) {
				round.totalDistanceSlashedTokens += slashed;
				const settlement = getOrCreateSettlement(round, curator);
				settlement.distanceSlashedTokens += slashed;
				settlement.returnedTokens += returned;
			}
			return;
		}
		case "CoherenceRewardAssigned": {
			const { poolId, roundId, curator, amount } = event.args;
			addRewardBalance(state, poolId, curator, amount);
			const round = state.rounds.get(roundId);
			if (round !== undefined) {
				round.totalTokenRewardsDistributed += amount;
				getOrCreateSettlement(round, curator).tokenReward += amount;
			}
			return;
		}
		case "CommitteeRemainderCredited": {
			const { poolId, roundId, amount } = event.args;
			getOrCreateBudget(state, poolId).utilityTokenBalance += amount;
			const round = state.rounds.get(roundId);
			if (round !== undefined) {
				round.tokenRemainderToPool += amount;
			}
			return;
		}
		case "RewardsClaimed": {
			const { poolId, curator, amount } = event.args;
			addRewardBalance(state, poolId, curator, -amount);
			return;
		}
	}
}

function applySchedulerEvent(
	state: DeploymentProjectionState,
	event: ContractDecodedLogEvent<"ordinaryRoundScheduler">,
): void {
	if (event.eventName === "ItemQueued") {
		const { poolId, itemId, nextRelevanceRoundAt } = event.args;
		state.schedulerNextAt.set(
			pairKey(poolId, itemId),
			BigInt(nextRelevanceRoundAt),
		);
		return;
	}
	if (event.eventName === "ItemStateChanged") {
		const { poolId, itemId, state: stateCode } = event.args;
		const scheduleState = enumName(scheduleStateNames, stateCode);
		state.schedulerState.set(pairKey(poolId, itemId), scheduleState);
	}
}

function applyRelevanceEngineEvent(
	state: DeploymentProjectionState,
	event: ContractDecodedLogEvent<"relevanceEngine">,
): void {
	switch (event.eventName) {
		case "JuryOpened": {
			const {
				juryId,
				poolId,
				itemId,
				kind: kindCode,
				levelId,
				plannedSeats,
				poolReservedWei,
			} = event.args;
			const kind = enumName(
				roundKindNames as readonly [
					"Ordinary" | "Appeal",
					...("Ordinary" | "Appeal")[],
				],
				kindCode,
			);
			state.juries.set(juryId, {
				juryId,
				poolId,
				itemId,
				kind,
				levelId,
				plannedSeats: Number(plannedSeats),
				poolReservedWei,
			});
			return;
		}
		case "RoundOpened": {
			const { roundId, juryId, poolId, itemId, target, snapshotBlock } =
				event.args;
			const jury = state.juries.get(juryId);
			const round: MutableRound = {
				roundId,
				juryId,
				poolId,
				claimId: itemId,
				revision: Number(target.revision),
				targetId: target.targetId,
				snapshotBlock: BigInt(snapshotBlock),
				commitClosesAt: ZERO_BIGINT,
				revealClosesAt: ZERO_BIGINT,
				proofClosesAt: ZERO_BIGINT,
				finalizedAt: null,
				actualDraftSize: 0,
				draftedSeats: new Map(),
				commitments: new Map(),
				revealedScores: new Map(),
				settlements: new Map(),
				coherentCurators: new Map(),
				leakReports: new Map(),
				meanScore: null,
				stdDevWad: null,
				relevanceScore: null,
				totalDistanceSlashedTokens: ZERO_BIGINT,
				totalNonParticipationSlashedTokens: ZERO_BIGINT,
				totalLeakConfiscatedTokens: ZERO_BIGINT,
				totalTokenRewardsDistributed: ZERO_BIGINT,
				tokenRemainderToPool: ZERO_BIGINT,
				totalEthServiceFeesWei: ZERO_BIGINT,
				unusedEthReserveReturnedWei: ZERO_BIGINT,
				reservedRoundRewardWei: jury?.poolReservedWei ?? ZERO_BIGINT,
				poolFeeWei: ZERO_BIGINT,
				contestFeeWei: ZERO_BIGINT,
				storedStatus: "Scheduled",
				cancelReason: null,
			};
			state.rounds.set(roundId, round);
			if (jury !== undefined && jury.kind === "Appeal") {
				const level = state.levels.get(jury.levelId);
				if (level !== undefined && !level.juryRoundIds.includes(roundId)) {
					level.juryRoundIds.push(roundId);
				}
			}
			return;
		}
		case "SeatsDrawn": {
			const { roundId, curator, seats, lockedWeight } = event.args;
			const round = state.rounds.get(roundId);
			if (round === undefined) {
				return;
			}
			round.draftedSeats.set(addressKey(curator), {
				curator,
				seats: Number(seats),
				weight: lockedWeight,
			});
			return;
		}
		case "RoundDrafted": {
			const {
				roundId,
				drawnSeats,
				commitDeadline,
				revealDeadline,
				proofCutoff,
			} = event.args;
			const round = state.rounds.get(roundId);
			if (round === undefined) {
				return;
			}
			round.actualDraftSize = Number(drawnSeats);
			round.commitClosesAt = BigInt(commitDeadline);
			round.revealClosesAt = BigInt(revealDeadline);
			round.proofClosesAt = BigInt(proofCutoff);
			round.storedStatus = "CommitOpen";
			return;
		}
		case "Committed": {
			const { roundId, curator, commitment } = event.args;
			const round = state.rounds.get(roundId);
			if (round === undefined) {
				return;
			}
			round.commitments.set(addressKey(curator), {
				curator,
				commitmentHash: commitment,
			});
			return;
		}
		case "Revealed": {
			const {
				roundId,
				curator,
				seats: rawSeats,
				reportThousandths,
			} = event.args;
			const round = state.rounds.get(roundId);
			if (round === undefined) {
				return;
			}
			const seats = Number(rawSeats);
			const pool = state.pools.get(round.poolId);
			const seatSize = pool?.relevanceParams.seatSize ?? ZERO_BIGINT;
			round.revealedScores.set(addressKey(curator), {
				curator,
				reportThousandths: Number(reportThousandths),
				seats,
				weight: BigInt(seats) * seatSize,
			});
			return;
		}
		case "LeakProofAccepted": {
			const { roundId, accused, reporter, registrationSeq } = event.args;
			const round = state.rounds.get(roundId);
			if (round === undefined) {
				return;
			}
			const key = addressKey(accused);
			const existing = round.leakReports.get(key);
			if (existing === undefined) {
				round.leakReports.set(key, {
					violator: accused,
					reporter,
					bestSeq: registrationSeq,
					confiscatedTokens: ZERO_BIGINT,
					redirectedEthFeeWei: ZERO_BIGINT,
				});
			} else if (registrationSeq < existing.bestSeq) {
				existing.bestSeq = registrationSeq;
				existing.reporter = reporter;
			}
			return;
		}
		case "RulingIssued": {
			const {
				roundId,
				validSeats,
				weightedReportSum,
				weightedSquareSum,
				feeWei,
				poolFeeWei,
				contestFeeWei,
			} = event.args;
			const round = state.rounds.get(roundId);
			if (round === undefined) {
				return;
			}
			const score: ExactFraction = {
				numerator: weightedReportSum,
				denominator: reportMeanDenominator(validSeats),
			};
			round.storedStatus = "Finalized";
			round.finalizedAt = event.blockTimestamp;
			round.meanScore = score;
			round.relevanceScore = score;
			round.stdDevWad = computeStdDevWad(
				validSeats,
				weightedReportSum,
				weightedSquareSum,
			);
			round.totalEthServiceFeesWei = feeWei;
			round.poolFeeWei = poolFeeWei;
			round.contestFeeWei = contestFeeWei;
			const jury = state.juries.get(round.juryId);
			if (jury !== undefined && jury.kind === "Appeal") {
				const level = state.levels.get(jury.levelId);
				if (level !== undefined) {
					level.poolChargedWei = round.poolFeeWei;
					level.contestChargedWei = round.contestFeeWei;
				}
			}
			return;
		}
		case "RoundCancelled": {
			const { roundId, reason: reasonCode } = event.args;
			const round = state.rounds.get(roundId);
			if (round === undefined) {
				return;
			}
			const reason = enumName(cancelReasonNames, reasonCode);
			round.storedStatus = "Cancelled";
			round.cancelReason = reason === "None" ? null : reason;
			return;
		}
		case "SeatSettled": {
			const { roundId, curator, feeRecipient, feeWei } = event.args;
			const round = state.rounds.get(roundId);
			if (round === undefined) {
				return;
			}
			const settlement = getOrCreateSettlement(round, curator);
			settlement.settledSeat = { ethFeeWei: feeWei, feeRecipient };
			if (!isAddressEqual(feeRecipient, curator)) {
				const leak = round.leakReports.get(addressKey(curator));
				if (leak !== undefined) {
					leak.redirectedEthFeeWei = feeWei;
				}
			}
			return;
		}
		case "CommitteeGraded": {
			const { roundId, coherent, curator } = event.args;
			const round = state.rounds.get(roundId);
			if (round === undefined) {
				return;
			}
			if (coherent) {
				round.coherentCurators.set(addressKey(curator), curator);
			}
			return;
		}
		case "NonParticipation": {
			const { poolId, curator, revealDeadline } = event.args;
			const stake = state.stakes.get(pairKey(poolId, addressKey(curator)));
			if (stake !== undefined) {
				stake.missedDeadlines.push(BigInt(revealDeadline));
			}
			return;
		}
	}
}

function applyAppealChainsEvent(
	state: DeploymentProjectionState,
	event: ContractDecodedLogEvent<"appealChains">,
): void {
	switch (event.eventName) {
		case "ChainOpened": {
			const {
				chainId,
				poolId,
				itemId: claimId,
				revision: rawRevision,
				targetId,
				originRoundId,
			} = event.args;
			const revision = Number(rawRevision);
			state.chains.set(chainId, {
				chainId,
				poolId,
				claimId,
				revision,
				targetId,
				originRoundId,
				levelIds: [],
			});
			state.latestChainByItem.set(pairKey(poolId, claimId), chainId);
			state.latestChainByRevision.set(
				revisionKey(poolId, claimId, revision),
				chainId,
			);
			return;
		}
		case "LevelOpened": {
			const {
				levelId,
				chainId,
				depth,
				referencedRoundId,
				scoreNumerator,
				scoreDenominator,
				issuedAt,
				admissionClosesAt,
				fundingClosesAt,
				plannedSeats,
				feeCeilingWei,
				positionTargetWei,
			} = event.args;
			const level: MutableLevel = {
				levelId,
				chainId,
				depth: Number(depth),
				referencedRoundId,
				scoreNumerator,
				scoreDenominator,
				issuedAt: BigInt(issuedAt),
				admissionClosesAt: BigInt(admissionClosesAt),
				fundingClosesAt: BigInt(fundingClosesAt),
				plannedSeats: Number(plannedSeats),
				feeCeilingWei,
				positionTargetWei,
				firstFullyFundedPositionId: ZERO_BIGINT,
				lastFullyFundedAt: ZERO_BIGINT,
				juryId: ZERO_BIGINT,
				juryCommittedAt: ZERO_BIGINT,
				nextLevelId: ZERO_BIGINT,
				cancelledAt: ZERO_BIGINT,
				poolReservedWei: ZERO_BIGINT,
				contestReservedWei: ZERO_BIGINT,
				poolChargedWei: ZERO_BIGINT,
				contestChargedWei: ZERO_BIGINT,
				settled: false,
				netPotWei: null,
				dustToPoolWei: null,
				positionIds: [],
				juryRoundIds: [],
				issuedRoundId: null,
			};
			state.levels.set(levelId, level);
			const chain = state.chains.get(chainId);
			if (chain !== undefined) {
				chain.levelIds.push(levelId);
			}
			return;
		}
		case "PositionAdmitted": {
			const { positionId, levelId, proposalHundredths } = event.args;
			state.positions.set(positionId, {
				positionId,
				levelId,
				proposalHundredths: Number(proposalHundredths),
				fundedWei: ZERO_BIGINT,
				fullyFundedAt: null,
				payoutAllocationWei: null,
				contributionIds: [],
			});
			const level = state.levels.get(levelId);
			if (level !== undefined) {
				level.positionIds.push(positionId);
			}
			return;
		}
		case "ContributionAccepted": {
			const {
				contributionId,
				positionId,
				acceptedWei,
				backer,
				intervalStart,
				intervalEnd,
			} = event.args;
			state.contributions.set(contributionId, {
				contributionId,
				positionId,
				backer,
				amountWei: acceptedWei,
				intervalStart,
				intervalEnd,
				claimed: false,
			});
			const position = state.positions.get(positionId);
			if (position !== undefined) {
				position.fundedWei += acceptedWei;
				position.contributionIds.push(contributionId);
			}
			return;
		}
		case "PositionFullyFunded": {
			const { positionId, levelId, fundedAt: rawFundedAt } = event.args;
			const fundedAt = BigInt(rawFundedAt);
			const position = state.positions.get(positionId);
			if (position !== undefined) {
				position.fullyFundedAt = fundedAt;
			}
			const level = state.levels.get(levelId);
			if (level !== undefined) {
				level.lastFullyFundedAt = fundedAt;
				if (level.firstFullyFundedPositionId === ZERO_BIGINT) {
					level.firstFullyFundedPositionId = positionId;
				}
			}
			return;
		}
		case "AppealJuryCommitted": {
			const { levelId, juryId, poolReservedWei, potReservedWei } = event.args;
			const level = state.levels.get(levelId);
			if (level === undefined) {
				return;
			}
			level.juryId = juryId;
			level.juryCommittedAt = event.blockTimestamp;
			level.poolReservedWei = poolReservedWei;
			level.contestReservedWei = potReservedWei;
			return;
		}
		case "AppealRulingRecorded": {
			const { levelId, nextLevelId, roundId, contestFeeShareWei } = event.args;
			const level = state.levels.get(levelId);
			if (level === undefined) {
				return;
			}
			level.nextLevelId = nextLevelId;
			level.issuedRoundId = roundId;
			level.contestChargedWei = contestFeeShareWei;
			return;
		}
		case "LevelOutcomeRecorded": {
			const {
				levelId,
				status: statusCode,
				effectiveAt: rawEffectiveAt,
			} = event.args;
			const level = state.levels.get(levelId);
			if (level === undefined) {
				return;
			}
			const statusName = enumName(levelStatusNames, statusCode);
			const mapped = mapSolidityLevelStatus(statusName);
			if (mapped === "CancelledByExit") {
				level.cancelledAt = BigInt(rawEffectiveAt);
			}
			return;
		}
		case "PositionAllocated": {
			const { positionId, allocationWei } = event.args;
			const position = state.positions.get(positionId);
			if (position !== undefined) {
				position.payoutAllocationWei = allocationWei;
			}
			return;
		}
		case "LevelSettled": {
			const { levelId, netPotWei, roundingRemainderWei } = event.args;
			const level = state.levels.get(levelId);
			if (level !== undefined) {
				level.settled = true;
				level.netPotWei = netPotWei;
				level.dustToPoolWei = roundingRemainderWei;
			}
			return;
		}
		case "EntitlementCollected": {
			const contribution = state.contributions.get(event.args.contributionId);
			if (contribution !== undefined) {
				contribution.claimed = true;
			}
			return;
		}
		case "ReceivingAddressSet": {
			const { recipient, receiver } = event.args;
			state.appealReceivers.set(
				addressKey(recipient),
				isAddressEqual(receiver, zeroAddress) ? recipient : receiver,
			);
			return;
		}
	}
}

export function applyProjectedEvent(
	state: DeploymentProjectionState,
	event: DecodedLogEvent,
): void {
	switch (event.contract) {
		case "poolRegistry":
			applyPoolRegistryEvent(state, event);
			return;
		case "reputationLedger":
			applyReputationEvent(state, event);
			return;
		case "claimRegistry":
			applyClaimRegistryEvent(state, event);
			return;
		case "challengeManager":
			applyChallengeManagerEvent(state, event);
			return;
		case "arbitrator":
			applyArbitratorEvent(state, event);
			return;
		case "poolBudgetLedger":
			applyPoolBudgetEvent(state, event);
			return;
		case "stakeLedger":
			applyStakeLedgerEvent(state, event);
			return;
		case "ordinaryRoundScheduler":
			applySchedulerEvent(state, event);
			return;
		case "relevanceEngine":
			applyRelevanceEngineEvent(state, event);
			return;
		case "appealChains":
			applyAppealChainsEvent(state, event);
			return;
		default: {
			const unhandled: never = event;
			throw new Error(`Unhandled contract event: ${String(unhandled)}`);
		}
	}
}

function latestChainLevel(
	state: DeploymentProjectionState,
	chain: MutableChain,
): MutableLevel | undefined {
	const latestLevelId = chain.levelIds.at(-1);
	if (latestLevelId === undefined) {
		return undefined;
	}
	return state.levels.get(latestLevelId);
}

function evaluateLevelStatus(
	state: DeploymentProjectionState,
	level: MutableLevel,
	asOfTimestamp: bigint,
): { readonly status: AppealLevelStatus; readonly effectiveAt: bigint } {
	if (level.cancelledAt !== ZERO_BIGINT) {
		return { status: "CancelledByExit", effectiveAt: level.cancelledAt };
	}
	if (asOfTimestamp < level.admissionClosesAt) {
		return { status: "Admitting", effectiveAt: level.issuedAt };
	}
	const admittedCount = level.positionIds.length;
	if (admittedCount === 0) {
		return { status: "FinalNoProposal", effectiveAt: level.admissionClosesAt };
	}
	let fullyFundedCount = 0;
	for (const positionId of level.positionIds) {
		if (isPositionFullyFunded(state.positions.get(positionId))) {
			fullyFundedCount += 1;
		}
	}
	const outcomesKnownAt =
		fullyFundedCount === admittedCount
			? maxBigInt(level.admissionClosesAt, level.lastFullyFundedAt)
			: level.fundingClosesAt;
	if (asOfTimestamp < outcomesKnownAt) {
		return { status: "Funding", effectiveAt: level.admissionClosesAt };
	}
	if (fullyFundedCount === 0) {
		return { status: "FinalUnfunded", effectiveAt: outcomesKnownAt };
	}
	if (fullyFundedCount < CONTESTED_POSITION_COUNT) {
		return { status: "FinalForfeiture", effectiveAt: outcomesKnownAt };
	}
	if (level.nextLevelId !== ZERO_BIGINT) {
		const nextLevel = state.levels.get(level.nextLevelId);
		return {
			status: "Adjudicated",
			effectiveAt: nextLevel?.issuedAt ?? outcomesKnownAt,
		};
	}
	if (level.juryCommittedAt !== ZERO_BIGINT) {
		return { status: "JuryActive", effectiveAt: level.juryCommittedAt };
	}
	return { status: "ContestedAwaitingJury", effectiveAt: outcomesKnownAt };
}

interface EvaluatedChainScore {
	readonly score: ExactFraction;
	readonly origin: ScoreOrigin;
	readonly adoptedRoundId: bigint | null;
	readonly latestStatus: AppealLevelStatus;
	readonly isFinal: boolean;
	readonly finalizedAt: bigint | null;
	readonly terminalAdjudicatedRoundId: bigint | null;
}

function evaluateChainScore(
	state: DeploymentProjectionState,
	chain: MutableChain,
	asOfTimestamp: bigint,
): EvaluatedChainScore | null {
	const latestLevel = latestChainLevel(state, chain);
	if (latestLevel === undefined) {
		return null;
	}
	const { status, effectiveAt } = evaluateLevelStatus(
		state,
		latestLevel,
		asOfTimestamp,
	);
	const isFinal = isChainTerminalLevelStatus(status);
	if (status === "FinalForfeiture") {
		const winner = state.positions.get(latestLevel.firstFullyFundedPositionId);
		const proposal = winner?.proposalHundredths ?? 0;
		return {
			score: {
				numerator: BigInt(proposal),
				denominator: BigInt(PROPOSAL_GRID),
			},
			origin: "Forfeiture",
			adoptedRoundId: null,
			latestStatus: status,
			isFinal,
			finalizedAt: effectiveAt,
			terminalAdjudicatedRoundId: latestLevel.referencedRoundId,
		};
	}
	return {
		score: {
			numerator: latestLevel.scoreNumerator,
			denominator: latestLevel.scoreDenominator,
		},
		origin: "Jury",
		adoptedRoundId: latestLevel.referencedRoundId,
		latestStatus: status,
		isFinal,
		finalizedAt: isFinal ? effectiveAt : null,
		terminalAdjudicatedRoundId: latestLevel.referencedRoundId,
	};
}

function computeOrdinaryRoundHold(
	state: DeploymentProjectionState,
	evaluatedChains: ReadonlyMap<bigint, EvaluatedChainScore>,
	poolId: bigint,
	claimId: bigint,
): { readonly held: boolean; readonly eligibleAt: bigint } {
	const chainId = state.latestChainByItem.get(pairKey(poolId, claimId));
	if (chainId === undefined) {
		return { held: false, eligibleAt: ZERO_BIGINT };
	}
	const chain = state.chains.get(chainId);
	const evaluated = evaluatedChains.get(chainId);
	const pool = state.pools.get(poolId);
	if (chain === undefined || evaluated === undefined || pool === undefined) {
		return { held: false, eligibleAt: ZERO_BIGINT };
	}
	const cadence = pool.relevanceParams.cadenceSeconds;
	if (!evaluated.isFinal) {
		const latestLevel = latestChainLevel(state, chain);
		const admissionClosesAt = latestLevel?.admissionClosesAt ?? ZERO_BIGINT;
		return { held: true, eligibleAt: admissionClosesAt + cadence };
	}
	const clearedAt = evaluated.finalizedAt ?? ZERO_BIGINT;
	return { held: false, eligibleAt: clearedAt + cadence };
}

function evaluateRoundStatus(
	round: MutableRound,
	asOfTimestamp: bigint,
): RelevanceRoundStatus {
	if (round.storedStatus !== "CommitOpen") {
		return round.storedStatus;
	}
	if (asOfTimestamp < round.commitClosesAt) {
		return "CommitOpen";
	}
	if (asOfTimestamp < round.revealClosesAt) {
		return "RevealOpen";
	}
	return "Scoring";
}

function computeLevelAllocations(
	state: DeploymentProjectionState,
	level: MutableLevel,
	terminalScore: ExactFraction,
): {
	readonly allocationsByPosition: ReadonlyMap<bigint, bigint>;
	readonly netPotWei: bigint;
	readonly remainderWei: bigint;
} {
	const includedPositions: MutablePosition[] = [];
	for (const positionId of level.positionIds) {
		const position = state.positions.get(positionId);
		if (isPositionFullyFunded(position)) {
			includedPositions.push(position);
		}
	}
	const grossPotWei =
		BigInt(includedPositions.length) * level.positionTargetWei;
	const netPotWei =
		grossPotWei > level.contestChargedWei
			? grossPotWei - level.contestChargedWei
			: ZERO_BIGINT;
	const distances = includedPositions.map((position) =>
		scaledAppealDistance(
			position.proposalHundredths,
			terminalScore.numerator,
			terminalScore.denominator,
		),
	);
	const { allocations, remainderWei } = inverseDistanceAllocations(
		netPotWei,
		distances,
	);
	const allocationsByPosition = new Map<bigint, bigint>();
	for (let index = 0; index < includedPositions.length; index += 1) {
		const position = includedPositions[index];
		const allocation = allocations[index];
		if (position !== undefined && allocation !== undefined) {
			allocationsByPosition.set(
				position.positionId,
				level.settled && position.payoutAllocationWei !== null
					? position.payoutAllocationWei
					: allocation,
			);
		}
	}
	return {
		allocationsByPosition,
		netPotWei: level.netPotWei ?? netPotWei,
		remainderWei: level.dustToPoolWei ?? remainderWei,
	};
}

export interface MaterializeOptions {
	readonly indexerId?: string;
	readonly asOfBlock: bigint;
	readonly asOfTimestamp: bigint;
}

export function materializeDeploymentDataset(
	state: DeploymentProjectionState,
	options: MaterializeOptions,
): InMemoryDataset {
	const deploymentId = state.deployment.deploymentId;
	const { asOfBlock, asOfTimestamp } = options;

	const pools = Array.from(state.pools.values()).sort((a, b) =>
		a.poolId < b.poolId ? -1 : a.poolId > b.poolId ? 1 : 0,
	);

	const budgets: PoolBudget[] = Array.from(state.budgets.values()).map(
		(budget) => ({
			deploymentId,
			poolId: budget.poolId,
			balanceWei: budgetBalanceWei(budget),
			reservedWei: budget.reservedWei,
			unencumberedWei: budget.unencumberedWei,
			utilityTokenBalance: budget.utilityTokenBalance,
			lastCreditedAt: budget.lastCreditedAt,
			lastDebitedAt: budget.lastDebitedAt,
			pausedForInsufficientFunds: budget.pausedForInsufficientFunds,
		}),
	);

	const queuedIdsByClaim = new Map<bigint, bigint[]>();
	for (const challenge of state.challenges.values()) {
		if (
			challenge.status === "Queued" &&
			!state.mootedClaims.has(challenge.claimId)
		) {
			const list = queuedIdsByClaim.get(challenge.claimId);
			if (list !== undefined) {
				list.push(challenge.challengeId);
			} else {
				queuedIdsByClaim.set(challenge.claimId, [challenge.challengeId]);
			}
		}
	}
	const liveQueuePositions = new Map<bigint, number>();
	for (const ids of queuedIdsByClaim.values()) {
		ids.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
		for (let i = 0; i < ids.length; i += 1) {
			const id = ids[i];
			if (id !== undefined) {
				liveQueuePositions.set(id, i + 1);
			}
		}
	}

	const challenges: Challenge[] = Array.from(state.challenges.values()).map(
		(challenge) => {
			if (
				state.mootedClaims.has(challenge.claimId) &&
				challenge.status === "Queued"
			) {
				return {
					...challenge,
					status: "Refunded",
					queuePosition: 0,
				};
			}
			if (challenge.status === "Queued") {
				return {
					...challenge,
					queuePosition:
						liveQueuePositions.get(challenge.challengeId) ??
						challenge.queuePosition,
				};
			}
			return challenge;
		},
	);
	const challengeById = new Map<bigint, Challenge>(
		challenges.map((challenge) => [challenge.challengeId, challenge]),
	);

	const disputes: Dispute[] = Array.from(state.disputes.values()).map(
		(dispute) => ({
			...dispute,
			adjudicationSource:
				challengeById.get(dispute.challengeId)?.source ??
				dispute.adjudicationSource,
		}),
	);

	const rounds: RelevanceRound[] = Array.from(state.rounds.values())
		.sort((a, b) =>
			a.roundId < b.roundId ? -1 : a.roundId > b.roundId ? 1 : 0,
		)
		.map((round) => {
			const jury = state.juries.get(round.juryId);
			const pool = state.pools.get(round.poolId);
			const isAppeal = jury?.kind === "Appeal";
			const appealLevelRecord =
				isAppeal && jury !== undefined
					? state.levels.get(jury.levelId)
					: undefined;
			return {
				deploymentId,
				roundId: round.roundId,
				poolId: round.poolId,
				claimId: round.claimId,
				revision: round.revision,
				targetId: round.targetId,
				isAppeal,
				appealChainId: appealLevelRecord?.chainId ?? null,
				appealLevel: appealLevelRecord?.depth ?? null,
				snapshotBlock: round.snapshotBlock,
				targetRoundSize:
					jury?.plannedSeats ?? pool?.relevanceParams.roundTargetSize ?? 0,
				actualDraftSize: round.actualDraftSize,
				draftedCurators: Array.from(round.draftedSeats.values()),
				commitments: Array.from(round.commitments.values()),
				commitClosesAt: round.commitClosesAt,
				revealClosesAt: round.revealClosesAt,
				proofClosesAt: round.proofClosesAt,
				finalizedAt: round.finalizedAt,
				revealedScores: Array.from(round.revealedScores.values()),
				settlements: Array.from(round.settlements.values()).flatMap(
					({ settledSeat, ...totals }) =>
						settledSeat === null ? [] : [{ ...totals, ...settledSeat }],
				),
				meanScore: round.meanScore,
				stdDevWad: round.stdDevWad,
				epsilonSigmaWad: pool?.relevanceParams.epsilonSigmaWad ?? ZERO_BIGINT,
				coherentCurators: Array.from(round.coherentCurators.values()),
				preRevealLeakReports: Array.from(round.leakReports.values()).map(
					(leak) => ({
						violator: leak.violator,
						reporter: leak.reporter,
						confiscatedTokens: leak.confiscatedTokens,
						redirectedEthFeeWei: leak.redirectedEthFeeWei,
					}),
				),
				relevanceScore: round.relevanceScore,
				slashSummary: {
					totalDistanceSlashedTokens: round.totalDistanceSlashedTokens,
					totalNonParticipationSlashedTokens:
						round.totalNonParticipationSlashedTokens,
					totalLeakConfiscatedTokens: round.totalLeakConfiscatedTokens,
				},
				rewardSummary: {
					totalTokenRewardsDistributed: round.totalTokenRewardsDistributed,
					tokenRemainderToPool: round.tokenRemainderToPool,
					totalEthServiceFeesWei: round.totalEthServiceFeesWei,
					unusedEthReserveReturnedWei: round.unusedEthReserveReturnedWei,
				},
				reservedRoundRewardWei: round.reservedRoundRewardWei,
				status: evaluateRoundStatus(round, asOfTimestamp),
				cancelReason: round.cancelReason,
			};
		});

	const finalizedRoundsByRevision = new Map<string, number>();
	for (const round of rounds) {
		if (round.status === "Finalized") {
			const key = revisionKey(round.poolId, round.claimId, round.revision);
			finalizedRoundsByRevision.set(
				key,
				(finalizedRoundsByRevision.get(key) ?? 0) + 1,
			);
		}
	}

	const entitlements: Entitlement[] = [];
	const appealChains: AppealChain[] = [];

	const sortedChains = Array.from(state.chains.values()).sort((a, b) =>
		a.chainId < b.chainId ? -1 : a.chainId > b.chainId ? 1 : 0,
	);
	const evaluatedChains = new Map<bigint, EvaluatedChainScore>();

	for (const chain of sortedChains) {
		const evaluated = evaluateChainScore(state, chain, asOfTimestamp);
		if (evaluated === null) {
			continue;
		}
		evaluatedChains.set(chain.chainId, evaluated);
		const materializedLevels: AppealLevel[] = [];

		for (const levelId of chain.levelIds) {
			const level = state.levels.get(levelId);
			if (level === undefined) {
				continue;
			}
			const { status } = evaluateLevelStatus(state, level, asOfTimestamp);
			const canComputePayouts = status === "Adjudicated" && evaluated.isFinal;
			const computedAllocations = canComputePayouts
				? computeLevelAllocations(state, level, evaluated.score)
				: null;

			const isOpenLevel = mapLevelOutcome(status) === "Open";
			const positions: AppealPosition[] = [];
			for (const positionId of level.positionIds) {
				const position = state.positions.get(positionId);
				if (position === undefined) {
					continue;
				}
				const fullyFunded = isPositionFullyFunded(position);
				const contestedPosition = fullyFunded && isContestedLevelStatus(status);
				const payoutAllocationWei =
					contestedPosition && computedAllocations !== null
						? (computedAllocations.allocationsByPosition.get(positionId) ??
							ZERO_BIGINT)
						: position.payoutAllocationWei;

				const contributions: AppealContribution[] = [];
				for (const contributionId of position.contributionIds) {
					const contribution = state.contributions.get(contributionId);
					if (contribution === undefined) {
						continue;
					}
					let entitlementKind: "EthAppealPayout" | "EthAppealRefund" | null =
						null;
					let entitlementWei: bigint | null = null;

					if (!isOpenLevel) {
						if (!contestedPosition) {
							entitlementKind = "EthAppealRefund";
							entitlementWei = contribution.amountWei;
						} else if (canComputePayouts && payoutAllocationWei !== null) {
							entitlementKind = "EthAppealPayout";
							entitlementWei = cumulativeContributionShare(
								payoutAllocationWei,
								contribution.intervalStart,
								contribution.intervalEnd,
								level.positionTargetWei,
							);
						}
					}

					contributions.push({
						contributionId: contribution.contributionId,
						backer: contribution.backer,
						amountWei: contribution.amountWei,
						intervalStart: contribution.intervalStart,
						intervalEnd: contribution.intervalEnd,
						claimed: contribution.claimed,
						entitlementWei,
					});

					if (
						entitlementKind !== null &&
						entitlementWei !== null &&
						entitlementWei > ZERO_BIGINT
					) {
						const receiver =
							state.appealReceivers.get(addressKey(contribution.backer)) ??
							contribution.backer;
						entitlements.push({
							deploymentId,
							...appealEntitlementIds(contribution.contributionId),
							kind: entitlementKind,
							asset: "ETH",
							owner: contribution.backer,
							currentReceiver: receiver,
							amount: entitlementWei,
							claimable: !contribution.claimed,
							claimed: contribution.claimed,
						});
					}
				}

				positions.push({
					positionId: position.positionId,
					proposedScoreHundredths: position.proposalHundredths,
					proposedScore: {
						numerator: BigInt(position.proposalHundredths),
						denominator: BigInt(PROPOSAL_GRID),
					},
					fundedWei: position.fundedWei,
					targetWei: level.positionTargetWei,
					fullyFunded,
					cancelled:
						status === "CancelledByExit" || (!fullyFunded && !isOpenLevel),
					payoutAllocationWei,
					contributions,
				});
			}

			materializedLevels.push({
				levelId: level.levelId,
				level: level.depth,
				levelStatus: status,
				referencedRoundId: level.referencedRoundId,
				plannedJurySize: level.plannedSeats,
				maxFeeWei: level.feeCeilingWei,
				positionTargetWei: level.positionTargetWei,
				admissionClosesAt: level.admissionClosesAt,
				fundingClosesAt: level.fundingClosesAt,
				poolReservedWei: level.poolReservedWei,
				contestReservedWei: level.contestReservedWei,
				poolChargedWei: level.poolChargedWei,
				contestChargedWei: level.contestChargedWei,
				netPotWei: computedAllocations?.netPotWei ?? level.netPotWei,
				dustToPoolWei: computedAllocations?.remainderWei ?? level.dustToPoolWei,
				positions,
				juryRoundIds: [...level.juryRoundIds],
				issuedRoundId: level.issuedRoundId,
				outcome: mapLevelOutcome(status),
			});
		}

		appealChains.push({
			deploymentId,
			chainId: chain.chainId,
			poolId: chain.poolId,
			claimId: chain.claimId,
			revision: chain.revision,
			targetId: chain.targetId,
			originRoundId: chain.originRoundId,
			status: deriveChainStatus(evaluated.latestStatus),
			terminalScore: evaluated.isFinal ? evaluated.score : null,
			terminalScoreOrigin: evaluated.isFinal ? evaluated.origin : null,
			terminalAdjudicatedRoundId: evaluated.isFinal
				? evaluated.terminalAdjudicatedRoundId
				: null,
			finalizedAt: evaluated.finalizedAt,
			levels: materializedLevels,
		});
	}

	for (const entry of state.budgetEntitlements.values()) {
		if (entry.amount <= ZERO_BIGINT) {
			continue;
		}
		const lower = addressKey(entry.owner);
		const receiver = state.budgetReceivers.get(lower) ?? entry.owner;
		entitlements.push({
			deploymentId,
			...juryFeeEntitlementIds(entry.owner),
			kind: "EthJuryFee",
			asset: "ETH",
			owner: entry.owner,
			currentReceiver: receiver,
			amount: entry.amount,
			claimable: true,
			claimed: false,
		});
	}

	for (const entry of state.rewardBalances.values()) {
		if (entry.amount <= ZERO_BIGINT) {
			continue;
		}
		const lower = addressKey(entry.owner);
		entitlements.push({
			deploymentId,
			entitlementId: `utility-token-reward:${entry.poolId.toString()}:${lower}`,
			kind: "UtilityTokenReward",
			asset: "UTILITY_TOKEN",
			owner: entry.owner,
			currentReceiver: entry.owner,
			amount: entry.amount,
			claimable: true,
			claimed: false,
			sourceId: `pool:${entry.poolId.toString()}`,
		});
	}

	for (const entry of state.accuracyCredits.values()) {
		if (entry.amount <= ZERO_BIGINT) {
			continue;
		}
		const lower = addressKey(entry.owner);
		entitlements.push({
			deploymentId,
			entitlementId: `accuracy-credit:${lower}`,
			kind: "AccuracyCredit",
			asset: "ETH",
			owner: entry.owner,
			currentReceiver: entry.owner,
			amount: entry.amount,
			claimable: true,
			claimed: false,
			sourceId: `challenge-manager:${lower}`,
		});
	}

	const claims: Claim[] = Array.from(state.claims.values())
		.sort((a, b) =>
			a.claimId < b.claimId ? -1 : a.claimId > b.claimId ? 1 : 0,
		)
		.map((raw) => {
			const revMap = state.revisions.get(raw.claimId);
			const sortedRevs = revMap
				? Array.from(revMap.values()).sort((a, b) => a.revision - b.revision)
				: [];
			const revisions: ClaimRevision[] = sortedRevs.map((rev) => {
				const key = revisionKey(raw.poolId, raw.claimId, rev.revision);
				const chainId = state.latestChainByRevision.get(key);
				const evaluated =
					chainId !== undefined ? evaluatedChains.get(chainId) : undefined;
				return {
					revision: rev.revision,
					targetId: rev.targetId,
					articleBodyCid: rev.articleBodyCid,
					claimManifestCid: rev.claimManifestCid,
					initialEvidenceCids: rev.initialEvidenceCids,
					revisionHistoryCid: rev.revisionHistoryCid,
					claimTemplateVersion: rev.claimTemplateVersion,
					evidencePolicyVersion: rev.evidencePolicyVersion,
					publishedAt: rev.publishedAt,
					publishedAtBlock: rev.publishedAtBlock,
					adoptedScore: evaluated?.score ?? null,
					adoptedScoreOrigin: evaluated?.origin ?? null,
					adoptedRoundId: evaluated?.adoptedRoundId ?? null,
					finalizedRoundCount: finalizedRoundsByRevision.get(key) ?? 0,
				};
			});

			const currentRev = revisions.find(
				(rev) => rev.revision === raw.currentRevision,
			);
			const confidenceAccrualState = mapConfidenceAccrualState(
				raw.operationalState,
			);
			const confidence = evaluateConfidenceAtBlock(
				{
					confidenceIntegral: raw.confidenceIntegral,
					lastConfidenceAccrualBlock: raw.lastConfidenceAccrualBlock,
					authorBondWei: raw.authorBondWei,
					operationalState: raw.operationalState,
					confidenceAccrualState,
				},
				asOfBlock,
			);

			const queue = state.queues.get(raw.claimId);
			const schedKey = pairKey(raw.poolId, raw.claimId);
			let effectiveSchedulerState = state.schedulerState.get(schedKey);
			let effectiveSchedulerAt =
				state.schedulerNextAt.get(schedKey) ?? ZERO_BIGINT;
			if (
				effectiveSchedulerState === "Queued" ||
				effectiveSchedulerState === "AwaitingHold"
			) {
				const hold = computeOrdinaryRoundHold(
					state,
					evaluatedChains,
					raw.poolId,
					raw.claimId,
				);
				if (!hold.held) {
					effectiveSchedulerState = "Queued";
					effectiveSchedulerAt = maxBigInt(
						effectiveSchedulerAt,
						hold.eligibleAt,
					);
				}
			}
			const nextRelevanceRoundAt =
				raw.operationalState === "Live" &&
				effectiveSchedulerState === "Queued" &&
				effectiveSchedulerAt > ZERO_BIGINT
					? effectiveSchedulerAt
					: null;

			const hasLastResolved = raw.lastResolvedChallengeId !== ZERO_BIGINT;
			const lastResolvedChallenge = hasLastResolved
				? challengeById.get(raw.lastResolvedChallengeId)
				: undefined;
			const winningChallengeReason: ChallengeReasonType | null =
				hasLastResolved &&
				raw.lastResolvedAdjudicationOutcome === "Debunked" &&
				lastResolvedChallenge !== undefined
					? lastResolvedChallenge.reasonType
					: null;

			const currentAdoptedScore = currentRev?.adoptedScore ?? null;
			const hasFinalizedRoundForCurrentRevision =
				(currentRev?.finalizedRoundCount ?? 0) > 0;

			return {
				deploymentId,
				poolId: raw.poolId,
				claimId: raw.claimId,
				author: raw.author,
				claimTemplateVersion: currentRev?.claimTemplateVersion ?? 0,
				evidencePolicyVersion: currentRev?.evidencePolicyVersion ?? 0,
				articleBodyCid: currentRev?.articleBodyCid ?? "",
				claimManifestCid: currentRev?.claimManifestCid ?? "",
				initialEvidenceCids: currentRev?.initialEvidenceCids ?? [],
				revisionHistoryCid: currentRev?.revisionHistoryCid ?? "",
				currentRevision: raw.currentRevision,
				revisions,
				authorBondWei: raw.authorBondWei,
				pendingBondAdjustmentWei:
					raw.pendingBondAdjustmentWei === ZERO_BIGINT
						? null
						: raw.pendingBondAdjustmentWei,
				bondAdjustmentEffectiveAt:
					raw.bondAdjustmentEffectiveAt === ZERO_BIGINT
						? null
						: raw.bondAdjustmentEffectiveAt,
				withdrawalAvailableAt:
					raw.withdrawalAvailableAt === ZERO_BIGINT
						? null
						: raw.withdrawalAvailableAt,
				operationalState: raw.operationalState,
				preChallengeOperationalState:
					raw.operationalState === "Challenged"
						? raw.preChallengeOperationalState
						: null,
				adjudicationOutcome: raw.adjudicationOutcome,
				adjudicationSource: raw.adjudicationSource,
				lastResolvedAdjudicationOutcome: hasLastResolved
					? raw.lastResolvedAdjudicationOutcome
					: null,
				lastResolvedChallengeId: hasLastResolved
					? raw.lastResolvedChallengeId
					: null,
				lastResolvedRevision: hasLastResolved ? raw.lastResolvedRevision : null,
				winningChallengeReason,
				confidenceIntegral: confidence.rawConfidence,
				lastConfidenceAccrualBlock: confidence.lastAccrualBlock,
				confidenceAccrualState,
				activeChallengeId:
					queue !== undefined && queue.activeChallengeId !== ZERO_BIGINT
						? queue.activeChallengeId
						: null,
				queuedChallengeCount: queue?.queuedChallengeCount ?? 0,
				relevanceScore: currentAdoptedScore,
				hasFinalizedRoundForCurrentRevision,
				nextRelevanceRoundAt,
				createdAtBlock: raw.createdAtBlock,
				updatedAtBlock: raw.updatedAtBlock,
			};
		});

	const stakes: CuratorStake[] = Array.from(state.stakes.values()).map(
		(stake) => {
			const availableTokens =
				stake.depositedTokens > stake.lockedTokens
					? stake.depositedTokens - stake.lockedTokens
					: ZERO_BIGINT;
			const windowStart =
				asOfTimestamp > SECONDS_PER_30_DAYS
					? asOfTimestamp - SECONDS_PER_30_DAYS
					: ZERO_BIGINT;
			const missedRoundsIn30Days = stake.missedDeadlines.filter(
				(deadline) => deadline >= windowStart && deadline <= asOfTimestamp,
			).length;
			return {
				deploymentId,
				poolId: stake.poolId,
				curator: stake.curator,
				depositedTokens: stake.depositedTokens,
				lockedTokens: stake.lockedTokens,
				availableTokens,
				seatCount: stake.tickets,
				status: stake.status,
				joinedAt: stake.joinedAt,
				lastSlashedAt: stake.lastSlashedAt,
				missedRoundsIn30Days,
			};
		},
	);

	const receivingAddresses = new Map<string, Address>();
	for (const [lower, receiver] of state.budgetReceivers.entries()) {
		receivingAddresses.set(`${deploymentId}:${lower}`, receiver);
	}

	return {
		indexerId: options.indexerId ?? "projection",
		currentBlock: asOfBlock,
		deployments: [
			{
				deploymentId,
				chainId: state.deployment.chainId,
				label: state.deployment.label ?? null,
				deprecated: state.deployment.deprecated ?? false,
				headBlock: asOfBlock,
				deploymentBlock: state.deployment.deploymentBlock,
			},
		],
		pools,
		budgets,
		claims,
		evidence: Array.from(state.evidence.values()),
		challenges,
		disputes,
		stakes,
		rounds,
		appealChains,
		reputations: Array.from(state.reputations.values()),
		entitlements,
		manifests: [],
		receivingAddresses,
		deploymentTimestamps: {
			[deploymentId]: options.asOfTimestamp,
		},
	};
}

export function projectDeploymentEvents(
	deployment: DeploymentConfig,
	events: readonly DecodedLogEvent[],
	options: MaterializeOptions,
): InMemoryDataset {
	const deduped = new Map<string, DecodedLogEvent>();
	for (const event of events) {
		if (event.blockNumber > options.asOfBlock) {
			continue;
		}
		recordDeploymentLog(deduped, deployment.deploymentId, event);
	}
	const ordered = Array.from(deduped.values()).sort(compareLogOrder);
	const state = createEmptyProjectionState(deployment);
	for (const event of ordered) {
		applyProjectedEvent(state, event);
	}
	return materializeDeploymentDataset(state, options);
}
