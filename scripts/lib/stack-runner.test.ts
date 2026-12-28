import assert from "node:assert/strict";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { INDEXER_ROUTES, parseDeploymentConfig } from "@truth-post/sdk";
import { parseDevCliArgs } from "../dev.ts";
import {
	ALL_STACK_CHECKOUT_KEYS,
	checkoutTestOptions,
	requireCheckoutDirs,
	resolveCheckoutDirs,
	STACK_HOST,
} from "../stack-config.ts";
import { resetIndexerFaults, setIndexerFaults } from "./faults.ts";
import { findFreePort } from "./ports.ts";
import { listRecordedProcesses } from "./process-manager.ts";
import { resolveRepoRoot } from "./services.ts";
import { startLocalStack } from "./stack-runner.ts";

const REPO_ROOT = resolveRepoRoot();
const READY_TIMEOUT_MS = 25_000;
const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;

describe("stack-runner and dev CLI", () => {
	it("parses dev CLI flags, resolves checkout overrides, fails fast on missing checkouts or port collisions, and rolls back failed deploys", async () => {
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

		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tp-stack-cfg-"));
		const stateDir = path.join(tmpDir, "state");
		const logsDir = path.join(tmpDir, "logs");
		const deploymentPath = path.join(tmpDir, "deployment.json");
		const runtimeConfigPath = path.join(tmpDir, "runtime-config.json");
		const gatewayStores = [
			path.join(tmpDir, "gw-1"),
			path.join(tmpDir, "gw-2"),
		] as const;
		const indexerDataDirs = [
			path.join(tmpDir, "idx-1"),
			path.join(tmpDir, "idx-2"),
		] as const;
		const emptyContractsDir = path.join(tmpDir, "empty-contracts");
		await fs.mkdir(emptyContractsDir, { recursive: true });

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
			await assert.rejects(
				() =>
					startLocalStack({
						repoRoot: tmpDir,
						ports,
						stateDir,
						logsDir,
						deploymentPath,
						runtimeConfigPath,
						contractsDir: path.join(tmpDir, "missing-contracts"),
						gatewayStores,
						indexerDataDirs,
						seed: false,
						startIndexers: false,
						startWeb: false,
					}),
				/TRUTH_POST_CONTRACTS_DIR/,
			);
			assert.equal((await listRecordedProcesses(stateDir)).length, 0);

			await assert.rejects(
				() =>
					startLocalStack({
						repoRoot: tmpDir,
						ports,
						stateDir,
						logsDir,
						deploymentPath,
						runtimeConfigPath,
						contractsDir: emptyContractsDir,
						indexerDir: path.join(tmpDir, "missing-indexer"),
						gatewayStores,
						indexerDataDirs,
						seed: false,
						startIndexers: true,
						startWeb: false,
					}),
				/TRUTH_POST_INDEXER_DIR/,
			);
			assert.equal((await listRecordedProcesses(stateDir)).length, 0);

			const occupied = net.createServer();
			await new Promise<void>((resolve, reject) => {
				occupied.once("error", reject);
				occupied.listen(web, STACK_HOST, () => resolve());
			});
			try {
				await assert.rejects(
					() =>
						startLocalStack({
							repoRoot: tmpDir,
							ports,
							stateDir,
							logsDir,
							deploymentPath,
							runtimeConfigPath,
							contractsDir: emptyContractsDir,
							gatewayStores,
							indexerDataDirs,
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
						repoRoot: tmpDir,
						ports,
						stateDir,
						logsDir,
						deploymentPath,
						runtimeConfigPath,
						contractsDir: emptyContractsDir,
						gatewayStores,
						indexerDataDirs,
						seed: false,
						startIndexers: false,
						startWeb: false,
						readyTimeoutMs: READY_TIMEOUT_MS,
					}),
				/forge/i,
			);
			assert.equal((await listRecordedProcesses(stateDir)).length, 0);
		} finally {
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	});

	it(
		"boots the full seeded stack including both indexers with clean teardown",
		checkoutTestOptions(REPO_ROOT, ALL_STACK_CHECKOUT_KEYS),
		async () => {
			requireCheckoutDirs(REPO_ROOT, ALL_STACK_CHECKOUT_KEYS);
			const tmpDir = await fs.mkdtemp(
				path.join(os.tmpdir(), "tp-stack-runner-"),
			);
			const stateDir = path.join(tmpDir, "state");
			const logsDir = path.join(tmpDir, "logs");
			const runtimeConfigPath = path.join(tmpDir, "runtime-config.json");
			const deploymentPath = path.join(tmpDir, "deployment.json");
			const gatewayStores = [
				path.join(tmpDir, "gw-1"),
				path.join(tmpDir, "gw-2"),
			] as const;
			const indexerDataDirs = [
				path.join(tmpDir, "idx-1"),
				path.join(tmpDir, "idx-2"),
			] as const;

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
				const stack = await startLocalStack({
					repoRoot: REPO_ROOT,
					ports,
					stateDir,
					logsDir,
					deploymentPath,
					runtimeConfigPath,
					gatewayStores,
					indexerDataDirs,
					seed: true,
					startIndexers: true,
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

					for (const indexerUrl of stack.urls.indexers) {
						const health = await fetch(
							`${indexerUrl}${INDEXER_ROUTES.health.path}`,
						);
						assert.equal(health.status, HTTP_OK);
					}

					const [primaryIndexerUrl] = stack.urls.indexers;
					const deploymentsUrl = `${primaryIndexerUrl}${INDEXER_ROUTES.listDeployments.path}`;
					const faulted = await setIndexerFaults(primaryIndexerUrl, {
						failRequests: true,
					});
					assert.equal(faulted.failRequests, true);
					const failedData = await fetch(deploymentsUrl);
					assert.equal(failedData.status, HTTP_SERVICE_UNAVAILABLE);
					const restored = await resetIndexerFaults(primaryIndexerUrl);
					assert.equal(restored.failRequests, false);
					const recoveredData = await fetch(deploymentsUrl);
					assert.equal(recoveredData.status, HTTP_OK);

					const configResponse = await fetch(
						`${stack.urls.web}/runtime-config.json`,
					);
					assert.equal(configResponse.status, HTTP_OK);
					const runtimeConfig = parseDeploymentConfig(
						await configResponse.json(),
					);
					assert.equal(
						runtimeConfig.deploymentId,
						stack.deployment.deploymentId,
					);
					assert.equal(runtimeConfig.rpcUrl, stack.urls.rpc);
				} finally {
					await stack.stop();
				}

				assert.equal((await listRecordedProcesses(stateDir)).length, 0);
			} finally {
				await fs.rm(tmpDir, { recursive: true, force: true });
			}
		},
	);
});
