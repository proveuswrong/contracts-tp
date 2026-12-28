import {
	type ArticleBody,
	ArticleBodyCidSchema,
	type ClaimManifest,
	type ClaimTemplate,
	DOCUMENT_SCHEMAS,
	type EvidenceItemDocument,
	type EvidencePolicy,
	type FieldValidationRule,
	InitialEvidenceCidsSchema,
	NonBlankStringSchema,
	type RelevancePolicy,
} from "./documents.ts";
import { validate } from "./schema.ts";

export type LintSeverity = "error" | "warning";

export interface LintFinding {
	severity: LintSeverity;
	code: string;
	path: string;
	message: string;
}

export interface ClaimLintReport {
	canPublish: boolean;
	errors: LintFinding[];
	warnings: LintFinding[];
}

export interface ClaimSubmissionInput {
	manifest: Partial<ClaimManifest> & Record<string, unknown>;
	articleBody?: Partial<ArticleBody> | null;
	initialEvidence?: Array<Partial<EvidenceItemDocument>>;
	template: ClaimTemplate;
	evidencePolicy: EvidencePolicy;
}

export interface ChainRelevanceWindows {
	commitWindowSeconds: number | bigint;
	revealWindowSeconds: number | bigint;
}

const NON_FALSIFIABLE_PATTERNS: readonly RegExp[] = [
	/\b(obviously|clearly|everyone knows|undeniably|best|worst|terrible|wonderful)\b/i,
	/\b(should|ought to|probably|might be|could eventually|may someday)\b/i,
];

const CONCRETE_ANCHOR_PATTERN = /\b\d+(?:\.\d+)?%?\b/;

const FIELD_RULE_VIOLATION_CODE = "FIELD_RULE_VIOLATION";

function isNonBlankString(value: unknown): value is string {
	return validate(NonBlankStringSchema, value).ok;
}

function checkFieldRule(
	fieldName: string,
	value: unknown,
	rule: FieldValidationRule,
	warnings: LintFinding[],
): void {
	if (rule.mustBeNonEmpty && !isNonBlankString(value)) {
		warnings.push({
			severity: "warning",
			code: FIELD_RULE_VIOLATION_CODE,
			path: `manifest.${fieldName}`,
			message: `Field '${fieldName}' should be non-empty (${rule.description})`,
		});
		return;
	}
	if (typeof value !== "string") {
		return;
	}
	if (rule.minLength !== undefined && value.trim().length < rule.minLength) {
		warnings.push({
			severity: "warning",
			code: FIELD_RULE_VIOLATION_CODE,
			path: `manifest.${fieldName}`,
			message: `Field '${fieldName}' is shorter than ${rule.minLength} characters`,
		});
	}
	if (rule.maxLength !== undefined && value.trim().length > rule.maxLength) {
		warnings.push({
			severity: "warning",
			code: FIELD_RULE_VIOLATION_CODE,
			path: `manifest.${fieldName}`,
			message: `Field '${fieldName}' exceeds ${rule.maxLength} characters`,
		});
	}
	if (rule.pattern !== undefined) {
		try {
			const regex = new RegExp(rule.pattern);
			if (!regex.test(value)) {
				warnings.push({
					severity: "warning",
					code: FIELD_RULE_VIOLATION_CODE,
					path: `manifest.${fieldName}`,
					message: `Field '${fieldName}' does not match template pattern ${rule.pattern}`,
				});
			}
		} catch {
			warnings.push({
				severity: "warning",
				code: "INVALID_TEMPLATE_PATTERN",
				path: `manifest.${fieldName}`,
				message: `Template pattern '${rule.pattern}' is not a valid regular expression`,
			});
		}
	}
}

function looksNonFalsifiable(statement: string): boolean {
	const hasSubjectiveMarker = NON_FALSIFIABLE_PATTERNS.some((pattern) =>
		pattern.test(statement),
	);
	const hasConcreteAnchor = CONCRETE_ANCHOR_PATTERN.test(statement);
	return hasSubjectiveMarker && !hasConcreteAnchor;
}

