import { expect, test } from "./fixtures.ts";

test("directory renders without a wallet and synthetic wallet fixture connects and disconnects", async ({
	page,
	deployment,
	seed,
	wallet,
}) => {
	const pageErrors: Error[] = [];
	page.on("pageerror", (error) => {
		pageErrors.push(error);
	});

	expect(seed.deploymentId).toBe(deployment.deploymentId);

	await page.goto("/");

	const walletRegion = page.getByRole("region", { name: "Wallet" });
	await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
	await expect(
		page.getByRole("heading", { name: "Pools", exact: true }),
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
