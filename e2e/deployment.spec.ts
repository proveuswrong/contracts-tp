import assert from "node:assert/strict";
import {
	createIndexerClient,
	INDEXER_ROUTES,
	matchRoutePath,
} from "@truth-post/sdk";
import { expect, test } from "./fixtures.ts";

test("action forms read pool rules and assignments from the deployment used to sign", async ({
	page,
	deployment,
	seed,
	stack,
	wallet,
}) => {
	const { deploymentId } = deployment;
	const [baseUrl] = stack.urls.indexers;
	const round = await createIndexerClient({ baseUrl }).getRound(
		BigInt(deployment.newsPoolId),
		BigInt(seed.roundIds.adoptedScore),
		deploymentId,
	);
	const curator = round?.draftedCurators[0]?.curator;
	assert(curator, "Seed a curator with a past assignment");

	const read = async (route: keyof typeof INDEXER_ROUTES) => {
		const request = await page.waitForRequest(
			(req) =>
				matchRoutePath(
					INDEXER_ROUTES[route].path,
					new URL(req.url()).pathname,
				) !== null,
		);
		return new URL(request.url()).searchParams.get("deploymentId");
	};
	const author = read("listPools");
	await page.goto("/author");
	expect.soft(await author).toBe(deploymentId);

	const defaults = read("getPool");
	await page.goto("/pools/new");
	expect.soft(await defaults).toBe(deploymentId);

	await page.goto("/curate");
	await expect(
		page.getByRole("button", { name: "Connect wallet", exact: true }),
	).toBeVisible();
	const assignments = read("getCurator");
	const pastRound = read("getRound");
	await wallet.connectSynthetic(curator);
	expect.soft(await assignments).toBe(deploymentId);
	expect(await pastRound).toBe(deploymentId);
});

test("the pool queue belongs to pool actions, not a debunked claim's record", async ({
	page,
	deployment,
	seed,
	wallet,
}) => {
	const pool = `/pools/${deployment.newsPoolId}`;
	const schedule = page.getByRole("button", { name: /schedule due round/i });
	await page.goto(pool);
	await page.locator("summary").filter({ hasText: "Pool actions" }).click();
	await expect(schedule).toBeVisible();

	await page.goto(`${pool}/claims/${seed.claimIds.debunked}`);
	await expect(
		page.getByRole("heading", { name: "Claim actions" }),
	).toBeAttached();
	await wallet.connectSynthetic("authorAlice");
	await expect(
		page.getByRole("button", { name: "Withdraw accuracy credit" }),
	).toBeVisible();
	await expect(schedule).toHaveCount(0);
	await expect(page.getByText(/^Next in /)).toHaveCount(0);
});
