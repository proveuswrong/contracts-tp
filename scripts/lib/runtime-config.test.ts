import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	resolveStackUrls,
	STACK_CHAIN_ID,
	STACK_PORTS,
	SYNTHETIC_ACCOUNTS,
} from "../stack-config.ts";
import {
	buildRuntimeConfig,
	writeRuntimeConfigFromDeployment,
} from "./runtime-config.ts";

const SAMPLE_ADDRESS = "0x1111111111111111111111111111111111111111" as const;

function makeSampleDeployment() {
	return {
		deploymentId: `${STACK_CHAIN_ID}:${SAMPLE_ADDRESS}`,
		chainId: STACK_CHAIN_ID,
		deploymentBlock: 1,
		newsPoolId: 1,
		profile: "development" as const,
		developmentAdapters: {
			arbitrator: true,
			randomness: true,
			utilityToken: true,
		},
		addresses: {
			utilityToken: SAMPLE_ADDRESS,
			randomness: SAMPLE_ADDRESS,
			arbitrator: SAMPLE_ADDRESS,
			poolRegistry: SAMPLE_ADDRESS,
			reputationLedger: SAMPLE_ADDRESS,
			claimRegistry: SAMPLE_ADDRESS,
			challengeManager: SAMPLE_ADDRESS,
			stakeLedger: SAMPLE_ADDRESS,
			poolBudgetLedger: SAMPLE_ADDRESS,
			relevanceEngine: SAMPLE_ADDRESS,
			ordinaryRoundScheduler: SAMPLE_ADDRESS,
			appealChains: SAMPLE_ADDRESS,
		},
	};
}

describe("runtime-config", () => {
	it("builds DeploymentConfig with resolved URLs and synthetic account labels", () => {
		const deployment = makeSampleDeployment();
		const urls = resolveStackUrls(STACK_PORTS);
		const config = buildRuntimeConfig(deployment, urls);

		assert.equal(config.deploymentId, deployment.deploymentId);
		assert.equal(config.rpcUrl, urls.rpc);
		assert.deepEqual(config.gatewayUrls, [...urls.gateways]);
		assert.deepEqual(config.indexerUrls, [...urls.indexers]);
		assert.deepEqual(
			config.developmentAccounts,
			SYNTHETIC_ACCOUNTS.map(({ index, address, label, role }) => ({
				index,
				address,
				label,
				role,
			})),
		);
	});

	it("writes runtime-config.json from deployment.json and rejects invalid or missing input", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tp-stack-rc-"));
		const deploymentPath = path.join(tmpDir, "deployment.json");
		const outputPath = path.join(tmpDir, "runtime-config.json");

		try {
			await assert.rejects(
				() =>
					writeRuntimeConfigFromDeployment({
						deploymentPath,
						outputPath,
						urls: resolveStackUrls(STACK_PORTS),
					}),
				/ENOENT/,
			);

			await fs.writeFile(
				deploymentPath,
				JSON.stringify({ chainId: STACK_CHAIN_ID }),
				"utf8",
			);
			await assert.rejects(
				() =>
					writeRuntimeConfigFromDeployment({
						deploymentPath,
						outputPath,
						urls: resolveStackUrls(STACK_PORTS),
					}),
				/deployment/i,
			);

			const urls = resolveStackUrls(STACK_PORTS);
			const sample = makeSampleDeployment();
			await fs.writeFile(deploymentPath, JSON.stringify(sample), "utf8");
			const written = await writeRuntimeConfigFromDeployment({
				deploymentPath,
				outputPath,
				urls,
			});

			const disk = JSON.parse(await fs.readFile(outputPath, "utf8"));
			assert.equal(disk.deploymentId, sample.deploymentId);
			assert.equal(written.rpcUrl, urls.rpc);
			assert.equal(disk.rpcUrl, urls.rpc);
		} finally {
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	});
});
