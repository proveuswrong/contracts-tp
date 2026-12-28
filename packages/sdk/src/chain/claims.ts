import {
	adjudicationOutcomeNames,
	adjudicationSourceNames,
	appealChainsAbi,
	challengeManagerAbi,
	claimRegistryAbi,
	confidenceAccrualStateNames,
	operationalStateNames,
	reasonTypeNames,
	roundStatusCode,
	scheduleStateCode,
	scoreOriginCode,
} from "@truth-post/sdk/abis";
import { resolveDeploymentId } from "../deployment.ts";
import type {
	Claim,
	ClaimRevision,
	ExactFraction,
	OperationalState,
	ScoreOrigin,
} from "../types.ts";
import { readItemRoundIds, readRoundView } from "./rounds.ts";
import {
	blockOrHead,
	type ChainSource,
	decodeEnum,
	existingIds,
	type IdRange,
	idCountAt,
	optionalId,
	optionalTime,
} from "./source.ts";

type AdoptedScoreView = Awaited<ReturnType<typeof readAdoptedScore>>;
type RoundView = Awaited<ReturnType<typeof readRoundView>>;
const FIRST_REVISION = 1;
type ClaimRecord = Awaited<
	ReturnType<ReturnType<typeof registryCall>["claim"]>
>;

function registryCall(source: ChainSource, blockNumber: bigint) {
	const { client, config } = source;
	const address = config.addresses.claimRegistry;
	return {
		count: () =>
			idCountAt(source, blockNumber, () =>
				client.readContract({
					address,
					abi: claimRegistryAbi,
					functionName: "claimCount",
					blockNumber,
				}),
			),
		claim: (id: bigint) =>
			client.readContract({
				address,
				abi: claimRegistryAbi,
				functionName: "claim",
				args: [id],
				blockNumber,
			}),
		revision: (id: bigint, revision: number) =>
			client.readContract({
				address,
				abi: claimRegistryAbi,
				functionName: "revision",
				args: [id, revision],
				blockNumber,
			}),
		confidence: (id: bigint) =>
			client.readContract({
				address,
				abi: claimRegistryAbi,
				functionName: "confidence",
				args: [id],
				blockNumber,
			}),
		nextRound: (id: bigint) =>
			client.readContract({
				address,
				abi: claimRegistryAbi,
				functionName: "nextRelevanceRoundAt",
				args: [id],
				blockNumber,
			}),
	};
}

function readAdoptedScore(
	source: ChainSource,
	poolId: bigint,
	claimId: bigint,
	revision: number,
	blockNumber: bigint,
) {
	return source.client.readContract({
		address: source.config.addresses.appealChains,
		abi: appealChainsAbi,
		functionName: "adoptedScore",
		args: [poolId, claimId, revision],
		blockNumber,
	});
}

function adoptedFraction(score: AdoptedScoreView): ExactFraction | null {
	if (score.origin === scoreOriginCode.None) return null;
	return { numerator: score.numerator, denominator: score.denominator };
}

function adoptedOrigin(score: AdoptedScoreView): ScoreOrigin | null {
	switch (score.origin) {
		case scoreOriginCode.JuryRuling:
			return "Jury";
		case scoreOriginCode.Forfeiture:
			return "Forfeiture";
		default:
			return null;
	}
}

function finalizedRoundsOf(
	rounds: readonly RoundView[],
	revision: number,
): number {
	return rounds.filter(
		(round) =>
			round.status === roundStatusCode.Finalized &&
			round.target.revision === revision,
	).length;
}

