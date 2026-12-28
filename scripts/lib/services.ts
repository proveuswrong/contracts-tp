import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createContentClient, GATEWAY_ROUTES } from "@truth-post/content";
import { type DeploymentProfile, INDEXER_ROUTES } from "@truth-post/sdk";
import {
	DEV_PATHS,
	DEV_RESET_TARGETS,
	getSyntheticAccount,
	isMissingPathError,
	resolveCheckoutDir,
	SERVICE_IDS,
	STACK_CHAIN_ID,
	STACK_CHECKOUT_ENV_VARS,
	STACK_HOST,
	type StackCheckoutDirs,
	type StackPorts,
	type StackUrls,
	SYNTHETIC_ACCOUNTS,
} from "../stack-config.ts";
import { writeJsonAtomic } from "./json-file.ts";
import {
	type PoolPolicyBundle,
	verifyPolicyFixtures,
} from "./policy-fixtures.ts";
import {
	assertPortsFree,
	waitForHttpHealth,
	waitForRpcReady,
} from "./ports.ts";
import {
	type ChildProcessSpec,
	isProcessAlive,
	type ManagedChild,
	type ProcessSupervisor,
} from "./process-manager.ts";
import {
	type DeploymentRecord,
	readDeploymentRecord,
} from "./runtime-config.ts";

const DEFAULT_DEPLOY_FILE = path.basename(DEV_PATHS.deployment);
const DEFAULT_DEPLOY_PROFILE: DeploymentProfile = "development";
const DEFAULT_READY_TIMEOUT_MS = 20_000;
const DEPLOY_LOCK_TIMEOUT_MS = 60_000;
const DEPLOY_LOCK_POLL_MS = 100;
const LOCK_RECORD_SEPARATOR = ":" as const;
const LOCK_FILE_MODE = 0o600;
const DECIMAL_RADIX = 10;
const ERROR_OUTPUT_TAIL_CHARS = 1_500;
const SAFE_BASENAME_PATTERN = /^[a-zA-Z0-9._-]+$/;
const RUNTIME_CONFIG_ENV_VAR = "TRUTH_POST_RUNTIME_CONFIG" as const;
export const RUNTIME_CONFIG_ROUTE = "/runtime-config.json" as const;
const GATEWAY_CLI_RELATIVE_PATH = "packages/content/src/gateway.ts" as const;
const INDEXER_CLI_SUBPATH = "src/cli.ts" as const;
const SDK_DIR_RELATIVE = "packages/sdk" as const;
const SDK_GEN_ABIS_SUBPATH = "scripts/generate-abis.ts" as const;
const WEB_DIR_RELATIVE = "apps/web" as const;
const WEB_VITE_BIN_SUBPATH = "node_modules/vite/bin/vite.js" as const;
const ALLOWED_RESET_TARGETS = new Set<string>(DEV_RESET_TARGETS);

export const SERVICE_NAMES = {
	chain: "chain",
	gatewayPrimary: "gateway-primary",
	gatewaySecondary: "gateway-secondary",
	indexerPrimary: "indexer-primary",
	indexerSecondary: "indexer-secondary",
	web: "web",
} as const;

export function resolveRepoRoot(): string {
	return path.resolve(import.meta.dirname, "../..");
}

const CHECKOUT_LABELS: Readonly<Record<keyof StackCheckoutDirs, string>> = {
	contractsDir: "Contracts",
	indexerDir: "Indexer",
};

export async function resolveExistingCheckoutDir(
	repoRoot: string,
	key: keyof StackCheckoutDirs,
	overrideDir?: string,
): Promise<string> {
	const dirPath = resolveCheckoutDir(repoRoot, key, overrideDir);
	const envVar = STACK_CHECKOUT_ENV_VARS[key];
	const label = CHECKOUT_LABELS[key];
	try {
		const stat = await fsp.stat(dirPath);
		if (!stat.isDirectory()) {
			throw new Error(
				`${label} checkout path is not a directory: ${dirPath}; set ${envVar} to a valid directory`,
			);
		}
		return await fsp.realpath(dirPath);
	} catch (error) {
		if (isMissingPathError(error)) {
			throw new Error(
				`${label} checkout directory not found at ${dirPath}; set ${envVar} to a valid directory`,
			);
		}
		throw error;
	}
}

