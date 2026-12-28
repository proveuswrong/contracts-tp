import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	createContentClient,
	GATEWAY_ROUTES,
	PoolPackageSchema,
} from "@truth-post/content";
import {
	ALL_STACK_CHECKOUT_KEYS,
	checkoutTestOptions,
	DEV_PATHS,
	requireCheckoutDirs,
	resolveStackUrls,
	SERVICE_IDS,
	STACK_CHAIN_ID,
	STACK_HOST,
	SYNTHETIC_ACCOUNTS,
} from "../stack-config.ts";
import { DEFAULT_NEWS_POOL_SLUG, POOL_SLUGS } from "./policy-fixtures.ts";
import { findFreePort } from "./ports.ts";
import {
	createProcessSupervisor,
	listRecordedProcesses,
} from "./process-manager.ts";
import { rpcCall } from "./rpc.ts";
import { writeRuntimeConfigFromDeployment } from "./runtime-config.ts";
import {
	deployProtocol,
	publishPolicyFixturesToGateways,
	RUNTIME_CONFIG_ROUTE,
	resetDevState,
	resolveRepoRoot,
	startAnvilChain,
	startGateways,
	startIndexer,
	startWebApp,
} from "./services.ts";

const REPO_ROOT = resolveRepoRoot();
const PORT_WAIT_TIMEOUT_MS = 20_000;
const HTTP_OK = 200;