async function readRevisions(
	source: ChainSource,
	poolId: bigint,
	claimId: bigint,
	currentRevision: number,
	blockNumber: bigint,
): Promise<{
	readonly revisions: ClaimRevision[];
	readonly current: ClaimRevision;
}> {
	const registry = registryCall(source, blockNumber);
	const roundIds = await readItemRoundIds(source, poolId, claimId, blockNumber);
	const rounds = await Promise.all(
		roundIds.map((id) => readRoundView(source, id, blockNumber)),
	);
	const numbers: number[] = [];
	for (let revision = FIRST_REVISION; revision <= currentRevision; revision++)
		numbers.push(revision);
	const read = await Promise.all(
		numbers.map(async (revision) => ({
			revision,
			stored: await registry.revision(claimId, revision),
			score: await readAdoptedScore(
				source,
				poolId,
				claimId,
				revision,
				blockNumber,
			),
		})),
	);
	const revisions = read.map(({ revision, stored, score }) => ({
		revision,
		targetId: stored.targetId,
		articleBodyCid: stored.content.articleBodyCid,
		claimManifestCid: stored.content.claimManifestCid,
		initialEvidenceCids: stored.content.initialEvidenceCids,
		revisionHistoryCid: stored.content.revisionHistoryCid,
		claimTemplateVersion: stored.content.claimTemplateVersion,
		evidencePolicyVersion: stored.content.evidencePolicyVersion,
		publishedAt: stored.publishedAt,
		publishedAtBlock: stored.publishedAtBlock,
		adoptedScore: adoptedFraction(score),
		adoptedScoreOrigin: adoptedOrigin(score),
		adoptedRoundId:
			score.origin === scoreOriginCode.JuryRuling ? score.sourceId : null,
		finalizedRoundCount: finalizedRoundsOf(rounds, revision),
	}));
	const current = revisions.at(-1);
	if (current === undefined)
		throw new Error(`Claim ${String(claimId)} has no published revision`);
	return { revisions, current };
}

async function readClaimAt(
	source: ChainSource,
	claimId: bigint,
	blockNumber: bigint,
	[stored, queue]: ClaimRecord,
): Promise<Claim> {
	const registry = registryCall(source, blockNumber);
	const [
		{ revisions, current },
		[integral, accrual],
		[scheduleState, scheduledAt],
	] = await Promise.all([
		readRevisions(
			source,
			stored.poolId,
			claimId,
			stored.currentRevision,
			blockNumber,
		),
		registry.confidence(claimId),
		registry.nextRound(claimId),
	]);
	const operationalState = decodeEnum(
		operationalStateNames,
		stored.operationalState,
		"operational state",
	);
	const confidenceAccrualState = decodeEnum(
		confidenceAccrualStateNames,
		accrual,
		"accrual state",
	);
	const resolvedChallengeId = optionalId(stored.lastResolvedChallengeId);
	const lastResolvedOutcome =
		resolvedChallengeId === null
			? null
			: decodeEnum(
					adjudicationOutcomeNames,
					stored.lastResolvedAdjudicationOutcome,
					"adjudication outcome",
				);
	return {
		deploymentId: resolveDeploymentId(source.config),
		poolId: stored.poolId,
		claimId,
		author: stored.author,
		claimTemplateVersion: current.claimTemplateVersion,
		evidencePolicyVersion: current.evidencePolicyVersion,
		articleBodyCid: current.articleBodyCid,
		claimManifestCid: current.claimManifestCid,
		initialEvidenceCids: current.initialEvidenceCids,
		revisionHistoryCid: current.revisionHistoryCid,
		currentRevision: stored.currentRevision,
		revisions,
		authorBondWei: stored.authorBondWei,
		...pendingBondAdjustment(
			stored.bondAdjustmentEffectiveAt,
			stored.pendingBondAdjustmentWei,
		),
		withdrawalAvailableAt: optionalTime(stored.withdrawalAvailableAt),
		operationalState,
		preChallengeOperationalState: preChallengeState(
			operationalState,
			stored.preChallengeOperationalState,
		),
		adjudicationOutcome: decodeEnum(
			adjudicationOutcomeNames,
			stored.adjudicationOutcome,
			"adjudication outcome",
		),
		adjudicationSource: decodeEnum(
			adjudicationSourceNames,
			stored.adjudicationSource,
			"adjudication source",
		),
		lastResolvedAdjudicationOutcome: lastResolvedOutcome,
		lastResolvedChallengeId: resolvedChallengeId,
		lastResolvedRevision:
			resolvedChallengeId === null ? null : stored.lastResolvedRevision,
		winningChallengeReason:
			lastResolvedOutcome === "Debunked" && resolvedChallengeId !== null
				? await readChallengeReason(source, resolvedChallengeId, blockNumber)
				: null,
		confidenceIntegral: integral,
		lastConfidenceAccrualBlock:
			confidenceAccrualState === "Accruing"
				? blockNumber
				: stored.lastConfidenceAccrualBlock,
		confidenceAccrualState,
		activeChallengeId: optionalId(queue.activeChallengeId),
		queuedChallengeCount: Number(queue.queuedChallengeCount),
		relevanceScore: current.adoptedScore,
		hasFinalizedRoundForCurrentRevision: current.finalizedRoundCount > 0,
		nextRelevanceRoundAt: queuedRoundTimeIfLive(
			operationalState,
			scheduleState,
			scheduledAt,
		),
		createdAtBlock: stored.createdAtBlock,
		updatedAtBlock: stored.updatedAtBlock,
	};
}

