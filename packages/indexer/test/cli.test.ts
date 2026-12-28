import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
	createIndexerClient,
	DEPLOYMENT_ADDRESS_KEYS,
	DEVELOPMENT_ADAPTER_KEYS,
} from "@truth-post/sdk";
import { parseIndexerCliArgs, startIndexerFromCli } from "../src/cli.ts";
import {
	DEFAULT_INDEXER_CORS_ORIGIN,
	DEFAULT_INDEXER_HOST,
	DEFAULT_INDEXER_PORT,
} from "../src/server/http-server.ts";

const FIXTURE_CHAIN_ID = 31337;
const FIXTURE_DEPLOYMENT_BLOCK = 10;
const FIXTURE_RPC_HEAD_BLOCK = 25n;
const FIXTURE_PORT = 28562;
const FIXTURE_ADDRESS = "0x0000000000000000000000000000000000000001" as const;

function buildSampleDeploymentJson(): Record<string, unknown> {
	const addresses: Record<string, string> = {};
	for (const key of DEPLOYMENT_ADDRESS_KEYS) {
		addresses[key] = FIXTURE_ADDRESS;
	}
	const developmentAdapters: Record<string, boolean> = {};
	for (const key of DEVELOPMENT_ADAPTER_KEYS) {
		developmentAdapters[key] = true;
	}
	return {
		chainId: FIXTURE_CHAIN_ID,
		deploymentBlock: FIXTURE_DEPLOYMENT_BLOCK,
		newsPoolId: 1,
		profile: "development",
		label: "local-dev",
		deprecated: false,
		developmentAdapters,
		addresses,
	};
}