export function runCliMain(
	importMetaUrl: string,
	main: () => Promise<void>,
): void {
	if (process.argv[1] && fileURLToPath(importMetaUrl) === process.argv[1]) {
		main().catch((error: unknown) => {
			const message = error instanceof Error ? error.message : String(error);
			process.stderr.write(`${message}\n`);
			process.exitCode = 1;
		});
	}
}

function validateDeploymentBasename(fileName: string): string {
	if (
		fileName.length === 0 ||
		fileName === "." ||
		fileName === ".." ||
		!SAFE_BASENAME_PATTERN.test(fileName)
	) {
		throw new Error(
			`Deployment file must be a safe basename without path separators, got "${fileName}"`,
		);
	}
	return fileName;
}

export async function runCommand(options: {
	readonly command: string;
	readonly args: readonly string[];
	readonly cwd: string;
	readonly env?: NodeJS.ProcessEnv;
	readonly label: string;
}): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn(options.command, [...options.args], {
			cwd: options.cwd,
			env: options.env ?? process.env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk: string) => {
			stderr += chunk;
		});
		child.once("error", (error) => {
			reject(new Error(`${options.label} failed to spawn: ${error.message}`));
		});
		child.once("close", (code, signal) => {
			if (code === 0) {
				resolve(stdout);
				return;
			}
			const combined = `${stderr}\n${stdout}`.trim();
			const tail =
				combined.length > ERROR_OUTPUT_TAIL_CHARS
					? combined.slice(-ERROR_OUTPUT_TAIL_CHARS)
					: combined;
			reject(
				new Error(
					`${options.label} exited with ${signal !== null ? `signal ${signal}` : `code ${String(code)}`}${tail.length > 0 ? `:\n${tail}` : ""}`,
				),
			);
		});
	});
}

/**
 * Removes targets listed in `DEV_RESET_TARGETS` after verifying `.dev` is not a
 * symbolic link. Rejects any target outside `DEV_RESET_TARGETS`.
 */
export async function resetDevState(
	repoRoot: string,
	targets: readonly string[] = DEV_RESET_TARGETS,
): Promise<readonly string[]> {
	const devRootAbs = path.resolve(repoRoot, DEV_PATHS.root);
	const resolvedTargets: { readonly relative: string; readonly abs: string }[] =
		[];

	for (const target of targets) {
		if (!ALLOWED_RESET_TARGETS.has(target)) {
			throw new Error(
				`Reset target "${target}" is not in DEV_RESET_TARGETS allowlist`,
			);
		}
		const abs = path.resolve(repoRoot, target);
		const relToDev = path.relative(devRootAbs, abs);
		if (
			relToDev.length === 0 ||
			relToDev.startsWith("..") ||
			path.isAbsolute(relToDev)
		) {
			throw new Error(
				`Reset target must resolve strictly inside ${DEV_PATHS.root}/, got "${target}"`,
			);
		}
		resolvedTargets.push({ relative: target, abs });
	}

	let devStat: Awaited<ReturnType<typeof fsp.lstat>>;
	try {
		devStat = await fsp.lstat(devRootAbs);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return [];
		}
		throw error;
	}
	if (devStat.isSymbolicLink()) {
		throw new Error(
			`Refusing to reset because ${DEV_PATHS.root} is a symbolic link`,
		);
	}

	const removed: string[] = [];
	for (const { relative, abs } of resolvedTargets) {
		try {
			await fsp.lstat(abs);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				continue;
			}
			throw error;
		}
		await fsp.rm(abs, { recursive: true, force: true });
		removed.push(relative);
	}
	return removed;
}

async function startSupervisedService(
	supervisor: ProcessSupervisor,
	spec: ChildProcessSpec,
	waitReady: () => Promise<void>,
): Promise<ManagedChild> {
	const child = await supervisor.start(spec);
	try {
		await waitReady();
		return child;
	} catch (error) {
		await supervisor.stop(spec.name).catch(() => undefined);
		throw error;
	}
}

