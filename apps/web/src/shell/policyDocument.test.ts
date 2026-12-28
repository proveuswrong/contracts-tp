import assert from "node:assert/strict";
import { test } from "node:test";
import type { PolicyRef } from "@truth-post/sdk";
import { policyProblems } from "./policyDocument.ts";

const consistent: PolicyRef = {
	version: 1,
	cid: "bafkreibwejsivdo6xbq6mhlii6np2xz542qub7lnfan3s4lyzkz52qnj6i",
	contentHash:
		"0x3622648a8ddeb861e61d68479afd5f3de6a140fd6d281bb97178cab3dd41a9f2",
};

test("a pool reference whose content hash contradicts its identifier is reported before any document is read", () => {
	const problems = policyProblems(
		{
			...consistent,
			contentHash:
				"0x2222222222222222222222222222222222222222222222222222222222222222",
		},
		null,
	);
	assert.equal(problems.length, 1);
	assert.match(problems[0] ?? "", /on-chain reference fails validation/);
	assert.deepEqual(policyProblems(consistent, null), []);
});

test("a verified document stating another version than the pool pins is reported", () => {
	assert.deepEqual(policyProblems(consistent, 1), []);
	const problems = policyProblems(consistent, 2);
	assert.equal(problems.length, 1);
	assert.match(problems[0] ?? "", /version 2.*version 1/);
});
