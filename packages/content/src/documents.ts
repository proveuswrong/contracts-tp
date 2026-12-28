import { cidToContentHash } from "./cid.ts";
import { type Infer, s } from "./schema.ts";

export const DOCUMENT_SCHEMAS = {
	claimTemplate: "truth-post/claim-template/v1",
	evidencePolicy: "truth-post/evidence-policy/v1",
	relevancePolicy: "truth-post/relevance-policy/v1",
	poolPackage: "truth-post/pool-package/v1",
	claimManifest: "truth-post/claim-manifest/v1",
	articleBody: "truth-post/article-body/v1",
	evidenceItem: "truth-post/evidence-item/v1",
	revisionHistory: "truth-post/revision-history/v1",
	challengeStatement: "truth-post/challenge-statement/v1",
} as const;

export const CHALLENGE_REASON_TYPES = [
	"Debunking",
	"NonFalsifiable",
	"ScopeViolation",
	"TemplateViolation",
] as const;

export const ADJUDICATION_OUTCOMES = [
	"Unchallenged",
	"ChallengeFailed",
	"Debunked",
] as const;

export const ARTICLE_BODY_FORMATS = ["markdown", "plain"] as const;

export const SCORE_MIN = 0 as const;
export const SCORE_MAX = 1 as const;
export const REPORT_GRID_DECIMALS = 3;
export const REPORT_GRID_STEP = 10 ** -REPORT_GRID_DECIMALS;

const nonEmptyString = s.string({ minLength: 1 });
export const NonBlankStringSchema = s.string({ pattern: /\S/ });
export const ArticleBodyCidSchema = s.cid();
const positiveInt = s.integer({ min: 1 });

export const FieldValidationRuleSchema = s.object({
	description: nonEmptyString,
	minLength: s.optional(s.integer({ min: 0 })),
	maxLength: s.optional(positiveInt),
	pattern: s.optional(nonEmptyString),
	mustBeNonEmpty: s.optional(s.boolean()),
});

export const ClaimTemplateSchema = s.object({
	schema: s.literal(DOCUMENT_SCHEMAS.claimTemplate),
	templateVersion: positiveInt,
	requiredFields: s.array(nonEmptyString, { minItems: 1 }),
	fieldValidationRules: s.record(FieldValidationRuleSchema),
	allowedSourceClasses: s.array(nonEmptyString, { minItems: 1 }),
	challengeabilityRequirements: s.object({
		requireExplicitPropositions: s.boolean(),
		requireTimeframe: s.boolean(),
		requireFalsifiabilityCriteria: s.boolean(),
		guidelines: s.array(nonEmptyString, { minItems: 1 }),
	}),
	amendmentPolicy: s.object({
		allowAmendments: s.boolean(),
		requireRevisionSummary: s.boolean(),
		resetsCurrentRevisionAdjudication: s.boolean(),
		preservesPriorAdjudicationHistory: s.boolean(),
		notes: nonEmptyString,
	}),
});

export const CanonicalSourceSchema = s.object({
	name: nonEmptyString,
	sourceClass: nonEmptyString,
	uri: nonEmptyString,
	description: nonEmptyString,
});

export const EvidencePolicySchema = s.object({
	schema: s.literal(DOCUMENT_SCHEMAS.evidencePolicy),
	policyVersion: positiveInt,
	admissibleSourceClasses: s.array(nonEmptyString, { minItems: 1 }),
	canonicalSources: s.array(CanonicalSourceSchema),
	tieBreakRules: s.array(nonEmptyString, { minItems: 1 }),
	insufficientEvidenceRule: nonEmptyString,
	nonFalsifiabilityRule: nonEmptyString,
	evidenceFreshnessRules: s.object({
		maxAgeDaysForBreakingNews: s.optional(positiveInt),
		requireRetrievalTimestamp: s.boolean(),
		requireOpenFileFormats: s.boolean(),
		notes: nonEmptyString,
	}),
});

