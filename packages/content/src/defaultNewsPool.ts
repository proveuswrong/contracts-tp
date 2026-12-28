import { type Cid, cidFromJson, type Hex32 } from "./cid.ts";
import {
	type ClaimTemplate,
	DOCUMENT_SCHEMAS,
	type EvidencePolicy,
	formatRubricScoreBand,
	type PoolPackage,
	REPORT_GRID_DECIMALS,
	REPORT_GRID_STEP,
	type RelevancePolicy,
	SCORE_MAX,
	SCORE_MIN,
} from "./documents.ts";

const DEFAULT_NEWS_LANGUAGE = {
	code: "en",
	label: "English",
} as const;

export const DEFAULT_NEWS_POOL_SLUG = "truth-post-news";
export const DEFAULT_NEWS_POOL_NAME = "Truth Post General News";
export const DEFAULT_NEWS_POOL_TOPIC = `General public-interest news reporting verifiable real-world events in ${DEFAULT_NEWS_LANGUAGE.label}.`;

const DEFAULT_COMMIT_WINDOW_SECONDS = 86_400;
const DEFAULT_REVEAL_WINDOW_SECONDS = 86_400;

const WHOLE_BLOB_DEBUNKING_RULE =
	"Whole-blob accuracy rule: if any challenged proposition inside the claim blob is proven inaccurate, the entire claim is adjudicated Debunked.";

const NEWS_SOURCE_CLASS = {
	primaryDocument: "primary-document",
	officialRecord: "official-record",
	onChainRecord: "on-chain-record",
	peerReviewed: "peer-reviewed",
	statisticalDataset: "statistical-dataset",
	firsthandReporting: "firsthand-reporting",
	archivalSnapshot: "archival-snapshot",
	multimediaPrimary: "multimedia-primary",
} as const;

export const DEFAULT_NEWS_SOURCE_CLASSES: readonly string[] = Object.freeze(
	Object.values(NEWS_SOURCE_CLASS),
);

function deepFreeze<T>(value: T): T {
	if (value !== null && typeof value === "object") {
		Object.freeze(value);
		for (const child of Object.values(value as Record<string, unknown>)) {
			deepFreeze(child);
		}
	}
	return value;
}

function roundToGrid(value: number): number {
	return Number(value.toFixed(REPORT_GRID_DECIMALS));
}

function makeRubricBand(
	minScore: number,
	maxScore: number,
	label: string,
	description: string,
) {
	const roundedMin = roundToGrid(minScore);
	const roundedMax = roundToGrid(maxScore);
	return {
		scoreBand: formatRubricScoreBand(roundedMin, roundedMax),
		minScore: roundedMin,
		maxScore: roundedMax,
		label,
		description,
	};
}

const BAND_MODERATE_MIN = 0.2;
const BAND_HIGH_MIN = 0.5;
const BAND_MAJOR_MIN = 0.8;

export const DEFAULT_NEWS_CLAIM_TEMPLATE: ClaimTemplate = {
	schema: DOCUMENT_SCHEMAS.claimTemplate,
	templateVersion: 1,
	requiredFields: [
		"headline",
		"summary",
		"language",
		"articleBodyCid",
		"initialEvidenceCids",
	],
	fieldValidationRules: {
		headline: {
			description: "Concise, factual headline describing the reported event.",
			minLength: 10,
			maxLength: 200,
		},
		summary: {
			description: "Plain-language summary of the claim blob.",
			minLength: 20,
			maxLength: 600,
		},
		language: {
			description: `Language tag for ${DEFAULT_NEWS_LANGUAGE.label} ('${DEFAULT_NEWS_LANGUAGE.code}', with optional script and region subtags).`,
			pattern: `^${DEFAULT_NEWS_LANGUAGE.code}(-[A-Za-z]{4})?(-([A-Za-z]{2}|[0-9]{3}))?$`,
		},
	},
	allowedSourceClasses: [...DEFAULT_NEWS_SOURCE_CLASSES],
	challengeabilityRequirements: {
		requireExplicitPropositions: true,
		requireTimeframe: true,
		requireFalsifiabilityCriteria: true,
		guidelines: [WHOLE_BLOB_DEBUNKING_RULE],
	},
	amendmentPolicy: {
		allowAmendments: true,
		requireRevisionSummary: true,
		resetsCurrentRevisionAdjudication: true,
		preservesPriorAdjudicationHistory: true,
		notes:
			"Applies to live claims with no active or queued accuracy challenge (an active relevance appeal alone does not bar amendment); each amendment links prior revisions via revisionHistoryCid.",
	},
};

