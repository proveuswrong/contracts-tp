import {
	adjudicationOutcomeNames,
	adjudicationSourceNames,
	challengeManagerAbi,
	challengeStatusNames,
	disputePhaseNames,
	reasonTypeNames,
} from "@truth-post/sdk/abis";
import type { ContractFunctionReturnType } from "viem";
import { resolveDeploymentId } from "../deployment.ts";
import type {
	AdjudicationSource,
	Challenge,
	Dispute,
	EvidenceItem,
} from "../types.ts";
import {
	blockOrHead,
	type ChainSource,
	collectFromDeployment,
	decodeEnum,
	NO_ID,
	optionalId,
	optionalTime,
} from "./source.ts";

type ManagerView<Name extends "challenge" | "dispute" | "evidenceItem"> =
	ContractFunctionReturnType<typeof challengeManagerAbi, "view", Name>;
export type ChallengeRecord = ManagerView<"challenge">;
export type DisputeRecord = ManagerView<"dispute">;
export type EvidenceRecord = ManagerView<"evidenceItem">;

/** A claim's accuracy challenges, the disputes they opened and all evidence filed on the claim. */
export interface ClaimAdjudication {
	readonly challenges: readonly Challenge[];
	readonly disputes: readonly Dispute[];
	readonly evidence: readonly EvidenceItem[];
}

/**
 * The read model of challenge `challengeId` from its contract record, whether read from the
 * `challenge` view or a `ChallengeUpdated` event.
 */
export function challengeFromRecord(
	deploymentId: string,
	challengeId: bigint,
	record: ChallengeRecord,
): Challenge {
	return {
		deploymentId,
		poolId: record.poolId,
		challengeId,
		claimId: record.claimId,
		challenger: record.challenger,
		challengedProposition: record.challengedProposition,
		challengedRevision: record.challengedRevision,
		challengedManifestCid: record.challengedManifestCid,
		bondAtChallengeOpenWei: record.quote.bondAtChallengeOpenWei,
		reasonType: decodeEnum(reasonTypeNames, record.reasonType, "reason type"),
		counterStakeWei: record.quote.counterStakeWei,
		challengeTaxWei: record.quote.challengeTaxWei,
		arbitrationFeeWei: record.quote.arbitrationFeeWei,
		counterEvidenceId: optionalId(record.counterEvidenceId),
		queuePosition: Number(record.queuePosition),
		status: decodeEnum(challengeStatusNames, record.status, "challenge status"),
		queuedAt: record.queuedAt,
		activatedAt: optionalTime(record.activatedAt),
		cancellationWindowEndsAt: optionalTime(record.cancellationWindowEndsAt),
		linkedDisputeId: optionalId(record.linkedDisputeId),
		outcome: decodeEnum(
			adjudicationOutcomeNames,
			record.outcome,
			"adjudication outcome",
		),
		source: decodeEnum(
			adjudicationSourceNames,
			record.source,
			"adjudication source",
		),
	};
}

/**
 * The read model of dispute `disputeId`; the contract keeps the adjudication source on the
 * challenge, so the caller passes the linked challenge's `source`.
 */
export function disputeFromRecord(
	deploymentId: string,
	disputeId: bigint,
	record: DisputeRecord,
	adjudicationSource: AdjudicationSource,
): Dispute {
	const ruling = decodeEnum(
		adjudicationOutcomeNames,
		record.finalRuling,
		"final ruling",
	);
	return {
		deploymentId,
		disputeId,
		claimId: record.claimId,
		challengeId: record.challengeId,
		ddrProviderId: record.ddrProviderId,
		arbitrator: record.arbitrator,
		externalDisputeId: record.externalDisputeId,
		metaEvidenceId: record.metaEvidenceId,
		phase: decodeEnum(disputePhaseNames, record.phase, "dispute phase"),
		currentRound: Number(record.currentRound),
		appealDeadline: optionalTime(record.appealDeadline),
		finalRuling: ruling === "Unchallenged" ? null : ruling,
		finalizedAt: optionalTime(record.finalizedAt),
		adjudicationSource,
	};
}

/**
 * The read model of evidence item `itemId`. The chain records only the reference; the descriptive
 * fields come from the evidence manifest and stay null here.
 */
export function evidenceFromRecord(
	deploymentId: string,
	itemId: bigint,
	record: EvidenceRecord,
): EvidenceItem {
	return {
		deploymentId,
		itemId,
		claimId: record.claimId,
		challengeId: optionalId(record.challengeId),
		submittedBy: record.submittedBy,
		submittedAt: record.submittedAt,
		label: null,
		sourceClass: null,
		uriOrCid: record.evidence.uriOrCid,
		contentHash: record.evidence.contentHash,
		publishedAt: null,
		retrievedAt: null,
		authorStatement: null,
	};
}

/**
 * Challenges, disputes and evidence of claim `claimId` as of block `at` (default: head), in id
 * order. Evidence is found by the challenges it was filed under, plus pre-challenge evidence
 * filtered by claim, since its event does not index the claim. Records come from the manager's
 * views at that block, which derive time-dependent state (refund availability, queue position, a
 * live dispute's phase) rather than replaying events.
 */
export async function readClaimAdjudication(
	source: ChainSource,
	claimId: bigint,
	at?: bigint,
): Promise<ClaimAdjudication> {
	const blockNumber = await blockOrHead(source, at);
	const deploymentId = resolveDeploymentId(source.config);
	const manager = {
		address: source.config.addresses.challengeManager,
		abi: challengeManagerAbi,
		blockNumber,
	} as const;
	const challengeLogs = await collectFromDeployment(
		source,
		blockNumber,
		(window) =>
			source.client.getContractEvents({
				...manager,
				eventName: "ChallengeUpdated",
				args: { claimId },
				strict: true,
				...window,
			}),
	);
	const challengeIds = ascendingUnique(
		challengeLogs.map((log) => log.args.challengeId),
	);
	const evidenceLogs = await collectFromDeployment(
		source,
		blockNumber,
		(window) =>
			source.client.getContractEvents({
				...manager,
				eventName: "EvidenceAdded",
				args: { challengeId: [NO_ID, ...challengeIds] },
				strict: true,
				...window,
			}),
	);
	const itemIds = ascendingUnique(
		evidenceLogs
			.filter((log) => log.args.data.claimId === claimId)
			.map((log) => log.args.itemId),
	);
	const [challenges, evidence] = await Promise.all([
		Promise.all(
			challengeIds.map(async (id) =>
				challengeFromRecord(
					deploymentId,
					id,
					await source.client.readContract({
						...manager,
						functionName: "challenge",
						args: [id],
					}),
				),
			),
		),
		Promise.all(
			itemIds.map(async (id) =>
				evidenceFromRecord(
					deploymentId,
					id,
					await source.client.readContract({
						...manager,
						functionName: "evidenceItem",
						args: [id],
					}),
				),
			),
		),
	]);
	const disputes = await Promise.all(
		challenges.flatMap(({ linkedDisputeId, source: adjudication }) =>
			linkedDisputeId === null
				? []
				: [
						source.client
							.readContract({
								...manager,
								functionName: "dispute",
								args: [linkedDisputeId],
							})
							.then((record) =>
								disputeFromRecord(
									deploymentId,
									linkedDisputeId,
									record,
									adjudication,
								),
							),
					],
		),
	);
	return { challenges, disputes, evidence };
}

function ascendingUnique(ids: readonly bigint[]): bigint[] {
	return [...new Set(ids)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