export function lintClaimSubmission(
	input: ClaimSubmissionInput,
): ClaimLintReport {
	const errors: LintFinding[] = [];
	const warnings: LintFinding[] = [];
	const { manifest, articleBody, initialEvidence, template, evidencePolicy } =
		input;

	if (manifest.schema !== DOCUMENT_SCHEMAS.claimManifest) {
		errors.push({
			severity: "error",
			code: "INVALID_MANIFEST_SCHEMA",
			path: "manifest.schema",
			message: `Manifest schema must be '${DOCUMENT_SCHEMAS.claimManifest}'`,
		});
	}

	if (!articleBody || !isNonBlankString(articleBody.body)) {
		errors.push({
			severity: "error",
			code: "EMPTY_ARTICLE_BODY",
			path: "articleBody.body",
			message: "Article body must be non-empty",
		});
	}

	const articleCidCheck = validate(
		ArticleBodyCidSchema,
		manifest.articleBodyCid,
	);
	if (!articleCidCheck.ok) {
		errors.push({
			severity: "error",
			code: "INVALID_ARTICLE_BODY_CID",
			path: "manifest.articleBodyCid",
			message: articleCidCheck.issues[0]?.message ?? "Invalid articleBodyCid",
		});
	}

	const evidenceCheck = validate(
		InitialEvidenceCidsSchema,
		manifest.initialEvidenceCids,
	);
	if (!evidenceCheck.ok) {
		for (const issue of evidenceCheck.issues) {
			const isItemIssue = issue.path.length > 0;
			const code = isItemIssue
				? "INVALID_EVIDENCE_CID"
				: Array.isArray(manifest.initialEvidenceCids)
					? "EMPTY_INITIAL_EVIDENCE"
					: "INVALID_INITIAL_EVIDENCE";
			errors.push({
				severity: "error",
				code,
				path: isItemIssue
					? `manifest.initialEvidenceCids${issue.path}`
					: "manifest.initialEvidenceCids",
				message: issue.message,
			});
		}
	}

	if (manifest.claimTemplateVersion !== template.templateVersion) {
		errors.push({
			severity: "error",
			code: "TEMPLATE_VERSION_MISMATCH",
			path: "manifest.claimTemplateVersion",
			message: `Expected claimTemplateVersion ${template.templateVersion}, got ${String(manifest.claimTemplateVersion)}`,
		});
	}

	if (manifest.evidencePolicyVersion !== evidencePolicy.policyVersion) {
		errors.push({
			severity: "error",
			code: "EVIDENCE_POLICY_VERSION_MISMATCH",
			path: "manifest.evidencePolicyVersion",
			message: `Expected evidencePolicyVersion ${evidencePolicy.policyVersion}, got ${String(manifest.evidencePolicyVersion)}`,
		});
	}

	for (const requiredField of template.requiredFields) {
		const value = manifest[requiredField];
		const missing =
			value === undefined ||
			value === null ||
			(typeof value === "string" && !isNonBlankString(value)) ||
			(Array.isArray(value) && value.length === 0);
		if (missing) {
			warnings.push({
				severity: "warning",
				code: "MISSING_REQUIRED_FIELD",
				path: `manifest.${requiredField}`,
				message: `Pool template expects field '${requiredField}'`,
			});
		}
	}

	for (const [fieldName, rule] of Object.entries(
		template.fieldValidationRules,
	)) {
		checkFieldRule(fieldName, manifest[fieldName], rule, warnings);
	}

	if (
		template.challengeabilityRequirements.requireTimeframe &&
		(!manifest.timeframe || !isNonBlankString(manifest.timeframe.description))
	) {
		warnings.push({
			severity: "warning",
			code: "MISSING_TIMEFRAME",
			path: "manifest.timeframe",
			message: "Pool template expects an explicit timeframe description",
		});
	}

	const propositions = Array.isArray(manifest.propositions)
		? manifest.propositions
		: [];
	if (
		template.challengeabilityRequirements.requireExplicitPropositions &&
		propositions.length === 0
	) {
		warnings.push({
			severity: "warning",
			code: "MISSING_PROPOSITIONS",
			path: "manifest.propositions",
			message:
				"Pool template expects at least one explicit falsifiable proposition",
		});
	}

	for (let i = 0; i < propositions.length; i++) {
		const prop = propositions[i];
		if (!prop) {
			continue;
		}
		if (
			template.challengeabilityRequirements.requireFalsifiabilityCriteria &&
			!isNonBlankString(prop.falsifiabilityCriteria)
		) {
			warnings.push({
				severity: "warning",
				code: "MISSING_FALSIFIABILITY_CRITERIA",
				path: `manifest.propositions[${i}].falsifiabilityCriteria`,
				message:
					"Pool template requires stating falsifiability criteria for each proposition",
			});
		}
		if (
			isNonBlankString(prop.statement) &&
			looksNonFalsifiable(prop.statement)
		) {
			warnings.push({
				severity: "warning",
				code: "POSSIBLY_NON_FALSIFIABLE",
				path: `manifest.propositions[${i}].statement`,
				message:
					"Proposition uses subjective or speculative phrasing without a concrete verifiable anchor; it may face a NonFalsifiable challenge",
			});
		}
	}

	const allowedByTemplate = new Set(template.allowedSourceClasses);
	const admissibleByPolicy = new Set(evidencePolicy.admissibleSourceClasses);
	const evidenceItems = initialEvidence ?? [];
	for (let i = 0; i < evidenceItems.length; i++) {
		const item = evidenceItems[i];
		if (!item) {
			continue;
		}
		const sourceClass = item.sourceClass;
		if (
			!isNonBlankString(sourceClass) ||
			!allowedByTemplate.has(sourceClass) ||
			!admissibleByPolicy.has(sourceClass)
		) {
			warnings.push({
				severity: "warning",
				code: "DISALLOWED_SOURCE_CLASS",
				path: `initialEvidence[${i}].sourceClass`,
				message: `Source class '${String(sourceClass)}' is outside the pool's allowed/admissible classes`,
			});
		}
		if (
			evidencePolicy.evidenceFreshnessRules.requireRetrievalTimestamp &&
			!isNonBlankString(item.retrievedAt)
		) {
			warnings.push({
				severity: "warning",
				code: "MISSING_RETRIEVAL_TIMESTAMP",
				path: `initialEvidence[${i}].retrievedAt`,
				message: "Evidence policy expects a retrieval timestamp",
			});
		}
	}

	return {
		canPublish: errors.length === 0,
		errors,
		warnings,
	};
}

