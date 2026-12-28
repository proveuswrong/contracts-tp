import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createPublicClient, createWalletClient, http } from "viem";
import {
	contractsDirectory,
	contractsVariable,
	requireContracts,
} from "../scripts/contracts.ts";
import type { ChainSource } from "../src/chain/index.ts";
import {
	createTruthPostChain,
	type DeploymentConfig,
	parseDeploymentConfig,
} from "../src/index.ts";

const run = promisify(execFile);
const contractsRoot = contractsDirectory();
/** Options for a suite that deploys onto anvil: skipped by name when no contracts checkout resolves. */
export const CHAIN_SUITE = {
	skip: contractsRoot
		? false
		: `no contracts checkout; set ${contractsVariable} to run direct-chain tests`,
};
const ANVIL_ACCOUNTS = 12;
/** The pool the development deploy seeds, and the id the next created pool receives. */
export const NEWS_POOL = 1n;
export const SECOND_POOL = 2n;
const COMPILATION_CACHE = "solidity-files-cache.json";
const LISTENING = /Listening on (\S+)\r?\n/;
const RECEIPT_POLL_MS = 50;
const NO_HEAD_CACHE_MS = 0;

export interface LocalChain {
	readonly source: ChainSource;
	readonly wallet: ReturnType<typeof createWalletClient>;
	readonly stop: () => void;
}

function startAnvil(): Promise<{
	readonly url: string;
	readonly process: ChildProcess;
}> {
	const anvil = spawn(
		"anvil",
		["--port", "0", "--accounts", String(ANVIL_ACCOUNTS)],
		{
			stdio: ["ignore", "pipe", "inherit"],
		},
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
			const address = LISTENING.exec(output)?.[1];
			if (address) resolve({ url: `http://${address}`, process: anvil });
		});
	});
}

/**
 * A fresh anvil with the protocol deployed by the repository's development deploy script. Each
 * call writes its own deployment record and broadcast log, so test files can run in parallel.
 */
export async function startLocalChain(): Promise<LocalChain> {
	const anvil = await startAnvil();
	try {
		return await deployOnto(anvil.url, () => anvil.process.kill());
	} catch (error) {
		anvil.process.kill();
		throw error;
	}
}

/**
 * Forge keeps a per-script, per-chain recovery lock under its cache path, so parallel deployments
 * each get a private cache seeded with the shared compilation cache to skip recompiling.
 */
async function seedForgeCache(contracts: string, cache: string): Promise<void> {
	await copyFile(
		join(contracts, "cache", COMPILATION_CACHE),
		join(cache, COMPILATION_CACHE),
	).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") throw error;
	});
}

async function deployOnto(url: string, stop: () => void): Promise<LocalChain> {
	const { stdout } = await run("cast", [
		"rpc",
		"--rpc-url",
		url,
		"eth_accounts",
	]);
	const [deployer] = JSON.parse(stdout) as string[];
	if (!deployer) throw new Error("anvil exposes no unlocked account");
	const contracts = fileURLToPath(requireContracts());
	const recordDir = join(contracts, "..", ".dev");
	const recordName = `chain-reader-${randomUUID()}.json`;
	const record = join(recordDir, recordName);
	const cache = await mkdtemp(join(tmpdir(), "chain-reader-"));
	try {
		await seedForgeCache(contracts, cache);
		await mkdir(recordDir, { recursive: true });
		await run(
			"forge",
			[
				"script",
				"script/Deploy.s.sol:Deploy",
				"--rpc-url",
				url,
				"--broadcast",
				"--unlocked",
				"--sender",
				deployer,
			],
			{
				cwd: contracts,
				env: {
					...process.env,
					TRUTH_POST_PROFILE: "development",
					TRUTH_POST_DEPLOYMENT_FILE: recordName,
					FOUNDRY_CACHE_PATH: cache,
					FOUNDRY_BROADCAST: join(cache, "broadcast"),
				},
			},
		);
		const config = parseDeploymentConfig(
			JSON.parse(await readFile(record, "utf8")),
		);
		return connect(config, url, deployer, stop);
	} finally {
		await Promise.all([
			rm(record, { force: true }),
			rm(cache, { recursive: true, force: true }),
		]);
	}
}

function connect(
	config: DeploymentConfig,
	url: string,
	deployer: string,
	stop: () => void,
): LocalChain {
	const chain = createTruthPostChain(config.chainId, url);
	return {
		source: {
			config,
			client: createPublicClient({
				chain,
				transport: http(url),
				pollingInterval: RECEIPT_POLL_MS,
				cacheTime: NO_HEAD_CACHE_MS,
			}),
		},
		wallet: createWalletClient({
			chain,
			transport: http(url),
			account: deployer as `0x${string}`,
		}),
		stop,
	};
}

interface VersionedPolicies {
	readonly claimTemplate: { readonly version: number };
	readonly evidencePolicy: { readonly version: number };
}

/** Revision content under a pool's current policies, every identifier derived from `manifest`. */
export function articleContent(manifest: string, policies: VersionedPolicies) {
	return {
		articleBodyCid: `${manifest}:body`,
		claimManifestCid: manifest,
		initialEvidenceCids: [`${manifest}:evidence`],
		revisionHistoryCid: `${manifest}:history`,
		claimTemplateVersion: policies.claimTemplate.version,
		evidencePolicyVersion: policies.evidencePolicy.version,
	};
}
