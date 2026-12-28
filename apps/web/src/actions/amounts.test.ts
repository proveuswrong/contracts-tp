import assert from "node:assert/strict";
import test from "node:test";
import { formatEther, maxUint256 } from "viem";
import {
	bondChange,
	contribution,
	ether,
	integer,
	proposal,
	report,
} from "./amounts.ts";

test("a single wei survives the review and amounts outside uint256 never reach a wallet", () => {
	assert.equal(ether("0.000000000000000001"), 1n);
	assert.equal(ether(formatEther(maxUint256)), maxUint256);
	assert.throws(() => ether(formatEther(maxUint256 + 1n)), /too large/);
	assert.throws(() => ether("0.0000000000000000009"), /precision/);
	assert.throws(() => ether("1e-18"), /decimal/);
	assert.throws(() => ether("-0.2"), /decimal/);
	assert.throws(() => ether(" "), /decimal/);
});

test("utility-token smallest units and identifiers reject fractions without rounding", () => {
	assert.throws(() => integer("1.01"), /whole/);
	assert.equal(integer("9007199254740993"), 9007199254740993n);
});

test("reports admit both endpoints and thousandths but not in-between values", () => {
	assert.equal(report("0"), 0);
	assert.equal(report("1.000"), 1000);
	assert.equal(report("0.735"), 735);
	assert.throws(() => report("0.7351"), /precision/);
	assert.throws(() => report("1.001"), /between/);
});

test("proposal identity is numeric and the grid is coarser than the report grid", () => {
	assert.equal(proposal("0.700"), 70);
	assert.equal(proposal(".70"), proposal("0.700"));
	assert.equal(proposal("1"), 100);
	assert.throws(() => proposal("0.705"), /precision/);
	assert.throws(() => proposal("1.01"), /between/);
});

test("only a funding offer's accepted portion can appear in the lock preview", () => {
	assert.deepEqual(contribution(100n, 90n, 50n), {
		accepted: 10n,
		excess: 40n,
	});
	assert.deepEqual(contribution(100n, 90n, 1n), { accepted: 1n, excess: 0n });
	assert.deepEqual(contribution(100n, 100n, 1n), { accepted: 0n, excess: 1n });
	assert.throws(() => contribution(100n, 101n, 1n), /funding/);
});

test("only added collateral is sent now; decreases do not pay out during grace", () => {
	assert.deepEqual(bondChange(9n, 10n), { send: 1n, releaseLater: 0n });
	assert.deepEqual(bondChange(9n, 1n), { send: 0n, releaseLater: 8n });
	assert.throws(() => bondChange(9n, 9n), /different/);
});
