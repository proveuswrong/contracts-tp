import {
	type Claim,
	type ExactFraction,
	formatFraction,
	formatFractionParts,
	isArchiveEligible,
	isTerminalRoundStatus,
	type RelevanceRound,
} from "@truth-post/sdk";
import { etherUnits } from "viem";
import {
	CONFIDENCE_BASE_UNIT,
	CONFIDENCE_UNIT,
	NO_RELEVANCE_ASSESSMENT,
	NO_RELEVANCE_ASSESSMENT_FINAL,
} from "../copy/score.ts";
import { UnitAmount } from "./Amount.tsx";

export const SCORE_MIN_DIGITS = 2;
export const SCORE_MAX_DIGITS = 4;

export function FractionValue({ value }: { value: ExactFraction }) {
	const rendering = formatFraction(value, SCORE_MIN_DIGITS, SCORE_MAX_DIGITS);
	const exactText = `exactly ${formatFractionParts(value)}`;
	return (
		<data
			className="score__value"
			value={`${value.numerator}/${value.denominator}`}
			title={exactText}
		>
			{rendering.text}
			{rendering.exact ? null : (
				<span className="visually-hidden"> (truncated; {exactText})</span>
			)}
		</data>
	);
}

/**
 * A relevance score, an exact zero included. A missing one reads differently from any score, and
 * as final when `final` says the record can no longer be assessed.
 */
export function RelevanceScore({
	score,
	label = "Relevance",
	final = false,
}: {
	score: ExactFraction | null;
	label?: string;
	final?: boolean;
}) {
	if (score === null) {
		return (
			<span className="score score--absent">
				{final ? NO_RELEVANCE_ASSESSMENT_FINAL : NO_RELEVANCE_ASSESSMENT}
			</span>
		);
	}
	return (
		<span className="score">
			<span className="score__label">{label} </span>
			<FractionValue value={score} />
		</span>
	);
}

/**
 * A score of `claim` at `revision`, the current one by default. A missing score is final once the
 * claim is archived or the revision is superseded.
 */
export function ClaimScore({
	claim,
	score,
	revision = claim.currentRevision,
}: {
	claim: Claim;
	score: ExactFraction | null;
	revision?: Claim["currentRevision"];
}) {
	const final = isArchiveEligible(claim) || revision !== claim.currentRevision;
	return <RelevanceScore score={score} final={final} />;
}

/** The score a relevance round issued; a terminal round's missing score is final. */
export function RoundScore({
	round,
	label,
}: {
	round: RelevanceRound;
	label: string;
}) {
	return (
		<RelevanceScore
			score={round.relevanceScore}
			label={label}
			final={isTerminalRoundStatus(round.status)}
		/>
	);
}

/** Accumulated bond-time: the integral is in wei·blocks and is shown exactly in ETH·blocks. */
export function ConfidenceValue({ integral }: { integral: bigint }) {
	return (
		<UnitAmount
			value={integral}
			decimals={etherUnits.wei}
			unit={CONFIDENCE_UNIT}
			baseUnit={CONFIDENCE_BASE_UNIT}
		/>
	);
}