describe("Indexer CLI argument parsing and startup", () => {
	it("parses CLI flags, repeatable gateway URLs, and env fallbacks", () => {
		const fromCli = parseIndexerCliArgs(
			[
				"--deployment",
				"/tmp/deployment.json",
				"--host",
				"0.0.0.0",
				"--port",
				String(FIXTURE_PORT),
				"--rpc-url",
				"http://127.0.0.1:8545",
				"--data-dir",
				"/tmp/indexer-secondary",
				"--gateway-url",
				"http://127.0.0.1:28551",
				"--gateway-url",
				"http://127.0.0.1:28552",
				"--id",
				"secondary",
				"--cors-origin",
				"http://127.0.0.1:28570",
				"--enable-fault-switches",
			],
			{},
		);
		assert.equal(fromCli.deploymentPath, "/tmp/deployment.json");
		assert.equal(fromCli.host, "0.0.0.0");
		assert.equal(fromCli.port, FIXTURE_PORT);
		assert.equal(fromCli.rpcUrl, "http://127.0.0.1:8545");
		assert.equal(fromCli.dataDir, "/tmp/indexer-secondary");
		assert.deepEqual(fromCli.gatewayUrls, [
			"http://127.0.0.1:28551",
			"http://127.0.0.1:28552",
		]);
		assert.equal(fromCli.indexerId, "secondary");
		assert.equal(fromCli.corsOrigin, "http://127.0.0.1:28570");
		assert.equal(fromCli.enableFaultSwitches, true);

		const fromEnv = parseIndexerCliArgs([], {
			TRUTH_POST_DEPLOYMENT_PATH: "/tmp/env-deployment.json",
			TRUTH_POST_GATEWAY_URLS: "http://127.0.0.1:28551, http://127.0.0.1:28552",
		});
		assert.equal(fromEnv.deploymentPath, "/tmp/env-deployment.json");
		assert.equal(fromEnv.host, DEFAULT_INDEXER_HOST);
		assert.equal(fromEnv.port, DEFAULT_INDEXER_PORT);
		assert.equal(fromEnv.corsOrigin, DEFAULT_INDEXER_CORS_ORIGIN);
		assert.equal(fromEnv.enableFaultSwitches, false);
		assert.deepEqual(fromEnv.gatewayUrls, [
			"http://127.0.0.1:28551",
			"http://127.0.0.1:28552",
		]);
	});

	it("rejects missing deployment path, invalid ports, and unknown flags", () => {
		assert.throws(
			() => parseIndexerCliArgs([], {}),
			/Missing required option: --deployment/,
		);
		assert.throws(
			() =>
				parseIndexerCliArgs(
					["--deployment", "/tmp/d.json", "--port", "99999"],
					{},
				),
			/Port out of range/,
		);
		assert.throws(
			() =>
				parseIndexerCliArgs(
					["--deployment", "/tmp/d.json", "--port", "abc"],
					{},
				),
			/Invalid port/,
		);
		assert.throws(
			() => parseIndexerCliArgs(["--deployment", "/tmp/d.json", "--bogus"], {}),
			/Unknown option/,
		);
		const helpConfig = parseIndexerCliArgs(["--help"], {});
		assert.equal(helpConfig.help, true);
	});

	it("starts HTTP server from deployment file, probes RPC head for lag, creates dataDir, and serves fault switches", async () => {
		const tempDir = await mkdtemp(join(tmpdir(), "tp-indexer-cli-"));
		const deploymentPath = join(tempDir, "deployment.json");
		const dataDir = join(tempDir, "state", "primary");
		await writeFile(
			deploymentPath,
			JSON.stringify(buildSampleDeploymentJson()),
			"utf8",
		);

		const rpcServer = createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on("data", (chunk: Buffer) => chunks.push(chunk));
			req.on("end", () => {
				const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
					id?: number;
					method?: string;
				};
				res.setHeader("content-type", "application/json");
				const result =
					body.method === "eth_blockNumber"
						? `0x${FIXTURE_RPC_HEAD_BLOCK.toString(16)}`
						: null;
				res.end(
					JSON.stringify({
						jsonrpc: "2.0",
						id: body.id ?? 1,
						result,
					}),
				);
			});
		});
		await new Promise<void>((resolveReady) => {
			rpcServer.listen(0, DEFAULT_INDEXER_HOST, () => resolveReady());
		});
		const rpcPort = (rpcServer.address() as AddressInfo).port;
		const rpcUrl = `http://${DEFAULT_INDEXER_HOST}:${String(rpcPort)}`;

		let handle: Awaited<ReturnType<typeof startIndexerFromCli>> | undefined;
		try {
			const config = parseIndexerCliArgs(
				[
					"--deployment",
					deploymentPath,
					"--port",
					"0",
					"--rpc-url",
					rpcUrl,
					"--data-dir",
					dataDir,
					"--id",
					"cli-primary",
					"--enable-fault-switches",
				],
				{},
			);

			handle = await startIndexerFromCli(config);
			const dirStats = await stat(dataDir);
			assert.equal(dirStats.isDirectory(), true);

			const client = createIndexerClient({ baseUrl: handle.baseUrl });
			const health = await client.getHealth();
			assert.equal(health.indexerId, "cli-primary");
			assert.equal(health.headBlock, BigInt(FIXTURE_DEPLOYMENT_BLOCK));
			assert.equal(health.chainHeadBlock, FIXTURE_RPC_HEAD_BLOCK);
			assert.equal(
				health.lagBlocks,
				FIXTURE_RPC_HEAD_BLOCK - BigInt(FIXTURE_DEPLOYMENT_BLOCK),
			);

			const deployments = await client.listDeployments();
			assert.equal(deployments.length, 1);
			assert.equal(deployments[0]?.chainId, FIXTURE_CHAIN_ID);
			assert.equal(deployments[0]?.label, "local-dev");

			const updated = await client.setFaults({ failRequests: true });
			assert.equal(updated.failRequests, true);
		} finally {
			await handle?.close();
			await new Promise<void>((resolveClose) => {
				rpcServer.close(() => resolveClose());
			});
			await rm(tempDir, { recursive: true, force: true });
		}
	});

	it("rejects missing, malformed, and schema-invalid deployment files on startup", async () => {
		const tempDir = await mkdtemp(join(tmpdir(), "tp-indexer-cli-fail-"));
		try {
			const missingPath = join(tempDir, "does-not-exist.json");
			await assert.rejects(
				() =>
					startIndexerFromCli(
						parseIndexerCliArgs(
							["--deployment", missingPath, "--port", "0"],
							{},
						),
					),
				{ code: "ENOENT" },
			);

			const malformedPath = join(tempDir, "malformed.json");
			await writeFile(malformedPath, "{ not valid json", "utf8");
			await assert.rejects(
				() =>
					startIndexerFromCli(
						parseIndexerCliArgs(
							["--deployment", malformedPath, "--port", "0"],
							{},
						),
					),
				/Invalid JSON in deployment record/,
			);

			const invalidSchemaPath = join(tempDir, "invalid-schema.json");
			await writeFile(
				invalidSchemaPath,
				JSON.stringify({ chainId: FIXTURE_CHAIN_ID }),
				"utf8",
			);
			await assert.rejects(
				() =>
					startIndexerFromCli(
						parseIndexerCliArgs(
							["--deployment", invalidSchemaPath, "--port", "0"],
							{},
						),
					),
				/DeploymentConfig/,
			);
		} finally {
			await rm(tempDir, { recursive: true, force: true });
		}
	});
});
