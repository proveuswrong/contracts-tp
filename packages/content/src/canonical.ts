const HIGH_SURROGATE_MIN = 0xd800;
const HIGH_SURROGATE_MAX = 0xdbff;
const LOW_SURROGATE_MIN = 0xdc00;
const LOW_SURROGATE_MAX = 0xdfff;

const utf8Encoder = new TextEncoder();

export class CanonicalJsonError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CanonicalJsonError";
	}
}

function assertValidUtf16(value: string): void {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code >= HIGH_SURROGATE_MIN && code <= HIGH_SURROGATE_MAX) {
			const next = value.charCodeAt(i + 1);
			if (next >= LOW_SURROGATE_MIN && next <= LOW_SURROGATE_MAX) {
				i++;
				continue;
			}
			throw new CanonicalJsonError(
				"Cannot canonicalize lone high surrogate in string",
			);
		}
		if (code >= LOW_SURROGATE_MIN && code <= LOW_SURROGATE_MAX) {
			throw new CanonicalJsonError(
				"Cannot canonicalize lone low surrogate in string",
			);
		}
	}
}

function compareUtf16CodeUnits(a: string, b: string): number {
	const limit = Math.min(a.length, b.length);
	for (let i = 0; i < limit; i++) {
		const diff = a.charCodeAt(i) - b.charCodeAt(i);
		if (diff !== 0) {
			return diff;
		}
	}
	return a.length - b.length;
}

export function isPlainObject(
	input: unknown,
): input is Record<string, unknown> {
	if (typeof input !== "object" || input === null || Array.isArray(input)) {
		return false;
	}
	const proto = Object.getPrototypeOf(input);
	return proto === Object.prototype || proto === null;
}

function serializeValue(value: unknown, ancestors: Set<object>): string {
	if (value === null) {
		return "null";
	}
	switch (typeof value) {
		case "boolean":
			return value ? "true" : "false";
		case "number":
			if (!Number.isFinite(value)) {
				throw new CanonicalJsonError(
					`Cannot canonicalize non-finite number: ${String(value)}`,
				);
			}
			return Object.is(value, -0) ? "0" : JSON.stringify(value);
		case "string":
			assertValidUtf16(value);
			return JSON.stringify(value);
		case "object": {
			if (ancestors.has(value)) {
				throw new CanonicalJsonError("Cannot canonicalize circular reference");
			}
			if (Array.isArray(value)) {
				ancestors.add(value);
				const items: string[] = [];
				for (let i = 0; i < value.length; i++) {
					if (!Object.hasOwn(value, i)) {
						throw new CanonicalJsonError("Cannot canonicalize sparse array");
					}
					items.push(serializeValue(value[i], ancestors));
				}
				ancestors.delete(value);
				return `[${items.join(",")}]`;
			}
			if (!isPlainObject(value)) {
				throw new CanonicalJsonError("Cannot canonicalize non-plain object");
			}
			ancestors.add(value);
			const keys = Object.keys(value).sort(compareUtf16CodeUnits);
			const entries: string[] = [];
			for (const key of keys) {
				assertValidUtf16(key);
				entries.push(
					`${JSON.stringify(key)}:${serializeValue(value[key], ancestors)}`,
				);
			}
			ancestors.delete(value);
			return `{${entries.join(",")}}`;
		}
		default:
			throw new CanonicalJsonError(
				`Cannot canonicalize value of type ${typeof value}`,
			);
	}
}

export function canonicalizeJson(value: unknown): string {
	return serializeValue(value, new Set<object>());
}

export function canonicalizeJsonBytes(value: unknown): Uint8Array {
	return utf8Encoder.encode(canonicalizeJson(value));
}
