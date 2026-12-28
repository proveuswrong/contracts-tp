import type { ChallengeReasonType, Claim } from "@truth-post/sdk";
import type { Tone } from "../ui/Tone.ts";
import { ABSENCE_IS_NOT_ACCURACY } from "./score.ts";

export type StatusPhrase = { label: string; tone: Tone; explanation: string };

export const CHALLENGE_REASON_LABEL: Readonly<
	Record<ChallengeReasonType, string>
> = {
	Debunking: "Inaccurate proposition",
	NonFalsifiable: "Not falsifiable",
	ScopeViolation: "Outside the pool's topic",
	TemplateViolation: "Violates the claim template",
};

export const CHALLENGE_REASON_EXPLANATION: Readonly<
	Record<ChallengeReasonType, string>
> = {
	Debunking:
		"the challenged proposition is inaccurate under the pool's evidence policy",
	NonFalsifiable: "the claim does not state a falsifiable proposition",
	ScopeViolation: "the claim does not belong in this pool's declared topic",
	TemplateViolation:
		"the claim fails the semantic requirements of the pool's claim template",
};

function debunkedStatus(claim: Claim): StatusPhrase {
	if (claim.adjudicationSource === "Timeout") {
		return {
			label: "Debunked by forfeiture",
			tone: "negative",
			explanation:
				"The author did not respond: the external court did not rule before the timeout and only the challenger had paid its share, so the protocol treats this as forfeiture. It is a procedural outcome, not a finding on the merits, with the same economic consequences as a debunking on the merits.",
		};
	}
	const reason = claim.winningChallengeReason;
	const ground = reason
		? `, finding that ${CHALLENGE_REASON_EXPLANATION[reason]}`
		: "";
	return {
		label: "Debunked on the merits",
		tone: "negative",
		explanation: `The external court upheld a challenge${ground}. The whole claim is debunked, even if other propositions in it are accurate.`,
	};
}

function liveStatus(claim: Claim): StatusPhrase {
	if (
		claim.adjudicationOutcome === "ChallengeFailed" &&
		claim.adjudicationSource === "Timeout"
	) {
		return {
			label: "Challenge failed by timeout",
			tone: "info",
			explanation:
				"The external court did not rule before the timeout, so the challenge was resolved procedurally as failed. This is not a finding on the merits.",
		};
	}
	if (claim.adjudicationOutcome === "ChallengeFailed") {
		return {
			label: "Challenge failed",
			tone: "info",
			explanation:
				"The external court rejected a challenge to this revision. That ruling concerns the challenged proposition only to the extent its evidence and adjudication were reliable; it does not validate every proposition in the claim.",
		};
	}
	return {
		label: "Unchallenged",
		tone: "neutral",
		explanation: `No challenge to this revision has been resolved. ${ABSENCE_IS_NOT_ACCURACY}`,
	};
}

const CHALLENGED_CONSEQUENCES =
	"Confidence is paused and the claim is out of the main feed until the challenge is cancelled or resolved by a ruling or a timeout. Being challenged is not a finding against the claim.";

/** The one reader-facing phrase for a claim's combined operational state and adjudication record. */
export function claimStatus(claim: Claim): StatusPhrase {
	switch (claim.operationalState) {
		case "Closed":
			return claim.adjudicationOutcome === "Debunked"
				? debunkedStatus(claim)
				: {
						label: "Closed",
						tone: "neutral",
						explanation:
							"This claim is closed and kept as a historical record.",
					};
		case "Withdrawn":
			return {
				label: "Withdrawn",
				tone: "neutral",
				explanation:
					"The author withdrew the bond after the cooldown without a challenge arriving. The claim is a historical record; its confidence is frozen at its last value.",
			};
		case "Challenged":
			return {
				label: "Under dispute",
				tone: "caution",
				explanation: `${
					claim.activeChallengeId === null
						? "A queued accuracy challenge is in its cancellation window; its dispute has not been opened at the external court yet."
						: "An accuracy challenge is before the external court."
				} ${CHALLENGED_CONSEQUENCES}`,
			};
		case "PendingEdit":
			return {
				label: "Pending edit",
				tone: "info",
				explanation:
					"The author is preparing a new revision. Confidence is paused, the claim is out of the main feed, and it can still be challenged on its last published revision.",
			};
		case "WithdrawPending":
			return {
				label: "Withdrawal pending",
				tone: "info",
				explanation:
					"The author has started the withdrawal cooldown. Confidence is paused; a challenge filed before the cooldown ends cancels the withdrawal.",
			};
		case "Draft":
			return {
				label: "Draft",
				tone: "neutral",
				explanation: "Not yet posted on chain.",
			};
		case "Live":
			return liveStatus(claim);
	}
}

/**
 * A resolved challenge of an earlier revision stays with that revision: after an amendment the
 * current revision reads "Unchallenged", and this note keeps the earlier record visible.
 */
export function earlierRevisionRecord(claim: Claim): string | null {
	const {
		lastResolvedAdjudicationOutcome: outcome,
		lastResolvedRevision: revision,
	} = claim;
	if (
		outcome === null ||
		revision === null ||
		revision === claim.currentRevision
	)
		return null;
	const result =
		outcome === "ChallengeFailed"
			? "a challenge failed"
			: "the claim was debunked";
	return `On revision ${revision}, ${result}. That outcome concerns revision ${revision}, not the current revision ${claim.currentRevision}.`;
}
