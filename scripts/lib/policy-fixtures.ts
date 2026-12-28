import fsp from "node:fs/promises";
import path from "node:path";
import { type Cid, cidFromJson, type Hex32 } from "@truth-post/content";
import { resolveContractsFixtures } from "../stack-config.ts";
import { writeJsonAtomic } from "./json-file.ts";

export const DEFAULT_NEWS_POOL_SLUG = "truth-post-news" as const;
export const CIVIC_POOL_SLUG = "civic-infrastructure" as const;
export const LEGACY_POOL_SLUG = "legacy-wire" as const;
export const POOL_METADATA = {
	[DEFAULT_NEWS_POOL_SLUG]: {
		name: "Truth Post News (Synthetic Local)",
		topicDescription:
			"Synthetic local-development news pool featuring invented outlets (Meridian Dispatch, Harborline Chronicle) and fictional municipal and science reports.",
	},
	[CIVIC_POOL_SLUG]: {
		name: "Civic Infrastructure Monitor (Synthetic Local)",
		topicDescription:
			"Alternative synthetic pool with distinct staking, cadence, and relevance rubric parameters focused on fictional regional transit and utility projects.",
	},
	[LEGACY_POOL_SLUG]: {
		name: "Legacy Wire Archive (Synthetic Deprecated Pool)",
		topicDescription:
			"Deprecated synthetic news pool superseded by Truth Post News to exercise successor-pool discovery and archival reading.",
	},
} as const;

export type PoolSlug = keyof typeof POOL_METADATA;

export const POOL_SLUGS = Object.keys(POOL_METADATA) as readonly PoolSlug[];
const POOL_PACKAGE_SCHEMA = "truth-post/pool-package/v1" as const;
const SCORE_BAND_DECIMALS = 3;

export const POLICY_FILENAMES = {
	claimTemplate: "claim-template.json",
	evidencePolicy: "evidence-policy.json",
	relevancePolicy: "relevance-policy.json",
	poolPackage: "pool-package.json",
} as const;

export interface PolicyRefRecord {
	readonly version: number;
	readonly cid: Cid;
	readonly contentHash: Hex32;
}

export interface RelevancePolicyRefRecord extends PolicyRefRecord {
	readonly commitWindowSeconds: number;
	readonly revealWindowSeconds: number;
}

export interface PoolPackageDocument {
	readonly schema: typeof POOL_PACKAGE_SCHEMA;
	readonly slug: PoolSlug;
	readonly name: string;
	readonly topicDescription: string;
	readonly claimTemplate: PolicyRefRecord;
	readonly evidencePolicy: PolicyRefRecord;
	readonly relevancePolicy: PolicyRefRecord;
}

export interface PolicyRefsDocument {
	readonly slug: PoolSlug;
	readonly name: string;
	readonly topicDescription: string;
	readonly packageHash: Hex32;
	readonly claimTemplate: PolicyRefRecord;
	readonly evidencePolicy: PolicyRefRecord;
	readonly relevancePolicy: RelevancePolicyRefRecord;
}

export interface ClaimTemplateDoc {
	readonly schema: string;
	readonly templateVersion: number;
	readonly [key: string]: unknown;
}

export interface EvidencePolicyDoc {
	readonly schema: string;
	readonly policyVersion: number;
	readonly [key: string]: unknown;
}

export interface RelevanceRubricBandDoc {
	readonly scoreBand: string;
	readonly minScore: number;
	readonly maxScore: number;
	readonly label: string;
	readonly description: string;
}

export interface RelevancePolicyDoc {
	readonly schema: string;
	readonly policyVersion: number;
	readonly scoringRubric: readonly RelevanceRubricBandDoc[];
	readonly commitWindowSeconds: number;
	readonly revealWindowSeconds: number;
	readonly [key: string]: unknown;
}

export interface PoolPolicyBundle {
	readonly slug: PoolSlug;
	readonly claimTemplate: ClaimTemplateDoc;
	readonly evidencePolicy: EvidencePolicyDoc;
	readonly relevancePolicy: RelevancePolicyDoc;
	readonly poolPackage: PoolPackageDocument;
	readonly packageCid: Cid;
	readonly packageHash: Hex32;
	readonly documents: readonly {
		readonly filename: string;
		readonly cid: Cid;
		readonly contentHash: Hex32;
		readonly bytes: Uint8Array;
	}[];
}

export function poolDirectory(contractsDir: string, slug: PoolSlug): string {
	return path.join(resolveContractsFixtures(contractsDir).poolsDir, slug);
}

