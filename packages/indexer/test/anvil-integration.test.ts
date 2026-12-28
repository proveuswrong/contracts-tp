import assert from "node:assert/strict";
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	copyFile,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import {
	createIndexerClient,
	createTruthPostChain,
	type DeploymentConfig,
	parseDeploymentConfig,
	unixSecondsToIso,
} from "@truth-post/sdk";
import { claimRegistryAbi, poolRegistryAbi } from "@truth-post/sdk/abis";
import {
	type Address,
	createPublicClient,
	createWalletClient,
	type Hex,
	http,
	parseEther,
} from "viem";
import { parseIndexerCliArgs, startIndexerFromCli } from "../src/cli.ts";
import { NO_BLOCK_NUMBER_CACHE_MS } from "../src/projection/index.ts";

const execFileAsync = promisify(execFile);

const CONTRACTS_DIR = process.env.TRUTH_POST_CONTRACTS_DIR;
const ANVIL_ACCOUNTS = 4;
const NEWS_POOL_ID = 1n;
const FIRST_CLAIM_ID = 1n;
const REVERTED_CLAIM_ID = 2n;
const FIRST_CLAIM_TAG = "first";
const REVERTED_CLAIM_TAG = "reverted";
const CLAIM_BOND_WEI = parseEther("1");
const ZERO_BLOCKS = 0n;
const EPHEMERAL_PORT_ARG = "0";
const FORK_BLOCKS_TO_MINE = 2;
const POLL_INTERVAL_MS = 40;
const WAIT_TIMEOUT_MS = 10_000;
const WAIT_STEP_MS = 40;
const RECEIPT_POLL_MS = 50;
const COMPILATION_CACHE_FILE = "solidity-files-cache.json";
const DEPLOYMENT_OUTPUT_SUBDIR = ".dev";
const LISTENING_PATTERN = /Listening on (\S+)\r?\n/;

function startAnvil(): Promise<{
	readonly url: string;
	readonly process: ChildProcess;
}> {
	const anvil = spawn(
		"anvil",
		["--port", EPHEMERAL_PORT_ARG, "--accounts", String(ANVIL_ACCOUNTS)],
		{ stdio: ["ignore", "pipe", "inherit"] },
	);
	process.once("exit", () => anvil.kill());
	return new Promise((resolve, reject) => {
		anvil.once("error", reject);
		anvil.once("exit", (code, signal) =>
			reject(
				new Error(`anvil exited before listening (${String(code ?? signal)})`),
			),
		);
		let output = "";
		anvil.stdout.on("data", (chunk: Buffer) => {
			output += chunk.toString();
			const address = LISTENING_PATTERN.exec(output)?.[1];
			if (address !== undefined) {
				resolve({ url: `http://${address}`, process: anvil });
			}
		});
	});
}

async function seedForgeCache(
	contractsDir: string,
	cacheDir: string,
): Promise<void> {
	await copyFile(
		join(contractsDir, "cache", COMPILATION_CACHE_FILE),
		join(cacheDir, COMPILATION_CACHE_FILE),
	).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") {
			throw error;
		}
	});
}

async function deployOntoAnvil(
	contractsDir: string,
	rpcUrl: string,
): Promise<{
	readonly config: DeploymentConfig;
	readonly rawJson: string;
	readonly deployer: Address;
}> {
	const { stdout } = await execFileAsync("cast", [
		"rpc",
		"--rpc-url",
		rpcUrl,
		"eth_accounts",
	]);
	const [deployer] = JSON.parse(stdout) as Address[];
	if (deployer === undefined) {
		throw new Error("anvil exposed no unlocked accounts");
	}
	const recordDir = join(contractsDir, "..", DEPLOYMENT_OUTPUT_SUBDIR);
	const recordName = `indexer-e2e-${randomUUID()}.json`;
	const recordPath = join(recordDir, recordName);
	const cacheDir = await mkdtemp(join(tmpdir(), "indexer-anvil-cache-"));
	try {
		await seedForgeCache(contractsDir, cacheDir);
		await mkdir(recordDir, { recursive: true });
		await execFileAsync(
			"forge",
			[
				"script",
				"script/Deploy.s.sol:Deploy",
				"--rpc-url",
				rpcUrl,
				"--broadcast",
				"--unlocked",
				"--sender",
				deployer,
			],
			{
				cwd: contractsDir,
				env: {
					...process.env,
					TRUTH_POST_PROFILE: "development",
					TRUTH_POST_DEPLOYMENT_FILE: recordName,
					FOUNDRY_CACHE_PATH: cacheDir,
					FOUNDRY_BROADCAST: join(cacheDir, "broadcast"),
				},
			},
		);
		const rawJson = await readFile(recordPath, "utf8");
		const config = parseDeploymentConfig(JSON.parse(rawJson));
		return { config, rawJson, deployer };
	} finally {
		await Promise.all([
			rm(recordPath, { force: true }),
			rm(cacheDir, { recursive: true, force: true }),
		]);
	}
}

