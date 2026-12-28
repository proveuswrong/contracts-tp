import {
	type ClaimTemplate,
	ClaimTemplateSchema,
	type EvidencePolicy,
	EvidencePolicySchema,
	PolicyDocumentRefSchema,
	type RelevancePolicy,
	RelevancePolicySchema,
	type Schema,
	validate,
} from "@truth-post/content";
import type { PolicyRef } from "@truth-post/sdk";

export type PolicyDocuments = {
	claimTemplate: ClaimTemplate;
	evidencePolicy: EvidencePolicy;
	relevancePolicy: RelevancePolicy;
};
export type PolicyKind = keyof PolicyDocuments;

export const POLICY_KINDS: {
	readonly [K in PolicyKind]: {
		schema: Schema<PolicyDocuments[K]>;
		version: (document: PolicyDocuments[K]) => number;
	};
} = {
	claimTemplate: {
		schema: ClaimTemplateSchema,
		version: (document) => document.templateVersion,
	},
	evidencePolicy: {
		schema: EvidencePolicySchema,
		version: (document) => document.policyVersion,
	},
	relevancePolicy: {
		schema: RelevancePolicySchema,
		version: (document) => document.policyVersion,
	},
};

/**
 * Reader-facing contradictions between a pool's on-chain policy reference and itself or, once
 * fetched and verified, the document's own version (`null` before then). The contracts only
 * require references to be non-empty, so these checks are the reader's.
 */
export function policyProblems(
	ref: PolicyRef,
	documentVersion: number | null,
): string[] {
	const checked = validate(PolicyDocumentRefSchema, ref);
	const problems = checked.ok
		? []
		: checked.issues.map(
				(issue) =>
					`The pool's on-chain reference fails validation: ${issue.path ? `${issue.path}: ` : ""}${issue.message}.`,
			);
	if (documentVersion !== null && documentVersion !== ref.version) {
		problems.push(
			`The document states version ${documentVersion}, but the pool pins version ${ref.version}.`,
		);
	}
	return problems;
}
