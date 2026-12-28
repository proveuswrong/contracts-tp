import assert from "node:assert/strict";
import test from "node:test";
import { numberToHex } from "viem";
import { foundry } from "viem/chains";
import { connectInjected } from "../wallet/connect.ts";
import { assertClaimTarget, authorizeReview } from "./review.ts";

const account = "0x0000000000000000000000000000000000000001";
const alternate = "0x0000000000000000000000000000000000000002";

test("a reviewed claim must match both live revision and pinned content even when the revision number did not change", () => {
	const header = { poolId: 2n, currentRevision: 1, authorBondWei: 12n };
	const pins = {
		claimManifestCid: "manifest",
		articleBodyCid: "article",
		revisionHistoryCid: "history",
	};
	const indexed = { ...header, ...pins };
	assertClaimTarget(indexed, header, pins);
	for (const change of [
		{ poolId: 1n },
		{ currentRevision: 2 },
		{ authorBondWei: 13n },
		{ claimManifestCid: "other" },
		{ articleBodyCid: "other" },
		{ revisionHistoryCid: "other" },
	]) {
		assert.throws(
			() => assertClaimTarget({ ...indexed, ...change }, header, pins),
			/refresh/i,
		);
	}
});

test("account changes invalidate a review both before publication and after asynchronous preparation", async () => {
	let selected = account;
	const session = await connectInjected(foundry, {
		async request({ method }) {
			return method === "eth_chainId" ? numberToHex(foundry.id) : [selected];
		},
	});
	let prepared = false;
	const prepare = async () => {
		prepared = true;
		selected = alternate;
	};
	selected = alternate;
	await assert.rejects(
		authorizeReview(session, () => session, prepare),
		/account/,
	);
	assert.equal(prepared, false);
	selected = account;
	await assert.rejects(
		authorizeReview(session, () => session, prepare),
		/account/,
	);
	assert.equal(prepared, true);
	selected = account;
	await assert.rejects(
		authorizeReview(session, () => undefined, prepare),
		/reconnect/i,
	);
	await authorizeReview(
		session,
		() => session,
		async () => {},
	);
});
