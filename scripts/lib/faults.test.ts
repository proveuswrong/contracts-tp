import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import {
	cidFromBytes,
	createContentClient,
	GATEWAY_ROUTES,
} from "@truth-post/content";
import { INDEXER_ROUTES } from "@truth-post/sdk";
import { parseFaultCliArgs } from "../fault.ts";
import { runReset } from "../reset.ts";
import {
	DEV_PATHS,
	resolveStackUrls,
	SERVICE_IDS,
	STACK_HOST,
} from "../stack-config.ts";
import { parseTimeCliArgs } from "../time.ts";
import {
	DEFAULT_GATEWAY_FAULTS,
	DEFAULT_INDEXER_FAULTS,
	parseGatewayFaultResponse,
	parseIndexerFaultResponse,
	resetGatewayFaults,
	setGatewayFaults,
} from "./faults.ts";
import { findFreePort } from "./ports.ts";
import { createProcessSupervisor } from "./process-manager.ts";
import { getBlockTimestamp } from "./rpc.ts";
import {
	resolveRepoRoot,
	SERVICE_NAMES,
	startAnvilChain,
	startGateway,
} from "./services.ts";

const execFileAsync = promisify(execFile);

const REPO_ROOT = resolveRepoRoot();
const READY_TIMEOUT_MS = 15_000;
const ADVANCE_SECONDS = 120;
const SAMPLE_DELAY_MS = 250;

