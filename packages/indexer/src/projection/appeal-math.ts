import { PROPOSAL_GRID, REPORT_GRID, WAD } from "@truth-post/sdk";

const ZERO = 0n;
const ONE = 1n;
const TWO = 2n;

export function bigintSqrtFloor(value: bigint): bigint {
	if (value < ZERO) {
		throw new RangeError("Square root requires a non-negative bigint");
	}
	if (value < TWO) {
		return value;
	}
	let estimate = value;
	let next = (value + ONE) >> ONE;
	while (next < estimate) {
		estimate = next;
		next = (value / estimate + estimate) >> ONE;
	}
	return estimate;
}

export function reportMeanDenominator(validSeats: bigint): bigint {
	return validSeats * BigInt(REPORT_GRID);
}

export function computeStdDevWad(
	validSeats: bigint,
	weightedReportSum: bigint,
	weightedSquareSum: bigint,
): bigint {
	if (validSeats <= ZERO) {
		return ZERO;
	}
	const dispersionNumerator =
		validSeats * weightedSquareSum - weightedReportSum * weightedReportSum;
	if (dispersionNumerator <= ZERO) {
		return ZERO;
	}
	const meanDenominator = reportMeanDenominator(validSeats);
	const denominator = meanDenominator * meanDenominator;
	return bigintSqrtFloor((dispersionNumerator * WAD * WAD) / denominator);
}

export function scaledAppealDistance(
	proposalHundredths: number,
	terminalNumerator: bigint,
	terminalDenominator: bigint,
): bigint {
	const proposed = BigInt(proposalHundredths) * terminalDenominator;
	const terminal = BigInt(PROPOSAL_GRID) * terminalNumerator;
	return proposed > terminal ? proposed - terminal : terminal - proposed;
}

export function inverseDistanceAllocations(
	netPotWei: bigint,
	distances: readonly bigint[],
): { readonly allocations: readonly bigint[]; readonly remainderWei: bigint } {
	if (distances.length === 0) {
		return { allocations: [], remainderWei: netPotWei };
	}
	const zeroIndex = distances.indexOf(ZERO);
	if (zeroIndex >= 0) {
		return {
			allocations: distances.map((_, index) =>
				index === zeroIndex ? netPotWei : ZERO,
			),
			remainderWei: ZERO,
		};
	}

	let sumNumerator = ZERO;
	let product = ONE;
	for (const distance of distances) {
		sumNumerator = sumNumerator * distance + product;
		product *= distance;
	}
	const quotient = (netPotWei * product) / sumNumerator;
	let remainderWei = netPotWei;
	const allocations = distances.map((distance) => {
		const share = quotient / distance;
		remainderWei -= share;
		return share;
	});
	return { allocations, remainderWei };
}

export function cumulativeContributionShare(
	allocationWei: bigint,
	intervalStart: bigint,
	intervalEnd: bigint,
	targetWei: bigint,
): bigint {
	if (
		targetWei <= ZERO ||
		allocationWei <= ZERO ||
		intervalEnd <= intervalStart
	) {
		return ZERO;
	}
	return (
		(allocationWei * intervalEnd) / targetWei -
		(allocationWei * intervalStart) / targetWei
	);
}
