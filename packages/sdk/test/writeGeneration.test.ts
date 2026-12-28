import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { contractsDirectory, contractsVariable } from "../scripts/contracts.ts";
import { buildAbiModule } from "../scripts/generate-abis.ts";
import { hashSchemas } from "../src/write/generateHashes.ts";
import { hashSchema } from "../src/write/hashSchema.generated.ts";

const root = contractsDirectory();
const unavailable = `no contracts checkout; set ${contractsVariable} to check Solidity bindings`;
const name = root
	? "checked-in ABIs, enum ordinals and hash schemas match Solidity"
	: unavailable;
test(name, { skip: root ? false : unavailable }, () => {
	assert.ok(root);
	assert.deepEqual(hashSchema, hashSchemas(root));
	const snapshot = readFileSync(
		new URL(import.meta.resolve("@truth-post/sdk/abis")),
		"utf8",
	);
	assert.ok(
		snapshot === buildAbiModule(root),
		"Stale SDK bindings: run pnpm gen:abis",
	);
});
