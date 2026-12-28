import assert from "node:assert/strict";
import {
	ArticleBodySchema,
	ChallengeStatementSchema,
	ClaimManifestSchema,
	createContentClient,
	DOCUMENT_SCHEMAS,
	EvidenceItemSchema,
	type PublishResult,
	RevisionHistorySchema,
	type Schema,
	validate,
} from "@truth-post/content";
import {
	lacksCriteria,
	objections,
	reasonFor,
	stories,
} from "../../fixtures/scenario/stories.ts";
import {
	type PoolPolicyBundle,
	verifyPolicyFixtures,
} from "../lib/policy-fixtures.ts";
import {
	getSyntheticAccount,
	SERVICE_IDS,
	type StackUrls,
} from "../stack-config.ts";

const publishedAt = "2042-06-12T18:00:00Z";
const geography = "Lantern Shoals (fictional)";
const timeframe = { description: "Evening watch", startsAt: publishedAt };
const source = "Lantern Shoals register (synthetic)";

function pinned(result: PublishResult) {
	assert(result.meetsRedundancyTarget, JSON.stringify(result.failed));
	return result;
}

export async function openNewsroom(repoRoot: string, urls: StackUrls) {
	const client = createContentClient({
		gateways: [
			{ id: SERVICE_IDS.gatewayPrimary, baseUrl: urls.gateways[0] },
			{ id: SERVICE_IDS.gatewaySecondary, baseUrl: urls.gateways[1] },
		],
	});
	const bundles = await verifyPolicyFixtures(repoRoot);
	for (const { documents } of bundles)
		for (const doc of documents) {
			const result = pinned(await client.publishBytes(doc.bytes));
			assert.equal(result.cid, doc.cid);
		}
	async function publish<T>(schema: Schema<T>, doc: NoInfer<T>) {
		const result = validate(schema, doc);
		if (!result.ok) throw new Error(JSON.stringify(result.issues));
		return pinned(await client.publishJson(result.value));
	}
	async function evidence(excerpt: string) {
		const record = pinned(
			await client.publishJson({ source, geography, timeframe, excerpt }),
		);
		return publish(EvidenceItemSchema, {
			schema: DOCUMENT_SCHEMAS.evidenceItem,
			challengeId: null,
			label: source,
			sourceClass: "municipal-register",
			uriOrCid: record.cid,
			contentHash: record.contentHash,
			publishedAt,
			retrievedAt: publishedAt,
			authorStatement: excerpt,
			mimeType: "application/json",
		});
	}
	async function revision(key: keyof typeof stories, pool: PoolPolicyBundle) {
		const [author, headline, summary] = stories[key];
		const { outlet } = getSyntheticAccount(author);
		const item = await evidence(summary);
		const article = await publish(ArticleBodySchema, {
			schema: DOCUMENT_SCHEMAS.articleBody,
			format: "markdown",
			title: headline,
			body: `Synthetic dispatch from ${outlet} · ${geography}\n\n${summary}\n\nThe evening register is attached below. All places, records and events in this exercise are invented.`,
			citations: [{ label: source, evidenceCid: item.cid }],
		});
		const content = {
			articleBodyCid: article.cid,
			initialEvidenceCids: [item.cid],
			claimTemplateVersion: pool.claimTemplate.templateVersion,
			evidencePolicyVersion: pool.evidencePolicy.policyVersion,
		};
		const revisionNumber = 1;
		const manifest = await publish(ClaimManifestSchema, {
			schema: DOCUMENT_SCHEMAS.claimManifest,
			poolSlug: pool.slug,
			...content,
			headline,
			summary,
			language: "en",
			geography,
			tags: ["synthetic", outlet ?? "local"],
			propositions: [
				{
					id: "observation",
					statement: headline,
					...(lacksCriteria(key)
						? {}
						: {
								falsifiabilityCriteria:
									"A conflicting count in the final evening register refutes this statement.",
							}),
				},
			],
			timeframe,
			revision: revisionNumber,
			previousManifestCid: null,
			publishedAt,
		});
		const history = await publish(RevisionHistorySchema, {
			schema: DOCUMENT_SCHEMAS.revisionHistory,
			entries: [
				{
					revision: revisionNumber,
					manifestCid: manifest.cid,
					articleBodyCid: content.articleBodyCid,
					evidenceCids: content.initialEvidenceCids,
					createdAt: publishedAt,
					summary,
					priorAdjudicationOutcome: null,
				},
			],
		});
		return {
			...content,
			claimManifestCid: manifest.cid,
			revisionHistoryCid: history.cid,
		};
	}
	async function counterEvidence(
		key: keyof typeof objections,
		challengedProposition: string,
		claimId: bigint,
		challengedRevision: number,
		manifestCid: string,
	) {
		const rationale = objections[key];
		const counter = await evidence(rationale);
		const reasonType = reasonFor(key);
		const statement = await publish(ChallengeStatementSchema, {
			schema: DOCUMENT_SCHEMAS.challengeStatement,
			claimId: String(claimId),
			challengedRevision,
			challengedManifestCid: manifestCid,
			reasonType,
			challengedProposition,
			rationale,
			counterEvidenceCids: [counter.cid],
			createdAt: publishedAt,
		});
		return {
			reasonType,
			challengedProposition,
			counterEvidence: {
				uriOrCid: statement.cid,
				contentHash: statement.contentHash,
			},
		} as const;
	}
	return { bundles, revision, counterEvidence };
}
