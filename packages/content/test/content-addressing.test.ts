import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	CanonicalJsonError,
	canonicalizeJson,
	canonicalizeJsonBytes,
	cidFromBytes,
	cidFromJson,
	cidToContentHash,
	contentHashToCid,
	isValidCid,
	sha256Hex,
	verifyBytesAgainstCid,
} from "../src/index.ts";

describe("RFC 8785 canonical JSON", () => {
	it("produces identical output regardless of object key order", () => {
		const a = { z: 1, a: { d: true, b: [3, 2, 1], c: "hi" }, m: null };
		const b = { m: null, a: { c: "hi", b: [3, 2, 1], d: true }, z: 1 };
		assert.equal(canonicalizeJson(a), canonicalizeJson(b));
		assert.equal(
			canonicalizeJson(a),
			'{"a":{"b":[3,2,1],"c":"hi","d":true},"m":null,"z":1}',
		);
	});

	it("sorts keys by UTF-16 code units and normalizes -0", () => {
		const input = { "\u20ac": "euro", "\r": "cr", "1": "one", a: -0 };
		assert.equal(
			canonicalizeJson(input),
			'{"\\r":"cr","1":"one","a":0,"\u20ac":"euro"}',
		);
	});

	it("rejects non-representable values", () => {
		assert.throws(() => canonicalizeJson(undefined), CanonicalJsonError);
		assert.throws(() => canonicalizeJson({ a: undefined }), CanonicalJsonError);
		assert.throws(() => canonicalizeJson([undefined]), CanonicalJsonError);
		assert.throws(() => canonicalizeJson(Number.NaN), CanonicalJsonError);
		assert.throws(
			() => canonicalizeJson(Number.POSITIVE_INFINITY),
			CanonicalJsonError,
		);
		assert.throws(
			() => canonicalizeJson(Number.NEGATIVE_INFINITY),
			CanonicalJsonError,
		);
		assert.throws(() => canonicalizeJson(1n), CanonicalJsonError);
		assert.throws(() => canonicalizeJson(() => 1), CanonicalJsonError);
		assert.throws(() => canonicalizeJson("\ud800"), CanonicalJsonError);
		assert.throws(() => canonicalizeJson(new Date(0)), CanonicalJsonError);
		// biome-ignore lint/suspicious/noSparseArray: intentional boundary test
		assert.throws(() => canonicalizeJson([1, , 3]), CanonicalJsonError);

		const cyclic: Record<string, unknown> = {};
		cyclic.self = cyclic;
		assert.throws(() => canonicalizeJson(cyclic), CanonicalJsonError);
	});
});

describe("CIDv1 raw sha2-256 and bytes32 mapping", () => {
	const EMPTY_HASH =
		"0xe3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
	const EMPTY_CID =
		"bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";

	it("matches known IPFS CIDv1 raw vector for empty bytes", async () => {
		const empty = new Uint8Array();
		assert.equal(await sha256Hex(empty), EMPTY_HASH);
		assert.equal(await cidFromBytes(empty), EMPTY_CID);
		assert.equal(contentHashToCid(EMPTY_HASH), EMPTY_CID);
		assert.equal(cidToContentHash(EMPTY_CID), EMPTY_HASH);
	});

	it("matches known IPFS CIDv1 raw vector for 'hello world\\n'", async () => {
		const bytes = new TextEncoder().encode("hello world\n");
		const cid = await cidFromBytes(bytes);
		assert.equal(
			cid,
			"bafkreifjjcie6lypi6ny7amxnfftagclbuxndqonfipmb64f2km2devei4",
		);
		assert.equal(
			cidToContentHash(cid),
			"0xa948904f2f0f479b8f8197694b30184b0d2ed1c1cd2a1ec0fb85d299a192a447",
		);
	});

	it("round-trips JSON through canonical bytes, CID, and verification", async () => {
		const doc = { b: 2, a: "claim" };
		const { cid, contentHash, bytes } = await cidFromJson(doc);
		assert.deepEqual(bytes, canonicalizeJsonBytes(doc));
		assert.equal(cidToContentHash(cid), contentHash);
		assert.equal(contentHashToCid(contentHash), cid);
		assert.equal(await verifyBytesAgainstCid(bytes, cid), true);

		const tampered = bytes.slice();
		tampered[0] = (tampered[0] ?? 0) ^ 0xff;
		assert.equal(await verifyBytesAgainstCid(tampered, cid), false);
	});

	it("rejects malformed or non-raw CIDs", () => {
		assert.equal(isValidCid(""), false);
		assert.equal(
			isValidCid("QmZQevKY9w7GYzyoHhmHYsEcF9N9jkU52gefqdLShiEaSh"),
			false,
		);
		assert.equal(
			isValidCid("bafybeihfbyagmbt5ilixqtoj2ga3pxv77gnpwquyr5usq6yhdzxvi3w354"),
			false,
		);
		assert.equal(
			isValidCid("bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvykv"),
			false,
		);
		assert.throws(() => cidToContentHash("not-a-cid"));
	});
});
