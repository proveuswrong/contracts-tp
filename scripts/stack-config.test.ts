import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	ALL_STACK_CHECKOUT_KEYS,
	checkoutTestOptions,
	DEV_PATHS,
	DEV_RESET_TARGETS,
	getSyntheticAccount,
	requireCheckoutDirs,
	resolveContractsFixtures,
	resolveStackPorts,
	resolveStackUrls,
	STACK_CHAIN_ID,
	STACK_HOST,
	STACK_PORTS,
	STACK_URLS,
	SYNTHETIC_ACCOUNTS,
	type SyntheticAccountId,
} from "./stack-config.ts";

describe("stack-config", () => {
	it("defines unique non-default ports avoiding 8545", () => {
		const values: number[] = Object.values(STACK_PORTS);
		assert.equal(new Set(values).size, values.length);
		assert.ok(!values.includes(8545));
		assert.equal(STACK_HOST, "127.0.0.1");
		assert.equal(STACK_CHAIN_ID, 31337);
		assert.equal(STACK_URLS.rpc, `http://${STACK_HOST}:${STACK_PORTS.chain}`);
		assert.equal(STACK_URLS.gateways.length, 2);
		assert.equal(STACK_URLS.indexers.length, 2);
	});

	it("applies port offset and per-service overrides", () => {
		const shifted = resolveStackPorts({ TRUTH_POST_PORT_OFFSET: "100" });
		assert.equal(shifted.chain, STACK_PORTS.chain + 100);
		assert.equal(shifted.web, STACK_PORTS.web + 100);

		const overridden = resolveStackPorts({
			TRUTH_POST_CHAIN_PORT: "29100",
			TRUTH_POST_WEB_PORT: "29170",
		});
		assert.equal(overridden.chain, 29100);
		assert.equal(overridden.web, 29170);
		const urls = resolveStackUrls(overridden);
		assert.equal(urls.rpc, "http://127.0.0.1:29100");
		assert.equal(urls.web, "http://127.0.0.1:29170");
	});

	it("rejects out-of-range, non-integer, and colliding ports", () => {
		assert.throws(
			() => resolveStackPorts({ TRUTH_POST_CHAIN_PORT: "80" }),
			/port/i,
		);
		assert.throws(
			() => resolveStackPorts({ TRUTH_POST_CHAIN_PORT: "70000" }),
			/port/i,
		);
		assert.throws(
			() => resolveStackPorts({ TRUTH_POST_CHAIN_PORT: "abc" }),
			/integer/i,
		);
		assert.throws(
			() =>
				resolveStackPorts({
					TRUTH_POST_GATEWAY_SECONDARY_PORT: String(STACK_PORTS.gatewayPrimary),
				}),
			/duplicate/i,
		);
	});

	it("keeps dev state paths under .dev/ and derives unique synthetic accounts", () => {
		const devPaths = Object.values(DEV_PATHS);
		assert.ok(devPaths.length > 0);
		for (const p of devPaths) {
			assert.ok(p === ".dev" || p.startsWith(".dev/"), `unexpected path: ${p}`);
		}
		assert.ok(DEV_RESET_TARGETS.length > 0);
		for (const target of DEV_RESET_TARGETS) {
			const normalized = path.posix.normalize(target);
			assert.equal(normalized, target);
			assert.ok(
				normalized.startsWith(".dev/") && normalized.length > ".dev/".length,
				`reset target must stay strictly inside .dev/: ${target}`,
			);
		}
		const addresses = SYNTHETIC_ACCOUNTS.map((a) => a.address.toLowerCase());
		assert.equal(new Set(addresses).size, SYNTHETIC_ACCOUNTS.length);
		assert.equal(getSyntheticAccount("deployer").index, 0);
		assert.equal(
			getSyntheticAccount("deployer").address,
			"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
		);
		const alice = getSyntheticAccount("authorAlice");
		assert.equal(alice.index, 1);
		assert.equal(alice.outlet, "Meridian Dispatch");
		assert.ok(alice.label.includes(alice.outlet));
	});

	it("throws when looking up an unknown synthetic account", () => {
		assert.throws(
			() => getSyntheticAccount("missingAccount" as SyntheticAccountId),
			/Unknown synthetic account/,
		);
	});

	it("resolves contracts fixtures beside the contracts checkout directory and follows symlinks", async () => {
		const fixtures = resolveContractsFixtures(
			"/external/contracts-repo/contracts",
		);
		assert.equal(fixtures.rootDir, "/external/contracts-repo/fixtures");
		assert.equal(fixtures.poolsDir, "/external/contracts-repo/fixtures/pools");
		assert.equal(
			fixtures.policyRefs,
			"/external/contracts-repo/fixtures/policy-refs.json",
		);
		assert.equal(
			fixtures.newsProfiles,
			"/external/contracts-repo/fixtures/news-profiles.json",
		);

		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tp-cfg-sym-"));
		try {
			const realContracts = path.join(tmpDir, "split", "contracts");
			const linkContracts = path.join(tmpDir, "link", "contracts");
			await fs.mkdir(realContracts, { recursive: true });
			await fs.mkdir(path.dirname(linkContracts), { recursive: true });
			await fs.symlink(realContracts, linkContracts, "dir");

			const realSplitRoot = await fs.realpath(path.join(tmpDir, "split"));
			const resolved = resolveContractsFixtures(linkContracts);
			assert.equal(resolved.rootDir, path.join(realSplitRoot, "fixtures"));
			assert.equal(
				resolved.policyRefs,
				path.join(realSplitRoot, "fixtures", "policy-refs.json"),
			);

			const emptyRepo = path.join(tmpDir, "webapp-only");
			await fs.mkdir(emptyRepo, { recursive: true });
			const skipOne = checkoutTestOptions(emptyRepo, ["contractsDir"], {});
			assert.equal(typeof skipOne.skip, "string");
			assert.match(String(skipOne.skip), /TRUTH_POST_CONTRACTS_DIR/);

			const skipBoth = checkoutTestOptions(
				emptyRepo,
				ALL_STACK_CHECKOUT_KEYS,
				{},
			);
			assert.match(String(skipBoth.skip), /TRUTH_POST_CONTRACTS_DIR/);
			assert.match(String(skipBoth.skip), /TRUTH_POST_INDEXER_DIR/);

			assert.throws(
				() => requireCheckoutDirs(emptyRepo, ALL_STACK_CHECKOUT_KEYS, {}, {}),
				(error: unknown) => {
					const message = error instanceof Error ? error.message : "";
					return (
						message.includes("TRUTH_POST_CONTRACTS_DIR") &&
						message.includes("TRUTH_POST_INDEXER_DIR")
					);
				},
			);

			const invalidEnv = {
				TRUTH_POST_CONTRACTS_DIR: path.join(tmpDir, "no-such-contracts"),
			};
			assert.deepEqual(
				checkoutTestOptions(emptyRepo, ["contractsDir"], invalidEnv),
				{ skip: false },
			);
			assert.throws(
				() => requireCheckoutDirs(emptyRepo, ["contractsDir"], {}, invalidEnv),
				/Invalid TRUTH_POST_CONTRACTS_DIR/,
			);
			assert.throws(
				() =>
					requireCheckoutDirs(
						emptyRepo,
						["contractsDir"],
						{},
						{ TRUTH_POST_CONTRACTS_DIR: "   " },
					),
				/Invalid TRUTH_POST_CONTRACTS_DIR/,
			);

			const validEnv = { TRUTH_POST_CONTRACTS_DIR: linkContracts };
			assert.deepEqual(
				checkoutTestOptions(emptyRepo, ["contractsDir"], validEnv),
				{ skip: false },
			);
			assert.equal(
				requireCheckoutDirs(emptyRepo, ["contractsDir"], {}, validEnv)
					.contractsDir,
				path.join(realSplitRoot, "contracts"),
			);
		} finally {
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	});
});
