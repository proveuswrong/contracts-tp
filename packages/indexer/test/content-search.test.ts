import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
	type ArticleBody,
	type ClaimManifest,
	cidFromJson,
	createContentClient,
} from "@truth-post/content";
import {
	createGatewayServer,
	type GatewayServerHandle,
} from "@truth-post/content/gateway";
import type { Claim } from "@truth-post/sdk";
import { createContentSearchResolver } from "../src/server/content-search.ts";

const AUTHOR_ADDRESS = "0x1111111111111111111111111111111111111111" as const;

function makeClaim(claimId: bigint, claimManifestCid: string): Claim {
	return {
		deploymentId: "31337:0x0000000000000000000000000000000000000001",
		poolId: 1n,
		claimId,
		author: AUTHOR_ADDRESS,
		claimTemplateVersion: 1,
		evidencePolicyVersion: 1,
		articleBodyCid: claimManifestCid,
		claimManifestCid,
		initialEvidenceCids: [claimManifestCid],
		revisionHistoryCid: claimManifestCid,
		currentRevision: 1,
		revisions: [],
		authorBondWei: 100n,
		pendingBondAdjustmentWei: null,
		bondAdjustmentEffectiveAt: null,
		withdrawalAvailableAt: null,
		operationalState: "Live",
		preChallengeOperationalState: null,
		adjudicationOutcome: "Unchallenged",
		adjudicationSource: "None",
		lastResolvedAdjudicationOutcome: null,
		lastResolvedChallengeId: null,
		lastResolvedRevision: null,
		winningChallengeReason: null,
		confidenceIntegral: 100n,
		lastConfidenceAccrualBlock: 10n,
		confidenceAccrualState: "Accruing",
		activeChallengeId: null,
		queuedChallengeCount: 0,
		relevanceScore: null,
		hasFinalizedRoundForCurrentRevision: false,
		nextRelevanceRoundAt: null,
		createdAtBlock: 10n,
		updatedAtBlock: 10n,
	};
}

describe("Verified content search resolver", () => {
	let tempRoot: string;
	let gw1: GatewayServerHandle;
	let gw2: GatewayServerHandle;

	before(async () => {
		tempRoot = await mkdtemp(join(tmpdir(), "tp-indexer-search-"));
		gw1 = await createGatewayServer({
			host: "127.0.0.1",
			port: 0,
			storeDir: join(tempRoot, "gw1"),
			gatewayId: "gw-1",
			enableFaultSwitches: true,
		});
		gw2 = await createGatewayServer({
			host: "127.0.0.1",
			port: 0,
			storeDir: join(tempRoot, "gw2"),
			gatewayId: "gw-2",
			enableFaultSwitches: true,
		});
	});

	after(async () => {
		await gw1.close();
		await gw2.close();
		await rm(tempRoot, { recursive: true, force: true });
	});

	it("searches verified ClaimManifest headline, summary, propositions, and tags with gateway fallback", async () => {
		const contentClient = createContentClient({
			gateways: [
				{ id: gw1.gatewayId, baseUrl: gw1.baseUrl },
				{ id: gw2.gatewayId, baseUrl: gw2.baseUrl },
			],
		});
		const article: ArticleBody = {
			schema: "truth-post/article-body/v1",
			format: "markdown",
			title: "Grid Report",
			body: "Detailed grid measurements.",
		};
		const articlePub = await contentClient.publishJson(article);
		const manifest: ClaimManifest = {
			schema: "truth-post/claim-manifest/v1",
			poolSlug: "news",
			claimTemplateVersion: 1,
			evidencePolicyVersion: 1,
			headline: "Lisbon Metro Opens Circular Line",
			summary: "Two new stations entered passenger service.",
			language: "en",
			propositions: [
				{
					id: "p1",
					statement: "Estrela and Santos stations opened on schedule.",
				},
			],
			timeframe: {
				description: "December 2026",
			},
			articleBodyCid: articlePub.cid,
			initialEvidenceCids: [articlePub.cid],
			revision: 1,
			previousManifestCid: null,
			publishedAt: "2026-12-28T12:00:00Z",
			tags: ["transit", "lisbon"],
		};
		const manifestPub = await contentClient.publishJson(manifest);
		const claim = makeClaim(7n, manifestPub.cid);

		gw1.setFaults({ corruptCids: [manifestPub.cid] });
		const resolver = createContentSearchResolver(contentClient);

		const headlineHits = await resolver.searchClaims([claim], "circular line");
		assert.equal(headlineHits.length, 1);
		assert.deepEqual(headlineHits[0]?.matchedFields, ["headline"]);

		const summaryHits = await resolver.searchClaims(
			[claim],
			"passenger service",
		);
		assert.equal(summaryHits.length, 1);
		assert.deepEqual(summaryHits[0]?.matchedFields, ["summary"]);

		const propHits = await resolver.searchClaims([claim], "estrela");
		assert.equal(propHits.length, 1);
		assert.equal(propHits[0]?.headline, manifest.headline);
		assert.deepEqual(propHits[0]?.matchedFields, ["propositions"]);

		const tagHits = await resolver.searchClaims([claim], "transit");
		assert.equal(tagHits.length, 1);
		assert.deepEqual(tagHits[0]?.matchedFields, ["tags"]);
	});

	it("returns null for malformed or unpinned CIDs and still matches claim metadata", async () => {
		const contentClient = createContentClient({
			gateways: [{ id: gw1.gatewayId, baseUrl: gw1.baseUrl }],
		});
		const resolver = createContentSearchResolver(contentClient);
		assert.equal(await resolver.resolveManifest("not-a-valid-cid"), null);

		const { cid: unpinnedCid } = await cidFromJson({ unpinned: true });
		assert.equal(await resolver.resolveManifest(unpinnedCid), null);

		const malformedClaim = makeClaim(42n, "not-a-valid-cid");
		const missingClaim = makeClaim(43n, unpinnedCid);
		const hits = await resolver.searchClaims(
			[malformedClaim, missingClaim],
			"42",
		);
		assert.equal(hits.length, 1);
		assert.equal(hits[0]?.claimId, 42n);
		assert.equal(hits[0]?.headline, null);
		assert.deepEqual(hits[0]?.matchedFields, ["claimId"]);
	});

	it("merges indexed and gateway-resolved search results without duplicates", async () => {
		const contentClient = createContentClient({
			gateways: [{ id: gw1.gatewayId, baseUrl: gw1.baseUrl }],
		});
		const resolver = createContentSearchResolver(contentClient);
		const claim = makeClaim(9n, "not-a-cid");
		const merged = resolver.mergeSearchResults(
			[
				{
					deploymentId: claim.deploymentId,
					poolId: claim.poolId,
					claimId: claim.claimId,
					claim,
					headline: null,
					summary: null,
					matchedFields: ["claimId"],
				},
			],
			[
				{
					deploymentId: claim.deploymentId,
					poolId: claim.poolId,
					claimId: claim.claimId,
					claim,
					headline: "Resolved Headline",
					summary: "Resolved Summary",
					matchedFields: ["headline", "claimId"],
				},
			],
		);
		assert.equal(merged.length, 1);
		assert.equal(merged[0]?.headline, "Resolved Headline");
		assert.deepEqual(merged[0]?.matchedFields, ["claimId", "headline"]);
	});
});