describe("services", () => {
	it("resetDevState removes only allowlisted runtime targets and preserves other .dev files", async () => {
		const fakeRepo = await fs.mkdtemp(path.join(os.tmpdir(), "tp-reset-"));
		const preservedBriefRel = `${DEV_PATHS.root}/TEAM_BRIEF.md`;
		const briefPath = path.join(fakeRepo, preservedBriefRel);
		const binPath = path.join(fakeRepo, DEV_PATHS.root, "bin", "land");
		const logsFile = path.join(fakeRepo, DEV_PATHS.logsDir, "chain.log");
		const deploymentFile = path.join(fakeRepo, DEV_PATHS.deployment);

		try {
			await fs.mkdir(path.dirname(binPath), { recursive: true });
			await fs.mkdir(path.dirname(logsFile), { recursive: true });
			await fs.writeFile(briefPath, "brief", "utf8");
			await fs.writeFile(binPath, "#!/bin/sh\n", "utf8");
			await fs.writeFile(logsFile, "log line\n", "utf8");
			await fs.writeFile(deploymentFile, "{}", "utf8");

			await assert.rejects(
				() => resetDevState(fakeRepo, [DEV_PATHS.root]),
				/allowlist/i,
			);
			await assert.rejects(
				() => resetDevState(fakeRepo, [preservedBriefRel]),
				/allowlist/i,
			);
			await assert.rejects(
				() => resetDevState(fakeRepo, [".dev/../outside"]),
				/allowlist/i,
			);

			const removed = await resetDevState(fakeRepo);
			assert.ok(removed.includes(DEV_PATHS.deployment));
			assert.ok(removed.includes(DEV_PATHS.logsDir));

			assert.equal(await fs.readFile(briefPath, "utf8"), "brief");
			assert.equal(await fs.readFile(binPath, "utf8"), "#!/bin/sh\n");
			await assert.rejects(() => fs.stat(deploymentFile), /ENOENT/);
			await assert.rejects(() => fs.stat(logsFile), /ENOENT/);

			const symlinkRepo = await fs.mkdtemp(path.join(os.tmpdir(), "tp-sym-"));
			const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "tp-out-"));
			try {
				await fs.symlink(outsideDir, path.join(symlinkRepo, DEV_PATHS.root));
				await assert.rejects(
					() => resetDevState(symlinkRepo),
					/symbolic link/i,
				);
			} finally {
				await fs.rm(symlinkRepo, { recursive: true, force: true });
				await fs.rm(outsideDir, { recursive: true, force: true });
			}
		} finally {
			await fs.rm(fakeRepo, { recursive: true, force: true });
		}
	});

	it(
		"starts chain, deploys contracts, boots two gateways with policy fixtures, serves web runtime-config, and stops cleanly",
		checkoutTestOptions(REPO_ROOT, ALL_STACK_CHECKOUT_KEYS),
		async () => {
			requireCheckoutDirs(REPO_ROOT, ALL_STACK_CHECKOUT_KEYS);
			const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tp-services-"));
			const stateDir = path.join(tmpDir, "state");
			const logsDir = path.join(tmpDir, "logs");
			const gw1Store = path.join(tmpDir, "gw-1");
			const gw2Store = path.join(tmpDir, "gw-2");
			const runtimeConfigPath = path.join(tmpDir, "runtime-config.json");
			const deploymentBasename = `services-test-${process.pid}-${Date.now()}.json`;
			const deploymentFilePath = path.join(
				REPO_ROOT,
				DEV_PATHS.root,
				deploymentBasename,
			);

			const [chainPort, gw1Port, gw2Port, idx1Port, idx2Port, webPort] =
				await Promise.all([
					findFreePort(),
					findFreePort(),
					findFreePort(),
					findFreePort(),
					findFreePort(),
					findFreePort(),
				]);

			const urls = resolveStackUrls({
				chain: chainPort,
				gatewayPrimary: gw1Port,
				gatewaySecondary: gw2Port,
				indexerPrimary: idx1Port,
				indexerSecondary: idx2Port,
				web: webPort,
			});

			const supervisor = createProcessSupervisor({ stateDir, logsDir });

			let remaining: Awaited<ReturnType<typeof listRecordedProcesses>> = [];
			try {
				try {
					await assert.rejects(
						() =>
							deployProtocol({
								repoRoot: REPO_ROOT,
								rpcUrl: urls.rpc,
								deploymentFile: "../escape.json",
							}),
						/basename/i,
					);

					const chainChild = await startAnvilChain({
						supervisor,
						port: chainPort,
						readyTimeoutMs: PORT_WAIT_TIMEOUT_MS,
					});

					const unlocked = await rpcCall<readonly string[]>(
						urls.rpc,
						"eth_accounts",
					);
					assert.deepEqual(
						unlocked.map((account) => account.toLowerCase()),
						SYNTHETIC_ACCOUNTS.map((account) => account.address.toLowerCase()),
					);
					const chainLog = await fs.readFile(chainChild.logFile, "utf8");
					assert.equal(chainLog.includes("Private Keys"), false);

					const deployed = await deployProtocol({
						repoRoot: REPO_ROOT,
						rpcUrl: urls.rpc,
						profile: "development",
						deploymentFile: deploymentBasename,
					});
					assert.equal(deployed.deployment.chainId, STACK_CHAIN_ID);
					assert.equal(deployed.deployment.profile, "development");
					assert.equal(deployed.deploymentPath, deploymentFilePath);

					const occupied = net.createServer();
					await new Promise<void>((resolve, reject) => {
						occupied.once("error", reject);
						occupied.listen(gw2Port, STACK_HOST, () => resolve());
					});
					try {
						await assert.rejects(
							() =>
								startGateways({
									supervisor,
									repoRoot: REPO_ROOT,
									ports: {
										gatewayPrimary: gw1Port,
										gatewaySecondary: gw2Port,
									},
									stores: [gw1Store, gw2Store],
									enableFaultSwitches: true,
									readyTimeoutMs: PORT_WAIT_TIMEOUT_MS,
								}),
							/already in use/i,
						);
						assert.equal((await listRecordedProcesses(stateDir)).length, 1);

						await assert.rejects(
							() =>
								startIndexer({
									supervisor,
									repoRoot: REPO_ROOT,
									name: "indexer-occupied",
									indexerId: SERVICE_IDS.indexerPrimary,
									port: gw2Port,
									rpcUrl: urls.rpc,
									deploymentPath: deployed.deploymentPath,
									gatewayUrls: urls.gateways,
									dataDir: path.join(tmpDir, "idx-occupied"),
								}),
							/already in use/i,
						);
					} finally {
						await new Promise<void>((resolve) =>
							occupied.close(() => resolve()),
						);
					}

					await startGateways({
						supervisor,
						repoRoot: REPO_ROOT,
						ports: {
							gatewayPrimary: gw1Port,
							gatewaySecondary: gw2Port,
						},
						stores: [gw1Store, gw2Store],
						enableFaultSwitches: true,
						readyTimeoutMs: PORT_WAIT_TIMEOUT_MS,
					});

					const bundles = await publishPolicyFixturesToGateways(
						REPO_ROOT,
						urls,
					);
					assert.equal(bundles.length, POOL_SLUGS.length);

					const contentClient = createContentClient({
						gateways: [
							{ id: SERVICE_IDS.gatewayPrimary, baseUrl: urls.gateways[0] },
							{ id: SERVICE_IDS.gatewaySecondary, baseUrl: urls.gateways[1] },
						],
					});
					const healthReports = await contentClient.checkHealth();
					assert.equal(healthReports.length, urls.gateways.length);
					assert.ok(healthReports.every((report) => report.healthy));

					const newsBundle = bundles.find(
						(bundle) => bundle.slug === DEFAULT_NEWS_POOL_SLUG,
					);
					assert.ok(newsBundle !== undefined);
					const fetched = await contentClient.fetchJson(
						newsBundle.packageCid,
						PoolPackageSchema,
					);
					assert.equal(fetched.value.slug, DEFAULT_NEWS_POOL_SLUG);

					await assert.rejects(
						() =>
							startWebApp({
								supervisor,
								repoRoot: REPO_ROOT,
								port: webPort,
								runtimeConfigPath,
								readyTimeoutMs: PORT_WAIT_TIMEOUT_MS,
							}),
						/ENOENT/,
					);

					await writeRuntimeConfigFromDeployment({
						deploymentPath: deployed.deploymentPath,
						outputPath: runtimeConfigPath,
						urls,
					});

					await startWebApp({
						supervisor,
						repoRoot: REPO_ROOT,
						port: webPort,
						runtimeConfigPath,
						readyTimeoutMs: PORT_WAIT_TIMEOUT_MS,
					});

					const rcResponse = await fetch(`${urls.web}${RUNTIME_CONFIG_ROUTE}`);
					assert.equal(rcResponse.status, HTTP_OK);
					const servedConfig = (await rcResponse.json()) as {
						deploymentId: string;
						rpcUrl: string;
						gatewayUrls: string[];
					};
					assert.equal(
						servedConfig.deploymentId,
						deployed.deployment.deploymentId,
					);
					assert.equal(servedConfig.rpcUrl, urls.rpc);
					assert.deepEqual(servedConfig.gatewayUrls, [...urls.gateways]);

					const faultHealth = await fetch(
						`http://${STACK_HOST}:${gw1Port}${GATEWAY_ROUTES.healthPath}`,
					);
					assert.equal(faultHealth.status, HTTP_OK);
				} finally {
					await supervisor.stopAll();
					remaining = await listRecordedProcesses(stateDir);
				}
			} finally {
				await fs.rm(deploymentFilePath, { force: true });
				await fs.rm(tmpDir, { recursive: true, force: true });
			}
			assert.equal(remaining.length, 0);
		},
	);

	it("rejects stale deploy locks, times out on held locks, and releases the lock on failed deploy", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tp-deploy-lock-"));
		const fakeContractsDir = path.join(tmpDir, "contracts");
		const lockPath = path.join(tmpDir, DEV_PATHS.deployLock);
		await fs.mkdir(fakeContractsDir, { recursive: true });
		await fs.mkdir(path.dirname(lockPath), { recursive: true });

		const SHORT_LOCK_TIMEOUT_MS = 150;
		const exitedChild = spawn(process.execPath, ["-e", ""], {
			stdio: "ignore",
		});
		const exitedPid = exitedChild.pid;
		assert.ok(typeof exitedPid === "number");
		await new Promise<void>((resolve) =>
			exitedChild.once("exit", () => resolve()),
		);

		try {
			await fs.writeFile(lockPath, `${exitedPid}:stale-token\n`, "utf8");
			await assert.rejects(
				() =>
					deployProtocol({
						repoRoot: tmpDir,
						rpcUrl: "http://127.0.0.1:1",
						contractsDir: fakeContractsDir,
						lockTimeoutMs: SHORT_LOCK_TIMEOUT_MS,
					}),
				/Stale Foundry deploy lock/,
			);

			await fs.writeFile(lockPath, `${process.pid}:live-token\n`, "utf8");
			await assert.rejects(
				() =>
					deployProtocol({
						repoRoot: tmpDir,
						rpcUrl: "http://127.0.0.1:1",
						contractsDir: fakeContractsDir,
						lockTimeoutMs: SHORT_LOCK_TIMEOUT_MS,
					}),
				/Timed out waiting for Foundry deploy lock/,
			);

			await fs.unlink(lockPath);
			await assert.rejects(
				() =>
					deployProtocol({
						repoRoot: tmpDir,
						rpcUrl: "http://127.0.0.1:1",
						contractsDir: fakeContractsDir,
						lockTimeoutMs: SHORT_LOCK_TIMEOUT_MS,
					}),
				/forge deploy/,
			);
			await assert.rejects(() => fs.stat(lockPath), { code: "ENOENT" });
		} finally {
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	});

	it("starts two concurrent web servers against the same web root with distinct runtime configs", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tp-web-dual-"));
		const stateDir = path.join(tmpDir, "state");
		const logsDir = path.join(tmpDir, "logs");
		const configAPath = path.join(tmpDir, "runtime-a.json");
		const configBPath = path.join(tmpDir, "runtime-b.json");
		const portA = await findFreePort();
		let portB = await findFreePort();
		while (portB === portA) {
			portB = await findFreePort();
		}
		const supervisor = createProcessSupervisor({ stateDir, logsDir });

		const configA = { deploymentId: "31337:0xaaaa" };
		const configB = { deploymentId: "31337:0xbbbb" };

		try {
			await fs.writeFile(configAPath, JSON.stringify(configA), "utf8");
			await fs.writeFile(configBPath, JSON.stringify(configB), "utf8");

			await startWebApp({
				supervisor,
				repoRoot: REPO_ROOT,
				port: portA,
				runtimeConfigPath: configAPath,
				name: "web-a",
				readyTimeoutMs: PORT_WAIT_TIMEOUT_MS,
			});
			await startWebApp({
				supervisor,
				repoRoot: REPO_ROOT,
				port: portB,
				runtimeConfigPath: configBPath,
				name: "web-b",
				readyTimeoutMs: PORT_WAIT_TIMEOUT_MS,
			});

			const [resA, resB, htmlA, htmlB] = await Promise.all([
				fetch(`http://${STACK_HOST}:${portA}${RUNTIME_CONFIG_ROUTE}`),
				fetch(`http://${STACK_HOST}:${portB}${RUNTIME_CONFIG_ROUTE}`),
				fetch(`http://${STACK_HOST}:${portA}/`),
				fetch(`http://${STACK_HOST}:${portB}/`),
			]);
			assert.equal(resA.status, HTTP_OK);
			assert.equal(resB.status, HTTP_OK);
			assert.equal(htmlA.status, HTTP_OK);
			assert.equal(htmlB.status, HTTP_OK);
			assert.deepEqual(await resA.json(), configA);
			assert.deepEqual(await resB.json(), configB);
		} finally {
			await supervisor.stopAll();
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	});
});
