import fs from "node:fs";
import path from "node:path";

export {
	ANVIL_DEFAULT_MNEMONIC,
	getSyntheticAccount,
	SYNTHETIC_ACCOUNTS,
	type SyntheticAccount,
	type SyntheticAccountId,
	type SyntheticAccountRole,
} from "./synthetic-accounts.ts";

export const STACK_HOST = "127.0.0.1" as const;
export const STACK_CHAIN_ID = 31337 as const;

const MIN_UNPRIVILEGED_PORT = 1024;
const MAX_TCP_PORT = 65535;
const DECIMAL_RADIX = 10;

export const STACK_PORTS = {
	chain: 28545,
	gatewayPrimary: 28551,
	gatewaySecondary: 28552,
	indexerPrimary: 28561,
	indexerSecondary: 28562,
	web: 28570,
} as const;

export type StackServiceKey = keyof typeof STACK_PORTS;

export type StackPorts = {
	readonly [K in StackServiceKey]: number;
};

export const STACK_PORT_ENV_VARS: Readonly<Record<StackServiceKey, string>> = {
	chain: "TRUTH_POST_CHAIN_PORT",
	gatewayPrimary: "TRUTH_POST_GATEWAY_PRIMARY_PORT",
	gatewaySecondary: "TRUTH_POST_GATEWAY_SECONDARY_PORT",
	indexerPrimary: "TRUTH_POST_INDEXER_PRIMARY_PORT",
	indexerSecondary: "TRUTH_POST_INDEXER_SECONDARY_PORT",
	web: "TRUTH_POST_WEB_PORT",
};

export const STACK_PORT_OFFSET_ENV_VAR = "TRUTH_POST_PORT_OFFSET" as const;

export interface StackUrls {
	readonly rpc: string;
	readonly gateways: readonly [string, string];
	readonly indexers: readonly [string, string];
	readonly web: string;
}

export const SERVICE_IDS = {
	gatewayPrimary: "gw-1",
	gatewaySecondary: "gw-2",
	indexerPrimary: "idx-1",
	indexerSecondary: "idx-2",
} as const;

const DEV_ROOT = ".dev" as const;
const DEV_GATEWAYS_DIR = `${DEV_ROOT}/gateways` as const;
const DEV_INDEXERS_DIR = `${DEV_ROOT}/indexers` as const;

export const DEV_PATHS = {
	root: DEV_ROOT,
	deployment: `${DEV_ROOT}/deployment.json`,
	deployLock: `${DEV_ROOT}/.forge-deploy.lock`,
	runtimeConfig: `${DEV_ROOT}/runtime-config.json`,
	seed: `${DEV_ROOT}/seed.json`,
	stateDir: `${DEV_ROOT}/stack-state`,
	logsDir: `${DEV_ROOT}/logs`,
	gatewaysDir: DEV_GATEWAYS_DIR,
	gatewayPrimaryStore: `${DEV_GATEWAYS_DIR}/primary`,
	gatewaySecondaryStore: `${DEV_GATEWAYS_DIR}/secondary`,
	indexersDir: DEV_INDEXERS_DIR,
	indexerPrimaryStore: `${DEV_INDEXERS_DIR}/primary`,
	indexerSecondaryStore: `${DEV_INDEXERS_DIR}/secondary`,
} as const;

export const DEV_RESET_TARGETS = [
	DEV_PATHS.deployment,
	DEV_PATHS.runtimeConfig,
	DEV_PATHS.seed,
	DEV_PATHS.stateDir,
	DEV_PATHS.logsDir,
	DEV_PATHS.gatewaysDir,
	DEV_PATHS.indexersDir,
] as const;

const FIXTURES_ROOT = "fixtures" as const;

export const FIXTURE_PATHS = {
	root: FIXTURES_ROOT,
	policyRefs: `${FIXTURES_ROOT}/policy-refs.json`,
	poolsDir: `${FIXTURES_ROOT}/pools`,
	newsProfiles: `${FIXTURES_ROOT}/news-profiles.json`,
} as const;

export interface ContractsFixturePaths {
	readonly rootDir: string;
	readonly poolsDir: string;
	readonly policyRefs: string;
	readonly newsProfiles: string;
}

export function isMissingPathError(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException).code;
	return code === "ENOENT" || code === "ENOTDIR";
}

function canonicalizePathIfExists(targetPath: string): string {
	const resolved = path.resolve(targetPath);
	try {
		return fs.realpathSync(resolved);
	} catch (error) {
		if (isMissingPathError(error)) {
			return resolved;
		}
		throw error;
	}
}

