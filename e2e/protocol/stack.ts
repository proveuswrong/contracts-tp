import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import path from "node:path";
import type { TestContext } from "node:test";
import * as sdk from "@truth-post/sdk";
import {
	DEV_PATHS,
	FIXTURE_PATHS,
	resolveStackPorts,
	resolveStackUrls,
	STACK_PORT_ENV_VARS,
} from "@truth-post/stack/config";
import { findFreePort } from "@truth-post/stack/ports";
import { createProcessSupervisor } from "@truth-post/stack/process-manager";
import { seedScenario } from "@truth-post/stack/seed";
import {
	deployProtocol,
	publishPolicyFixturesToGateways,
	resolveRepoRoot,
	startAnvilChain,
	startGateways,
} from "@truth-post/stack/services";
import { createPublicClient, createWalletClient, http } from "viem";
import { foundry } from "viem/chains";

const POLL_MS = 100;

async function privatePorts() {
	const env: Record<string, string> = {};
	const used = new Set<number>();
	for (const key of Object.values(STACK_PORT_ENV_VARS)) {
		let port = await findFreePort();
		while (used.has(port)) port = await findFreePort();
		used.add(port);
		env[key] = String(port);
	}
	return resolveStackPorts(env);
}

export async function protocolStack(t: TestContext) {
	const repoRoot = resolveRepoRoot();
	const dev = path.join(repoRoot, DEV_PATHS.root);
	await mkdir(dev, { recursive: true });
	const scratch = await mkdtemp(path.join(dev, "protocol-"));
	const deploymentFile = `${path.basename(scratch)}.json`;
	const supervisor = createProcessSupervisor({
		stateDir: path.join(scratch, DEV_PATHS.stateDir),
		logsDir: path.join(scratch, DEV_PATHS.logsDir),
	});
	const uninstall = supervisor.installSignalHandlers();
	t.after(async () => {
		await supervisor.stopAll();
		uninstall();
		await rm(path.join(dev, deploymentFile), { force: true });
		await rm(scratch, { force: true, recursive: true });
	});
	const ports = await privatePorts();
	const urls = resolveStackUrls(ports);
	await startAnvilChain({ supervisor, port: ports.chain });
	const { deployment } = await deployProtocol({
		repoRoot,
		rpcUrl: urls.rpc,
		profile: "development",
		deploymentFile,
	});
	await startGateways({
		supervisor,
		repoRoot,
		ports,
		stores: [
			path.join(scratch, DEV_PATHS.gatewayPrimaryStore),
			path.join(scratch, DEV_PATHS.gatewaySecondaryStore),
		],
	});
	await publishPolicyFixturesToGateways(repoRoot, urls);
	await symlink(
		path.join(repoRoot, FIXTURE_PATHS.root),
		path.join(scratch, FIXTURE_PATHS.root),
		"dir",
	);
	const seed = await seedScenario({ repoRoot: scratch, deployment, urls });
	const transport = http(urls.rpc);
	const client = createPublicClient({
		chain: foundry,
		transport,
		cacheTime: 0,
		pollingInterval: POLL_MS,
	});
	const config = sdk.parseDeploymentConfig(deployment);
	const read = sdk.createContractReads({
		publicClient: client,
		deployment: config,
	});
	const original = BigInt(seed.claimIds.noAssessment);
	const [{ poolId, author, authorBondWei: value, currentRevision }] =
		await read.claim(original);
	const { content } = await read.revision(original, currentRevision);
	const walletClient = createWalletClient({
		account: author,
		chain: foundry,
		transport,
	});
	async function send(call: sdk.PreparedCall) {
		const tx = await sdk.submitPreparedCall({
			publicClient: client,
			walletClient,
			call,
		});
		const receipt = await tx.waitForReceipt();
		assert.equal(receipt.status, "success", tx.hash);
		return receipt;
	}
	return {
		source: { client, config },
		seed,
		async publish() {
			const receipt = await send(
				sdk.prepareCreateClaim({ deployment: config, poolId, content, value }),
			);
			const claimId = sdk.publishedClaimId(config, receipt);
			assert(claimId);
			return {
				claimId,
				poolId,
				author: walletClient.account.address,
				blockNumber: receipt.blockNumber,
			};
		},
		withdraw: (claimId: bigint) =>
			send(sdk.prepareInitiateWithdrawal({ deployment: config, claimId })),
	};
}
