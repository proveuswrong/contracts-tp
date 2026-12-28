import { DEFAULT_NEWS_POOL_SLUG } from "@truth-post/content";
import { MAX_INDEXER_LAG_BLOCKS } from "@truth-post/sdk";
import { expect, test } from "./fixtures.ts";

const STALE_LAG_BLOCKS = Number(MAX_INDEXER_LAG_BLOCKS + 1n);

function poolFeedPath(poolId: string): string {
	return `/pools/${poolId}`;
}

function claimDetailPath(poolId: string, claimId: string): string {
	return `${poolFeedPath(poolId)}/claims/${claimId}`;
}

function roundDetailPath(
	poolId: string,
	claimId: string,
	roundId: string,
): string {
	return `${claimDetailPath(poolId, claimId)}/rounds/${roundId}`;
}

test.describe("Browser fault and resilience journeys", () => {
	test("primary indexer failing: reader is served by secondary and page names the source", async ({
		page,
		seed,
		faults,
	}) => {
		const poolId = seed.poolIds[DEFAULT_NEWS_POOL_SLUG];
		await faults.setIndexer("primary", { failRequests: true });

		await page.goto(poolFeedPath(poolId));

		const sources = page.getByRole("status", { name: "Data sources" });
		await expect(sources).toContainText("Read from Indexer 2");
		await expect(sources).toContainText("Skipped: Indexer 1");
		await expect(page.locator("li.feed-item").first()).toBeVisible();
	});

	test("both indexers down: claim page loads from chain and says so, feed page reports outage without partial feed", async ({
		page,
		seed,
		faults,
	}) => {
		const poolId = seed.poolIds[DEFAULT_NEWS_POOL_SLUG];
		const claimId = seed.claimIds.adoptedScore;
		await faults.setIndexer("primary", { failRequests: true });
		await faults.setIndexer("secondary", { failRequests: true });

		await page.goto(poolFeedPath(poolId));
		await expect(
			page.getByText("is unavailable: no indexer is answering"),
		).toBeVisible();
		await expect(
			page.getByText(
				"Ranked feeds and pool health are computed by indexers and cannot be assembled from the chain alone.",
			),
		).toBeVisible();
		await expect(page.locator("li.feed-item")).toHaveCount(0);

		await page.goto(claimDetailPath(poolId, claimId));
		const sources = page.getByRole("status", { name: "Data sources" });
		await expect(sources).toContainText(
			"No indexer could answer with fresh data, so this page is assembled from the chain directly.",
		);
		await expect(page.getByText(`Claim ${claimId}`).first()).toBeVisible();
		await expect(
			page.getByRole("heading", { name: "Propositions", exact: true }),
		).toBeVisible();
		await expect(
			page.getByRole("heading", { name: "Article", exact: true }),
		).toBeVisible();
	});

	test("stale indexer: content is labelled stale", async ({
		page,
		seed,
		faults,
	}) => {
		const poolId = seed.poolIds[DEFAULT_NEWS_POOL_SLUG];
		await faults.setIndexer("primary", {
			serveStaleBlocks: STALE_LAG_BLOCKS,
		});
		await faults.setIndexer("secondary", { failRequests: true });

		await page.goto(poolFeedPath(poolId));

		const sources = page.getByRole("status", { name: "Data sources" });
		await expect(sources).toContainText(
			"This record is stale: newer events may be missing.",
		);
		await expect(sources).toContainText("blocks behind the chain");
		await expect(page.locator("li.feed-item").first()).toBeVisible();
	});

	test("one gateway failing: document is served by the other gateway and verified", async ({
		page,
		seed,
		faults,
	}) => {
		const poolId = seed.poolIds[DEFAULT_NEWS_POOL_SLUG];
		const claimId = seed.claimIds.adoptedScore;
		await faults.setGateway("primary", { failRequests: true });

		await page.goto(claimDetailPath(poolId, claimId));

		await expect(
			page.getByRole("heading", { name: "Propositions" }),
		).toBeVisible();
		await expect(page.getByRole("heading", { name: "Article" })).toBeVisible();
		await expect(
			page
				.getByText(/Gateway 1 .* failed .* Served by Gateway 2 .* verified/)
				.first(),
		).toBeVisible();
	});

	test("all gateways failing: chain record still shows and document is reported unavailable in place", async ({
		page,
		seed,
		faults,
	}) => {
		const poolId = seed.poolIds[DEFAULT_NEWS_POOL_SLUG];
		const claimId = seed.claimIds.adoptedScore;
		await faults.setGateway("primary", { failRequests: true });
		await faults.setGateway("secondary", { failRequests: true });

		await page.goto(claimDetailPath(poolId, claimId));

		await expect(
			page.getByRole("heading", { name: `Claim ${claimId}` }),
		).toBeVisible();
		await expect(page.getByText("The claim text is unavailable")).toBeVisible();
		await expect(
			page.getByText("The article body is unavailable"),
		).toBeVisible();
		await expect(
			page
				.getByText(
					"It could not be fetched and verified against its on-chain identifier. The chain record on this page is complete and unaffected.",
				)
				.first(),
		).toBeVisible();
	});

	test("gateway returning bytes that do not match identifier: rejected and never rendered", async ({
		page,
		seed,
		faults,
	}) => {
		const poolId = seed.poolIds[DEFAULT_NEWS_POOL_SLUG];
		const claimId = seed.claimIds.adoptedScore;
		await faults.setGateway("primary", { corruptBytes: true });
		await faults.setGateway("secondary", { corruptBytes: true });

		await page.goto(claimDetailPath(poolId, claimId));

		await expect(
			page.getByRole("heading", { name: `Claim ${claimId}` }),
		).toBeVisible();
		await expect(page.getByText("The claim text is unavailable")).toBeVisible();
		await expect(
			page.getByText("The article body is unavailable"),
		).toBeVisible();
		await expect(
			page
				.getByText(
					/CID verification failed: response bytes do not match digest/,
				)
				.first(),
		).toBeVisible();
		await expect(
			page.getByRole("heading", { name: "Propositions", exact: true }),
		).toHaveCount(0);
		await expect(
			page.getByRole("heading", { name: "Article", exact: true }),
		).toHaveCount(0);
	});

	test("no wallet present: every reading page works and action panels explain what is needed", async ({
		page,
		seed,
	}) => {
		const poolId = seed.poolIds[DEFAULT_NEWS_POOL_SLUG];
		const claimId = seed.claimIds.adoptedScore;
		const commitClaimId = seed.claimIds.commit;
		const commitRoundId = seed.roundIds.commit;

		const readingRoutes = [
			{ path: "/", heading: "Pools" },
			{ path: poolFeedPath(poolId), heading: "Main Feed" },
			{
				path: `${poolFeedPath(poolId)}/under-dispute`,
				heading: "Under Dispute",
			},
			{ path: `${poolFeedPath(poolId)}/archive`, heading: "Archive" },
			{
				path: `${poolFeedPath(poolId)}/awaiting-relevance`,
				heading: "Awaiting relevance",
			},
			{ path: `${poolFeedPath(poolId)}/policies`, heading: "Policies" },
			{ path: `${poolFeedPath(poolId)}/health`, heading: /health/i },
			{ path: "/status", heading: "Deployment and read services" },
		] as const;

		for (const route of readingRoutes) {
			await page.goto(route.path);
			await expect(
				page.getByRole("heading", { name: route.heading }).first(),
			).toBeVisible();
			await expect(page.getByText("could not be read")).toHaveCount(0);
		}

		await page.goto(claimDetailPath(poolId, claimId));
		await expect(page.getByText(`Claim ${claimId}`).first()).toBeVisible();
		await expect(page.getByText(/Connect a wallet to act\./)).toBeVisible();

		await page.goto(roundDetailPath(poolId, commitClaimId, commitRoundId));
		await expect(
			page.getByRole("heading", { name: /Relevance round/i }).first(),
		).toBeVisible();
		await expect(
			page.getByText("Connect a drafted wallet to commit or reveal."),
		).toBeVisible();
	});
});
