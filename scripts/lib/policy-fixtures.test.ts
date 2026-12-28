import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { cidFromJson } from "@truth-post/content";
import { writeJsonAtomic } from "./json-file.ts";
import {
	buildPolicyRefsFromBundle,
	DEFAULT_NEWS_POOL_SLUG,
	loadPoolPolicyBundle,
	POLICY_REFS_RELATIVE_PATH,
	POOL_SLUGS,
	poolDirectory,
	poolPolicyFilePath,
	verifyPolicyFixtures,
} from "./policy-fixtures.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const HEX32_HEX_DIGITS = 64;

describe("policy-fixtures", () => {
	it("loads all synthetic pool policy bundles and verifies fixtures/policy-refs.json matches default news pool", async () => {
		const bundles = await verifyPolicyFixtures(REPO_ROOT);
		assert.deepEqual(
			bundles.map((bundle) => bundle.slug),
			[...POOL_SLUGS],
		);

		const newsBundle = bundles.find(
			(bundle) => bundle.slug === DEFAULT_NEWS_POOL_SLUG,
		);
		assert.ok(newsBundle !== undefined);
		assert.ok(
			Number.isInteger(newsBundle.relevancePolicy.commitWindowSeconds) &&
				newsBundle.relevancePolicy.commitWindowSeconds > 0,
		);
		assert.ok(
			Number.isInteger(newsBundle.relevancePolicy.revealWindowSeconds) &&
				newsBundle.relevancePolicy.revealWindowSeconds > 0,
		);

		const claimTemplateDigest = await cidFromJson(newsBundle.claimTemplate);
		assert.equal(
			newsBundle.poolPackage.claimTemplate.cid,
			claimTemplateDigest.cid,
		);
		assert.equal(
			newsBundle.poolPackage.claimTemplate.contentHash,
			claimTemplateDigest.contentHash,
		);

		const onDiskRefs = JSON.parse(
			await fs.readFile(
				path.join(REPO_ROOT, POLICY_REFS_RELATIVE_PATH),
				"utf8",
			),
		);
		assert.deepEqual(onDiskRefs, buildPolicyRefsFromBundle(newsBundle));
	});

	it("rejects missing pool directory, tampered package digest, and drifted policy-refs.json", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tp-fixtures-err-"));
		try {
			await assert.rejects(
				() => loadPoolPolicyBundle(tmpDir, DEFAULT_NEWS_POOL_SLUG),
				/ENOENT/,
			);

			await fs.cp(
				poolDirectory(REPO_ROOT, DEFAULT_NEWS_POOL_SLUG),
				poolDirectory(tmpDir, DEFAULT_NEWS_POOL_SLUG),
				{ recursive: true },
			);
			const pkgPath = poolPolicyFilePath(
				tmpDir,
				DEFAULT_NEWS_POOL_SLUG,
				"poolPackage",
			);
			const badPackage = JSON.parse(await fs.readFile(pkgPath, "utf8"));
			badPackage.claimTemplate.contentHash = `0x${"0".repeat(HEX32_HEX_DIGITS)}`;
			await writeJsonAtomic(pkgPath, badPackage);

			await assert.rejects(
				() => loadPoolPolicyBundle(tmpDir, DEFAULT_NEWS_POOL_SLUG),
				/digest mismatch/i,
			);

			for (const slug of POOL_SLUGS) {
				await fs.cp(
					poolDirectory(REPO_ROOT, slug),
					poolDirectory(tmpDir, slug),
					{ recursive: true },
				);
			}
			const refsPath = path.join(tmpDir, POLICY_REFS_RELATIVE_PATH);
			const driftedRefs = JSON.parse(
				await fs.readFile(
					path.join(REPO_ROOT, POLICY_REFS_RELATIVE_PATH),
					"utf8",
				),
			);
			driftedRefs.packageHash = `0x${"f".repeat(HEX32_HEX_DIGITS)}`;
			await writeJsonAtomic(refsPath, driftedRefs);

			await assert.rejects(
				() => verifyPolicyFixtures(tmpDir),
				/digest mismatch/i,
			);
		} finally {
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	});
});
