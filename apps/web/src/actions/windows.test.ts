import assert from "node:assert/strict";
import test from "node:test";
import { appealStep, claimActions, queueStep, roundStep } from "./windows.ts";

const author = "0x0000000000000000000000000000000000000001";
const other = "0x0000000000000000000000000000000000000002";
const live = {
	author,
	operationalState: "Live",
	activeChallengeId: null,
	queuedChallengeCount: 0,
	withdrawalAvailableAt: null,
	bondAdjustmentEffectiveAt: null,
} as const;

test("only the author can edit a live claim and pending edits stay challengeable", () => {
	assert.deepEqual(claimActions(live, author, 1n), [
		"challenge",
		"amend",
		"adjust",
		"withdraw",
	]);
	assert.deepEqual(claimActions(live, other, 1n), ["challenge"]);
	const editing = { ...live, operationalState: "PendingEdit" } as const;
	assert.deepEqual(claimActions(editing, author, 1n), [
		"challenge",
		"finalize",
	]);
	assert.deepEqual(
		claimActions({ ...editing, activeChallengeId: 1n }, author, 1n),
		["challenge"],
	);
	assert.deepEqual(
		claimActions(
			{ ...live, operationalState: "Challenged", queuedChallengeCount: 1 },
			author,
			1n,
		),
		["challenge"],
	);
	assert.deepEqual(
		claimActions({ ...live, operationalState: "Closed" }, author, 1n),
		[],
	);
});

test("bond application and withdrawal completion become permissionless at their exact deadlines", () => {
	const adjusting = { ...live, bondAdjustmentEffectiveAt: 100n };
	assert.deepEqual(claimActions(adjusting, other, 99n), ["challenge"]);
	assert.deepEqual(claimActions(adjusting, other, 100n), [
		"challenge",
		"apply",
	]);
	const exiting = {
		...live,
		operationalState: "WithdrawPending",
		withdrawalAvailableAt: 100n,
	} as const;
	assert.deepEqual(claimActions(exiting, author, 99n), ["challenge"]);
	assert.deepEqual(claimActions(exiting, other, 100n), ["complete"]);
	assert.deepEqual(
		claimActions({ ...exiting, queuedChallengeCount: 1 }, author, 100n),
		["challenge"],
	);
});

test("a queue cancellation needs the right owner and a live cancellation window, not simply a queue position", () => {
	const queued = {
		status: "Queued",
		challenger: other,
		cancellationWindowEndsAt: 100n,
	} as const;
	assert.equal(
		queueStep({ ...queued, cancellationWindowEndsAt: null }, other, 1n),
		"wait",
	);
	assert.equal(queueStep(queued, author, 99n), "wait");
	assert.equal(queueStep(queued, other, 99n), "cancel");
	assert.equal(queueStep(queued, author, 100n), "activate");
});

test("the proof interval holds issuance even after the last reveal", () => {
	const round = {
		status: "CommitOpen",
		cancelReason: null,
		commitClosesAt: 10n,
		revealClosesAt: 20n,
		proofClosesAt: 30n,
	} as const;
	assert.equal(roundStep(round, 9n), "commit");
	assert.equal(roundStep(round, 10n), "reveal");
	assert.equal(roundStep(round, 20n), "proof");
	assert.equal(roundStep(round, 30n), "issue");
	assert.equal(roundStep({ ...round, status: "Finalized" }, 30n), "finished");
	const cancelled = { ...round, status: "Cancelled" } as const;
	assert.equal(
		roundStep({ ...cancelled, cancelReason: "QuorumFailed" }, 30n),
		"finished",
	);
	assert.equal(
		roundStep({ ...cancelled, cancelReason: "DraftCapExhausted" }, 30n),
		"returned",
	);
});

test("a funded contest cannot skip admission and cannot ignore an underfunded third position", () => {
	const funded = { fullyFunded: true };
	const level = {
		outcome: "Contested",
		levelStatus: "Admitting",
		admissionClosesAt: 10n,
		fundingClosesAt: 20n,
		positions: [funded, funded],
	} as const;
	assert.equal(appealStep(level, 9n), "admit");
	assert.equal(appealStep(level, 10n), "resolve");
	const open = {
		...level,
		positions: [...level.positions, { fullyFunded: false }],
	};
	assert.equal(appealStep(open, 10n), "fund");
	assert.equal(appealStep(open, 20n), "resolve");
	assert.equal(appealStep({ ...open, levelStatus: "JuryActive" }, 20n), "wait");
	const adjudicated = {
		...open,
		levelStatus: "Adjudicated",
		netPotWei: 100n,
	} as const;
	assert.equal(appealStep(adjudicated, 20n), "finished");
	assert.equal(appealStep(adjudicated, 20n, { settled: false }), "settle");
	assert.equal(appealStep(adjudicated, 20n, { settled: true }), "finished");
	assert.equal(
		appealStep({ ...open, levelStatus: "ContestedAwaitingJury" }, 20n),
		"schedule",
	);
	assert.equal(
		appealStep({ ...open, outcome: "CancelledPreContest" }, 9n),
		"finished",
	);
});
