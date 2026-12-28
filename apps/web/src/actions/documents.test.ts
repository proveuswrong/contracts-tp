import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	buildDefaultNewsPoolPackage,
	createContentClient,
	verifyBytesAgainstCid,
} from "@truth-post/content";
import { createGatewayServer } from "@truth-post/content/gateway";
import {
	publishDocuments,
	stageEvidence,
	stagePublication,
} from "./documents.ts";

const bundle = await buildDefaultNewsPoolPackage();
const policies = {
	pool: bundle.poolPackage,
	template: bundle.claimTemplate.document,
	evidencePolicy: bundle.evidencePolicy.document,
};
const publishedAt = "2026-10-03T15:00:00.000Z";
const draft = {
	headline: "The bridge reopened",
	summary: "The rail bridge is carrying trains again.",
	body: "Rail service restarted on Friday.",
	propositions: [
		{ id: "p1", statement: "At least one train crossed the bridge on Friday." },
		{ id: "p2", statement: "The rail line obviously should remain open." },
	],
	timeframe: { description: "Friday, 2 October 2026" },
	language: "en",
	publishedAt,
};
async function evidence() {
	return stageEvidence({
		bytes: new TextEncoder().encode("Train 77 crossed at noon."),
		sourceClass: "observer",
		label: "Signal log",
		publishedAt,
		retrievedAt: publishedAt,
		mimeType: "text/plain",
		authorStatement: null,
		challengeId: null,
	});
}

test("a warned multi-proposition claim still stages its body, raw evidence, metadata and revision history", async () => {
	const note = await evidence();
	const result = await stagePublication(policies, draft, [note]);
	assert.ok(result.warnings.length > 0);
	assert.ok(
		result.warnings.some(
			(f) =>
				f.code === "POSSIBLY_NON_FALSIFIABLE" &&
				f.path === "manifest.propositions[1].statement",
		),
	);
	assert.equal(result.manifest.propositions.length, 2);
	assert.equal(
		result.history.entries[0]?.manifestCid,
		result.revision.claimManifestCid,
	);
	assert.equal(result.manifest.articleBodyCid, result.revision.articleBodyCid);
	const ids = new Set(result.documents.map((f) => f.cid));
	assert.deepEqual(
		ids,
		new Set([
			note.document.uriOrCid,
			note.reference.uriOrCid,
			result.revision.articleBodyCid,
			result.revision.claimManifestCid,
			result.revision.revisionHistoryCid,
		]),
	);
	for (const { bytes, cid } of result.documents)
		assert.ok(await verifyBytesAgainstCid(bytes, cid));
});

test("missing initial evidence and mismatched policy versions stop staging", async () => {
	const note = await evidence();
	await assert.rejects(
		stagePublication(policies, draft, []),
		/initialEvidenceCids/i,
	);
	await assert.rejects(
		stagePublication(
			{ ...policies, template: { ...policies.template, templateVersion: 2 } },
			draft,
			[note],
		),
		/claimTemplateVersion/,
	);
});

test("amendments preserve the preceding manifest and outcome and reject a detached history", async () => {
	const notes = [await evidence()];
	const first = await stagePublication(policies, draft, notes);
	const previous = {
		history: first.history,
		manifestCid: first.revision.claimManifestCid,
		revision: first.manifest.revision,
		outcome: "ChallengeFailed" as const,
	};
	const second = await stagePublication(
		policies,
		{ ...draft, body: "Corrected: the freight line only." },
		notes,
		previous,
	);
	assert.equal(second.manifest.previousManifestCid, previous.manifestCid);
	assert.equal(second.manifest.revision, 2);
	assert.deepEqual(second.history.entries[0], first.history.entries[0]);
	assert.equal(
		second.history.entries[1]?.priorAdjudicationOutcome,
		"ChallengeFailed",
	);
	await assert.rejects(
		stagePublication(policies, draft, notes, {
			...previous,
			manifestCid: first.revision.articleBodyCid,
		}),
		/history/,
	);
});

test("publication rejects when no gateway acknowledges the upload", async () => {
	const client = createContentClient({
		gateways: [{ id: "offline", baseUrl: "https://example.invalid" }],
		fetchImpl: async () => new Response(null, { status: 503 }),
	});
	await assert.rejects(
		publishDocuments(client, (await evidence()).documents),
		/gateway/i,
	);
});

test("one pin for every reviewed document permits publication with a redundancy warning; a changed digest never qualifies", async (t) => {
	const storeDir = await mkdtemp(join(tmpdir(), "truth-post-publish-"));
	const gateway = await createGatewayServer({
		host: "127.0.0.1",
		port: 0,
		storeDir,
	});
	t.after(async () => {
		await gateway.close();
		await rm(storeDir, { recursive: true, force: true });
	});
	const gateways = [{ id: gateway.gatewayId, baseUrl: gateway.baseUrl }];
	const { documents, revision } = await stagePublication(policies, draft, [
		await evidence(),
	]);
	const redundant = createContentClient({ gateways, minRedundancyPins: 2 });
	assert.equal(await publishDocuments(redundant, documents), false);
	assert.deepEqual(
		new Set(await gateway.listPins()),
		new Set(documents.map((file) => file.cid)),
	);
	const single = createContentClient({ gateways, minRedundancyPins: 1 });
	assert.equal(await publishDocuments(single, documents), true);
	const body = await single.fetchBytes(revision.articleBodyCid);
	await assert.rejects(
		publishDocuments(single, [
			{ cid: revision.claimManifestCid, bytes: body.value },
		]),
		/No gateway confirmed/,
	);
	const changed = new TextEncoder().encode("Unreviewed attachment");
	await assert.rejects(
		publishDocuments(single, [
			{ cid: revision.articleBodyCid, bytes: changed },
		]),
	);
	assert.deepEqual(
		new Set(await gateway.listPins()),
		new Set(documents.map((file) => file.cid)),
	);
});
