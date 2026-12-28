import { canonicalizeJsonBytes } from "./canonical.ts";

const HEX_PREFIX = "0x" as const;

export type Cid = string;
export type Hex32 = `${typeof HEX_PREFIX}${string}`;

const CID_V1 = 0x01;
const RAW_CODEC = 0x55;
const SHA2_256_CODE = 0x12;
export const SHA2_256_LENGTH = 0x20;
const CID_RAW_SHA256_HEADER = new Uint8Array([
	CID_V1,
	RAW_CODEC,
	SHA2_256_CODE,
	SHA2_256_LENGTH,
]);
const CID_BINARY_LENGTH = CID_RAW_SHA256_HEADER.length + SHA2_256_LENGTH;
const MULTIBASE_BASE32_LOWER = "b";
const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const BITS_PER_BYTE = 8;
const BITS_PER_BASE32_CHAR = 5;
const BASE32_MASK = (1 << BITS_PER_BASE32_CHAR) - 1;
const BYTE_MASK = (1 << BITS_PER_BYTE) - 1;
const HEX_CHARS_PER_BYTE = 2;
const HEX_RADIX = 16;
const HEX32_REGEX = new RegExp(
	`^${HEX_PREFIX}[0-9a-f]{${SHA2_256_LENGTH * HEX_CHARS_PER_BYTE}}$`,
);

const ASCII_TABLE_SIZE = 128;
const INVALID_BASE32_DIGIT = -1;
const BASE32_LOOKUP = new Int8Array(ASCII_TABLE_SIZE).fill(
	INVALID_BASE32_DIGIT,
);
for (let i = 0; i < BASE32_ALPHABET.length; i++) {
	BASE32_LOOKUP[BASE32_ALPHABET.charCodeAt(i)] = i;
}

const CID_HEADER_HEX = Array.from(
	CID_RAW_SHA256_HEADER,
	(byte) =>
		`${HEX_PREFIX}${byte.toString(HEX_RADIX).padStart(HEX_CHARS_PER_BYTE, "0")}`,
).join(" ");

export class CidError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CidError";
	}
}

function encodeBase32Lower(bytes: Uint8Array): string {
	let output = "";
	let buffer = 0;
	let bitsInBuffer = 0;
	for (const byte of bytes) {
		buffer = (buffer << BITS_PER_BYTE) | byte;
		bitsInBuffer += BITS_PER_BYTE;
		while (bitsInBuffer >= BITS_PER_BASE32_CHAR) {
			bitsInBuffer -= BITS_PER_BASE32_CHAR;
			output += BASE32_ALPHABET[(buffer >>> bitsInBuffer) & BASE32_MASK];
		}
	}
	if (bitsInBuffer > 0) {
		const index =
			(buffer << (BITS_PER_BASE32_CHAR - bitsInBuffer)) & BASE32_MASK;
		output += BASE32_ALPHABET[index];
	}
	return output;
}

function decodeBase32Lower(encoded: string): Uint8Array {
	if (encoded.length === 0) {
		throw new CidError("Empty base32 payload");
	}
	const outputLength = Math.floor(
		(encoded.length * BITS_PER_BASE32_CHAR) / BITS_PER_BYTE,
	);
	const output = new Uint8Array(outputLength);
	let buffer = 0;
	let bitsInBuffer = 0;
	let offset = 0;
	for (let i = 0; i < encoded.length; i++) {
		const code = encoded.charCodeAt(i);
		const value =
			code < BASE32_LOOKUP.length ? BASE32_LOOKUP[code] : INVALID_BASE32_DIGIT;
		if (value === undefined || value === INVALID_BASE32_DIGIT) {
			throw new CidError(`Invalid base32 character at index ${i}`);
		}
		buffer = (buffer << BITS_PER_BASE32_CHAR) | value;
		bitsInBuffer += BITS_PER_BASE32_CHAR;
		if (bitsInBuffer >= BITS_PER_BYTE) {
			bitsInBuffer -= BITS_PER_BYTE;
			output[offset] = (buffer >>> bitsInBuffer) & BYTE_MASK;
			offset++;
		}
	}
	if (bitsInBuffer >= BITS_PER_BASE32_CHAR) {
		throw new CidError("Non-canonical base32 length");
	}
	if (bitsInBuffer > 0) {
		const trailingMask = (1 << bitsInBuffer) - 1;
		if ((buffer & trailingMask) !== 0) {
			throw new CidError("Non-zero trailing bits in base32 encoding");
		}
	}
	return output;
}

