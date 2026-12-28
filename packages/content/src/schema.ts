import { isPlainObject } from "./canonical.ts";
import {
	type Cid,
	type Hex32,
	isValidCid,
	isValidHex32,
	SHA2_256_LENGTH,
} from "./cid.ts";

export interface ValidationIssue {
	path: string;
	message: string;
}

export type ValidationResult<T> =
	{ ok: true; value: T } | { ok: false; issues: ValidationIssue[] };

export interface Schema<T> {
	readonly kind: string;
	readonly optional?: boolean;
	parse(input: unknown, path: string, issues: ValidationIssue[]): T | undefined;
}

export interface OptionalSchema<T> extends Schema<T | undefined> {
	readonly optional: true;
}

export type Infer<S> = S extends Schema<infer T> ? T : never;

type OptionalKeys<Shape extends Record<string, Schema<unknown>>> = {
	[K in keyof Shape]: Shape[K] extends OptionalSchema<unknown> ? K : never;
}[keyof Shape];

type RequiredKeys<Shape extends Record<string, Schema<unknown>>> = Exclude<
	keyof Shape,
	OptionalKeys<Shape>
>;

type Simplify<T> = { [K in keyof T]: T[K] } & {};

type ObjectInfer<Shape extends Record<string, Schema<unknown>>> = Simplify<
	{ [K in RequiredKeys<Shape>]: Infer<Shape[K]> } & {
		[K in OptionalKeys<Shape>]?: Exclude<Infer<Shape[K]>, undefined>;
	}
>;

const MAX_FRACTIONAL_SECOND_DIGITS = 9;
const ISO_DATETIME_REGEX = new RegExp(
	`^(?<year>\\d{4})-(?<month>\\d{2})-(?<day>\\d{2})T(?<hour>\\d{2}):(?<minute>\\d{2}):(?<second>\\d{2})(?:\\.\\d{1,${MAX_FRACTIONAL_SECOND_DIGITS}})?(?:Z|[+-]\\d{2}:\\d{2})$`,
);
const MAX_CLOCK_HOUR = 23;
const MAX_CLOCK_MINUTE_OR_SECOND = 59;

function isValidIsoDateTime(value: string): boolean {
	const groups = ISO_DATETIME_REGEX.exec(value)?.groups;
	if (!groups) {
		return false;
	}
	const year = Number(groups.year);
	const month = Number(groups.month);
	const day = Number(groups.day);
	const hour = Number(groups.hour);
	const minute = Number(groups.minute);
	const second = Number(groups.second);
	if (
		hour > MAX_CLOCK_HOUR ||
		minute > MAX_CLOCK_MINUTE_OR_SECOND ||
		second > MAX_CLOCK_MINUTE_OR_SECOND
	) {
		return false;
	}
	const calendar = new Date(0);
	calendar.setUTCFullYear(year, month - 1, day);
	if (
		calendar.getUTCFullYear() !== year ||
		calendar.getUTCMonth() + 1 !== month ||
		calendar.getUTCDate() !== day
	) {
		return false;
	}
	return !Number.isNaN(Date.parse(value));
}

function joinPath(base: string, segment: string): string {
	return base.length === 0 ? segment : `${base}.${segment}`;
}

export function validate<T>(
	schema: Schema<T>,
	input: unknown,
): ValidationResult<T> {
	const issues: ValidationIssue[] = [];
	const value = schema.parse(input, "", issues);
	if (issues.length > 0) {
		return { ok: false, issues };
	}
	return { ok: true, value: value as T };
}