export function poolPolicyFilePath(
	contractsDir: string,
	slug: PoolSlug,
	file: keyof typeof POLICY_FILENAMES,
): string {
	return path.join(poolDirectory(contractsDir, slug), POLICY_FILENAMES[file]);
}

function formatScoreBand(minScore: number, maxScore: number): string {
	return `${minScore.toFixed(SCORE_BAND_DECIMALS)} - ${maxScore.toFixed(SCORE_BAND_DECIMALS)}`;
}

function assertRelevancePolicyConsistent(
	slug: PoolSlug,
	policy: RelevancePolicyDoc,
): void {
	if (
		!Number.isInteger(policy.commitWindowSeconds) ||
		policy.commitWindowSeconds <= 0 ||
		!Number.isInteger(policy.revealWindowSeconds) ||
		policy.revealWindowSeconds <= 0
	) {
		throw new Error(
			`Relevance policy windows for ${slug} must be positive integers, got commit=${policy.commitWindowSeconds}s reveal=${policy.revealWindowSeconds}s`,
		);
	}
	for (const band of policy.scoringRubric) {
		const expectedBand = formatScoreBand(band.minScore, band.maxScore);
		if (band.minScore > band.maxScore || band.scoreBand !== expectedBand) {
			throw new Error(
				`Relevance rubric scoreBand mismatch for ${slug}: expected "${expectedBand}", got "${band.scoreBand}"`,
			);
		}
	}
}

async function readJson<T>(filePath: string): Promise<T> {
	const raw = await fsp.readFile(filePath, "utf8");
	return JSON.parse(raw) as T;
}

async function computePoolBundleFromSources(
	contractsDir: string,
	slug: PoolSlug,
): Promise<PoolPolicyBundle> {
	const claimTemplate = await readJson<ClaimTemplateDoc>(
		poolPolicyFilePath(contractsDir, slug, "claimTemplate"),
	);
	const evidencePolicy = await readJson<EvidencePolicyDoc>(
		poolPolicyFilePath(contractsDir, slug, "evidencePolicy"),
	);
	const relevancePolicy = await readJson<RelevancePolicyDoc>(
		poolPolicyFilePath(contractsDir, slug, "relevancePolicy"),
	);
	assertRelevancePolicyConsistent(slug, relevancePolicy);

	const [claimDigest, evidenceDigest, relevanceDigest] = await Promise.all([
		cidFromJson(claimTemplate),
		cidFromJson(evidencePolicy),
		cidFromJson(relevancePolicy),
	]);

	const meta = POOL_METADATA[slug];
	const poolPackage: PoolPackageDocument = {
		schema: POOL_PACKAGE_SCHEMA,
		slug,
		name: meta.name,
		topicDescription: meta.topicDescription,
		claimTemplate: {
			version: claimTemplate.templateVersion,
			cid: claimDigest.cid,
			contentHash: claimDigest.contentHash,
		},
		evidencePolicy: {
			version: evidencePolicy.policyVersion,
			cid: evidenceDigest.cid,
			contentHash: evidenceDigest.contentHash,
		},
		relevancePolicy: {
			version: relevancePolicy.policyVersion,
			cid: relevanceDigest.cid,
			contentHash: relevanceDigest.contentHash,
		},
	};

	const packageDigest = await cidFromJson(poolPackage);

	return {
		slug,
		claimTemplate,
		evidencePolicy,
		relevancePolicy,
		poolPackage,
		packageCid: packageDigest.cid,
		packageHash: packageDigest.contentHash,
		documents: [
			{
				filename: POLICY_FILENAMES.claimTemplate,
				cid: claimDigest.cid,
				contentHash: claimDigest.contentHash,
				bytes: claimDigest.bytes,
			},
			{
				filename: POLICY_FILENAMES.evidencePolicy,
				cid: evidenceDigest.cid,
				contentHash: evidenceDigest.contentHash,
				bytes: evidenceDigest.bytes,
			},
			{
				filename: POLICY_FILENAMES.relevancePolicy,
				cid: relevanceDigest.cid,
				contentHash: relevanceDigest.contentHash,
				bytes: relevanceDigest.bytes,
			},
			{
				filename: POLICY_FILENAMES.poolPackage,
				cid: packageDigest.cid,
				contentHash: packageDigest.contentHash,
				bytes: packageDigest.bytes,
			},
		],
	};
}