export function formatRubricScoreBand(
	minScore: number,
	maxScore: number,
): string {
	return `${minScore.toFixed(REPORT_GRID_DECIMALS)} - ${maxScore.toFixed(REPORT_GRID_DECIMALS)}`;
}

export const RelevanceRubricBandSchema = s.refine(
	s.object({
		scoreBand: nonEmptyString,
		minScore: s.number({ min: SCORE_MIN, max: SCORE_MAX }),
		maxScore: s.number({ min: SCORE_MIN, max: SCORE_MAX }),
		label: nonEmptyString,
		description: nonEmptyString,
	}),
	(band) =>
		band.minScore <= band.maxScore &&
		band.scoreBand === formatRubricScoreBand(band.minScore, band.maxScore),
	"scoreBand must match formatted minScore - maxScore with minScore <= maxScore",
);

export const RelevancePolicySchema = s.object({
	schema: s.literal(DOCUMENT_SCHEMAS.relevancePolicy),
	policyVersion: positiveInt,
	scoringQuestion: nonEmptyString,
	scoreRange: s.object({
		min: s.literal(SCORE_MIN),
		max: s.literal(SCORE_MAX),
		gridStep: s.number({ min: REPORT_GRID_STEP, max: SCORE_MAX }),
		interpretation: nonEmptyString,
	}),
	scoringRubric: s.array(RelevanceRubricBandSchema, { minItems: 1 }),
	timelinessRule: nonEmptyString,
	commitWindowSeconds: positiveInt,
	revealWindowSeconds: positiveInt,
	coherenceRule: nonEmptyString,
	nonParticipationRule: nonEmptyString,
	preRevealLeakRule: nonEmptyString,
});

export const PolicyDocumentRefSchema = s.refine(
	s.object({
		version: positiveInt,
		cid: s.cid(),
		contentHash: s.hex32(),
	}),
	(ref) => cidToContentHash(ref.cid) === ref.contentHash,
	"contentHash must match cid digest",
);

const PoolSlugSchema = s.string({
	pattern: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
});
const ClaimIdSchema = NonBlankStringSchema;

export const PoolPackageSchema = s.object({
	schema: s.literal(DOCUMENT_SCHEMAS.poolPackage),
	slug: PoolSlugSchema,
	name: nonEmptyString,
	topicDescription: nonEmptyString,
	claimTemplate: PolicyDocumentRefSchema,
	evidencePolicy: PolicyDocumentRefSchema,
	relevancePolicy: PolicyDocumentRefSchema,
});

export const ClaimPropositionSchema = s.object({
	id: nonEmptyString,
	statement: nonEmptyString,
	falsifiabilityCriteria: s.optional(nonEmptyString),
});

export const ClaimTimeframeSchema = s.object({
	startsAt: s.optional(s.isoDateTime()),
	endsAt: s.optional(s.isoDateTime()),
	description: nonEmptyString,
});

export const InitialEvidenceCidsSchema = s.array(s.cid(), { minItems: 1 });

export const ClaimManifestSchema = s.object({
	schema: s.literal(DOCUMENT_SCHEMAS.claimManifest),
	poolSlug: s.optional(PoolSlugSchema),
	claimTemplateVersion: positiveInt,
	evidencePolicyVersion: positiveInt,
	headline: nonEmptyString,
	summary: nonEmptyString,
	language: nonEmptyString,
	propositions: s.array(ClaimPropositionSchema, { minItems: 1 }),
	timeframe: ClaimTimeframeSchema,
	geography: s.optional(nonEmptyString),
	tags: s.optional(s.array(nonEmptyString)),
	articleBodyCid: ArticleBodyCidSchema,
	initialEvidenceCids: InitialEvidenceCidsSchema,
	revision: positiveInt,
	previousManifestCid: s.nullable(s.cid()),
	publishedAt: s.isoDateTime(),
});