export const DEFAULT_NEWS_EVIDENCE_POLICY: EvidencePolicy = {
	schema: DOCUMENT_SCHEMAS.evidencePolicy,
	policyVersion: 1,
	admissibleSourceClasses: [...DEFAULT_NEWS_SOURCE_CLASSES],
	canonicalSources: [
		{
			name: "Official public registries and filings",
			sourceClass: NEWS_SOURCE_CLASS.officialRecord,
			uri: "https://www.loc.gov/collections/",
			description:
				"Primary government, judicial, regulatory, or institutional publications directly documenting the reported event.",
		},
		{
			name: "Public blockchain state and transactions",
			sourceClass: NEWS_SOURCE_CLASS.onChainRecord,
			uri: "https://etherscan.io/",
			description:
				"Cryptographically verifiable on-chain transactions, logs, or state proofs.",
		},
		{
			name: "Web archive snapshots",
			sourceClass: NEWS_SOURCE_CLASS.archivalSnapshot,
			uri: "https://web.archive.org/",
			description:
				"Timestamped archival captures preserving mutable web sources at retrieval time.",
		},
	],
	tieBreakRules: [
		WHOLE_BLOB_DEBUNKING_RULE,
		"Primary documents, official records, and cryptographically verifiable on-chain records outrank secondary commentary or unsourced reporting.",
		"Time-sensitive claims must be judged within the article's stated timeframe rather than against events occurring after that window.",
		"Submissions must satisfy the pool ClaimTemplate language rule and pertain to real-world news within the pool's declared topic scope.",
	],
	insufficientEvidenceRule:
		"The challenger bears the burden of providing a specific reason and supporting evidence targeting an explicit proposition. If submitted evidence is insufficient to establish inaccuracy, non-falsifiability, scope violation, or template violation, the challenge fails (ChallengeFailed).",
	nonFalsifiabilityRule:
		"A claim blob that fails to state a concrete, empirically checkable proposition — including pure opinion, unfalsifiable predictions without a bounded timeframe, or vague assertions that cannot be tested against admissible sources — is challengeable under reasonType NonFalsifiable and resolves to Debunked.",
	evidenceFreshnessRules: {
		maxAgeDaysForBreakingNews: 30,
		requireRetrievalTimestamp: true,
		requireOpenFileFormats: true,
		notes:
			"Recommended open formats include plain text, Markdown, HTML, CSV, JSON, PNG, and PDF; include publication timestamps where available.",
	},
};

export const DEFAULT_NEWS_RELEVANCE_POLICY: RelevancePolicy = {
	schema: DOCUMENT_SCHEMAS.relevancePolicy,
	policyVersion: 1,
	scoringQuestion: `How relevant and timely is this claim for readers of the ${DEFAULT_NEWS_POOL_NAME} pool right now?`,
	scoreRange: {
		min: SCORE_MIN,
		max: SCORE_MAX,
		gridStep: REPORT_GRID_STEP,
		interpretation: `Continuous relevance score on [${SCORE_MIN}, ${SCORE_MAX}] submitted on a ${REPORT_GRID_STEP} grid (${SCORE_MIN.toFixed(REPORT_GRID_DECIMALS)} to ${SCORE_MAX.toFixed(REPORT_GRID_DECIMALS)}). Scores represent comparative editorial importance and current timeliness for ranking in this pool's feed, not a probability of truth (which is handled separately by the accuracy layer).`,
	},
	scoringRubric: [
		makeRubricBand(
			SCORE_MIN,
			BAND_MODERATE_MIN - REPORT_GRID_STEP,
			"Low or stale relevance",
			"Minor local detail, superseded development, or stale news with little current reader interest.",
		),
		makeRubricBand(
			BAND_MODERATE_MIN,
			BAND_HIGH_MIN - REPORT_GRID_STEP,
			"Moderate relevance",
			"Noteworthy update of interest to a subset of general-news readers, or an older ongoing story with limited new impact.",
		),
		makeRubricBand(
			BAND_HIGH_MIN,
			BAND_MAJOR_MIN - REPORT_GRID_STEP,
			"High relevance",
			"Significant, timely development with broad public interest or meaningful downstream consequences.",
		),
		makeRubricBand(
			BAND_MAJOR_MIN,
			SCORE_MAX,
			"Major breaking or landmark relevance",
			"Urgent, high-impact public-interest event that belongs at the top of the current general-news feed.",
		),
	],
	timelinessRule:
		"Timeliness is evaluated inside relevance rather than as a separate protocol decay timer. A once-major claim should receive lower relevance scores in subsequent weekly rounds as its freshness fades unless new developments keep it salient.",
	commitWindowSeconds: DEFAULT_COMMIT_WINDOW_SECONDS,
	revealWindowSeconds: DEFAULT_REVEAL_WINDOW_SECONDS,
	coherenceRule:
		"Drafted curators commit and reveal scores independently. Coherence is evaluated against the terminal adjudicated ruling (the final valid jury ruling after appeals, or the round's seat-weighted mean if unappealed): curators within K * max(sigma, epsilon_sigma) of that terminal reference mean are coherent and share utility-token coherence redistributions; outliers beyond that band are slashed proportionally in the utility token.",
	nonParticipationRule:
		"Drafted curators who fail to commit and reveal a valid score before the reveal window closes forfeit their ETH service fee for the round and incur the protocol's utility-token non-participation slash.",
	preRevealLeakRule:
		"Disclosing an exact committed vote and its opening before the reveal deadline is punishable via a leak proof. A reporter registers before the reveal deadline (either publishing immediately or submitting a sealed registration whose proof is validated before the proof cutoff); the earliest valid registration is awarded, confiscating utility-token collateral up to the pool's leak slash multiplier and redirecting any round ETH service fee earned by the leaker to the reporter.",
};