export function buildPolicyRefsFromBundle(
	bundle: PoolPolicyBundle,
): PolicyRefsDocument {
	return {
		slug: bundle.poolPackage.slug,
		name: bundle.poolPackage.name,
		topicDescription: bundle.poolPackage.topicDescription,
		packageHash: bundle.packageHash,
		claimTemplate: bundle.poolPackage.claimTemplate,
		evidencePolicy: bundle.poolPackage.evidencePolicy,
		relevancePolicy: {
			...bundle.poolPackage.relevancePolicy,
			commitWindowSeconds: bundle.relevancePolicy.commitWindowSeconds,
			revealWindowSeconds: bundle.relevancePolicy.revealWindowSeconds,
		},
	};
}

function findDefaultNewsBundle(
	bundles: readonly PoolPolicyBundle[],
): PoolPolicyBundle {
	const found = bundles.find(
		(bundle) => bundle.slug === DEFAULT_NEWS_POOL_SLUG,
	);
	if (found === undefined) {
		throw new Error(
			`Missing default pool policy bundle "${DEFAULT_NEWS_POOL_SLUG}"`,
		);
	}
	return found;
}

function assertPolicyRefMatches(
	label: string,
	actual: PolicyRefRecord,
	expected: PolicyRefRecord,
): void {
	if (
		actual.version !== expected.version ||
		actual.cid !== expected.cid ||
		actual.contentHash !== expected.contentHash
	) {
		throw new Error(
			`Policy package digest mismatch for ${label}: expected ${expected.cid} (${expected.contentHash}), got ${actual.cid} (${actual.contentHash})`,
		);
	}
}

export async function loadPoolPolicyBundle(
	contractsDir: string,
	slug: PoolSlug,
): Promise<PoolPolicyBundle> {
	const computed = await computePoolBundleFromSources(contractsDir, slug);
	const onDiskPackage = await readJson<PoolPackageDocument>(
		poolPolicyFilePath(contractsDir, slug, "poolPackage"),
	);
	assertPolicyRefMatches(
		`${slug}.claimTemplate`,
		onDiskPackage.claimTemplate,
		computed.poolPackage.claimTemplate,
	);
	assertPolicyRefMatches(
		`${slug}.evidencePolicy`,
		onDiskPackage.evidencePolicy,
		computed.poolPackage.evidencePolicy,
	);
	assertPolicyRefMatches(
		`${slug}.relevancePolicy`,
		onDiskPackage.relevancePolicy,
		computed.poolPackage.relevancePolicy,
	);
	const onDiskDigest = await cidFromJson(onDiskPackage);
	if (onDiskDigest.contentHash !== computed.packageHash) {
		throw new Error(
			`Policy package digest mismatch for ${slug}.poolPackage: expected ${computed.packageHash}, got ${onDiskDigest.contentHash}`,
		);
	}
	return computed;
}

export async function verifyPolicyFixtures(
	contractsDir: string,
): Promise<readonly PoolPolicyBundle[]> {
	const bundles: PoolPolicyBundle[] = [];
	for (const slug of POOL_SLUGS) {
		bundles.push(await loadPoolPolicyBundle(contractsDir, slug));
	}
	const defaultBundle = findDefaultNewsBundle(bundles);
	const expectedRefs = buildPolicyRefsFromBundle(defaultBundle);
	const { policyRefs } = resolveContractsFixtures(contractsDir);
	const onDiskRefs = await readJson<PolicyRefsDocument>(policyRefs);
	const [expectedDigest, actualDigest] = await Promise.all([
		cidFromJson(expectedRefs),
		cidFromJson(onDiskRefs),
	]);
	if (expectedDigest.contentHash !== actualDigest.contentHash) {
		throw new Error(
			`Policy refs digest mismatch in ${policyRefs}: run syncPolicyFixtures to regenerate`,
		);
	}
	return bundles;
}

export async function syncPolicyFixtures(
	contractsDir: string,
): Promise<readonly PoolPolicyBundle[]> {
	const bundles: PoolPolicyBundle[] = [];
	for (const slug of POOL_SLUGS) {
		const bundle = await computePoolBundleFromSources(contractsDir, slug);
		await writeJsonAtomic(
			poolPolicyFilePath(contractsDir, slug, "poolPackage"),
			bundle.poolPackage,
		);
		bundles.push(bundle);
	}
	const defaultBundle = findDefaultNewsBundle(bundles);
	await writeJsonAtomic(
		resolveContractsFixtures(contractsDir).policyRefs,
		buildPolicyRefsFromBundle(defaultBundle),
	);
	return bundles;
}
