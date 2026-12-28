import {
	type Challenge,
	type ChallengeStatus,
	type ClaimDetail,
	type Dispute,
	optionalTime,
} from "@truth-post/sdk";
import { useId } from "react";
import { CHALLENGE_STATUS_LABEL, DISPUTE_PHASES } from "../../copy/round.ts";
import { ABSENCE_IS_NOT_ACCURACY } from "../../copy/score.ts";
import { CHALLENGE_REASON_LABEL } from "../../copy/status.ts";
import { Slot } from "../../shell/actionMount.tsx";
import { useShell } from "../../shell/ShellContext.tsx";
import {
	DefinitionList,
	EthAmount,
	Hash,
	Section,
	Time,
	Timeline,
	type TimelineStep,
} from "../../ui/index.ts";

const filedAt = (challenge: Challenge) =>
	optionalTime(challenge.queuedAt) ?? challenge.activatedAt;

const OUTCOME_TEXT = {
	Unchallenged: "Not yet resolved",
	ChallengeFailed: "Challenge failed",
	Debunked: "Claim debunked",
} as const;

const SOURCE_TEXT = {
	None: "",
	DDR: " by court ruling",
	Timeout: " by timeout (procedural, not a merits finding)",
} as const;

function disputeSteps(dispute: Dispute): TimelineStep[] {
	const currentIndex = DISPUTE_PHASES.findIndex(
		(step) => step.phase === dispute.phase,
	);
	const finished = dispute.phase === "Finalized";
	return DISPUTE_PHASES.map((step, index) => ({
		key: step.phase,
		label: step.label,
		state:
			index < currentIndex || (finished && index === currentIndex)
				? "done"
				: index === currentIndex
					? "current"
					: "upcoming",
		...(step.phase === "Appeal" && dispute.appealDeadline !== null
			? {
					when: (
						<>
							Appeal deadline <Time seconds={dispute.appealDeadline} />
						</>
					),
				}
			: {}),
		...(step.phase === "Finalized" && dispute.finalizedAt !== null
			? { when: <Time seconds={dispute.finalizedAt} /> }
			: {}),
	}));
}

function DisputeTracker({ dispute }: { dispute: Dispute }) {
	const { developmentAdapters } = useShell().config;
	return (
		<div className="card">
			<h4>Court dispute {dispute.externalDisputeId.toString()}</h4>
			{developmentAdapters.arbitrator ? (
				<p className="meta">
					Simulated by the development mock arbitrator; not decentralized
					adjudication.
				</p>
			) : null}
			<Timeline
				label={`Dispute ${dispute.disputeId.toString()} phases`}
				steps={disputeSteps(dispute)}
			/>
			<DefinitionList
				compact
				items={[
					{ term: "Court round", detail: dispute.currentRound },
					{
						term: "Ruling",
						detail: dispute.finalRuling
							? `${OUTCOME_TEXT[dispute.finalRuling]}${SOURCE_TEXT[dispute.adjudicationSource]}`
							: "No final ruling yet",
					},
					{
						term: "Arbitrator",
						detail: (
							<Hash value={dispute.arbitrator} label="Arbitrator address" />
						),
					},
				]}
			/>
		</div>
	);
}

const STATUS_DISPLAY_ORDER: readonly ChallengeStatus[] = [
	"Active",
	"Queued",
	"Finalized",
	"Cancelled",
	"Refunded",
];

function byRelevance(a: Challenge, b: Challenge): number {
	return (
		STATUS_DISPLAY_ORDER.indexOf(a.status) -
			STATUS_DISPLAY_ORDER.indexOf(b.status) ||
		a.queuePosition - b.queuePosition
	);
}

function ChallengeCard({
	detail,
	challenge,
}: {
	detail: ClaimDetail;
	challenge: Challenge;
}) {
	const dispute = detail.disputes.find(
		(candidate) => candidate.challengeId === challenge.challengeId,
	);
	const resolved = challenge.status === "Finalized";
	const cancellableUntil =
		challenge.status === "Queued" ? challenge.cancellationWindowEndsAt : null;
	const headingId = useId();
	return (
		<li className="card" aria-labelledby={headingId}>
			<h3 id={headingId}>
				Challenge {challenge.challengeId.toString()}:{" "}
				{CHALLENGE_STATUS_LABEL[challenge.status]}
				{challenge.status === "Queued"
					? `, position ${challenge.queuePosition} in queue`
					: null}
			</h3>
			<DefinitionList
				compact
				items={[
					{
						term: "Reason",
						detail: CHALLENGE_REASON_LABEL[challenge.reasonType],
					},
					{
						term: "Challenged proposition",
						detail: challenge.challengedProposition,
					},
					{
						term: "Pinned revision",
						detail: `Revision ${challenge.challengedRevision}`,
					},
					{
						term: "Counter-stake",
						detail: <EthAmount wei={challenge.counterStakeWei} />,
					},
					{
						term: "Challenge tax",
						detail: <EthAmount wei={challenge.challengeTaxWei} />,
					},
					{
						term: "Arbitration fee",
						detail: <EthAmount wei={challenge.arbitrationFeeWei} />,
					},
					{
						term: "Bond at challenge",
						detail: <EthAmount wei={challenge.bondAtChallengeOpenWei} />,
					},
					{ term: "Filed", detail: <Time seconds={filedAt(challenge)} /> },
					...(cancellableUntil === null
						? []
						: [
								{
									term: "Cancellation window",
									detail: (
										<>
											The challenger may cancel and recover the escrow until{" "}
											<Time seconds={cancellableUntil} />. After that, anyone
											can activate it, which opens the court dispute.
										</>
									),
								},
							]),
					...(resolved
						? [
								{
									term: "Outcome",
									detail: `${OUTCOME_TEXT[challenge.outcome]}${SOURCE_TEXT[challenge.source]}`,
								},
							]
						: []),
				]}
			/>
			{dispute ? <DisputeTracker dispute={dispute} /> : null}
			<Slot name="challenge.actions" props={{ detail, challenge }} />
		</li>
	);
}

export function ChallengesSection({ detail }: { detail: ClaimDetail }) {
	const challenges = [...detail.challenges].sort(byRelevance);
	return (
		<Section title="Challenges">
			{challenges.length === 0 ? (
				<p>No challenge has been filed. {ABSENCE_IS_NOT_ACCURACY}</p>
			) : (
				<ol className="card-list">
					{challenges.map((challenge) => (
						<ChallengeCard
							key={challenge.challengeId.toString()}
							detail={detail}
							challenge={challenge}
						/>
					))}
				</ol>
			)}
		</Section>
	);
}
