import { expect, test } from "@playwright/test";

test("curator openings survive reload and conflicting saves in this browser profile", async ({
	page,
}) => {
	await page.goto("/");
	const modulePath = "/src/actions/openings.ts";
	const record = await page.evaluate(async (path) => {
		const vault: typeof import("../apps/web/src/actions/openings.ts") =
			await import(path);
		const vote = vault.createOpening("0.735");
		const id = {
			deploymentId: crypto.randomUUID(),
			roundId: 1n,
			account: "0x0000000000000000000000000000000000000001",
			commitment: vote.salt,
		} as const;
		const missing = (await vault.readOpening(id)) === undefined;
		const invalidRejected = await vault
			.saveOpening(id, { ...vote, salt: "0x01" })
			.then(
				() => false,
				() => true,
			);
		await vault.saveOpening(id, vote);
		return { vote, id, missing, invalidRejected };
	}, modulePath);
	expect(record.missing).toBe(true);
	expect(record.invalidRejected).toBe(true);
	await page.reload();
	const persisted = await page.evaluate(
		async ({ path, id, vote }) => {
			const vault: typeof import("../apps/web/src/actions/openings.ts") =
				await import(path);
			const afterReload = await vault.readOpening(id);
			await vault.saveOpening(id, vote);
			let rejected = false;
			try {
				await vault.saveOpening(id, vault.createOpening("0"));
			} catch {
				rejected = true;
			}
			return {
				afterReload,
				rejected,
				afterConflict: await vault.readOpening(id),
			};
		},
		{ path: modulePath, ...record },
	);
	expect(persisted).toEqual({
		afterReload: record.vote,
		rejected: true,
		afterConflict: record.vote,
	});
});