function bytesToHex32(bytes: Uint8Array): Hex32 {
	if (bytes.length !== SHA2_256_LENGTH) {
		throw new CidError(
			`Expected ${SHA2_256_LENGTH} bytes, got ${bytes.length}`,
		);
	}
	let hex = HEX_PREFIX;
	for (const byte of bytes) {
		hex += byte.toString(HEX_RADIX).padStart(HEX_CHARS_PER_BYTE, "0");
	}
	return hex as Hex32;
}

function hex32ToBytes(hex: string): Uint8Array {
	if (!HEX32_REGEX.test(hex)) {
		throw new CidError(
			`Invalid ${SHA2_256_LENGTH}-byte lowercase hex hash: ${hex}`,
		);
	}
	const bytes = new Uint8Array(SHA2_256_LENGTH);
	for (let i = 0; i < SHA2_256_LENGTH; i++) {
		const start = HEX_PREFIX.length + i * HEX_CHARS_PER_BYTE;
		bytes[i] = Number.parseInt(
			hex.slice(start, start + HEX_CHARS_PER_BYTE),
			HEX_RADIX,
		);
	}
	return bytes;
}

export function isValidHex32(value: string): value is Hex32 {
	return HEX32_REGEX.test(value);
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	const digest = await globalThis.crypto.subtle.digest("SHA-256", copy);
	return new Uint8Array(digest);
}

export async function sha256Hex(bytes: Uint8Array): Promise<Hex32> {
	return bytesToHex32(await sha256(bytes));
}

export function digestToCid(digest: Uint8Array): Cid {
	if (digest.length !== SHA2_256_LENGTH) {
		throw new CidError(
			`Expected ${SHA2_256_LENGTH}-byte SHA-256 digest, got ${digest.length}`,
		);
	}
	const binary = new Uint8Array(CID_BINARY_LENGTH);
	binary.set(CID_RAW_SHA256_HEADER, 0);
	binary.set(digest, CID_RAW_SHA256_HEADER.length);
	return `${MULTIBASE_BASE32_LOWER}${encodeBase32Lower(binary)}`;
}

export function contentHashToCid(contentHash: Hex32): Cid {
	return digestToCid(hex32ToBytes(contentHash));
}

export function cidToContentHash(cid: string): Hex32 {
	if (!cid.startsWith(MULTIBASE_BASE32_LOWER)) {
		throw new CidError(
			`CID must use lowercase base32 multibase prefix '${MULTIBASE_BASE32_LOWER}'`,
		);
	}
	const binary = decodeBase32Lower(cid.slice(MULTIBASE_BASE32_LOWER.length));
	if (binary.length !== CID_BINARY_LENGTH) {
		throw new CidError(
			`Expected ${CID_BINARY_LENGTH}-byte raw sha2-256 CIDv1, got ${binary.length}`,
		);
	}
	for (let i = 0; i < CID_RAW_SHA256_HEADER.length; i++) {
		if (binary[i] !== CID_RAW_SHA256_HEADER[i]) {
			throw new CidError(`CID header must match [${CID_HEADER_HEX}]`);
		}
	}
	return bytesToHex32(binary.subarray(CID_RAW_SHA256_HEADER.length));
}

export function isValidCid(value: string): value is Cid {
	try {
		cidToContentHash(value);
		return true;
	} catch {
		return false;
	}
}

export async function cidFromBytes(bytes: Uint8Array): Promise<Cid> {
	return digestToCid(await sha256(bytes));
}

export async function cidFromJson(value: unknown): Promise<{
	cid: Cid;
	contentHash: Hex32;
	bytes: Uint8Array;
}> {
	const bytes = canonicalizeJsonBytes(value);
	const digest = await sha256(bytes);
	return {
		cid: digestToCid(digest),
		contentHash: bytesToHex32(digest),
		bytes,
	};
}

export async function verifyBytesAgainstCid(
	bytes: Uint8Array,
	cid: string,
): Promise<boolean> {
	if (!isValidCid(cid)) {
		return false;
	}
	const actual = await cidFromBytes(bytes);
	return actual === cid;
}