export const s = {
	string(options?: {
		minLength?: number;
		maxLength?: number;
		pattern?: RegExp;
	}): Schema<string> {
		const pattern =
			options?.pattern !== undefined
				? new RegExp(
						options.pattern.source,
						options.pattern.flags.replace(/g/g, ""),
					)
				: undefined;
		return {
			kind: "string",
			parse(input, path, issues) {
				if (typeof input !== "string") {
					issues.push({ path, message: "Expected string" });
					return undefined;
				}
				if (
					options?.minLength !== undefined &&
					input.length < options.minLength
				) {
					issues.push({
						path,
						message: `Expected length >= ${options.minLength}`,
					});
					return undefined;
				}
				if (
					options?.maxLength !== undefined &&
					input.length > options.maxLength
				) {
					issues.push({
						path,
						message: `Expected length <= ${options.maxLength}`,
					});
					return undefined;
				}
				if (pattern !== undefined) {
					pattern.lastIndex = 0;
					if (!pattern.test(input)) {
						issues.push({
							path,
							message: `String does not match ${pattern}`,
						});
						return undefined;
					}
				}
				return input;
			},
		};
	},

	integer(options?: { min?: number; max?: number }): Schema<number> {
		return {
			kind: "integer",
			parse(input, path, issues) {
				if (typeof input !== "number" || !Number.isInteger(input)) {
					issues.push({ path, message: "Expected integer" });
					return undefined;
				}
				if (options?.min !== undefined && input < options.min) {
					issues.push({ path, message: `Expected integer >= ${options.min}` });
					return undefined;
				}
				if (options?.max !== undefined && input > options.max) {
					issues.push({ path, message: `Expected integer <= ${options.max}` });
					return undefined;
				}
				return input;
			},
		};
	},

	number(options?: { min?: number; max?: number }): Schema<number> {
		return {
			kind: "number",
			parse(input, path, issues) {
				if (typeof input !== "number" || !Number.isFinite(input)) {
					issues.push({ path, message: "Expected finite number" });
					return undefined;
				}
				if (options?.min !== undefined && input < options.min) {
					issues.push({ path, message: `Expected number >= ${options.min}` });
					return undefined;
				}
				if (options?.max !== undefined && input > options.max) {
					issues.push({ path, message: `Expected number <= ${options.max}` });
					return undefined;
				}
				return input;
			},
		};
	},

	boolean(): Schema<boolean> {
		return {
			kind: "boolean",
			parse(input, path, issues) {
				if (typeof input !== "boolean") {
					issues.push({ path, message: "Expected boolean" });
					return undefined;
				}
				return input;
			},
		};
	},

	literal<const V extends string | number | boolean>(expected: V): Schema<V> {
		return {
			kind: "literal",
			parse(input, path, issues) {
				if (input !== expected) {
					issues.push({
						path,
						message: `Expected literal ${JSON.stringify(expected)}`,
					});
					return undefined;
				}
				return expected;
			},
		};
	},

	oneOf<const Values extends readonly string[]>(
		values: Values,
	): Schema<Values[number]> {
		const allowed = new Set<string>(values);
		return {
			kind: "enum",
			parse(input, path, issues) {
				if (typeof input !== "string" || !allowed.has(input)) {
					issues.push({
						path,
						message: `Expected one of: ${[...allowed].join(", ")}`,
					});
					return undefined;
				}
				return input as Values[number];
			},
		};
	},

	cid(): Schema<Cid> {
		return {
			kind: "cid",
			parse(input, path, issues) {
				if (typeof input !== "string" || !isValidCid(input)) {
					issues.push({
						path,
						message: "Expected valid CID",
					});
					return undefined;
				}
				return input;
			},
		};
	},

	hex32(): Schema<Hex32> {
		return {
			kind: "hex32",
			parse(input, path, issues) {
				if (typeof input !== "string" || !isValidHex32(input)) {
					issues.push({
						path,
						message: `Expected ${SHA2_256_LENGTH}-byte lowercase hex string (0x...)`,
					});
					return undefined;
				}
				return input;
			},
		};
	},

	isoDateTime(): Schema<string> {
		return {
			kind: "isoDateTime",
			parse(input, path, issues) {
				if (typeof input !== "string" || !isValidIsoDateTime(input)) {
					issues.push({ path, message: "Expected valid ISO 8601 timestamp" });
					return undefined;
				}
				return input;
			},
		};
	},

	nullable<T>(inner: Schema<T>): Schema<T | null> {
		return {
			kind: "nullable",
			parse(input, path, issues) {
				if (input === null) {
					return null;
				}
				return inner.parse(input, path, issues);
			},
		};
	},

	optional<T>(inner: Schema<T>): OptionalSchema<T> {
		return {
			kind: "optional",
			optional: true,
			parse(input, path, issues) {
				if (input === undefined) {
					return undefined;
				}
				return inner.parse(input, path, issues);
			},
		};
	},

	array<T>(item: Schema<T>, options?: { minItems?: number }): Schema<T[]> {
		return {
			kind: "array",
			parse(input, path, issues) {
				if (!Array.isArray(input)) {
					issues.push({ path, message: "Expected array" });
					return undefined;
				}
				const issueCountBefore = issues.length;
				const result: T[] = [];
				for (let i = 0; i < input.length; i++) {
					const itemIssuesBefore = issues.length;
					const parsed = item.parse(input[i], `${path}[${i}]`, issues);
					if (issues.length === itemIssuesBefore) {
						result.push(parsed as T);
					}
				}
				if (
					issues.length === issueCountBefore &&
					options?.minItems !== undefined &&
					result.length < options.minItems
				) {
					issues.push({
						path,
						message: `Expected at least ${options.minItems} item(s)`,
					});
					return undefined;
				}
				return result;
			},
		};
	},

	record<T>(valueSchema: Schema<T>): Schema<Record<string, T>> {
		return {
			kind: "record",
			parse(input, path, issues) {
				if (!isPlainObject(input)) {
					issues.push({ path, message: "Expected object record" });
					return undefined;
				}
				const result: Record<string, T> = {};
				for (const [key, val] of Object.entries(input)) {
					const parsed = valueSchema.parse(val, joinPath(path, key), issues);
					if (parsed !== undefined) {
						Object.defineProperty(result, key, {
							value: parsed,
							enumerable: true,
							writable: true,
							configurable: true,
						});
					}
				}
				return result;
			},
		};
	},

	object<Shape extends Record<string, Schema<unknown>>>(
		shape: Shape,
	): Schema<ObjectInfer<Shape>> {
		return {
			kind: "object",
			parse(input, path, issues) {
				if (!isPlainObject(input)) {
					issues.push({ path, message: "Expected object" });
					return undefined;
				}
				const result: Record<string, unknown> = {};
				for (const [key, fieldSchema] of Object.entries(shape)) {
					const fieldPath = joinPath(path, key);
					if (!Object.hasOwn(input, key)) {
						if (fieldSchema.optional) {
							continue;
						}
						issues.push({ path: fieldPath, message: "Missing required field" });
						continue;
					}
					const fieldIssuesBefore = issues.length;
					const parsed = fieldSchema.parse(input[key], fieldPath, issues);
					if (
						issues.length === fieldIssuesBefore &&
						(parsed !== undefined || !fieldSchema.optional)
					) {
						Object.defineProperty(result, key, {
							value: parsed,
							enumerable: true,
							writable: true,
							configurable: true,
						});
					}
				}
				return result as ObjectInfer<Shape>;
			},
		};
	},

	refine,
};

function refine<T>(
	base: OptionalSchema<T>,
	predicate: (value: T | undefined) => boolean,
	message: string,
): OptionalSchema<T>;
function refine<T>(
	base: Schema<T>,
	predicate: (value: T) => boolean,
	message: string,
): Schema<T>;
function refine<T>(
	base: Schema<T>,
	predicate: (value: T) => boolean,
	message: string,
): Schema<T> {
	return {
		kind: base.kind,
		...(base.optional ? { optional: true as const } : {}),
		parse(input, path, issues) {
			const before = issues.length;
			const parsed = base.parse(input, path, issues);
			if (issues.length > before) {
				return undefined;
			}
			if (!predicate(parsed as T)) {
				issues.push({ path, message });
				return undefined;
			}
			return parsed;
		},
	};
}