export const ArticleCitationSchema = s.object({
	label: nonEmptyString,
	evidenceCid: s.optional(s.cid()),
	uri: s.optional(nonEmptyString),
});

export const ArticleBodySchema = s.object({
	schema: s.literal(DOCUMENT_SCHEMAS.articleBody),
	format: s.oneOf(ARTICLE_BODY_FORMATS),
	title: NonBlankStringSchema,
	body: NonBlankStringSchema,
	citations: s.optional(s.array(ArticleCitationSchema)),
});

export const EvidenceItemSchema = s.object({
	schema: s.literal(DOCUMENT_SCHEMAS.evidenceItem),
	claimId: s.optional(ClaimIdSchema),
	challengeId: s.nullable(nonEmptyString),
	label: nonEmptyString,
	sourceClass: nonEmptyString,
	uriOrCid: nonEmptyString,
	contentHash: s.hex32(),
	publishedAt: s.isoDateTime(),
	retrievedAt: s.isoDateTime(),
	authorStatement: s.nullable(nonEmptyString),
	mimeType: s.optional(nonEmptyString),
});

export const RevisionHistoryEntrySchema = s.object({
	revision: positiveInt,
	manifestCid: s.cid(),
	articleBodyCid: ArticleBodyCidSchema,
	evidenceCids: s.array(s.cid(), { minItems: 1 }),
	createdAt: s.isoDateTime(),
	summary: nonEmptyString,
	priorAdjudicationOutcome: s.nullable(s.oneOf(ADJUDICATION_OUTCOMES)),
});

export const RevisionHistorySchema = s.object({
	schema: s.literal(DOCUMENT_SCHEMAS.revisionHistory),
	entries: s.array(RevisionHistoryEntrySchema, { minItems: 1 }),
});

export const ChallengeStatementSchema = s.object({
	schema: s.literal(DOCUMENT_SCHEMAS.challengeStatement),
	claimId: ClaimIdSchema,
	challengedRevision: positiveInt,
	challengedManifestCid: s.cid(),
	reasonType: s.oneOf(CHALLENGE_REASON_TYPES),
	challengedProposition: NonBlankStringSchema,
	rationale: NonBlankStringSchema,
	counterEvidenceCids: s.array(s.cid(), { minItems: 1 }),
	createdAt: s.isoDateTime(),
});

export type ChallengeReasonType = (typeof CHALLENGE_REASON_TYPES)[number];
export type AdjudicationOutcome = (typeof ADJUDICATION_OUTCOMES)[number];
export type FieldValidationRule = Infer<typeof FieldValidationRuleSchema>;
export type ClaimTemplate = Infer<typeof ClaimTemplateSchema>;
export type CanonicalSource = Infer<typeof CanonicalSourceSchema>;
export type EvidencePolicy = Infer<typeof EvidencePolicySchema>;
export type RelevanceRubricBand = Infer<typeof RelevanceRubricBandSchema>;
export type RelevancePolicy = Infer<typeof RelevancePolicySchema>;
export type PolicyDocumentRef = Infer<typeof PolicyDocumentRefSchema>;
export type PoolPackage = Infer<typeof PoolPackageSchema>;
export type ClaimProposition = Infer<typeof ClaimPropositionSchema>;
export type ClaimTimeframe = Infer<typeof ClaimTimeframeSchema>;
export type ClaimManifest = Infer<typeof ClaimManifestSchema>;
export type ArticleCitation = Infer<typeof ArticleCitationSchema>;
export type ArticleBody = Infer<typeof ArticleBodySchema>;
export type EvidenceItemDocument = Infer<typeof EvidenceItemSchema>;
export type RevisionHistoryEntry = Infer<typeof RevisionHistoryEntrySchema>;
export type RevisionHistoryDocument = Infer<typeof RevisionHistorySchema>;
export type ChallengeStatement = Infer<typeof ChallengeStatementSchema>;