export async function startAnvilChain(options: {
	readonly supervisor: ProcessSupervisor;
	readonly port: number;
	readonly host?: string;
	readonly chainId?: number;
	readonly name?: string;
	readonly readyTimeoutMs?: number;
}): Promise<ManagedChild> {
	const host = options.host ?? STACK_HOST;
	const chainId = options.chainId ?? STACK_CHAIN_ID;
	const name = options.name ?? SERVICE_NAMES.chain;
	await assertPortsFree([{ name, port: options.port }], host);

	const rpcUrl = `http://${host}:${options.port}`;
	return startSupervisedService(
		options.supervisor,
		{
			name,
			command: "anvil",
			args: [
				"--host",
				host,
				"--port",
				String(options.port),
				"--chain-id",
				String(chainId),
				"--accounts",
				String(SYNTHETIC_ACCOUNTS.length),
				"--silent",
			],
		},
		async () => {
			const observedChainId = await waitForRpcReady(rpcUrl, {
				timeoutMs: options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS,
				label: name,
			});
			if (observedChainId !== chainId) {
				throw new Error(
					`Chain ${name} reported chainId ${observedChainId}, expected ${chainId}`,
				);
			}
		},
	);
}

export async function generateSdkAbis(repoRoot: string): Promise<void> {
	const sdkDir = path.join(repoRoot, SDK_DIR_RELATIVE);
	const genScript = path.join(sdkDir, SDK_GEN_ABIS_SUBPATH);
	await runCommand({
		command: process.execPath,
		args: [genScript],
		cwd: sdkDir,
		label: "generate SDK ABIs",
	});
}

interface LockRecord {
	readonly pid: number;
	readonly token: string;
	readonly raw: string;
}

async function readLockRecord(lockPath: string): Promise<LockRecord | null> {
	let raw: string;
	try {
		raw = await fsp.readFile(lockPath, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return null;
		}
		throw error;
	}
	const trimmed = raw.trim();
	const separatorIndex = trimmed.indexOf(LOCK_RECORD_SEPARATOR);
	if (separatorIndex <= 0) {
		return null;
	}
	const pid = Number.parseInt(trimmed.slice(0, separatorIndex), DECIMAL_RADIX);
	const token = trimmed.slice(separatorIndex + LOCK_RECORD_SEPARATOR.length);
	if (!Number.isInteger(pid) || pid <= 0 || token.length === 0) {
		return null;
	}
	return { pid, token, raw: trimmed };
}

async function withDeployLock<T>(
	lockPath: string,
	work: () => Promise<T>,
	timeoutMs: number = DEPLOY_LOCK_TIMEOUT_MS,
): Promise<T> {
	const token = crypto.randomUUID();
	const record = `${process.pid}${LOCK_RECORD_SEPARATOR}${token}`;
	const tempPath = `${lockPath}.${process.pid}.${token}.tmp`;
	const deadline = Date.now() + timeoutMs;
	let attempted = false;
	try {
		await fsp.writeFile(tempPath, `${record}\n`, {
			encoding: "utf8",
			mode: LOCK_FILE_MODE,
		});
		for (;;) {
			if (attempted && Date.now() >= deadline) {
				throw new Error(
					`Timed out waiting for Foundry deploy lock at ${lockPath}`,
				);
			}
			attempted = true;
			try {
				await fsp.link(tempPath, lockPath);
				break;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
					throw error;
				}
				const existing = await readLockRecord(lockPath);
				if (existing !== null && !isProcessAlive(existing.pid)) {
					const rechecked = await readLockRecord(lockPath);
					if (rechecked?.raw === existing.raw) {
						throw new Error(
							`Stale Foundry deploy lock at ${lockPath} owned by exited PID ${existing.pid}; remove it after verifying no deploy is running`,
						);
					}
					continue;
				}
				const remainingMs = deadline - Date.now();
				if (remainingMs > 0) {
					await new Promise((resolve) =>
						setTimeout(resolve, Math.min(DEPLOY_LOCK_POLL_MS, remainingMs)),
					);
				}
			}
		}
	} finally {
		await fsp.unlink(tempPath).catch(() => undefined);
	}

	let result: T | undefined;
	let workError: unknown;
	let failed = false;
	try {
		result = await work();
	} catch (error) {
		workError = error;
		failed = true;
	}

	let releaseError: unknown;
	try {
		const current = await readLockRecord(lockPath);
		if (current?.raw === record) {
			await fsp.unlink(lockPath);
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			releaseError = error;
		}
	}

	if (failed && releaseError !== undefined) {
		throw new AggregateError(
			[workError, releaseError],
			"Foundry deploy failed and lock release also failed",
		);
	}
	if (failed) {
		throw workError;
	}
	if (releaseError !== undefined) {
		throw releaseError;
	}
	return result as T;
}

