import assert from "node:assert/strict";
import { test } from "node:test";
import type { Claim } from "@truth-post/sdk";
import { claimStatus, earlierRevisionRecord } from "./status.ts";

const liveUnchallenged: Claim = {
	deploymentId: "31337:0x0",
	poolId: 1n,
	claimId: 7n,
	author: "0x0000000000000000000000000000000000000001",
	claimTemplateVersion: 1,
	evidencePolicyVersion: 1,
	articleBodyCid: "body",
	claimManifestCid: "manifest",
	initialEvidenceCids: [],
	revisionHistoryCid: "history",
	currentRevision: 1,
	revisions: [],
	authorBondWei: 10n ** 17n,
	pendingBondAdjustmentWei: null,
	bondAdjustmentEffectiveAt: null,
	withdrawalAvailableAt: null,
	operationalState: "Live",
	preChallengeOperationalState: null,
	adjudicationOutcome: "Unchallenged",
	adjudicationSource: "None",
	lastResolvedAdjudicationOutcome: null,
	lastResolvedChallengeId: null,
	lastResolvedRevision: null,
	winningChallengeReason: null,
	confidenceIntegral: 0n,
	lastConfidenceAccrualBlock: 0n,
	confidenceAccrualState: "Accruing",
	activeChallengeId: null,
	queuedChallengeCount: 0,
	relevanceScore: null,
	hasFinalizedRoundForCurrentRevision: false,
	nextRelevanceRoundAt: null,
	createdAtBlock: 0n,
	updatedAtBlock: 0n,
};

const debunked = (overrides: Partial<Claim>): Claim => ({
	...liveUnchallenged,
	operationalState: "Closed",
	adjudicationOutcome: "Debunked",
	confidenceAccrualState: "Terminated",
	...overrides,
});

test("a merits debunking names the winning reason, including NonFalsifiable", () => {
	const status = claimStatus(
		debunked({
			adjudicationSource: "DDR",
			winningChallengeReason: "NonFalsifiable",
		}),
	);
	assert.equal(status.label, "Debunked on the merits");
	assert.match(status.explanation, /does not state a falsifiable proposition/);
});

test("a timeout debunking reads as forfeiture by an unresponsive author, not a merits finding", () => {
	const status = claimStatus(
		debunked({
			adjudicationSource: "Timeout",
			winningChallengeReason: "Debunking",
		}),
	);
	assert.equal(status.label, "Debunked by forfeiture");
	assert.match(status.explanation, /author did not respond/);
	assert.match(status.explanation, /not a finding on the merits/);
});

test("a failed challenge resolved by timeout is distinguished from a failed challenge on the merits", () => {
	const failed = {
		...liveUnchallenged,
		adjudicationOutcome: "ChallengeFailed" as const,
	};
	assert.equal(
		claimStatus({ ...failed, adjudicationSource: "DDR" }).label,
		"Challenge failed",
	);
	assert.equal(
		claimStatus({ ...failed, adjudicationSource: "Timeout" }).label,
		"Challenge failed by timeout",
	);
});

test("an unchallenged claim says that absence of challenge is not evidence the claim is true", () => {
	const status = claimStatus(liveUnchallenged);
	assert.equal(status.label, "Unchallenged");
	assert.match(status.explanation, /not evidence that the claim is true/);
});

test("after an amendment the earlier revision's resolved challenge stays attached to that revision", () => {
	const amended = {
		...liveUnchallenged,
		currentRevision: 2,
		lastResolvedAdjudicationOutcome: "ChallengeFailed" as const,
		lastResolvedRevision: 1,
	};
	assert.equal(claimStatus(amended).label, "Unchallenged");
	assert.match(
		earlierRevisionRecord(amended) ?? "",
		/On revision 1, a challenge failed\. .*not the current revision 2/,
	);
	assert.equal(
		earlierRevisionRecord({ ...amended, lastResolvedRevision: 2 }),
		null,
	);
});

test("a challenged claim in a queued challenge's cancellation window does not claim a dispute is before the court", () => {
	const challenged = {
		...liveUnchallenged,
		operationalState: "Challenged" as const,
		confidenceAccrualState: "Paused" as const,
	};
	const inWindow = claimStatus({ ...challenged, activeChallengeId: null });
	assert.doesNotMatch(inWindow.explanation, /before the external court/);
	assert.match(inWindow.explanation, /cancellation window/);
	assert.match(
		claimStatus({ ...challenged, activeChallengeId: 3n }).explanation,
		/before the external court/,
	);
});
