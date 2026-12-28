import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createIndexerClient } from "@truth-post/sdk";
import type { Address } from "viem";
import { parseIndexerCliArgs, startIndexerFromCli } from "../src/cli.ts";
import {
	DEFAULT_INDEXER_CORS_ORIGIN,
	DEFAULT_INDEXER_HOST,
	DEFAULT_INDEXER_PORT,
} from "../src/server/http-server.ts";
import {
	buildFixtureDeploymentAddresses,
	buildFixtureDevelopmentAdapters,
	buildPoolConfig,
	encodeRpcLogRecord,
	fixtureBlockTimestamp,
	LOCAL_ANVIL_CHAIN_ID,
	startStubJsonRpcServer,
} from "./helpers/rpc-fixtures.ts";

const FIXTURE_DEPLOYMENT_BLOCK = 10;
const FIXTURE_RPC_HEAD_BLOCK = 25n;
const FIXTURE_ADVANCED_HEAD_BLOCK = 28n;
const FIXTURE_PORT = 28562;
const AUTHOR_ADDRESS = "0x1000000000000000000000000000000000000001" as Address;

function buildSampleDeploymentJson(): {
	readonly addresses: Record<string, Address>;
	readonly [key: string]: unknown;
} {
	return {
		chainId: LOCAL_ANVIL_CHAIN_ID,
		deploymentBlock: FIXTURE_DEPLOYMENT_BLOCK,
		newsPoolId: 1,
		profile: "development",
		label: "local-dev",
		deprecated: false,
		developmentAdapters: buildFixtureDevelopmentAdapters(),
		addresses: buildFixtureDeploymentAddresses(),
	};
}

function encodePoolCreatedRpcLog(
	poolRegistry: Address,
	arbitrator: Address,
	blockNumber: bigint,
) {
	return encodeRpcLogRecord(
		poolRegistry,
		"poolRegistry",
		"PoolCreated",
		{
			poolId: 1n,
			createdBy: AUTHOR_ADDRESS,
			createdAt: fixtureBlockTimestamp(blockNumber),
			config: buildPoolConfig(arbitrator, "cli-projected-news"),
		},
		blockNumber,
		0,
	);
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

	it("starts HTTP server from deployment file, projects logs via RPC, tracks lag when paused, creates dataDir, and serves fault switches", async () => {
		const tempDir = await mkdtemp(join(tmpdir(), "tp-indexer-cli-"));
		const deploymentPath = join(tempDir, "deployment.json");
		const dataDir = join(tempDir, "state", "primary");
		const deploymentJson = buildSampleDeploymentJson();
		await writeFile(deploymentPath, JSON.stringify(deploymentJson), "utf8");

		const poolCreatedBlock = BigInt(FIXTURE_DEPLOYMENT_BLOCK + 2);
		const rpc = await startStubJsonRpcServer(FIXTURE_RPC_HEAD_BLOCK, [
			encodePoolCreatedRpcLog(
				deploymentJson.addresses.poolRegistry as Address,
				deploymentJson.addresses.arbitrator as Address,
				poolCreatedBlock,
			),
		]);

		let handle: Awaited<ReturnType<typeof startIndexerFromCli>> | undefined;
		try {
			const config = parseIndexerCliArgs(
				[
					"--deployment",
					deploymentPath,
					"--port",
					"0",
					"--rpc-url",
					rpc.url,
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
			assert.equal(health.headBlock, FIXTURE_RPC_HEAD_BLOCK);
			assert.equal(health.chainHeadBlock, FIXTURE_RPC_HEAD_BLOCK);
			assert.equal(health.lagBlocks, 0n);

			const pools = await client.getPools();
			assert.equal(pools.length, 1);
			assert.equal(pools[0]?.slug, "cli-projected-news");

			await client.setFaults({ stopFollowing: true });
			rpc.headBlock = FIXTURE_ADVANCED_HEAD_BLOCK;
			const pausedHealth = await client.getHealth();
			assert.equal(pausedHealth.headBlock, FIXTURE_RPC_HEAD_BLOCK);
			assert.equal(pausedHealth.chainHeadBlock, FIXTURE_ADVANCED_HEAD_BLOCK);
			assert.equal(
				pausedHealth.lagBlocks,
				FIXTURE_ADVANCED_HEAD_BLOCK - FIXTURE_RPC_HEAD_BLOCK,
			);

			await client.setFaults({ stopFollowing: false });
			const resumedHealth = await client.getHealth();
			assert.equal(resumedHealth.headBlock, FIXTURE_ADVANCED_HEAD_BLOCK);
			assert.equal(resumedHealth.lagBlocks, 0n);

			const deployments = await client.listDeployments();
			assert.equal(deployments.length, 1);
			assert.equal(deployments[0]?.chainId, LOCAL_ANVIL_CHAIN_ID);
			assert.equal(deployments[0]?.label, "local-dev");

			const updated = await client.setFaults({ failRequests: true });
			assert.equal(updated.failRequests, true);
		} finally {
			await handle?.close();
			await rpc.close();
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
				JSON.stringify({ chainId: LOCAL_ANVIL_CHAIN_ID }),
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