function windowsMatch(
	policySeconds: number,
	chainSeconds: number | bigint,
): boolean {
	if (typeof chainSeconds === "bigint") {
		if (!Number.isInteger(policySeconds)) {
			return false;
		}
		return BigInt(policySeconds) === chainSeconds;
	}
	return policySeconds === chainSeconds;
}

export function lintPolicyAgainstChain(
	policy: RelevancePolicy,
	chainParams: ChainRelevanceWindows,
): LintFinding[] {
	const findings: LintFinding[] = [];

	if (
		!windowsMatch(policy.commitWindowSeconds, chainParams.commitWindowSeconds)
	) {
		findings.push({
			severity: "warning",
			code: "CHAIN_COMMIT_WINDOW_MISMATCH",
			path: "relevancePolicy.commitWindowSeconds",
			message: `Policy commitWindowSeconds (${policy.commitWindowSeconds}) differs from on-chain value (${chainParams.commitWindowSeconds}); on-chain value is authoritative`,
		});
	}
	if (
		!windowsMatch(policy.revealWindowSeconds, chainParams.revealWindowSeconds)
	) {
		findings.push({
			severity: "warning",
			code: "CHAIN_REVEAL_WINDOW_MISMATCH",
			path: "relevancePolicy.revealWindowSeconds",
			message: `Policy revealWindowSeconds (${policy.revealWindowSeconds}) differs from on-chain value (${chainParams.revealWindowSeconds}); on-chain value is authoritative`,
		});
	}
	return findings;
}
