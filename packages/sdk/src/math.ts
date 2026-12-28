import { BPS, COUNTER_STAKE_BOND_DIVISOR } from "./constants.ts";
import type { Challenge, ChallengeParams, ExactFraction } from "./types.ts";

const DECIMAL_RADIX = 10n;
const GROUP_SIZE = 3;
const GROUP_SEPARATOR = ",";
const ELLIPSIS = "…";
const DEFAULT_MIN_DISPLAY_DIGITS = 2;
const DEFAULT_MAX_DISPLAY_DIGITS = 4;

export type DecimalRendering = {
	readonly text: string;
	readonly exact: boolean;
};

export function gcd(a: bigint, b: bigint): bigint {
	let x = a < 0n ? -a : a;
	let y = b < 0n ? -b : b;
	while (y !== 0n) {
		const remainder = x % y;
		x = y;
		y = remainder;
	}
	return x;
}

function assertPositiveDenominator(denominator: bigint): void {
	if (denominator <= 0n) {
		throw new RangeError("ExactFraction denominator must be positive");
	}
}

export function reduceFraction(value: ExactFraction): ExactFraction {
	assertPositiveDenominator(value.denominator);
	if (value.numerator === 0n) {
		return { numerator: 0n, denominator: 1n };
	}
	const divisor = gcd(value.numerator, value.denominator);
	return {
		numerator: value.numerator / divisor,
		denominator: value.denominator / divisor,
	};
}

export function fraction(
	numerator: bigint,
	denominator: bigint,
): ExactFraction {
	return reduceFraction({ numerator, denominator });
}

export function compareFractions(
	a: ExactFraction,
	b: ExactFraction,
): -1 | 0 | 1 {
	assertPositiveDenominator(a.denominator);
	assertPositiveDenominator(b.denominator);
	const left = a.numerator * b.denominator;
	const right = b.numerator * a.denominator;
	if (left < right) return -1;
	if (left > right) return 1;
	return 0;
}

export function multiplyFractions(
	a: ExactFraction,
	b: ExactFraction,
): ExactFraction {
	assertPositiveDenominator(a.denominator);
	assertPositiveDenominator(b.denominator);
	return reduceFraction({
		numerator: a.numerator * b.numerator,
		denominator: a.denominator * b.denominator,
	});
}

export function groupDigits(digits: string): string {
	const groups: string[] = [];
	for (let end = digits.length; end > 0; end -= GROUP_SIZE) {
		groups.unshift(digits.slice(Math.max(0, end - GROUP_SIZE), end));
	}
	return groups.join(GROUP_SEPARATOR) || "0";
}

function signOf(value: bigint): {
	readonly sign: string;
	readonly magnitude: bigint;
} {
	return value < 0n
		? { sign: "-", magnitude: -value }
		: { sign: "", magnitude: value };
}

export function formatInteger(value: bigint): string {
	const { sign, magnitude } = signOf(value);
	return sign + groupDigits(magnitude.toString());
}

export function formatUnits(amount: bigint, decimals: number): string {
	if (!Number.isInteger(decimals) || decimals < 0) {
		throw new RangeError("Display decimals must be a non-negative integer");
	}
	const { sign, magnitude } = signOf(amount);
	const scale = DECIMAL_RADIX ** BigInt(decimals);
	const whole = groupDigits((magnitude / scale).toString());
	const fractional =
		decimals === 0
			? ""
			: (magnitude % scale)
					.toString()
					.padStart(decimals, "0")
					.replace(/0+$/, "");
	return sign + (fractional ? `${whole}.${fractional}` : whole);
}

export function formatFraction(
	{ numerator, denominator }: ExactFraction,
	minDigits = DEFAULT_MIN_DISPLAY_DIGITS,
	maxDigits = DEFAULT_MAX_DISPLAY_DIGITS,
): DecimalRendering {
	assertPositiveDenominator(denominator);
	if (numerator < 0n) {
		throw new RangeError("ExactFraction numerator must be non-negative");
	}
	if (
		!Number.isInteger(minDigits) ||
		!Number.isInteger(maxDigits) ||
		minDigits < 0 ||
		maxDigits < minDigits
	) {
		throw new RangeError(
			"Display digit bounds must satisfy 0 <= minDigits <= maxDigits",
		);
	}
	const whole = numerator / denominator;
	let remainder = numerator % denominator;
	let digits = "";
	while (
		digits.length < maxDigits &&
		(remainder !== 0n || digits.length < minDigits)
	) {
		remainder *= DECIMAL_RADIX;
		digits += (remainder / denominator).toString();
		remainder %= denominator;
	}
	const exact = remainder === 0n;
	const body = digits
		? `${groupDigits(whole.toString())}.${digits}`
		: groupDigits(whole.toString());
	return { text: exact ? body : body + ELLIPSIS, exact };
}

