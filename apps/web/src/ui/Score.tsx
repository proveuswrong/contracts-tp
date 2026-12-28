import {
	type ExactFraction,
	formatFraction,
	formatFractionParts,
} from "@truth-post/sdk";
import { etherUnits } from "viem";
import {
	CONFIDENCE_BASE_UNIT,
	CONFIDENCE_UNIT,
	NO_RELEVANCE_ASSESSMENT,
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

export function RelevanceScore({
	score,
	label = "Relevance",
}: {
	score: ExactFraction | null;
	label?: string;
}) {
	if (score === null) {
		return (
			<span className="score score--absent">{NO_RELEVANCE_ASSESSMENT}</span>
		);
	}
	return (
		<span className="score">
			<span className="score__label">{label} </span>
			<FractionValue value={score} />
		</span>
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
