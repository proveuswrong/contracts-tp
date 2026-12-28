import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	cidFromJson,
	DEFAULT_NEWS_CLAIM_TEMPLATE,
	DEFAULT_NEWS_EVIDENCE_POLICY,
	DEFAULT_NEWS_RELEVANCE_POLICY,
	DOCUMENT_SCHEMAS,
	lintClaimSubmission,
	lintPolicyAgainstChain,
} from "../src/index.ts";

describe("Claim submission linter", () => {
	it("passes cleanly for a conformant claim submission", async () => {
		const article = {
			schema: DOCUMENT_SCHEMAS.articleBody,
			format: "markdown" as const,
			title: "Port Authority Opens New Freight Terminal",
			body: "On 2026-12-10, the Port Authority commissioned Berth 9 for container traffic.",
		};
		const articleRef = await cidFromJson(article);

		const evidence = {
			schema: DOCUMENT_SCHEMAS.evidenceItem,
			challengeId: null,
			label: "Port Authority Commissioning Notice",
			sourceClass: "official-record",
			uriOrCid: "https://example.org/port/berth-9",
			contentHash: articleRef.contentHash,
			publishedAt: "2026-12-10T09:00:00Z",
			retrievedAt: "2026-12-10T10:00:00Z",
			authorStatement: null,
			mimeType: "application/pdf",
		};
		const evidenceRef = await cidFromJson(evidence);

		const manifest = {
			schema: DOCUMENT_SCHEMAS.claimManifest,
			claimTemplateVersion: 1,
			evidencePolicyVersion: 1,
			headline: article.title,
			summary:
				"The Port Authority commissioned Berth 9 for container vessels on December 10, 2026.",
			language: "en",
			propositions: [
				{
					id: "p1",
					statement:
						"On 2026-12-10, the Port Authority commissioned Berth 9 for container traffic.",
					falsifiabilityCriteria:
						"Refuted if official port records show Berth 9 did not open.",
				},
			],
			timeframe: {
				startsAt: "2026-12-10T00:00:00Z",
				endsAt: "2026-12-10T23:59:59Z",
				description: "December 10, 2026 commissioning",
			},
			articleBodyCid: articleRef.cid,
			initialEvidenceCids: [evidenceRef.cid],
			revision: 1,
			previousManifestCid: null,
			publishedAt: "2026-12-10T10:15:00Z",
		};

		const report = lintClaimSubmission({
			manifest,
			articleBody: article,
			initialEvidence: [evidence],
			template: DEFAULT_NEWS_CLAIM_TEMPLATE,
			evidencePolicy: DEFAULT_NEWS_EVIDENCE_POLICY,
		});

		assert.equal(report.canPublish, true);
		assert.equal(report.errors.length, 0);
		assert.equal(report.warnings.length, 0);
	});

	it("reports structural errors that block publication", async () => {
		const article = {
			schema: DOCUMENT_SCHEMAS.articleBody,
			format: "plain" as const,
			title: "Empty body test",
			body: "   ",
		};
		const report = lintClaimSubmission({
			manifest: {
				schema: DOCUMENT_SCHEMAS.claimManifest,
				claimTemplateVersion: 2,
				evidencePolicyVersion: 3,
				headline: "Short",
				summary: "Too short",
				language: "en",
				propositions: [],
				timeframe: { description: "Today" },
				articleBodyCid: "not-a-cid",
				initialEvidenceCids: [],
				revision: 1,
				previousManifestCid: null,
				publishedAt: "2026-12-10T10:15:00Z",
			},
			articleBody: article,
			initialEvidence: [],
			template: DEFAULT_NEWS_CLAIM_TEMPLATE,
			evidencePolicy: DEFAULT_NEWS_EVIDENCE_POLICY,
		});

		assert.equal(report.canPublish, false);
		const codes = new Set(report.errors.map((e) => e.code));
		assert.equal(codes.has("EMPTY_ARTICLE_BODY"), true);
		assert.equal(codes.has("INVALID_ARTICLE_BODY_CID"), true);
		assert.equal(codes.has("EMPTY_INITIAL_EVIDENCE"), true);
		assert.equal(codes.has("TEMPLATE_VERSION_MISMATCH"), true);
		assert.equal(codes.has("EVIDENCE_POLICY_VERSION_MISMATCH"), true);
	});

	it("emits semantic warnings without blocking publication", async () => {
		const article = {
			schema: DOCUMENT_SCHEMAS.articleBody,
			format: "markdown" as const,
			title: "Short",
			body: "This policy is obviously the worst decision ever made and everyone knows it.",
		};
		const articleRef = await cidFromJson(article);

		const evidence = {
			schema: DOCUMENT_SCHEMAS.evidenceItem,
			challengeId: null,
			label: "Anonymous rumor post",
			sourceClass: "anonymous-rumor",
			uriOrCid: "https://example.org/rumor",
			contentHash: articleRef.contentHash,
			publishedAt: "2026-12-10T09:00:00Z",
			retrievedAt: "2026-12-10T10:00:00Z",
			authorStatement: null,
		};
		const evidenceRef = await cidFromJson(evidence);

		const manifest = {
			schema: DOCUMENT_SCHEMAS.claimManifest,
			claimTemplateVersion: 1,
			evidencePolicyVersion: 1,
			headline: "Short",
			summary: "Brief",
			language: "fr",
			propositions: [
				{
					id: "p1",
					statement:
						"Everyone knows this is obviously the worst policy and should probably fail.",
				},
			],
			timeframe: { description: "Unspecified" },
			articleBodyCid: articleRef.cid,
			initialEvidenceCids: [evidenceRef.cid],
			revision: 1,
			previousManifestCid: null,
			publishedAt: "2026-12-10T10:15:00Z",
		};

		const report = lintClaimSubmission({
			manifest,
			articleBody: article,
			initialEvidence: [evidence],
			template: DEFAULT_NEWS_CLAIM_TEMPLATE,
			evidencePolicy: DEFAULT_NEWS_EVIDENCE_POLICY,
		});

		assert.equal(report.canPublish, true);
		assert.equal(report.errors.length, 0);
		const warningCodes = new Set(report.warnings.map((w) => w.code));
		assert.equal(warningCodes.has("FIELD_RULE_VIOLATION"), true);
		assert.equal(warningCodes.has("DISALLOWED_SOURCE_CLASS"), true);
		assert.equal(warningCodes.has("MISSING_FALSIFIABILITY_CRITERIA"), true);
		assert.equal(warningCodes.has("POSSIBLY_NON_FALSIFIABLE"), true);
	});

	it("warns on missing required fields, timeframe, propositions, and retrieval timestamp", async () => {
		const article = {
			schema: DOCUMENT_SCHEMAS.articleBody,
			format: "plain" as const,
			title: "Minimal valid structural submission",
			body: "Valid non-empty body text.",
		};
		const articleRef = await cidFromJson(article);

		const report = lintClaimSubmission({
			manifest: {
				schema: DOCUMENT_SCHEMAS.claimManifest,
				claimTemplateVersion: 1,
				evidencePolicyVersion: 1,
				articleBodyCid: articleRef.cid,
				initialEvidenceCids: [articleRef.cid],
				propositions: [],
			},
			articleBody: article,
			initialEvidence: [{ sourceClass: "official-record" }],
			template: DEFAULT_NEWS_CLAIM_TEMPLATE,
			evidencePolicy: DEFAULT_NEWS_EVIDENCE_POLICY,
		});

		assert.equal(report.canPublish, true);
		const warningCodes = new Set(report.warnings.map((w) => w.code));
		assert.equal(warningCodes.has("MISSING_REQUIRED_FIELD"), true);
		assert.equal(warningCodes.has("MISSING_TIMEFRAME"), true);
		assert.equal(warningCodes.has("MISSING_PROPOSITIONS"), true);
		assert.equal(warningCodes.has("MISSING_RETRIEVAL_TIMESTAMP"), true);
	});
});

describe("Policy-vs-chain window linter", () => {
	it("passes when RelevancePolicy windows match on-chain RelevanceParams", () => {
		const warnings = lintPolicyAgainstChain(DEFAULT_NEWS_RELEVANCE_POLICY, {
			commitWindowSeconds: DEFAULT_NEWS_RELEVANCE_POLICY.commitWindowSeconds,
			revealWindowSeconds: DEFAULT_NEWS_RELEVANCE_POLICY.revealWindowSeconds,
		});
		assert.equal(warnings.length, 0);
	});

	it("reports mismatches and states that on-chain values are authoritative", () => {
		const warnings = lintPolicyAgainstChain(DEFAULT_NEWS_RELEVANCE_POLICY, {
			commitWindowSeconds: 3600n,
			revealWindowSeconds: 7200n,
		});
		assert.equal(warnings.length, 2);
		assert.equal(warnings[0]?.code, "CHAIN_COMMIT_WINDOW_MISMATCH");
		assert.match(warnings[0]?.message ?? "", /authoritative/i);
		assert.equal(warnings[1]?.code, "CHAIN_REVEAL_WINDOW_MISMATCH");
		assert.match(warnings[1]?.message ?? "", /authoritative/i);
	});
});
