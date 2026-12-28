import {
	type AdjudicationOutcome,
	ArticleBodySchema,
	type ClaimManifest,
	ClaimManifestSchema,
	type ClaimTemplate,
	type ContentClient,
	cidFromBytes,
	cidFromJson,
	cidToContentHash,
	DOCUMENT_SCHEMAS,
	type EvidenceItemDocument,
	EvidenceItemSchema,
	type EvidencePolicy,
	lintClaimSubmission,
	type PoolPackage,
	type RevisionHistoryDocument,
	RevisionHistorySchema,
	verifyBytesAgainstCid,
} from "@truth-post/content";
import { checked } from "./input.ts";

export type DocumentBytes = { cid: string; bytes: Uint8Array };
export async function publishDocuments(
	client: ContentClient,
	documents: readonly DocumentBytes[],
) {
	const snapshot = documents.map(({ cid, bytes }) => ({
		cid,
		bytes: new Uint8Array(bytes),
	}));
	await Promise.all(
		snapshot.map(async ({ cid, bytes }) => {
			if (!(await verifyBytesAgainstCid(bytes, cid)))
				throw new Error(
					`Document changed after review. No gateway confirmed ${cid}: upload stopped locally.`,
				);
		}),
	);
	const results = await Promise.all(
		snapshot.map(async ({ cid, bytes }) => {
			const receipt = await client.publishBytes(bytes);
			if (receipt.cid !== cid || !receipt.pinnedBy.length)
				throw new Error(
					`No gateway confirmed ${cid}. Check connectivity and retry. No transaction sent.`,
				);
			return receipt;
		}),
	);
	return results.every((result) => result.meetsRedundancyTarget);
}

type Attachment = Omit<
	EvidenceItemDocument,
	"schema" | "uriOrCid" | "contentHash"
> & { bytes: Uint8Array };
export async function stageEvidence({ bytes, ...metadata }: Attachment) {
	if (!bytes.length) throw new Error("Attach non-empty evidence.");
	const cid = await cidFromBytes(bytes);
	const document = checked(EvidenceItemSchema, {
		...metadata,
		schema: DOCUMENT_SCHEMAS.evidenceItem,
		uriOrCid: cid,
		contentHash: cidToContentHash(cid),
	});
	const record = await cidFromJson(document);
	return {
		document,
		reference: { uriOrCid: record.cid, contentHash: record.contentHash },
		documents: [{ bytes, cid }, record],
	};
}

type Policies = {
	pool: Pick<PoolPackage, "slug" | "claimTemplate" | "evidencePolicy">;
	template: ClaimTemplate;
	evidencePolicy: EvidencePolicy;
};
type Draft = Pick<
	ClaimManifest,
	| "headline"
	| "summary"
	| "language"
	| "propositions"
	| "timeframe"
	| "geography"
	| "publishedAt"
> & { body: string };
type Previous = {
	history: RevisionHistoryDocument;
	manifestCid: string;
	revision: number;
	outcome: AdjudicationOutcome;
};

export async function stagePublication(
	{ pool, template, evidencePolicy }: Policies,
	{ body, ...fields }: Draft,
	notes: Awaited<ReturnType<typeof stageEvidence>>[],
	previous?: Previous,
) {
	const prior = previous?.history.entries.at(-1);
	if (
		previous &&
		(prior?.manifestCid !== previous.manifestCid ||
			prior.revision !== previous.revision)
	)
		throw new Error(
			"Revision history does not match this claim. Refresh before amending.",
		);
	const articleBody = checked(ArticleBodySchema, {
		schema: DOCUMENT_SCHEMAS.articleBody,
		format: "markdown",
		title: fields.headline,
		body,
	});
	const article = await cidFromJson(articleBody);
	const pins = {
		articleBodyCid: article.cid,
		initialEvidenceCids: notes.map((note) => note.reference.uriOrCid),
		claimTemplateVersion: pool.claimTemplate.version,
		evidencePolicyVersion: pool.evidencePolicy.version,
	};
	const manifest = checked(ClaimManifestSchema, {
		schema: DOCUMENT_SCHEMAS.claimManifest,
		...fields,
		...pins,
		poolSlug: pool.slug,
		revision: (previous?.revision ?? 0) + 1,
		previousManifestCid: previous?.manifestCid ?? null,
	});
	const lint = lintClaimSubmission({
		manifest,
		articleBody,
		initialEvidence: notes.map((note) => note.document),
		template,
		evidencePolicy,
	});
	if (!lint.canPublish)
		throw new Error(lint.errors.map((finding) => finding.message).join(" · "));
	const record = await cidFromJson(manifest);
	const history = checked(RevisionHistorySchema, {
		schema: DOCUMENT_SCHEMAS.revisionHistory,
		entries: [
			...(previous?.history.entries ?? []),
			{
				revision: manifest.revision,
				manifestCid: record.cid,
				articleBodyCid: manifest.articleBodyCid,
				evidenceCids: manifest.initialEvidenceCids,
				createdAt: manifest.publishedAt,
				summary: manifest.summary,
				priorAdjudicationOutcome: previous?.outcome ?? null,
			},
		],
	});
	const log = await cidFromJson(history);
	return {
		manifest,
		history,
		warnings: lint.warnings,
		revision: {
			...pins,
			claimManifestCid: record.cid,
			revisionHistoryCid: log.cid,
		},
		documents: [
			...notes.flatMap((note) => note.documents),
			article,
			record,
			log,
		],
	};
}