export interface AddressedDocument<T> {
	document: T;
	cid: Cid;
	contentHash: Hex32;
	bytes: Uint8Array;
}

export interface PoolPackageBundle {
	claimTemplate: AddressedDocument<ClaimTemplate>;
	evidencePolicy: AddressedDocument<EvidencePolicy>;
	relevancePolicy: AddressedDocument<RelevancePolicy>;
	poolPackage: PoolPackage;
	poolPackageCid: Cid;
	packageHash: Hex32;
	poolPackageBytes: Uint8Array;
}

export async function buildPoolPackageBundle(params: {
	slug: string;
	name: string;
	topicDescription: string;
	claimTemplate: ClaimTemplate;
	evidencePolicy: EvidencePolicy;
	relevancePolicy: RelevancePolicy;
}): Promise<PoolPackageBundle> {
	const claimTemplate = deepFreeze(structuredClone(params.claimTemplate));
	const evidencePolicy = deepFreeze(structuredClone(params.evidencePolicy));
	const relevancePolicy = deepFreeze(structuredClone(params.relevancePolicy));
	const { slug, name, topicDescription } = params;
	const templateVersion = claimTemplate.templateVersion;
	const evidencePolicyVersion = evidencePolicy.policyVersion;
	const relevancePolicyVersion = relevancePolicy.policyVersion;

	const [templateRef, evidenceRef, relevanceRef] = await Promise.all([
		cidFromJson(claimTemplate),
		cidFromJson(evidencePolicy),
		cidFromJson(relevancePolicy),
	]);

	const poolPackage: PoolPackage = deepFreeze({
		schema: DOCUMENT_SCHEMAS.poolPackage,
		slug,
		name,
		topicDescription,
		claimTemplate: {
			version: templateVersion,
			cid: templateRef.cid,
			contentHash: templateRef.contentHash,
		},
		evidencePolicy: {
			version: evidencePolicyVersion,
			cid: evidenceRef.cid,
			contentHash: evidenceRef.contentHash,
		},
		relevancePolicy: {
			version: relevancePolicyVersion,
			cid: relevanceRef.cid,
			contentHash: relevanceRef.contentHash,
		},
	});

	const pkgRef = await cidFromJson(poolPackage);
	return {
		claimTemplate: { document: claimTemplate, ...templateRef },
		evidencePolicy: { document: evidencePolicy, ...evidenceRef },
		relevancePolicy: { document: relevancePolicy, ...relevanceRef },
		poolPackage,
		poolPackageCid: pkgRef.cid,
		packageHash: pkgRef.contentHash,
		poolPackageBytes: pkgRef.bytes,
	};
}

export async function buildDefaultNewsPoolPackage(): Promise<PoolPackageBundle> {
	return buildPoolPackageBundle({
		slug: DEFAULT_NEWS_POOL_SLUG,
		name: DEFAULT_NEWS_POOL_NAME,
		topicDescription: DEFAULT_NEWS_POOL_TOPIC,
		claimTemplate: DEFAULT_NEWS_CLAIM_TEMPLATE,
		evidencePolicy: DEFAULT_NEWS_EVIDENCE_POLICY,
		relevancePolicy: DEFAULT_NEWS_RELEVANCE_POLICY,
	});
}
