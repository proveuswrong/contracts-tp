import assert from "node:assert/strict";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { parseDeploymentConfig } from "@truth-post/sdk";
import { parseDevCliArgs } from "../dev.ts";
import { resolveCheckoutDirs, STACK_HOST } from "../stack-config.ts";
import { findFreePort } from "./ports.ts";
import { listRecordedProcesses } from "./process-manager.ts";
import { resolveRepoRoot } from "./services.ts";
import { startLocalStack } from "./stack-runner.ts";

const REPO_ROOT = resolveRepoRoot();
const READY_TIMEOUT_MS = 25_000;

describe("stack-runner and dev CLI", () => {
	it("parses dev CLI flags and resolves checkout directory overrides", () => {
		assert.deepEqual(parseDevCliArgs([]), {
			seed: true,
			startIndexers: true,
			startWeb: true,
			reset: false,
			once: false,
		});
		assert.deepEqual(
			parseDevCliArgs([
				"--no-seed",
				"--no-indexers",
				"--no-web",
				"--reset",
				"--once",
			]),
			{
				seed: false,
				startIndexers: false,
				startWeb: false,
				reset: true,
				once: true,
			},
		);
		assert.throws(() => parseDevCliArgs(["--unknown-flag"]), /unknown/i);

		const defaults = resolveCheckoutDirs("/workspace/truth-post", {});
		assert.equal(defaults.contractsDir, "/workspace/truth-post/contracts");
		assert.equal(defaults.indexerDir, "/workspace/truth-post/packages/indexer");

		const overridden = resolveCheckoutDirs("/workspace/truth-post", {
			TRUTH_POST_CONTRACTS_DIR: "/external/contracts",
			TRUTH_POST_INDEXER_DIR: "/external/indexer",
		});
		assert.equal(overridden.contractsDir, "/external/contracts");
		assert.equal(overridden.indexerDir, "/external/indexer");
	});

	it("fails fast on port collision, rolls back partial startups, and boots chain, gateways, seeded scenario, and web app with clean teardown", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tp-stack-runner-"));
		const stateDir = path.join(tmpDir, "state");
		const logsDir = path.join(tmpDir, "logs");
		const runtimeConfigPath = path.join(tmpDir, "runtime-config.json");
		const deploymentPath = path.join(tmpDir, "deployment.json");

		const [
			chain,
			gatewayPrimary,
			gatewaySecondary,
			indexerPrimary,
			indexerSecondary,
			web,
		] = await Promise.all([
			findFreePort(STACK_HOST),
			findFreePort(STACK_HOST),
			findFreePort(STACK_HOST),
			findFreePort(STACK_HOST),
			findFreePort(STACK_HOST),
			findFreePort(STACK_HOST),
		]);
		const ports = {
			chain,
			gatewayPrimary,
			gatewaySecondary,
			indexerPrimary,
			indexerSecondary,
			web,
		};

		try {
			const occupied = net.createServer();
			await new Promise<void>((resolve, reject) => {
				occupied.once("error", reject);
				occupied.listen(web, STACK_HOST, () => resolve());
			});
			try {
				await assert.rejects(
					() =>
						startLocalStack({
							repoRoot: REPO_ROOT,
							ports,
							stateDir,
							logsDir,
							deploymentPath,
							runtimeConfigPath,
							gatewayStores: [
								path.join(tmpDir, "gw-1"),
								path.join(tmpDir, "gw-2"),
							],
							seed: false,
							startIndexers: false,
							startWeb: true,
							readyTimeoutMs: READY_TIMEOUT_MS,
						}),
					/already in use/i,
				);
				assert.equal((await listRecordedProcesses(stateDir)).length, 0);
			} finally {
				await new Promise<void>((resolve) => occupied.close(() => resolve()));
			}

			await assert.rejects(
				() =>
					startLocalStack({
						repoRoot: REPO_ROOT,
						ports,
						stateDir,
						logsDir,
						deploymentPath,
						runtimeConfigPath,
						contractsDir: path.join(tmpDir, "missing-contracts"),
						gatewayStores: [
							path.join(tmpDir, "gw-1"),
							path.join(tmpDir, "gw-2"),
						],
						seed: false,
						startIndexers: false,
						startWeb: false,
						readyTimeoutMs: READY_TIMEOUT_MS,
					}),
				/ENOENT/i,
			);
			assert.equal((await listRecordedProcesses(stateDir)).length, 0);

			const stack = await startLocalStack({
				repoRoot: REPO_ROOT,
				ports,
				stateDir,
				logsDir,
				deploymentPath,
				runtimeConfigPath,
				gatewayStores: [path.join(tmpDir, "gw-1"), path.join(tmpDir, "gw-2")],
				seed: true,
				startIndexers: false,
				startWeb: true,
				readyTimeoutMs: READY_TIMEOUT_MS,
			});

			try {
				assert.ok(stack.seedManifest !== null);
				assert.equal(
					stack.seedManifest.deploymentId,
					stack.deployment.deploymentId,
				);
				assert.ok(stack.seedManifest.claimIds.adoptedScore);
				assert.ok(stack.seedManifest.poolIds["truth-post-news"]);

				const configResponse = await fetch(
					`${stack.urls.web}/runtime-config.json`,
				);
				assert.equal(configResponse.status, 200);
				const runtimeConfig = parseDeploymentConfig(
					await configResponse.json(),
				);
				assert.equal(runtimeConfig.deploymentId, stack.deployment.deploymentId);
				assert.equal(runtimeConfig.rpcUrl, stack.urls.rpc);
			} finally {
				await stack.stop();
			}

			assert.equal((await listRecordedProcesses(stateDir)).length, 0);
		} finally {
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	});
});
