import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import path from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import * as sdk from "@truth-post/sdk";
import {
	ALL_STACK_CHECKOUT_KEYS,
	DEV_PATHS,
	FIXTURE_PATHS,
	requireCheckoutDirs,
	resolveStackPorts,
	resolveStackUrls,
	SERVICE_IDS,
	STACK_PORT_ENV_VARS,
} from "@truth-post/stack/config";
import { findFreePort } from "@truth-post/stack/ports";
import { createProcessSupervisor } from "@truth-post/stack/process-manager";
import { seedScenario } from "@truth-post/stack/seed";
import {
	deployProtocol,
	resolveRepoRoot,
	SERVICE_NAMES,
	startAnvilChain,
	startGateways,
	startIndexer,
} from "@truth-post/stack/services";
import { createPublicClient, createWalletClient, http } from "viem";
import { foundry } from "viem/chains";

const POLL_MS = 100;
const SYNC_TIMEOUT_MS = 20_000;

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
	const { contractsDir, indexerDir } = requireCheckoutDirs(
		repoRoot,
		ALL_STACK_CHECKOUT_KEYS,
	);
	const dev = path.join(repoRoot, DEV_PATHS.root);
	await mkdir(dev, { recursive: true });
	const scratch = await mkdtemp(path.join(dev, "protocol-"));
	const supervisor = createProcessSupervisor({
		stateDir: path.join(scratch, DEV_PATHS.stateDir),
		logsDir: path.join(scratch, DEV_PATHS.logsDir),
	});
	const uninstall = supervisor.installSignalHandlers();
	t.after(async () => {
		await supervisor.stopAll();
		uninstall();
		await rm(scratch, { force: true, recursive: true });
	});
	const ports = await privatePorts();
	const urls = resolveStackUrls(ports);
	await startAnvilChain({ supervisor, port: ports.chain });
	const { deployment, deploymentPath } = await deployProtocol({
		repoRoot,
		contractsDir,
		rpcUrl: urls.rpc,
		profile: "development",
		deploymentPath: path.join(scratch, DEV_PATHS.deployment),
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
	await symlink(
		path.join(repoRoot, FIXTURE_PATHS.root),
		path.join(scratch, FIXTURE_PATHS.root),
		"dir",
	);
	const seed = await seedScenario({
		repoRoot: scratch,
		contractsDir,
		deployment,
		urls,
	});
	const transport = http(urls.rpc);
	const client = createPublicClient({
		chain: foundry,
		transport,
		cacheTime: 0,
		pollingInterval: POLL_MS,
	});
	const config = sdk.parseDeploymentConfig(deployment);
	const port = ports.indexerPrimary;
	const baseUrl = urls.indexers.find(
		(url) => new URL(url).port === String(port),
	);
	assert(baseUrl);
	const indexer = sdk.createIndexerClient({ baseUrl });
	const name = SERVICE_NAMES.indexerPrimary;
	const start = () =>
		startIndexer({
			supervisor,
			repoRoot,
			indexerDir,
			name,
			indexerId: SERVICE_IDS.indexerPrimary,
			port,
			rpcUrl: urls.rpc,
			deploymentPath,
			gatewayUrls: urls.gateways,
			dataDir: path.join(scratch, DEV_PATHS.indexerPrimaryStore),
			enableFaultSwitches: true,
		});
	async function checkHead(
		expectedHead: bigint,
		chainHeadBlock = expectedHead,
	) {
		const deadline = Date.now() + SYNC_TIMEOUT_MS;
		const observe = () =>
			Promise.all([
				indexer.getHealth(),
				indexer.getPoolHealth(poolId, config.deploymentId),
			]);
		let [health, poolHealth] = await observe();
		while (
			(health.headBlock !== expectedHead ||
				health.chainHeadBlock !== chainHeadBlock ||
				poolHealth?.indexerHeadBlock !== expectedHead ||
				poolHealth.chainHeadBlock !== chainHeadBlock) &&
			Date.now() < deadline
		) {
			await delay(POLL_MS);
			[health, poolHealth] = await observe();
		}
		const lagBlocks = chainHeadBlock - expectedHead;
		assert.partialDeepStrictEqual(health, {
			headBlock: expectedHead,
			chainHeadBlock,
			lagBlocks,
			lastError: null,
		});
		assert.partialDeepStrictEqual(poolHealth, {
			indexerHeadBlock: expectedHead,
			chainHeadBlock,
			lagBlocks,
		});
		const record = await indexer.getPool(poolId, config.deploymentId);
		assert.deepEqual(record?.health, poolHealth);
	}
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
		indexer,
		start,
		stop: () => supervisor.stop(name),
		checkHead,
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
