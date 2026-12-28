import { compareFractions, multiplyFractions, reduceFraction } from "./math.ts";
import {
	type Claim,
	type ExactFraction,
	FEED_ORDER_LABELS,
	type FeedItem,
	type FeedOrder,
	type FeedResponse,
	type FeedView,
} from "./types.ts";

const HALF_WEIGHT_FACTOR = 2n;

export const FEED_FILTER_POLICY_VERSION = "v1";
export const FEED_RANKING_POLICY_VERSION = "v1";

export function formatFeedId(
	deploymentId: string,
	poolId: bigint,
	view: FeedView,
	order: FeedOrder,
	asOfBlock: bigint,
): string {
	return `${deploymentId}:${poolId.toString()}:${view}:${order}@${asOfBlock.toString()}`;
}

export type ConfidenceClaimSlice = Pick<
	Claim,
	| "confidenceIntegral"
	| "lastConfidenceAccrualBlock"
	| "authorBondWei"
	| "operationalState"
	| "confidenceAccrualState"
>;

export function evaluateConfidenceAtBlock(
	claim: ConfidenceClaimSlice,
	blockNumber: bigint,
): { readonly rawConfidence: bigint; readonly lastAccrualBlock: bigint } {
	if (
		claim.operationalState !== "Live" ||
		claim.confidenceAccrualState !== "Accruing" ||
		blockNumber <= claim.lastConfidenceAccrualBlock
	) {
		return {
			rawConfidence: claim.confidenceIntegral,
			lastAccrualBlock: claim.lastConfidenceAccrualBlock,
		};
	}
	return {
		rawConfidence:
			claim.confidenceIntegral +
			claim.authorBondWei * (blockNumber - claim.lastConfidenceAccrualBlock),
		lastAccrualBlock: blockNumber,
	};
}

export function computeConfidenceAtBlock(
	claim: ConfidenceClaimSlice,
	blockNumber: bigint,
): bigint {
	return evaluateConfidenceAtBlock(claim, blockNumber).rawConfidence;
}

export function isNonTerminalAdjudication(
	claim: Pick<Claim, "adjudicationOutcome">,
): boolean {
	return (
		claim.adjudicationOutcome === "Unchallenged" ||
		claim.adjudicationOutcome === "ChallengeFailed"
	);
}

export function isLiveNonDebunked(
	claim: Pick<Claim, "operationalState" | "adjudicationOutcome">,
): boolean {
	return claim.operationalState === "Live" && isNonTerminalAdjudication(claim);
}

export function isMainFeedEligible(claim: Claim): boolean {
	return (
		isLiveNonDebunked(claim) &&
		claim.hasFinalizedRoundForCurrentRevision &&
		claim.relevanceScore !== null
	);
}

export function isUnderDisputeEligible(claim: Claim): boolean {
	return claim.operationalState === "Challenged";
}

export function isArchiveEligible(claim: Claim): boolean {
	return (
		claim.operationalState === "Withdrawn" ||
		claim.operationalState === "Closed"
	);
}

export function isPendingViewEligible(claim: Claim): boolean {
	if (
		claim.operationalState === "PendingEdit" ||
		claim.operationalState === "WithdrawPending"
	) {
		return true;
	}
	return isLiveNonDebunked(claim) && !isMainFeedEligible(claim);
}

export function computeConfidencePercentiles(
	entries: readonly {
		readonly claimId: bigint;
		readonly rawConfidence: bigint;
	}[],
): Map<bigint, ExactFraction> {
	const percentiles = new Map<bigint, ExactFraction>();
	const count = BigInt(entries.length);
	if (count === 0n) {
		return percentiles;
	}

	const frequency = new Map<bigint, bigint>();
	for (const entry of entries) {
		frequency.set(
			entry.rawConfidence,
			(frequency.get(entry.rawConfidence) ?? 0n) + 1n,
		);
	}
	const sortedScores = [...frequency.keys()].sort((a, b) =>
		a < b ? -1 : a > b ? 1 : 0,
	);

	const scoreToPercentile = new Map<bigint, ExactFraction>();
	let lowerCount = 0n;
	for (const score of sortedScores) {
		const tiedCount = frequency.get(score) ?? 0n;
		const percentile = reduceFraction({
			numerator: HALF_WEIGHT_FACTOR * lowerCount + tiedCount,
			denominator: HALF_WEIGHT_FACTOR * count,
		});
		scoreToPercentile.set(score, percentile);
		lowerCount += tiedCount;
	}

	for (const entry of entries) {
		const percentile = scoreToPercentile.get(entry.rawConfidence);
		if (percentile !== undefined) {
			percentiles.set(entry.claimId, percentile);
		}
	}
	return percentiles;
}

