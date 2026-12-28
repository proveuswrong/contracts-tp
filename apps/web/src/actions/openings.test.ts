import assert from "node:assert/strict";
import test from "node:test";
import { size } from "viem";
import {
	createOpening,
	exportOpening,
	importOpening,
	openingId,
} from "./openings.ts";

const context = {
	deploymentId: "development",
	roundId: 22n,
	account: "0x0000000000000000000000000000000000000001",
	commitment: "0x01",
} as const;
const id = openingId(context);
const passphrase = "only an example in a test";

test("deployment, round, account and commitment each distinguish opening IDs", () => {
	assert.notEqual(id, openingId({ ...context, commitment: "0x02" }));
	assert.notEqual(id, openingId({ ...context, roundId: 23n }));
	assert.notEqual(id, openingId({ ...context, deploymentId: "another" }));
	assert.notEqual(
		id,
		openingId({
			...context,
			account: "0x0000000000000000000000000000000000000002",
		}),
	);
});

test("a backup round trip preserves thousandths and fresh salt without exposing raw fields", async () => {
	const vote = createOpening("0.735");
	assert.equal(vote.score, 735);
	assert.equal(size(vote.salt), 32);
	assert.notEqual(createOpening("0.735").salt, vote.salt);
	const backup = await exportOpening(context, vote, passphrase);
	assert.ok(!backup.includes(vote.salt));
	assert.deepEqual(Object.keys(JSON.parse(backup)).sort(), [
		"ciphertext",
		"format",
		"iv",
		"salt",
	]);
	assert.deepEqual(await importOpening(context, backup, passphrase), vote);
});

test("a wrong passphrase or another commitment cannot open an exported report", async () => {
	const backup = await exportOpening(context, createOpening("0"), passphrase);
	await assert.rejects(
		importOpening(context, backup, "not the same passphrase"),
		/backup/,
	);
	await assert.rejects(
		importOpening({ ...context, roundId: 23n }, backup, passphrase),
		/backup/,
	);
	await assert.rejects(
		importOpening({ ...context, commitment: "0x02" }, backup, passphrase),
		/backup/,
	);
	await assert.rejects(importOpening(context, "{}", passphrase), /backup/);
});
