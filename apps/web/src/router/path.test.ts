import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPath, matchPath } from "./path.ts";

test("route parameters round-trip through build and match, including reserved characters", () => {
	const pattern = "/pools/:poolId/claims/:claimId";
	const params = { poolId: "31337:0xabc/news", claimId: "7" };
	const path = buildPath(pattern, params);
	assert.equal(path, "/pools/31337%3A0xabc%2Fnews/claims/7");
	assert.deepEqual(matchPath(pattern, path), params);
});

test("a path with a different literal or segment count does not match", () => {
	assert.equal(
		matchPath("/pools/:poolId/archive", "/pools/1/under-dispute"),
		null,
	);
	assert.equal(matchPath("/pools/:poolId", "/pools/1/archive"), null);
});

test("building a path without a required parameter throws, naming the parameter", () => {
	assert.throws(
		() => buildPath("/pools/:poolId/claims/:claimId", { poolId: "1" }),
		/missing route parameter "claimId"/,
	);
});

test("a malformed percent escape in a parameter is no match rather than a crash", () => {
	assert.equal(matchPath("/pools/:poolId", "/pools/%E0%A4%A"), null);
});

test("parameter names shared with Object.prototype are ordinary names", () => {
	assert.deepEqual(
		matchPath("/:__proto__", "/example"),
		Object.fromEntries([["__proto__", "example"]]),
	);
	assert.throws(() => buildPath("/:toString"), /missing route parameter/);
});
