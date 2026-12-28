import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { readJsonFileIfExists, writeJsonAtomic } from "./json-file.ts";

describe("json-file", () => {
	it("returns null for a missing file, round-trips valid JSON, and rejects undefined", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tp-stack-json-"));
		const target = path.join(tmpDir, "nested", "data.json");
		try {
			assert.equal(await readJsonFileIfExists(target), null);

			await assert.rejects(
				() => writeJsonAtomic(target, undefined),
				/Cannot serialize non-JSON value/,
			);

			const payload = { ok: true, count: 3 };
			await writeJsonAtomic(target, payload);
			assert.deepEqual(await readJsonFileIfExists(target), payload);
		} finally {
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	});
});
