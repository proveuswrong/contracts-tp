import assert from "node:assert/strict";
import test from "node:test";
import {
	cidToContentHash,
	DEFAULT_NEWS_CLAIM_TEMPLATE,
	DEFAULT_NEWS_EVIDENCE_POLICY,
	DEFAULT_NEWS_RELEVANCE_POLICY,
	verifyBytesAgainstCid,
} from "@truth-post/content";
import { REFERENCE_NEWS_POOL_DEFAULTS as defaults } from "@truth-post/sdk";
import { stagePool } from "./poolDraft.ts";

function data() {
	const entries = new FormData();
	for (const [key, value] of Object.entries(defaults))
		entries.set(key, String(value));
	entries.set("claimTemplate", JSON.stringify(DEFAULT_NEWS_CLAIM_TEMPLATE));
	entries.set("evidencePolicy", JSON.stringify(DEFAULT_NEWS_EVIDENCE_POLICY));
	entries.set("relevancePolicy", JSON.stringify(DEFAULT_NEWS_RELEVANCE_POLICY));
	entries.set("slug", "city-news");
	entries.set("name", "City news");
	entries.set("topicDescription", "City and council reporting.");
	entries.set("arbitrator", "0x0000000000000000000000000000000000000001");
	entries.set("ddrProviderId", `0x${"aa".repeat(32)}`);
	entries.set("arbitratorExtraData", "0x");
	return entries;
}
test("an edited pool binds all three policies and preserves integer amounts while flagging a policy clock mismatch", async () => {
	const input = data();
	const price = 9007199254740993n;
	input.set("ethFeePerSeatWei", String(price));
	input.set("commitWindowSeconds", "1");
	const { config, documents, warnings, floor } = await stagePool(input);
	assert.equal(config.relevance.ethFeePerSeatWei, price);
	assert.equal(config.challenge.challengeTaxBps, defaults.challengeTaxBps);
	assert.equal(floor, BigInt(defaults.roundTargetSize) * price);
	assert.equal(documents.length, 4);
	assert.equal(
		warnings.some((f) => f.code === "CHAIN_COMMIT_WINDOW_MISMATCH"),
		true,
	);
	for (const doc of documents)
		assert.ok(await verifyBytesAgainstCid(doc.bytes, doc.cid));
	for (const key of [
		"claimTemplate",
		"evidencePolicy",
		"relevancePolicy",
	] as const) {
		const reference = config[key];
		const doc = documents.find((file) => file.cid === reference.cid);
		assert.ok(doc);
		assert.equal(reference.contentHash, cidToContentHash(doc.cid));
		assert.deepEqual(
			JSON.parse(new TextDecoder().decode(doc.bytes)),
			JSON.parse(String(input.get(key))),
		);
	}
	const pkg = documents.find(
		(file) => cidToContentHash(file.cid) === config.packageHash,
	);
	assert.ok(pkg);
	assert.equal(
		JSON.parse(new TextDecoder().decode(pkg.bytes)).slug,
		"city-news",
	);
});
test("a broken policy or negative funding parameter cannot be pinned as an immutable pool", async () => {
	const input = data();
	input.set("arbitratorExtraData", "0xf");
	await assert.rejects(stagePool(input), /whole hexadecimal/);
	input.set("arbitratorExtraData", "0x");
	input.set("seatSize", "-1");
	await assert.rejects(stagePool(input), /whole/);
	input.set("seatSize", "1");
	input.set("claimTemplate", "{}");
	await assert.rejects(stagePool(input), /templateVersion/);
});