export async function deployProtocol(options: {
	readonly repoRoot: string;
	readonly rpcUrl: string;
	readonly profile?: DeploymentProfile;
	readonly deploymentFile?: string;
	readonly deploymentPath?: string;
	readonly sender?: string;
	readonly contractsDir?: string;
	readonly lockTimeoutMs?: number;
}): Promise<{
	readonly deploymentPath: string;
	readonly deployment: DeploymentRecord;
}> {
	const deploymentFile = validateDeploymentBasename(
		options.deploymentFile ?? DEFAULT_DEPLOY_FILE,
	);
	const profile = options.profile ?? DEFAULT_DEPLOY_PROFILE;
	const sender = options.sender ?? getSyntheticAccount("deployer").address;
	const contractsDir = await resolveExistingCheckoutDir(
		options.repoRoot,
		"contractsDir",
		options.contractsDir,
	);
	const forgeRootDir = path.dirname(contractsDir);
	const forgeDevDir = path.join(forgeRootDir, DEV_PATHS.root);
	const deploymentPath =
		options.deploymentPath ??
		path.join(options.repoRoot, DEV_PATHS.root, deploymentFile);
	await fsp.mkdir(path.dirname(deploymentPath), { recursive: true });
	await fsp.mkdir(forgeDevDir, { recursive: true });
	const lockPath = path.join(forgeRootDir, DEV_PATHS.deployLock);
	const tempForgeFile = `.deploy-${process.pid}-${crypto.randomUUID()}.json`;
	const tempForgeOutputPath = path.join(forgeDevDir, tempForgeFile);

	const deployment = await withDeployLock(
		lockPath,
		async () => {
			try {
				await runCommand({
					command: "forge",
					args: ["build"],
					cwd: contractsDir,
					label: "forge build",
				});

				await runCommand({
					command: "forge",
					args: [
						"script",
						"script/Deploy.s.sol:Deploy",
						"--rpc-url",
						options.rpcUrl,
						"--broadcast",
						"--unlocked",
						"--sender",
						sender,
					],
					cwd: contractsDir,
					env: {
						...process.env,
						TRUTH_POST_PROFILE: profile,
						TRUTH_POST_DEPLOYMENT_FILE: tempForgeFile,
					},
					label: "forge deploy",
				});

				const record = await readDeploymentRecord(tempForgeOutputPath);
				await writeJsonAtomic(deploymentPath, record);
				return record;
			} finally {
				await fsp.unlink(tempForgeOutputPath).catch(() => undefined);
			}
		},
		options.lockTimeoutMs,
	);
	return { deploymentPath, deployment };
}

export async function startGateway(options: {
	readonly supervisor: ProcessSupervisor;
	readonly repoRoot: string;
	readonly name: string;
	readonly gatewayId: string;
	readonly port: number;
	readonly storeDir: string;
	readonly host?: string;
	readonly enableFaultSwitches?: boolean;
	readonly readyTimeoutMs?: number;
}): Promise<ManagedChild> {
	const host = options.host ?? STACK_HOST;
	await assertPortsFree([{ name: options.name, port: options.port }], host);
	await fsp.mkdir(options.storeDir, { recursive: true });

	const args = [
		path.join(options.repoRoot, GATEWAY_CLI_RELATIVE_PATH),
		"--host",
		host,
		"--port",
		String(options.port),
		"--store",
		options.storeDir,
		"--id",
		options.gatewayId,
	];
	if (options.enableFaultSwitches !== false) {
		args.push("--enable-fault-switches");
	}

	const healthUrl = `http://${host}:${options.port}${GATEWAY_ROUTES.healthPath}`;
	return startSupervisedService(
		options.supervisor,
		{
			name: options.name,
			command: process.execPath,
			args,
			cwd: options.repoRoot,
		},
		() =>
			waitForHttpHealth(healthUrl, {
				timeoutMs: options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS,
				label: options.name,
			}),
	);
}

async function startServicePair(
	supervisor: ProcessSupervisor,
	primaryName: string,
	startPrimary: () => Promise<ManagedChild>,
	startSecondary: () => Promise<ManagedChild>,
): Promise<readonly [ManagedChild, ManagedChild]> {
	const primary = await startPrimary();
	try {
		const secondary = await startSecondary();
		return [primary, secondary];
	} catch (error) {
		await supervisor.stop(primaryName).catch(() => undefined);
		throw error;
	}
}

