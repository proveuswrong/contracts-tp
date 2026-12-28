import type { Pool } from "@truth-post/sdk";
import {
	POLICY_KINDS,
	type PolicyDocuments,
	type PolicyKind,
	policyProblems,
} from "./policyDocument.ts";
import { type ContentState, useContent } from "./useContent.ts";

export type PolicyDocumentState<K extends PolicyKind> =
	| ContentState<PolicyDocuments[K]>
	| { state: "inconsistent"; problems: readonly string[] };

/**
 * Fetches and verifies the `kind` policy document `pool` references, and reports it as `inconsistent`
 * instead of `ok` when the reference or the document's version contradicts the pool's record,
 * so no caller presents such a document as the pool's policy.
 */
export function usePolicyDocument<K extends PolicyKind>(
	pool: Pool,
	kind: K,
): PolicyDocumentState<K> {
	const ref = pool[kind];
	const { schema, version } = POLICY_KINDS[kind];
	const fetched = useContent(ref.cid, schema);
	const problems = policyProblems(
		ref,
		fetched.state === "ok" ? version(fetched.value) : null,
	);
	return problems.length > 0 ? { state: "inconsistent", problems } : fetched;
}