async function waitUntil(
	predicate: () => Promise<boolean>,
	label: string,
): Promise<void> {
	const deadline = Date.now() + WAIT_TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (await predicate()) {
			return;
		}
		await new Promise((resolve) => setTimeout(resolve, WAIT_STEP_MS));
	}
	throw new Error(`Timed out waiting for: ${label}`);
}

function makeArticleContent(
	tag: string,
	claimTemplateVersion: number,
	evidencePolicyVersion: number,
) {
	return {
		articleBodyCid: `bafkrei${tag}body`,
		claimManifestCid: `bafkrei${tag}manifest`,
		initialEvidenceCids: [`bafkrei${tag}evidence`],
		revisionHistoryCid: `bafkrei${tag}history`,
		claimTemplateVersion,
		evidencePolicyVersion,
	};
}

describe("live Anvil indexer integration", () => {
	it("indexes deployed contracts over HTTP, recovers from evm_revert, and replays deterministically", async (t) => {
		if (CONTRACTS_DIR === undefined || CONTRACTS_DIR.length === 0) {
			t.skip(
				"Set TRUTH_POST_CONTRACTS_DIR to run live Anvil integration tests",
			);
			return;
		}

		const anvil = await startAnvil();
		const workDir = await mkdtemp(join(tmpdir(), "indexer-anvil-e2e-"));
		let closeIndexer: (() => Promise<void>) | null = null;
		try {
			const { config, rawJson, deployer } = await deployOntoAnvil(
				CONTRACTS_DIR,
				anvil.url,
			);
			const deploymentFile = join(workDir, "deployment.json");
			await writeFile(deploymentFile, rawJson, "utf8");

			const cliOptions = parseIndexerCliArgs([
				"--deployment",
				deploymentFile,
				"--rpc-url",
				anvil.url,
				"--port",
				EPHEMERAL_PORT_ARG,
				"--id",
				"anvil-integration",
			]);
			const started = await startIndexerFromCli(cliOptions, {
				pollIntervalMs: POLL_INTERVAL_MS,
			});
			closeIndexer = started.close;

			const client = createIndexerClient({ baseUrl: started.baseUrl });
			const chain = createTruthPostChain(config.chainId, anvil.url);
			const publicClient = createPublicClient({
				chain,
				transport: http(anvil.url),
				pollingInterval: RECEIPT_POLL_MS,
			});
			const walletClient = createWalletClient({
				chain,
				transport: http(anvil.url),
				account: deployer,
			});

			const initialHealth = await client.getHealth();
			assert.equal(initialHealth.healthy, true);
			assert.equal(initialHealth.lagBlocks, ZERO_BLOCKS);
			assert.ok(initialHealth.headBlock >= BigInt(config.deploymentBlock));

			const initialPool = await client.getPool(NEWS_POOL_ID);
			const initialPoolHealth = await client.getPoolHealth(NEWS_POOL_ID);
			assert.ok(initialPool !== null);
			assert.ok(initialPoolHealth !== null);
			assert.deepEqual(initialPool.health, initialPoolHealth);

			const onChainPool = await publicClient.readContract({
				address: config.addresses.poolRegistry,
				abi: poolRegistryAbi,
				functionName: "pool",
				args: [NEWS_POOL_ID],
			});
			const claimTemplateVersion = onChainPool.config.claimTemplate.version;
			const evidencePolicyVersion = onChainPool.config.evidencePolicy.version;

			const firstContent = makeArticleContent(
				FIRST_CLAIM_TAG,
				claimTemplateVersion,
				evidencePolicyVersion,
			);
			const revertedContent = makeArticleContent(
				REVERTED_CLAIM_TAG,
				claimTemplateVersion,
				evidencePolicyVersion,
			);

			const publishClaim = async (
				content: ReturnType<typeof makeArticleContent>,
			): Promise<bigint> => {
				const hash = await walletClient.writeContract({
					address: config.addresses.claimRegistry,
					abi: claimRegistryAbi,
					functionName: "createClaim",
					args: [NEWS_POOL_ID, content],
					value: CLAIM_BOND_WEI,
				});
				const receipt = await publicClient.waitForTransactionReceipt({ hash });
				assert.equal(receipt.status, "success");
				return receipt.blockNumber;
			};

			const firstBlock = await publishClaim(firstContent);
			await waitUntil(async () => {
				const health = await client.getHealth();
				return health.headBlock >= firstBlock;
			}, "indexer sync to first claim block");

			const firstClaim = await client.getClaim(NEWS_POOL_ID, FIRST_CLAIM_ID);
			assert.ok(firstClaim !== null);
			assert.equal(
				firstClaim.claim.author.toLowerCase(),
				deployer.toLowerCase(),
			);
			assert.equal(firstClaim.claim.authorBondWei, CLAIM_BOND_WEI);
			assert.equal(
				firstClaim.claim.claimManifestCid,
				firstContent.claimManifestCid,
			);
			assert.equal(firstClaim.claim.operationalState, "Live");

			const feed = await client.getFeed(NEWS_POOL_ID, "main");
			const feedBlock = await publicClient.getBlock({
				blockNumber: feed.asOfBlock,
			});
			assert.equal(feed.generatedAt, unixSecondsToIso(feedBlock.timestamp));
			assert.ok(feed.feedId.length > 0);
			assert.ok(feed.filterPolicyVersion.length > 0);
			assert.ok(feed.rankingPolicyVersion.length > 0);

			const snapshotId = (await publicClient.request({
				method: "evm_snapshot",
			} as never)) as Hex;

			const secondBlock = await publishClaim(revertedContent);
			await waitUntil(async () => {
				const claim = await client.getClaim(NEWS_POOL_ID, REVERTED_CLAIM_ID);
				return claim !== null;
			}, "indexer sync to second claim before revert");

			const reverted = await publicClient.request({
				method: "evm_revert",
				params: [snapshotId],
			} as never);
			assert.equal(reverted, true);

			for (let i = 0; i < FORK_BLOCKS_TO_MINE; i += 1) {
				await publicClient.request({ method: "evm_mine" } as never);
			}
			const postForkHead = await publicClient.getBlockNumber({
				cacheTime: NO_BLOCK_NUMBER_CACHE_MS,
			});
			assert.ok(postForkHead >= secondBlock);

			await waitUntil(async () => {
				const claim = await client.getClaim(NEWS_POOL_ID, REVERTED_CLAIM_ID);
				const health = await client.getHealth();
				return claim === null && health.headBlock >= postForkHead;
			}, "indexer rollback detection and replay after evm_revert");

			assert.equal(
				await client.getClaim(NEWS_POOL_ID, REVERTED_CLAIM_ID),
				null,
			);
			const survivingClaim = await client.getClaim(
				NEWS_POOL_ID,
				FIRST_CLAIM_ID,
			);
			assert.ok(survivingClaim !== null);
			assert.equal(
				survivingClaim.claim.claimManifestCid,
				firstContent.claimManifestCid,
			);
			assert.equal((await client.getHealth()).lagBlocks, ZERO_BLOCKS);

			const poolAfterRollback = await client.getPool(NEWS_POOL_ID);
			const feedAfterRollback = await client.getFeed(NEWS_POOL_ID, "main");
			const coldStart = await startIndexerFromCli(
				parseIndexerCliArgs([
					"--deployment",
					deploymentFile,
					"--rpc-url",
					anvil.url,
					"--port",
					EPHEMERAL_PORT_ARG,
					"--id",
					"anvil-cold-replay",
				]),
				{ pollIntervalMs: POLL_INTERVAL_MS },
			);
			try {
				const coldClient = createIndexerClient({ baseUrl: coldStart.baseUrl });
				assert.deepEqual(
					await coldClient.getClaim(NEWS_POOL_ID, FIRST_CLAIM_ID),
					survivingClaim,
				);
				assert.equal(
					await coldClient.getClaim(NEWS_POOL_ID, REVERTED_CLAIM_ID),
					null,
				);
				assert.deepEqual(
					await coldClient.getPool(NEWS_POOL_ID),
					poolAfterRollback,
				);
				assert.deepEqual(
					await coldClient.getFeed(NEWS_POOL_ID, "main"),
					feedAfterRollback,
				);
			} finally {
				await coldStart.close();
			}
		} finally {
			try {
				if (closeIndexer !== null) {
					await closeIndexer();
				}
			} finally {
				anvil.process.kill();
				await rm(workDir, { recursive: true, force: true });
			}
		}
	});
});