function queuedRoundTimeIfLive(
	state: OperationalState,
	scheduleState: number,
	scheduledAt: bigint,
): bigint | null {
	return state === "Live" && scheduleState === scheduleStateCode.Queued
		? scheduledAt
		: null;
}

function pendingBondAdjustment(effectiveAt: bigint, newBondWei: bigint) {
	const effectiveTime = optionalTime(effectiveAt);
	return {
		pendingBondAdjustmentWei: effectiveTime === null ? null : newBondWei,
		bondAdjustmentEffectiveAt: effectiveTime,
	};
}

function preChallengeState(
	state: OperationalState,
	stored: number,
): OperationalState | null {
	return state === "Challenged"
		? decodeEnum(operationalStateNames, stored, "operational state")
		: null;
}

async function readChallengeReason(
	source: ChainSource,
	challengeId: bigint,
	blockNumber: bigint,
) {
	const challenge = await source.client.readContract({
		address: source.config.addresses.challengeManager,
		abi: challengeManagerAbi,
		functionName: "challenge",
		args: [challengeId],
		blockNumber,
	});
	return decodeEnum(reasonTypeNames, challenge.reasonType, "challenge reason");
}

/**
 * The claim as of block `at` (default: head), or null when no claim has that id. The confidence
 * integral is evaluated at that block, so `lastConfidenceAccrualBlock` is that block while accruing.
 */
export async function readClaim(
	source: ChainSource,
	claimId: bigint,
	at?: bigint,
): Promise<Claim | null> {
	const blockNumber = await blockOrHead(source, at);
	const registry = registryCall(source, blockNumber);
	const [id] = existingIds(
		{ fromId: claimId, count: 1 },
		await registry.count(),
	);
	if (id === undefined) return null;
	return readClaimAt(source, id, blockNumber, await registry.claim(id));
}

/** The claims of `poolId` among the claim ids in `range`, in id order, all read at the same block. */
export async function readClaimsOfPool(
	source: ChainSource,
	poolId: bigint,
	range: IdRange,
	at?: bigint,
): Promise<readonly Claim[]> {
	const blockNumber = await blockOrHead(source, at);
	const registry = registryCall(source, blockNumber);
	const ids = existingIds(range, await registry.count());
	const entries = await Promise.all(
		ids.map(async (id) => ({ id, record: await registry.claim(id) })),
	);
	return Promise.all(
		entries
			.filter(({ record: [stored] }) => stored.poolId === poolId)
			.map(({ id, record }) => readClaimAt(source, id, blockNumber, record)),
	);
}