describe("faults and stack utility CLIs", () => {
	it("parses and validates fault and time CLI arguments", () => {
		assert.deepEqual(parseFaultCliArgs(["gw1", "fail"]), {
			kind: "gateway",
			target: SERVICE_NAMES.gatewayPrimary,
			patch: { failRequests: true },
		});
		assert.deepEqual(parseFaultCliArgs(["gw2", "corrupt"]), {
			kind: "gateway",
			target: SERVICE_NAMES.gatewaySecondary,
			patch: { corruptBytes: true },
		});
		assert.deepEqual(
			parseFaultCliArgs([
				SERVICE_NAMES.gatewayPrimary,
				"corrupt",
				"bafkreitest",
			]),
			{
				kind: "gateway",
				target: SERVICE_NAMES.gatewayPrimary,
				patch: { corruptCids: ["bafkreitest"] },
			},
		);
		assert.deepEqual(
			parseFaultCliArgs(["gw1", "delay", String(SAMPLE_DELAY_MS)]),
			{
				kind: "gateway",
				target: SERVICE_NAMES.gatewayPrimary,
				patch: { delayMs: SAMPLE_DELAY_MS },
			},
		);
		assert.deepEqual(parseFaultCliArgs(["gw2", "reset"]), {
			kind: "gateway",
			target: SERVICE_NAMES.gatewaySecondary,
			patch: DEFAULT_GATEWAY_FAULTS,
		});
		assert.deepEqual(parseFaultCliArgs(["idx1", "fail"]), {
			kind: "indexer",
			target: SERVICE_NAMES.indexerPrimary,
			patch: { failRequests: true },
		});
		assert.deepEqual(parseFaultCliArgs(["idx2", "stall"]), {
			kind: "indexer",
			target: SERVICE_NAMES.indexerSecondary,
			patch: { stopFollowing: true },
		});
		assert.deepEqual(
			parseFaultCliArgs([SERVICE_NAMES.indexerPrimary, "stale", "5"]),
			{
				kind: "indexer",
				target: SERVICE_NAMES.indexerPrimary,
				patch: { serveStaleBlocks: 5 },
			},
		);
		assert.deepEqual(parseFaultCliArgs(["idx2", "reset"]), {
			kind: "indexer",
			target: SERVICE_NAMES.indexerSecondary,
			patch: DEFAULT_INDEXER_FAULTS,
		});
		assert.throws(() => parseFaultCliArgs([]), /usage/i);
		assert.throws(() => parseFaultCliArgs(["unknown", "fail"]), /target/i);
		assert.throws(() => parseFaultCliArgs(["constructor", "fail"]), /target/i);
		assert.throws(() => parseFaultCliArgs(["gw1", "stall"]), /action/i);
		assert.throws(() => parseFaultCliArgs(["gw1", "delay", "-1"]), /delay/i);
		assert.throws(() => parseFaultCliArgs(["idx1", "corrupt"]), /action/i);
		assert.throws(() => parseFaultCliArgs(["idx1", "stale", "-1"]), /stale/i);

		assert.deepEqual(parseTimeCliArgs([String(ADVANCE_SECONDS)]), {
			seconds: ADVANCE_SECONDS,
			blocks: 1,
		});
		assert.deepEqual(parseTimeCliArgs([String(ADVANCE_SECONDS), "3"]), {
			seconds: ADVANCE_SECONDS,
			blocks: 3,
		});
		assert.throws(() => parseTimeCliArgs([]), /usage/i);
		assert.throws(() => parseTimeCliArgs(["0"]), /positive/i);
		assert.throws(() => parseTimeCliArgs(["60", "0"]), /blocks/i);

		assert.throws(
			() =>
				parseGatewayFaultResponse("not-json", "http://127.0.0.1/admin/faults"),
			/not valid JSON/i,
		);
		assert.throws(
			() => parseGatewayFaultResponse("null", "http://127.0.0.1/admin/faults"),
			/invalid gateway fault response/i,
		);
		assert.throws(
			() =>
				parseGatewayFaultResponse(
					'{"gatewayId":"gw-1"}',
					"http://127.0.0.1/admin/faults",
				),
			/unexpected gateway fault payload/i,
		);
		assert.throws(
			() =>
				parseGatewayFaultResponse(
					'{"gatewayId":"gw-1","faults":{}}',
					"http://127.0.0.1/admin/faults",
				),
			/unexpected gateway fault field/i,
		);
		const indexerFaultsUrl = `http://${STACK_HOST}${INDEXER_ROUTES.setFaults.path}`;
		assert.deepEqual(
			parseIndexerFaultResponse(
				JSON.stringify({ faults: DEFAULT_INDEXER_FAULTS }),
				indexerFaultsUrl,
			),
			DEFAULT_INDEXER_FAULTS,
		);
		assert.throws(
			() => parseIndexerFaultResponse("not-json", indexerFaultsUrl),
			/not valid JSON/i,
		);
		assert.throws(
			() => parseIndexerFaultResponse("[]", indexerFaultsUrl),
			/object/i,
		);
		assert.throws(
			() => parseIndexerFaultResponse("{}", indexerFaultsUrl),
			/faults/i,
		);
	});

	it("injects and resets gateway faults, rejects disabled fault switches, and advances chain time via CLI", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tp-faults-"));
		const stateDir = path.join(tmpDir, "state");
		const logsDir = path.join(tmpDir, "logs");
		const [chainPort, gwFaultPort, gwLockedPort, unusedPort] =
			await Promise.all([
				findFreePort(STACK_HOST),
				findFreePort(STACK_HOST),
				findFreePort(STACK_HOST),
				findFreePort(STACK_HOST),
			]);
		const supervisor = createProcessSupervisor({ stateDir, logsDir });

		try {
			await startAnvilChain({
				supervisor,
				port: chainPort,
				readyTimeoutMs: READY_TIMEOUT_MS,
			});
			const rpcUrl = `http://${STACK_HOST}:${chainPort}`;
			const beforeTs = await getBlockTimestamp(rpcUrl);

			const timeResult = await execFileAsync(
				process.execPath,
				[path.join(REPO_ROOT, "scripts/time.ts"), String(ADVANCE_SECONDS), "2"],
				{
					cwd: REPO_ROOT,
					env: {
						...process.env,
						TRUTH_POST_CHAIN_PORT: String(chainPort),
					},
				},
			);
			const parsedTime = JSON.parse(timeResult.stdout) as {
				readonly currentTimestamp: number;
			};
			const afterTs = await getBlockTimestamp(rpcUrl);
			assert.ok(afterTs >= beforeTs + ADVANCE_SECONDS);
			assert.equal(parsedTime.currentTimestamp, afterTs);

			await startGateway({
				supervisor,
				repoRoot: REPO_ROOT,
				name: SERVICE_NAMES.gatewayPrimary,
				gatewayId: SERVICE_IDS.gatewayPrimary,
				port: gwFaultPort,
				storeDir: path.join(tmpDir, "gw-fault"),
				enableFaultSwitches: true,
				readyTimeoutMs: READY_TIMEOUT_MS,
			});
			await startGateway({
				supervisor,
				repoRoot: REPO_ROOT,
				name: SERVICE_NAMES.gatewaySecondary,
				gatewayId: SERVICE_IDS.gatewaySecondary,
				port: gwLockedPort,
				storeDir: path.join(tmpDir, "gw-locked"),
				enableFaultSwitches: false,
				readyTimeoutMs: READY_TIMEOUT_MS,
			});

			const urls = resolveStackUrls({
				chain: chainPort,
				gatewayPrimary: gwFaultPort,
				gatewaySecondary: gwLockedPort,
				indexerPrimary: unusedPort,
				indexerSecondary: unusedPort,
				web: unusedPort,
			});
			const faultGwUrl = urls.gateways[0];
			const lockedGwUrl = urls.gateways[1];

			const payload = new TextEncoder().encode("truth-post fault test payload");
			const expectedCid = await cidFromBytes(payload);
			const client = createContentClient({
				gateways: [{ id: SERVICE_IDS.gatewayPrimary, baseUrl: faultGwUrl }],
			});
			const published = await client.publishBytes(payload);
			assert.equal(published.cid, expectedCid);

			await execFileAsync(
				process.execPath,
				[path.join(REPO_ROOT, "scripts/fault.ts"), "gw1", "fail"],
				{
					cwd: REPO_ROOT,
					env: {
						...process.env,
						TRUTH_POST_GATEWAY_PRIMARY_PORT: String(gwFaultPort),
					},
				},
			);
			const failedHealth = await fetch(
				`${faultGwUrl}${GATEWAY_ROUTES.healthPath}`,
			);
			assert.equal(failedHealth.status, 503);

			await setGatewayFaults(faultGwUrl, {
				failRequests: false,
				corruptBytes: true,
			});
			await assert.rejects(() => client.fetchBytes(expectedCid));

			const cleared = await resetGatewayFaults(faultGwUrl);
			assert.equal(cleared.faults.failRequests, false);
			assert.equal(cleared.faults.corruptBytes, false);
			const restored = await client.fetchBytes(expectedCid);
			assert.deepEqual(restored.value, payload);

			await assert.rejects(
				() => setGatewayFaults(lockedGwUrl, { failRequests: true }),
				/403/,
			);
			await assert.rejects(
				() =>
					setGatewayFaults(`http://${STACK_HOST}:${unusedPort}`, {
						failRequests: true,
					}),
				/failed/i,
			);
		} finally {
			await supervisor.stopAll();
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	});

	it("runReset refuses while a live process is recorded and succeeds once stopped", async () => {
		const fakeRepo = await fs.mkdtemp(path.join(os.tmpdir(), "tp-reset-cli-"));
		const stateDir = path.join(fakeRepo, DEV_PATHS.stateDir);
		const logsDir = path.join(fakeRepo, DEV_PATHS.logsDir);
		const deploymentFile = path.join(fakeRepo, DEV_PATHS.deployment);
		const supervisor = createProcessSupervisor({ stateDir, logsDir });

		try {
			await fs.mkdir(path.dirname(deploymentFile), { recursive: true });
			await fs.writeFile(deploymentFile, "{}\n", "utf8");
			await supervisor.start({
				name: "live-service",
				command: process.execPath,
				args: ["-e", "setInterval(() => {}, 1000)"],
			});

			await assert.rejects(() => runReset(fakeRepo), /live-service/);
			assert.equal(await fs.readFile(deploymentFile, "utf8"), "{}\n");

			await supervisor.stopAll();
			const removed = await runReset(fakeRepo);
			assert.ok(removed.includes(DEV_PATHS.deployment));
			await assert.rejects(() => fs.stat(deploymentFile), /ENOENT/);
		} finally {
			await supervisor.stopAll();
			await fs.rm(fakeRepo, { recursive: true, force: true });
		}
	});
});
