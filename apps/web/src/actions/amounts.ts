import { etherUnits, maxUint256, parseUnits } from "viem";

export const reportDigits = 3;
export const proposalDigits = 2;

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

function score(input: string, digits: number) {
	const units = unsigned(input, digits);
	if (units > 10n ** BigInt(digits))
		throw new Error("Enter a score between 0 and 1.");
	return Number(units);
}

export const report = (input: string) => score(input, reportDigits);
export const proposal = (input: string) => score(input, proposalDigits);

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