export function formatFractionParts({
	numerator,
	denominator,
}: ExactFraction): string {
	assertPositiveDenominator(denominator);
	return `${formatInteger(numerator)} / ${formatInteger(denominator)}`;
}

const DOUBLE_SIGNIFICAND_BITS = 53;

function bitLength(value: bigint): number {
	const magnitude = value < 0n ? -value : value;
	return magnitude === 0n ? 0 : magnitude.toString(2).length;
}

export function fractionToNumber(value: ExactFraction): number {
	assertPositiveDenominator(value.denominator);
	if (value.numerator === 0n) {
		return 0;
	}
	const directNum = Number(value.numerator);
	const directDen = Number(value.denominator);
	if (Number.isFinite(directNum) && Number.isFinite(directDen)) {
		return directNum / directDen;
	}
	const negative = value.numerator < 0n;
	const absNum = negative ? -value.numerator : value.numerator;
	const numShift = Math.max(0, bitLength(absNum) - DOUBLE_SIGNIFICAND_BITS);
	const denShift = Math.max(
		0,
		bitLength(value.denominator) - DOUBLE_SIGNIFICAND_BITS,
	);
	const ratio =
		Number(absNum >> BigInt(numShift)) /
		Number(value.denominator >> BigInt(denShift));
	const exp = numShift - denShift;
	const halfExp = Math.trunc(exp / 2);
	const scaled = ratio * 2 ** halfExp * 2 ** (exp - halfExp);
	return negative ? -scaled : scaled;
}

export function deriveRoundRewardFloorWei(
	roundTargetSize: number,
	ethFeePerSeatWei: bigint,
): bigint {
	if (!Number.isInteger(roundTargetSize) || roundTargetSize <= 0) {
		throw new RangeError("roundTargetSize must be a positive integer");
	}
	if (ethFeePerSeatWei <= 0n) {
		throw new RangeError("ethFeePerSeatWei must be positive");
	}
	return BigInt(roundTargetSize) * ethFeePerSeatWei;
}

export type ChallengePricingQuote = Pick<
	Challenge,
	| "bondAtChallengeOpenWei"
	| "counterStakeWei"
	| "challengeTaxWei"
	| "arbitrationFeeWei"
> & {
	readonly totalValueWei: bigint;
};

function maxBigInt(a: bigint, b: bigint): bigint {
	if (a >= b) {
		return a;
	}
	return b;
}

export function quoteChallengePricing(
	bondWei: bigint,
	params: Pick<ChallengeParams, "minChallengeStakeWei" | "challengeTaxBps">,
	arbitrationFeeWei: bigint,
): ChallengePricingQuote {
	if (
		bondWei < 0n ||
		arbitrationFeeWei < 0n ||
		params.minChallengeStakeWei < 0n
	) {
		throw new RangeError(
			"Bond, minimum stake and arbitration fee must be non-negative",
		);
	}
	if (!Number.isInteger(params.challengeTaxBps) || params.challengeTaxBps < 0) {
		throw new RangeError("challengeTaxBps must be a non-negative integer");
	}
	const proportionalCounterStake = bondWei / COUNTER_STAKE_BOND_DIVISOR;
	const counterStakeWei = maxBigInt(
		proportionalCounterStake,
		params.minChallengeStakeWei,
	);
	const challengeTaxWei = (bondWei * BigInt(params.challengeTaxBps)) / BPS;
	return {
		bondAtChallengeOpenWei: bondWei,
		counterStakeWei,
		challengeTaxWei,
		arbitrationFeeWei,
		totalValueWei: counterStakeWei + challengeTaxWei + arbitrationFeeWei,
	};
}

const MS_PER_SECOND = 1_000;

export function unixSecondsToIso(seconds: bigint): string {
	return new Date(Number(seconds) * MS_PER_SECOND).toISOString();
}