export async function startGateways(options: {
	readonly supervisor: ProcessSupervisor;
	readonly repoRoot: string;
	readonly ports: Pick<StackPorts, "gatewayPrimary" | "gatewaySecondary">;
	readonly host?: string;
	readonly stores?: readonly [string, string];
	readonly enableFaultSwitches?: boolean;
	readonly readyTimeoutMs?: number;
}): Promise<readonly [ManagedChild, ManagedChild]> {
	const host = options.host ?? STACK_HOST;
	const primaryStore =
		options.stores?.[0] ??
		path.join(options.repoRoot, DEV_PATHS.gatewayPrimaryStore);
	const secondaryStore =
		options.stores?.[1] ??
		path.join(options.repoRoot, DEV_PATHS.gatewaySecondaryStore);

	const sharedOptions = {
		supervisor: options.supervisor,
		repoRoot: options.repoRoot,
		host,
		...(options.enableFaultSwitches !== undefined
			? { enableFaultSwitches: options.enableFaultSwitches }
			: {}),
		...(options.readyTimeoutMs !== undefined
			? { readyTimeoutMs: options.readyTimeoutMs }
			: {}),
	};

	return startServicePair(
		options.supervisor,
		SERVICE_NAMES.gatewayPrimary,
		() =>
			startGateway({
				...sharedOptions,
				name: SERVICE_NAMES.gatewayPrimary,
				gatewayId: SERVICE_IDS.gatewayPrimary,
				port: options.ports.gatewayPrimary,
				storeDir: primaryStore,
			}),
		() =>
			startGateway({
				...sharedOptions,
				name: SERVICE_NAMES.gatewaySecondary,
				gatewayId: SERVICE_IDS.gatewaySecondary,
				port: options.ports.gatewaySecondary,
				storeDir: secondaryStore,
			}),
	);
}

export async function publishPolicyFixturesToGateways(
	repoRoot: string,
	urls: Pick<StackUrls, "gateways">,
	contractsDir?: string,
): Promise<readonly PoolPolicyBundle[]> {
	const bundles = await verifyPolicyFixtures(
		resolveCheckoutDir(repoRoot, "contractsDir", contractsDir),
	);
	const client = createContentClient({
		gateways: [
			{ id: SERVICE_IDS.gatewayPrimary, baseUrl: urls.gateways[0] },
			{ id: SERVICE_IDS.gatewaySecondary, baseUrl: urls.gateways[1] },
		],
	});

	for (const bundle of bundles) {
		for (const doc of bundle.documents) {
			const published = await client.publishBytes(doc.bytes);
			if (published.cid !== doc.cid) {
				throw new Error(
					`Published CID mismatch for ${bundle.slug}/${doc.filename}: expected ${doc.cid}, got ${published.cid}`,
				);
			}
			if (!published.meetsRedundancyTarget) {
				throw new Error(
					`Policy document ${bundle.slug}/${doc.filename} failed redundancy target (pinned by: ${published.pinnedBy.join(", ")})`,
				);
			}
		}
	}

	return bundles;
}

export async function startIndexer(options: {
	readonly supervisor: ProcessSupervisor;
	readonly repoRoot: string;
	readonly name: string;
	readonly indexerId: string;
	readonly port: number;
	readonly rpcUrl: string;
	readonly deploymentPath: string;
	readonly gatewayUrls: readonly string[];
	readonly dataDir: string;
	readonly indexerDir?: string;
	readonly host?: string;
	readonly corsOrigin?: string;
	readonly enableFaultSwitches?: boolean;
	readonly readyTimeoutMs?: number;
}): Promise<ManagedChild> {
	const host = options.host ?? STACK_HOST;
	const indexerDir = await resolveExistingCheckoutDir(
		options.repoRoot,
		"indexerDir",
		options.indexerDir,
	);
	const deploymentPathAbs = path.resolve(options.deploymentPath);
	const dataDirAbs = path.resolve(options.dataDir);
	await assertPortsFree([{ name: options.name, port: options.port }], host);
	await fsp.mkdir(dataDirAbs, { recursive: true });

	const args = [
		path.join(indexerDir, INDEXER_CLI_SUBPATH),
		"--host",
		host,
		"--port",
		String(options.port),
		"--rpc-url",
		options.rpcUrl,
		"--deployment",
		deploymentPathAbs,
		"--id",
		options.indexerId,
		"--data-dir",
		dataDirAbs,
	];
	for (const gatewayUrl of options.gatewayUrls) {
		args.push("--gateway-url", gatewayUrl);
	}
	if (options.corsOrigin !== undefined) {
		args.push("--cors-origin", options.corsOrigin);
	}
	if (options.enableFaultSwitches !== false) {
		args.push("--enable-fault-switches");
	}

	const healthUrl = `http://${host}:${options.port}${INDEXER_ROUTES.health.path}`;
	return startSupervisedService(
		options.supervisor,
		{
			name: options.name,
			command: process.execPath,
			args,
			cwd: indexerDir,
		},
		() =>
			waitForHttpHealth(healthUrl, {
				timeoutMs: options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS,
				label: options.name,
			}),
	);
}

