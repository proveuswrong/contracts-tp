import { type Schema, validate } from "@truth-post/content";
import {
	getAddress,
	type Hex,
	isAddress,
	isHex,
	size,
	zeroAddress,
	zeroHash,
} from "viem";

export const hashBytes = size(zeroHash);
const hexDigitsPerByte = 2;
export function wholeHex(input: unknown): input is Hex {
	return isHex(input) && (input.length - "0x".length) % hexDigitsPerByte === 0;
}
export function isHashInput(input: unknown): input is Hex {
	return wholeHex(input) && size(input) === hashBytes;
}

export function checked<T>(schema: Schema<T>, value: unknown): T {
	const result = validate(schema, value);
	if (!result.ok)
		throw new Error(
			result.issues
				.map((issue) => `${issue.path}: ${issue.message}`)
				.join(" · "),
		);
	return result.value;
}

export function fieldNames<Key extends string>(...names: Key[]) {
	return Object.fromEntries(names.map((name) => [name, name])) as {
		[K in Key]: K;
	};
}

export function value(data: FormData, key: string) {
	const field = data.get(key);
	return typeof field === "string" ? field.trim() : "";
}

export function address(input: string) {
	if (!isAddress(input) || input === zeroAddress)
		throw new Error("Enter a valid nonzero address.");
	return getAddress(input);
}

export function positive(amount: bigint) {
	if (amount <= 0n) throw new Error("Enter an amount above zero.");
	return amount;
}

export function problem(cause: unknown) {
	return cause instanceof Error
		? cause.message
		: "The operation could not be completed. Check your connection.";
}
