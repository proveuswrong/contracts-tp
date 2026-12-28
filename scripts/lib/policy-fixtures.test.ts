import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { cidFromJson } from "@truth-post/content";
import {
	checkoutTestOptions,
	requireCheckoutDirs,
	resolveContractsFixtures,
} from "../stack-config.ts";
import { writeJsonAtomic } from "./json-file.ts";
import {
	buildPolicyRefsFromBundle,
	DEFAULT_NEWS_POOL_SLUG,
	loadPoolPolicyBundle,
	POOL_SLUGS,
	poolDirectory,
	poolPolicyFilePath,
	verifyPolicyFixtures,
} from "./policy-fixtures.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const CONTRACTS_CHECKOUT_KEYS = ["contractsDir"] as const;
const CONTRACTS_TEST_OPTIONS = checkoutTestOptions(
	REPO_ROOT,
	CONTRACTS_CHECKOUT_KEYS,
);
const HEX32_HEX_DIGITS = 64;

describe("policy-fixtures", () => {
	it(
		"loads all synthetic pool policy bundles and verifies fixtures/policy-refs.json matches default news pool",
		CONTRACTS_TEST_OPTIONS,
		async () => {
			const { contractsDir } = requireCheckoutDirs(
				REPO_ROOT,
				CONTRACTS_CHECKOUT_KEYS,
			);
			const contractsFixtures = resolveContractsFixtures(contractsDir);
			const bundles = await verifyPolicyFixtures(contractsDir);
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
				await fs.readFile(contractsFixtures.policyRefs, "utf8"),
			);
			assert.deepEqual(onDiskRefs, buildPolicyRefsFromBundle(newsBundle));
		},
	);

	it(
		"rejects missing pool directory, tampered package digest, and drifted policy-refs.json",
		CONTRACTS_TEST_OPTIONS,
		async () => {
			const { contractsDir } = requireCheckoutDirs(
				REPO_ROOT,
				CONTRACTS_CHECKOUT_KEYS,
			);
			const contractsFixtures = resolveContractsFixtures(contractsDir);
			const tmpDir = await fs.mkdtemp(
				path.join(os.tmpdir(), "tp-fixtures-err-"),
			);
			const tmpContractsDir = path.join(tmpDir, "contracts");
			try {
				await assert.rejects(
					() => loadPoolPolicyBundle(tmpContractsDir, DEFAULT_NEWS_POOL_SLUG),
					/ENOENT/,
				);

				await fs.cp(
					poolDirectory(contractsDir, DEFAULT_NEWS_POOL_SLUG),
					poolDirectory(tmpContractsDir, DEFAULT_NEWS_POOL_SLUG),
					{ recursive: true },
				);
				const pkgPath = poolPolicyFilePath(
					tmpContractsDir,
					DEFAULT_NEWS_POOL_SLUG,
					"poolPackage",
				);
				const badPackage = JSON.parse(await fs.readFile(pkgPath, "utf8"));
				badPackage.claimTemplate.contentHash = `0x${"0".repeat(HEX32_HEX_DIGITS)}`;
				await writeJsonAtomic(pkgPath, badPackage);

				await assert.rejects(
					() => loadPoolPolicyBundle(tmpContractsDir, DEFAULT_NEWS_POOL_SLUG),
					/digest mismatch/i,
				);

				for (const slug of POOL_SLUGS) {
					await fs.cp(
						poolDirectory(contractsDir, slug),
						poolDirectory(tmpContractsDir, slug),
						{ recursive: true },
					);
				}
				const refsPath = resolveContractsFixtures(tmpContractsDir).policyRefs;
				const driftedRefs = JSON.parse(
					await fs.readFile(contractsFixtures.policyRefs, "utf8"),
				);
				driftedRefs.packageHash = `0x${"f".repeat(HEX32_HEX_DIGITS)}`;
				await writeJsonAtomic(refsPath, driftedRefs);

				await assert.rejects(
					() => verifyPolicyFixtures(tmpContractsDir),
					/digest mismatch/i,
				);
			} finally {
				await fs.rm(tmpDir, { recursive: true, force: true });
			}
		},
	);
});
