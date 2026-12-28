import { type Address, type Hex, isAddress, isHex } from "viem";

export type Schema<T> = (value: unknown, label?: string) => T;

export type InferSchema<S> = S extends Schema<infer T> ? T : never;

export function isPlainRecord(
	value: unknown,
): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return false;
	}
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

export function defineOwnProperty(
	target: Record<string, unknown>,
	key: string,
	value: unknown,
): void {
	Object.defineProperty(target, key, {
		value,
		enumerable: true,
		writable: true,
		configurable: true,
	});
}

function expectPlainRecord(
	value: unknown,
	label = "value",
): Record<string, unknown> {
	if (!isPlainRecord(value)) {
		throw new TypeError(`Invalid ${label}: expected JSON object`);
	}
	return value;
}

export function expectString(value: unknown, label = "string"): string {
	if (typeof value !== "string") {
		throw new TypeError(`Invalid ${label}: expected string`);
	}
	return value;
}

export function expectBoolean(value: unknown, label = "boolean"): boolean {
	if (typeof value !== "boolean") {
		throw new TypeError(`Invalid ${label}: expected boolean`);
	}
	return value;
}

export function expectNumber(value: unknown, label = "number"): number {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		throw new TypeError(`Invalid ${label}: expected finite number`);
	}
	return value;
}

export function expectBigInt(value: unknown, label = "bigint"): bigint {
	if (typeof value !== "bigint") {
		throw new TypeError(`Invalid ${label}: expected bigint`);
	}
	return value;
}

export function expectPositiveBigInt(value: unknown, label = "bigint"): bigint {
	const parsed = expectBigInt(value, label);
	if (parsed <= 0n) {
		throw new TypeError(`Invalid ${label}: expected positive bigint`);
	}
	return parsed;
}

export function expectAddress(value: unknown, label = "address"): Address {
	const raw = expectString(value, label);
	if (!isAddress(raw, { strict: false })) {
		throw new TypeError(`Invalid ${label}: expected EVM address`);
	}
	return raw;
}

export function expectHex(value: unknown, label = "hex"): Hex {
	const raw = expectString(value, label);
	if (!isHex(raw)) {
		throw new TypeError(`Invalid ${label}: expected hex string`);
	}
	return raw;
}

export function expectOneOf<const T extends readonly string[]>(
	allowed: T,
): Schema<T[number]> {
	return (value, label = "enum") => {
		const raw = expectString(value, label);
		if (!allowed.includes(raw)) {
			throw new TypeError(
				`Invalid ${label}: expected one of ${allowed.join(", ")}`,
			);
		}
		return raw as T[number];
	};
}

export function expectNullable<T>(inner: Schema<T>): Schema<T | null> {
	return (value, label = "nullable") =>
		value === null ? null : inner(value, label);
}

export function expectArray<T>(inner: Schema<T>): Schema<readonly T[]> {
	return (value, label = "array") => {
		if (!Array.isArray(value)) {
			throw new TypeError(`Invalid ${label}: expected array`);
		}
		return value.map((item, idx) => inner(item, `${label}[${idx}]`));
	};
}

export function objectSchema<
	const TFields extends Readonly<Record<string, Schema<unknown>>>,
>(
	label: string,
	fields: TFields,
): Schema<{ readonly [K in keyof TFields]: InferSchema<TFields[K]> }> {
	const entries = Object.entries(fields) as readonly [
		string,
		Schema<unknown>,
	][];
	return (raw, fieldLabel = label) => {
		const record = expectPlainRecord(raw, fieldLabel);
		const output: Record<string, unknown> = {};
		for (const [key, check] of entries) {
			if (!Object.hasOwn(record, key)) {
				throw new TypeError(`Invalid ${fieldLabel}: missing ${key}`);
			}
			defineOwnProperty(
				output,
				key,
				check(record[key], `${fieldLabel}.${key}`),
			);
		}
		return output as {
			readonly [K in keyof TFields]: InferSchema<TFields[K]>;
		};
	};
}

export function envelopeSchema<const K extends string, T>(
	key: K,
	check: Schema<T>,
): Schema<Readonly<Record<K, T>>> {
	const fields: Record<string, Schema<unknown>> = {};
	defineOwnProperty(fields, key, check);
	return objectSchema(`${key}Envelope`, fields) as Schema<
		Readonly<Record<K, T>>
	>;
}
