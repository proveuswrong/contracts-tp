import assert from "node:assert/strict";
import test from "node:test";
import { filing } from "./filing.ts";

const policy = {
	minChallengeStakeWei: 11n,
	challengeTaxBps: 100,
	counterStakeAuthorSplitBps: 8000,
};
const quote = {
	bondAtChallengeOpenWei: 103n,
	counterStakeWei: 25n,
	challengeTaxWei: 1n,
	arbitrationFeeWei: 3n,
};

test("filing verifies a fresh challenge quote and keeps the rounded remainder with the pool", () => {
	const preview = filing(quote, policy);
	assert.equal(preview.totalValueWei, 29n);
	assert.equal(preview.authorShare, 20n);
	const minimum = filing(
		{
			...quote,
			bondAtChallengeOpenWei: 1n,
			counterStakeWei: 11n,
			challengeTaxWei: 0n,
		},
		policy,
	);
	assert.equal(minimum.authorShare, 8n);
	assert.equal(minimum.poolShare, 3n);
	assert.equal(minimum.totalValueWei, 14n);
	assert.throws(
		() => filing({ ...quote, counterStakeWei: 26n }, policy),
		/quote/i,
	);
	assert.throws(
		() => filing({ ...quote, challengeTaxWei: 2n }, policy),
		/quote/i,
	);
});