export function resolveContractsFixtures(
	contractsDir: string,
): ContractsFixturePaths {
	const contractsRepoRoot = path.dirname(
		canonicalizePathIfExists(contractsDir),
	);
	return {
		rootDir: path.join(contractsRepoRoot, FIXTURE_PATHS.root),
		poolsDir: path.join(contractsRepoRoot, FIXTURE_PATHS.poolsDir),
		policyRefs: path.join(contractsRepoRoot, FIXTURE_PATHS.policyRefs),
		newsProfiles: path.join(contractsRepoRoot, FIXTURE_PATHS.newsProfiles),
	};
}

function parseStrictInteger(raw: string, label: string): number {
	if (!/^-?\d+$/.test(raw.trim())) {
		throw new Error(`Invalid integer for ${label}: ${raw}`);
	}
	const parsed = Number.parseInt(raw.trim(), DECIMAL_RADIX);
	if (!Number.isSafeInteger(parsed)) {
		throw new Error(`Out-of-range integer for ${label}: ${raw}`);
	}
	return parsed;
}

function validatePort(port: number, label: string): number {
	if (
		!Number.isInteger(port) ||
		port < MIN_UNPRIVILEGED_PORT ||
		port > MAX_TCP_PORT
	) {
		throw new Error(
			`Port for ${label} must be between ${MIN_UNPRIVILEGED_PORT} and ${MAX_TCP_PORT}, got ${port}`,
		);
	}
	return port;
}

export function resolveStackPorts(
	env: Readonly<Record<string, string | undefined>> = {},
): StackPorts {
	const offsetRaw = env[STACK_PORT_OFFSET_ENV_VAR];
	const offset =
		offsetRaw !== undefined && offsetRaw.length > 0
			? parseStrictInteger(offsetRaw, STACK_PORT_OFFSET_ENV_VAR)
			: 0;

	const keys = Object.keys(STACK_PORTS) as StackServiceKey[];
	const resolved = {} as Record<StackServiceKey, number>;
	const seen = new Map<number, StackServiceKey>();

	for (const key of keys) {
		const envName = STACK_PORT_ENV_VARS[key];
		const rawOverride = env[envName];
		const candidate =
			rawOverride !== undefined && rawOverride.length > 0
				? parseStrictInteger(rawOverride, envName)
				: STACK_PORTS[key] + offset;
		const port = validatePort(candidate, key);
		const existing = seen.get(port);
		if (existing !== undefined) {
			throw new Error(
				`Duplicate stack port ${port} assigned to both ${existing} and ${key}`,
			);
		}
		seen.set(port, key);
		resolved[key] = port;
	}

	return resolved;
}

function formatServiceUrl(host: string, port: number): string {
	return `http://${host}:${port}`;
}

export function resolveStackUrls(
	ports: StackPorts = STACK_PORTS,
	host: string = STACK_HOST,
): StackUrls {
	return {
		rpc: formatServiceUrl(host, ports.chain),
		gateways: [
			formatServiceUrl(host, ports.gatewayPrimary),
			formatServiceUrl(host, ports.gatewaySecondary),
		],
		indexers: [
			formatServiceUrl(host, ports.indexerPrimary),
			formatServiceUrl(host, ports.indexerSecondary),
		],
		web: formatServiceUrl(host, ports.web),
	};
}

export const STACK_URLS: StackUrls = resolveStackUrls(STACK_PORTS, STACK_HOST);

export const STACK_CHECKOUT_ENV_VARS = {
	contractsDir: "TRUTH_POST_CONTRACTS_DIR",
	indexerDir: "TRUTH_POST_INDEXER_DIR",
} as const;

const DEFAULT_CHECKOUT_SUBDIRS = {
	contractsDir: "contracts",
	indexerDir: "packages/indexer",
} as const;

export interface StackCheckoutDirs {
	readonly contractsDir: string;
	readonly indexerDir: string;
}

export function resolveCheckoutDirs(
	repoRoot: string,
	env: Readonly<Record<string, string | undefined>> = process.env,
): StackCheckoutDirs {
	const rawContracts = env[STACK_CHECKOUT_ENV_VARS.contractsDir]?.trim();
	const rawIndexer = env[STACK_CHECKOUT_ENV_VARS.indexerDir]?.trim();
	return {
		contractsDir:
			rawContracts && rawContracts.length > 0
				? path.resolve(rawContracts)
				: path.join(repoRoot, DEFAULT_CHECKOUT_SUBDIRS.contractsDir),
		indexerDir:
			rawIndexer && rawIndexer.length > 0
				? path.resolve(rawIndexer)
				: path.join(repoRoot, DEFAULT_CHECKOUT_SUBDIRS.indexerDir),
	};
}

export function resolveCheckoutDir(
	repoRoot: string,
	key: keyof StackCheckoutDirs,
	overrideDir?: string,
	env: Readonly<Record<string, string | undefined>> = process.env,
): string {
	return overrideDir ?? resolveCheckoutDirs(repoRoot, env)[key];
}
