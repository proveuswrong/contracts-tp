import {
	type ClaimManifest,
	ClaimManifestSchema,
	type ContentClient,
	isValidCid,
} from "@truth-post/content";
import type { Claim, SearchResult } from "@truth-post/sdk";

const MAX_MANIFEST_CACHE_ENTRIES = 512;

export interface ContentSearchResolver {
	resolveManifest(cid: string): Promise<ClaimManifest | null>;
	searchClaims(
		claims: readonly Claim[],
		query: string,
	): Promise<readonly SearchResult[]>;
	mergeSearchResults(
		indexed: readonly SearchResult[],
		resolved: readonly SearchResult[],
	): readonly SearchResult[];
}

function searchResultKey(result: SearchResult): string {
	return `${result.deploymentId}:${result.poolId.toString()}:${result.claimId.toString()}`;
}

export function createContentSearchResolver(
	contentClient: ContentClient,
): ContentSearchResolver {
	const manifestCache = new Map<string, ClaimManifest>();

	async function resolveManifest(cid: string): Promise<ClaimManifest | null> {
		if (!isValidCid(cid)) {
			return null;
		}
		const cached = manifestCache.get(cid);
		if (cached !== undefined) {
			return cached;
		}
		try {
			const fetched = await contentClient.fetchJson(cid, ClaimManifestSchema);
			if (manifestCache.size >= MAX_MANIFEST_CACHE_ENTRIES) {
				const oldestKey = manifestCache.keys().next().value;
				if (oldestKey !== undefined) {
					manifestCache.delete(oldestKey);
				}
			}
			manifestCache.set(cid, fetched.value);
			return fetched.value;
		} catch {
			return null;
		}
	}

	async function searchClaims(
		claims: readonly Claim[],
		query: string,
	): Promise<readonly SearchResult[]> {
		const needle = query.trim().toLowerCase();
		if (needle.length === 0) {
			return [];
		}
		const results: SearchResult[] = [];
		for (const claim of claims) {
			const manifest = await resolveManifest(claim.claimManifestCid);
			const matchedFields: string[] = [];
			if (claim.claimId.toString().includes(needle)) {
				matchedFields.push("claimId");
			}
			if (claim.author.toLowerCase().includes(needle)) {
				matchedFields.push("author");
			}
			if (manifest !== null) {
				if (manifest.headline.toLowerCase().includes(needle)) {
					matchedFields.push("headline");
				}
				if (manifest.summary.toLowerCase().includes(needle)) {
					matchedFields.push("summary");
				}
				if (
					manifest.propositions.some((proposition) =>
						proposition.statement.toLowerCase().includes(needle),
					)
				) {
					matchedFields.push("propositions");
				}
				if (manifest.tags?.some((tag) => tag.toLowerCase().includes(needle))) {
					matchedFields.push("tags");
				}
			}
			if (matchedFields.length > 0) {
				results.push({
					deploymentId: claim.deploymentId,
					poolId: claim.poolId,
					claimId: claim.claimId,
					claim,
					headline: manifest?.headline ?? null,
					summary: manifest?.summary ?? null,
					matchedFields,
				});
			}
		}
		return results;
	}

	function mergeSearchResults(
		indexed: readonly SearchResult[],
		resolved: readonly SearchResult[],
	): readonly SearchResult[] {
		const merged = new Map<string, SearchResult>();
		for (const entry of indexed) {
			merged.set(searchResultKey(entry), entry);
		}
		for (const entry of resolved) {
			const key = searchResultKey(entry);
			const existing = merged.get(key);
			if (existing === undefined) {
				merged.set(key, entry);
				continue;
			}
			const fields = Array.from(
				new Set([...existing.matchedFields, ...entry.matchedFields]),
			);
			merged.set(key, {
				...existing,
				headline: existing.headline ?? entry.headline,
				summary: existing.summary ?? entry.summary,
				matchedFields: fields,
			});
		}
		return Array.from(merged.values());
	}

	return {
		resolveManifest,
		searchClaims,
		mergeSearchResults,
	};
}
