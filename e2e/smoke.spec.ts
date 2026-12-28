import { expect, test } from "./fixtures.ts";

test("Main Feed renders seeded claims without a wallet and synthetic wallet fixture connects and disconnects", async ({
	page,
	deployment,
	seed,
	wallet,
	chain,
}) => {
	const pageErrors: Error[] = [];
	page.on("pageerror", (error) => {
		pageErrors.push(error);
	});

	expect(seed.deploymentId).toBe(deployment.deploymentId);
	await chain.waitForIndexers();

	const newsPoolId = seed.poolIds["truth-post-news"];
	const frontPageClaimId = seed.claimIds.frontPage;

	await page.goto(`/pools/${newsPoolId}`);

	const walletRegion = page.getByRole("region", { name: "Wallet" });
	await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
	await expect(
		page.getByRole("heading", { name: "Main Feed", exact: true }),
	).toBeVisible();
	await expect(
		page.locator(`a[href="/pools/${newsPoolId}/claims/${frontPageClaimId}"]`),
	).toBeVisible();
	await expect(walletRegion.getByRole("button")).toHaveText("Connect wallet");

	const author = await wallet.connectSynthetic("authorAlice");
	await expect(walletRegion.getByRole("button")).toHaveAttribute(
		"title",
		author.address,
	);
	await wallet.disconnect();
	await expect(walletRegion.getByRole("button")).toHaveText("Connect wallet");

	expect(pageErrors).toEqual([]);
});