export async function startIndexers(options: {
	readonly supervisor: ProcessSupervisor;
	readonly repoRoot: string;
	readonly ports: Pick<StackPorts, "indexerPrimary" | "indexerSecondary">;
	readonly rpcUrl: string;
	readonly deploymentPath: string;
	readonly gatewayUrls: readonly string[];
	readonly indexerDir?: string;
	readonly host?: string;
	readonly dataDirs?: readonly [string, string];
	readonly corsOrigin?: string;
	readonly enableFaultSwitches?: boolean;
	readonly readyTimeoutMs?: number;
}): Promise<readonly [ManagedChild, ManagedChild]> {
	const host = options.host ?? STACK_HOST;
	const primaryDataDir =
		options.dataDirs?.[0] ??
		path.join(options.repoRoot, DEV_PATHS.indexerPrimaryStore);
	const secondaryDataDir =
		options.dataDirs?.[1] ??
		path.join(options.repoRoot, DEV_PATHS.indexerSecondaryStore);

	const sharedOptions = {
		supervisor: options.supervisor,
		repoRoot: options.repoRoot,
		rpcUrl: options.rpcUrl,
		deploymentPath: options.deploymentPath,
		gatewayUrls: options.gatewayUrls,
		host,
		...(options.indexerDir !== undefined
			? { indexerDir: options.indexerDir }
			: {}),
		...(options.corsOrigin !== undefined
			? { corsOrigin: options.corsOrigin }
			: {}),
		...(options.enableFaultSwitches !== undefined
			? { enableFaultSwitches: options.enableFaultSwitches }
			: {}),
		...(options.readyTimeoutMs !== undefined
			? { readyTimeoutMs: options.readyTimeoutMs }
			: {}),
	};

	return startServicePair(
		options.supervisor,
		SERVICE_NAMES.indexerPrimary,
		() =>
			startIndexer({
				...sharedOptions,
				name: SERVICE_NAMES.indexerPrimary,
				indexerId: SERVICE_IDS.indexerPrimary,
				port: options.ports.indexerPrimary,
				dataDir: primaryDataDir,
			}),
		() =>
			startIndexer({
				...sharedOptions,
				name: SERVICE_NAMES.indexerSecondary,
				indexerId: SERVICE_IDS.indexerSecondary,
				port: options.ports.indexerSecondary,
				dataDir: secondaryDataDir,
			}),
	);
}

export async function startWebApp(options: {
	readonly supervisor: ProcessSupervisor;
	readonly repoRoot: string;
	readonly port: number;
	readonly runtimeConfigPath: string;
	readonly host?: string;
	readonly name?: string;
	readonly readyTimeoutMs?: number;
}): Promise<ManagedChild> {
	const host = options.host ?? STACK_HOST;
	const name = options.name ?? SERVICE_NAMES.web;
	const runtimeConfigAbs = path.resolve(options.runtimeConfigPath);
	await fsp.access(runtimeConfigAbs);
	await assertPortsFree([{ name, port: options.port }], host);

	const webDir = path.join(options.repoRoot, WEB_DIR_RELATIVE);
	const viteBin = path.join(webDir, WEB_VITE_BIN_SUBPATH);
	const healthUrl = `http://${host}:${options.port}${RUNTIME_CONFIG_ROUTE}`;
	return startSupervisedService(
		options.supervisor,
		{
			name,
			command: process.execPath,
			args: [
				viteBin,
				"--host",
				host,
				"--port",
				String(options.port),
				"--strictPort",
				"--bypass-lock",
			],
			cwd: webDir,
			env: {
				...process.env,
				[RUNTIME_CONFIG_ENV_VAR]: runtimeConfigAbs,
			},
		},
		() =>
			waitForHttpHealth(healthUrl, {
				timeoutMs: options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS,
				label: name,
			}),
	);
}