export interface BuildPoolFeedParams {
	readonly deploymentId: string;
	readonly poolId: bigint;
	readonly claims: readonly Claim[];
	readonly view: FeedView;
	readonly order?: FeedOrder;
	readonly asOfBlock: bigint;
	readonly generatedAt?: string;
}

function compareClaimIdsAscending(a: bigint, b: bigint): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

function compareMainFeedItems(a: FeedItem, b: FeedItem): number {
	if (a.feedScore !== null && b.feedScore !== null) {
		const scoreCmp = compareFractions(b.feedScore, a.feedScore);
		if (scoreCmp !== 0) return scoreCmp;
	}
	if (a.relevanceScore !== null && b.relevanceScore !== null) {
		const relCmp = compareFractions(b.relevanceScore, a.relevanceScore);
		if (relCmp !== 0) return relCmp;
	}
	if (a.rawConfidence !== b.rawConfidence) {
		return a.rawConfidence < b.rawConfidence ? 1 : -1;
	}
	return compareClaimIdsAscending(a.claim.claimId, b.claim.claimId);
}

function compareHistoricalItems(a: FeedItem, b: FeedItem): number {
	if (a.claim.updatedAtBlock !== b.claim.updatedAtBlock) {
		return a.claim.updatedAtBlock < b.claim.updatedAtBlock ? 1 : -1;
	}
	return compareClaimIdsAscending(a.claim.claimId, b.claim.claimId);
}

export function computePoolConfidenceCohort(
	claims: readonly Claim[],
	deploymentId: string,
	poolId: bigint,
	asOfBlock: bigint,
): {
	readonly poolClaims: readonly Claim[];
	readonly mainEligible: readonly Claim[];
	readonly percentiles: Map<bigint, ExactFraction>;
} {
	const poolClaims = claims.filter(
		(c) => c.poolId === poolId && c.deploymentId === deploymentId,
	);
	const mainEligible = poolClaims.filter(isMainFeedEligible);
	const mainConfidences = mainEligible.map((claim) => ({
		claimId: claim.claimId,
		rawConfidence: computeConfidenceAtBlock(claim, asOfBlock),
	}));
	const percentiles = computeConfidencePercentiles(mainConfidences);
	return { poolClaims, mainEligible, percentiles };
}

export function buildPoolFeed(params: BuildPoolFeedParams): FeedResponse {
	const order: FeedOrder = params.order ?? "relevance_weighted_by_confidence";
	const { poolClaims, mainEligible, percentiles } = computePoolConfidenceCohort(
		params.claims,
		params.deploymentId,
		params.poolId,
		params.asOfBlock,
	);

	let items: FeedItem[];
	if (params.view === "main") {
		items = mainEligible.map((claim) => {
			const rawConfidence = computeConfidenceAtBlock(claim, params.asOfBlock);
			const confidencePercentile = percentiles.get(claim.claimId) ?? null;
			const relevanceScore = claim.relevanceScore;
			const feedScore =
				relevanceScore !== null && confidencePercentile !== null
					? order === "relevance_only"
						? relevanceScore
						: multiplyFractions(relevanceScore, confidencePercentile)
					: null;
			return {
				claim,
				rawConfidence,
				confidencePercentile,
				relevanceScore,
				feedScore,
				winningChallengeReason: claim.winningChallengeReason,
			};
		});
		items.sort(compareMainFeedItems);
	} else {
		const predicate =
			params.view === "dispute"
				? isUnderDisputeEligible
				: params.view === "archive"
					? isArchiveEligible
					: isPendingViewEligible;

		items = poolClaims.filter(predicate).map((claim) => ({
			claim,
			rawConfidence: computeConfidenceAtBlock(claim, params.asOfBlock),
			confidencePercentile: null,
			relevanceScore: claim.relevanceScore,
			feedScore: null,
			winningChallengeReason: claim.winningChallengeReason,
		}));
		items.sort(compareHistoricalItems);
	}

	return {
		feedId: formatFeedId(
			params.deploymentId,
			params.poolId,
			params.view,
			order,
			params.asOfBlock,
		),
		deploymentId: params.deploymentId,
		poolId: params.poolId,
		view: params.view,
		order,
		orderLabel: FEED_ORDER_LABELS[order],
		filterPolicyVersion: FEED_FILTER_POLICY_VERSION,
		rankingPolicyVersion: FEED_RANKING_POLICY_VERSION,
		asOfBlock: params.asOfBlock,
		generatedAt: params.generatedAt ?? new Date().toISOString(),
		eligibleCount: mainEligible.length,
		items,
	};
}
