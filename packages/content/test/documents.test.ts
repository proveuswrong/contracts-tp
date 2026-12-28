import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	ArticleBodySchema,
	buildDefaultNewsPoolPackage,
	CHALLENGE_REASON_TYPES,
	ChallengeStatementSchema,
	ClaimManifestSchema,
	ClaimTemplateSchema,
	cidFromJson,
	DEFAULT_NEWS_CLAIM_TEMPLATE,
	DEFAULT_NEWS_EVIDENCE_POLICY,
	DEFAULT_NEWS_RELEVANCE_POLICY,
	EvidenceItemSchema,
	EvidencePolicySchema,
	PolicyDocumentRefSchema,
	PoolPackageSchema,
	RelevancePolicySchema,
	RelevanceRubricBandSchema,
	RevisionHistorySchema,
	validate,
} from "../src/index.ts";

describe("Policy stack and claim document schemas", () => {
	it("validates the default Truth Post news pool policy documents and package", async () => {
		assert.equal(
			validate(ClaimTemplateSchema, DEFAULT_NEWS_CLAIM_TEMPLATE).ok,
			true,
		);
		assert.equal(
			validate(EvidencePolicySchema, DEFAULT_NEWS_EVIDENCE_POLICY).ok,
			true,
		);
		assert.equal(
			validate(RelevancePolicySchema, DEFAULT_NEWS_RELEVANCE_POLICY).ok,
			true,
		);

		const bundle = await buildDefaultNewsPoolPackage();
		const pkgResult = validate(PoolPackageSchema, bundle.poolPackage);
		assert.equal(pkgResult.ok, true);
		assert.equal(
			bundle.poolPackage.claimTemplate.cid,
			bundle.claimTemplate.cid,
		);
		assert.equal(
			bundle.poolPackage.evidencePolicy.contentHash,
			bundle.evidencePolicy.contentHash,
		);
		assert.equal(
			bundle.poolPackage.relevancePolicy.version,
			DEFAULT_NEWS_RELEVANCE_POLICY.policyVersion,
		);
	});

	it("validates ClaimManifest, ArticleBody, EvidenceItem, RevisionHistory, and ChallengeStatement", async () => {
		const article = {
			schema: "truth-post/article-body/v1" as const,
			format: "markdown" as const,
			title: "Central Bank Holds Policy Rate at 3.5%",
			body: "The governing council kept the main refinancing rate unchanged at 3.5% on 2026-12-15.",
		};
		assert.equal(validate(ArticleBodySchema, article).ok, true);
		const articleRef = await cidFromJson(article);

		const evidence = {
			schema: "truth-post/evidence-item/v1" as const,
			challengeId: null,
			label: "Official Monetary Policy Press Release",
			sourceClass: "official-record",
			uriOrCid: "https://example.org/press/2026-12-15-rate-decision",
			contentHash: articleRef.contentHash,
			publishedAt: "2026-12-15T13:15:00Z",
			retrievedAt: "2026-12-15T13:20:00Z",
			authorStatement: "Primary release confirming the 3.5% rate.",
			mimeType: "text/html",
		};
		assert.equal(validate(EvidenceItemSchema, evidence).ok, true);
		const evidenceRef = await cidFromJson(evidence);

		const manifest = {
			schema: "truth-post/claim-manifest/v1" as const,
			poolSlug: "truth-post-news",
			claimTemplateVersion: 1,
			evidencePolicyVersion: 1,
			headline: article.title,
			summary:
				"The central bank kept its benchmark rate at 3.5% in December 2026.",
			language: "en",
			propositions: [
				{
					id: "p1",
					statement:
						"On 2026-12-15, the governing council held the refinancing rate at 3.5%.",
					falsifiabilityCriteria:
						"Refuted if the official decision record states a different rate.",
				},
			],
			timeframe: {
				startsAt: "2026-12-15T00:00:00Z",
				endsAt: "2026-12-15T23:59:59Z",
				description: "December 15, 2026 policy announcement",
			},
			geography: "Euro area",
			articleBodyCid: articleRef.cid,
			initialEvidenceCids: [evidenceRef.cid],
			revision: 1,
			previousManifestCid: null,
			publishedAt: "2026-12-15T13:30:00Z",
		};
		assert.equal(validate(ClaimManifestSchema, manifest).ok, true);
		const manifestRef = await cidFromJson(manifest);

		const history = {
			schema: "truth-post/revision-history/v1" as const,
			entries: [
				{
					revision: 1,
					manifestCid: manifestRef.cid,
					articleBodyCid: articleRef.cid,
					evidenceCids: [evidenceRef.cid],
					createdAt: "2026-12-15T13:30:00Z",
					summary: "Initial publication",
					priorAdjudicationOutcome: null,
				},
			],
		};
		assert.equal(validate(RevisionHistorySchema, history).ok, true);

		const challenge = {
			schema: "truth-post/challenge-statement/v1" as const,
			claimId: "1",
			challengedRevision: 1,
			challengedManifestCid: manifestRef.cid,
			reasonType: "Debunking" as const,
			challengedProposition: manifest.propositions[0]?.statement ?? "",
			rationale: "The official minutes show a 25 bps cut to 3.25%.",
			counterEvidenceCids: [evidenceRef.cid],
			createdAt: "2026-12-15T14:00:00Z",
		};
		assert.equal(validate(ChallengeStatementSchema, challenge).ok, true);
	});

	it("defines the four canonical challenge reason types in protocol order", () => {
		assert.deepEqual(CHALLENGE_REASON_TYPES, [
			"Debunking",
			"NonFalsifiable",
			"ScopeViolation",
			"TemplateViolation",
		]);
	});

	it("rejects invalid documents with path-specific issues", async () => {
		const badChallenge = {
			schema: "truth-post/challenge-statement/v1",
			claimId: "1",
			challengedRevision: 0,
			challengedManifestCid: "bad-cid",
			reasonType: "Spam",
			challengedProposition: "   ",
			counterEvidenceCids: [],
			createdAt: "not-a-date",
		};
		const result = validate(ChallengeStatementSchema, badChallenge);
		assert.equal(result.ok, false);
		if (!result.ok) {
			const paths = new Set(result.issues.map((i) => i.path));
			assert.equal(paths.has("challengedRevision"), true);
			assert.equal(paths.has("challengedManifestCid"), true);
			assert.equal(paths.has("reasonType"), true);
			assert.equal(paths.has("challengedProposition"), true);
			assert.equal(paths.has("rationale"), true);
			assert.equal(paths.has("counterEvidenceCids"), true);
			assert.equal(paths.has("createdAt"), true);
		}

		const docRef = await cidFromJson({ policy: "a" });
		const otherRef = await cidFromJson({ policy: "b" });
		assert.equal(
			validate(PolicyDocumentRefSchema, {
				version: 1,
				cid: docRef.cid,
				contentHash: docRef.contentHash,
			}).ok,
			true,
		);
		const badPolicyRef = validate(PolicyDocumentRefSchema, {
			version: 1,
			cid: docRef.cid,
			contentHash: otherRef.contentHash,
		});
		assert.equal(badPolicyRef.ok, false);

		assert.equal(
			validate(RelevanceRubricBandSchema, {
				scoreBand: "0.200 - 0.500",
				minScore: 0.2,
				maxScore: 0.5,
				label: "Moderate",
				description: "Moderate relevance",
			}).ok,
			true,
		);
		assert.equal(
			validate(RelevanceRubricBandSchema, {
				scoreBand: "0.500 - 0.200",
				minScore: 0.5,
				maxScore: 0.2,
				label: "Reversed",
				description: "Reversed bounds",
			}).ok,
			false,
		);
		assert.equal(
			validate(RelevanceRubricBandSchema, {
				scoreBand: "0.000 - 0.100",
				minScore: 0.2,
				maxScore: 0.5,
				label: "Mismatch",
				description: "Label disagrees with bounds",
			}).ok,
			false,
		);
	});
});
