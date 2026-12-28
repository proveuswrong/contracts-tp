import {
	assertProposalHundredths,
	assertReportThousandths,
	PROPOSAL_GRID,
	REPORT_GRID,
} from "@truth-post/sdk";
import { etherUnits, maxUint256, parseUnits } from "viem";

export const reportDigits = Math.log10(REPORT_GRID);
export const proposalDigits = Math.log10(PROPOSAL_GRID);

function unsigned(input: string, digits: number) {
	const text = input.trim();
	if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text))
		throw new Error("Enter a non-negative decimal number.");
	const fraction = text.split(".")[1] ?? "";
	if (fraction.replace(/0+$/, "").length > digits) {
		throw new Error(
			`Too much precision. Use at most ${digits} decimal places.`,
		);
	}
	const amount = parseUnits(text, digits);
	if (amount > maxUint256)
		throw new Error("Value is too large for the contract.");
	return amount;
}

export const ether = (input: string) => unsigned(input, etherUnits.wei);

export function integer(input: string) {
	if (!/^\d+$/.test(input.trim()))
		throw new Error("Enter a non-negative whole number.");
	return unsigned(input, 0);
}

function score(
	input: string,
	digits: number,
	validate: (value: number) => number,
) {
	const units = unsigned(input, digits);
	try {
		return validate(Number(units));
	} catch {
		throw new Error("Enter a score between 0 and 1.");
	}
}

export const report = (input: string) =>
	score(input, reportDigits, assertReportThousandths);
export const proposal = (input: string) =>
	score(input, proposalDigits, assertProposalHundredths);

export function contribution(target: bigint, funded: bigint, offered: bigint) {
	if (target <= 0n || funded < 0n || funded > target || offered < 0n)
		throw new Error("Invalid funding amounts.");
	const remaining = target - funded;
	const accepted = offered < remaining ? offered : remaining;
	return { accepted, excess: offered - accepted };
}

export function bondChange(current: bigint, next: bigint) {
	if (next === current) throw new Error("Choose a different bond amount.");
	const increase = next - current;
	return increase > 0n
		? { send: increase, releaseLater: 0n }
		: { send: 0n, releaseLater: -increase };
}
