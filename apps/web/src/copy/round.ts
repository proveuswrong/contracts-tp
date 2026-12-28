import type {
	AppealLevelStatus,
	ChallengeStatus,
	DisputePhase,
	RelevanceRoundStatus,
	ScoreOrigin,
} from "@truth-post/sdk";
import type { StatusPhrase } from "./status.ts";

const FORFEITURE_RULE =
	"exactly one score position was fully funded on appeal, so its proposed score was adopted procedurally, without a jury ruling on the merits";
const RULING_STANDS = "the ruling under appeal stands";
const UNFUNDED_IS_NOT_EVIDENCE =
	"An unfunded appeal is not evidence that the ruling is correct.";
const CONTEST_RULE =
	"Two or more score positions were fully funded, so a larger appeal jury rules on the score";

export const SCORE_ORIGIN_LABEL: Readonly<Record<ScoreOrigin, string>> = {
	Jury: "Adopted from a curator jury's ruling",
	Forfeiture: `Adopted by procedural forfeiture: ${FORFEITURE_RULE}`,
};

export type RoundStep = Exclude<RelevanceRoundStatus, "Cancelled">;

/** Short labels for the steps a round passes through, in order; cancellation can end it at any step. */
export const ROUND_STEP_LABEL = {
	Scheduled: "Scheduled",
	CommitOpen: "Commit",
	RevealOpen: "Reveal",
	Scoring: "Proof window",
	Finalized: "Score issued",
} as const satisfies Record<RoundStep, string>;

export const ROUND_PHASES = Object.keys(ROUND_STEP_LABEL) as RoundStep[];

export const ROUND_STATUS: Readonly<
	Record<RelevanceRoundStatus, StatusPhrase>
> = {
	Scheduled: {
		label: ROUND_STEP_LABEL.Scheduled,
		tone: "neutral",
		explanation:
			"The round is open and its jury has not been drafted yet; the commit window has not opened.",
	},
	CommitOpen: {
		label: "Commit window open",
		tone: "info",
		explanation: "Drafted curators submit sealed scores.",
	},
	RevealOpen: {
		label: "Reveal window open",
		tone: "info",
		explanation: "Curators reveal the scores they committed.",
	},
	Scoring: {
		label: ROUND_STEP_LABEL.Scoring,
		tone: "info",
		explanation:
			"Reveals are closed. Leak proofs are accepted only before the proof cutoff, which does not move if the score is issued later.",
	},
	Finalized: {
		label: ROUND_STEP_LABEL.Finalized,
		tone: "neutral",
		explanation: "The round issued its score.",
	},
	Cancelled: {
		label: "Cancelled",
		tone: "caution",
		explanation: "The round ended without issuing a score.",
	},
};

export const APPEAL_LEVEL_STATUS: Readonly<
	Record<AppealLevelStatus, StatusPhrase>
> = {
	Admitting: {
		label: "Admission window open",
		tone: "info",
		explanation:
			"Backers may propose alternative score positions until admission closes.",
	},
	Funding: {
		label: "Funding window open",
		tone: "info",
		explanation:
			"Backers may fund the proposed score positions until the funding window closes.",
	},
	FinalNoProposal: {
		label: "Final at admission closure",
		tone: "neutral",
		explanation: `No score position was proposed before admission closed, so ${RULING_STANDS}. ${UNFUNDED_IS_NOT_EVIDENCE}`,
	},
	FinalUnfunded: {
		label: "Final: no position fully funded",
		tone: "neutral",
		explanation: `Positions were proposed but none was fully funded; ${RULING_STANDS} and contributions are refundable to their backers. ${UNFUNDED_IS_NOT_EVIDENCE}`,
	},
	FinalForfeiture: {
		label: "Final by forfeiture",
		tone: "neutral",
		explanation: `At this level ${FORFEITURE_RULE}.`,
	},
	ContestedAwaitingJury: {
		label: "Contested",
		tone: "caution",
		explanation: `${CONTEST_RULE}; that jury has not been committed yet.`,
	},
	JuryActive: {
		label: "Appeal jury committed",
		tone: "caution",
		explanation: `${CONTEST_RULE}; that jury is committed, and its seats may still be drawing, retrying or ruling.`,
	},
	Adjudicated: {
		label: "Ruled by appeal jury",
		tone: "neutral",
		explanation:
			"The appeal jury issued a ruling, which opened the next appeal level.",
	},
	CancelledByExit: {
		label: "Cancelled before contest",
		tone: "neutral",
		explanation: `The claim reached a terminal exit before the appeal was contested, so the appeal process was cancelled: ${RULING_STANDS} and every contribution is refundable in full.`,
	},
};

export const CHALLENGE_STATUS_LABEL: Readonly<Record<ChallengeStatus, string>> =
	{
		Queued: "Queued",
		Active: "Before the court",
		Cancelled: "Cancelled",
		Refunded: "Refunded",
		Finalized: "Resolved",
	};

export const DISPUTE_PHASES: readonly { phase: DisputePhase; label: string }[] =
	[
		{ phase: "Open", label: "Dispute opened" },
		{ phase: "Evidence", label: "Evidence" },
		{ phase: "Commit", label: "Juror commit" },
		{ phase: "Reveal", label: "Juror reveal" },
		{ phase: "Appeal", label: "Court appeal window" },
		{ phase: "Executable", label: "Ruling executable" },
		{ phase: "Finalized", label: "Ruling final" },
	];

const WORD_BOUNDARY = /(?<=[a-z0-9])(?=[A-Z])/;

/** Turns an on-chain cancellation reason identifier such as `QuorumNotMet` into "Quorum not met". */
export function describeCancelReason(reason: string): string {
	const words = reason.split(WORD_BOUNDARY).map((word) => word.toLowerCase());
	const sentence = words.join(" ");
	return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}
