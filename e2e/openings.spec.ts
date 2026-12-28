import { expect, test } from "@playwright/test";
import { computeLeakSealHash, parseDeploymentConfig } from "@truth-post/sdk";
import { relevanceEngineAbi } from "@truth-post/sdk/abis";
import { decodeFunctionData, keccak256, stringToHex } from "viem";

type Vault = typeof import("../apps/web/src/actions/openings.ts");
const modulePath = "/src/actions/openings.ts";

test("a seal is ready for signing only with its reporter nonce readable and recoverable", async ({
	page,
	request,
}) => {
	const deployment = parseDeploymentConfig(
		await (await request.get("/runtime-config.json")).json(),
	);
	const report = {
		roundId: 1n,
		accused: deployment.addresses.poolRegistry,
		reporter: deployment.addresses.arbitrator,
		reportThousandths: 480,
		salt: keccak256(stringToHex("synthetic leaked opening")),
	};
	await page.goto("/");
	const prepared = await page.evaluate(
		async ({ deployment, report, path }) => {
			const vault: Vault = await import(path);
			const { call, ref } = await vault.prepareSealedReport({
				...report,
				deployment,
			});
			const saved = await vault.readNonce(ref);
			if (!saved) throw new Error("Missing nonce at signing boundary");
			const passphrase = crypto.randomUUID();
			const backup = await vault.exportNonce(ref, passphrase);
			const sources = { selected: "", manual: "", backup, passphrase };
			const input = { ...report, deployment };
			const { sealNonce: restored } = await vault.recoverNonce(input, sources);
			const conflict = await vault
				.recoverNonce(input, { ...sources, selected: ref.seal })
				.catch((e) => e.message);
			const missing = await vault
				.readNonce({ ...ref, accused: report.reporter })
				.catch((e) => e.message);
			const local = await vault.localSeals({
				deploymentId: ref.deploymentId,
				roundId: ref.roundId,
			});
			return { call, saved, restored, backup, ref, conflict, missing, local };
		},
		{ deployment, report, path: modulePath },
	);
	expect(prepared.restored).toEqual(prepared.saved);
	expect(prepared.conflict).toMatch(/exactly one/);
	expect(prepared.missing).toMatch(/No nonce found/);
	expect(prepared.local).toEqual([
		{ ...prepared.ref, accused: report.accused.toLowerCase() },
	]);
	expect(prepared.backup).not.toContain(report.salt);
	expect(prepared.backup).not.toContain(prepared.saved);
	const seal = computeLeakSealHash({
		...report,
		engine: deployment.addresses.relevanceEngine,
		chainId: deployment.chainId,
		sealNonce: prepared.saved,
	});
	expect(prepared.ref.seal).toBe(seal);
	expect(
		decodeFunctionData({ abi: relevanceEngineAbi, data: prepared.call.data }),
	).toEqual({
		functionName: "registerSealedLeak",
		args: [report.roundId, report.accused, seal],
	});
});

test("curator openings survive reload and conflicting saves in this browser profile", async ({
	page,
}) => {
	await page.goto("/");
	const record = await page.evaluate(async (path) => {
		const vault: Vault = await import(path);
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
			const vault: Vault = await import(path);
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
