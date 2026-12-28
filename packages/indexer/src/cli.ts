import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createContentClient } from "@truth-post/content";
import {
	type DeploymentConfig,
	INDEXER_ROUTES,
	parseDeploymentConfig,
} from "@truth-post/sdk";
import { createPublicClient, http } from "viem";
import {
	type ChainFollower,
	createChainFollower,
	createProjectionStore,
	createRpcBlockTimestampResolver,
	NO_BLOCK_NUMBER_CACHE_MS,
} from "./projection/index.ts";
import { createContentSearchResolver } from "./server/content-search.ts";
import {
	createIndexerServer,
	DEFAULT_ENABLE_FAULT_SWITCHES,
	DEFAULT_INDEXER_CORS_ORIGIN,
	DEFAULT_INDEXER_HOST,
	DEFAULT_INDEXER_PORT,
	type IndexerServerHandle,
	UNSIGNED_INT_PATTERN,
} from "./server/http-server.ts";
import type { ReadModel } from "./server/read-model.ts";

const MIN_PORT = 0;
const MAX_PORT = 65535;
const DEFAULT_RPC_TIMEOUT_MS = 5_000;
const BASE_TEN = 10;
const USAGE_COL_WIDTH = 27;
const NODE_SCRIPT_PATH_INDEX = 1;
const NODE_CLI_ARGS_START_INDEX = 2;

interface CliOptionSpec {
	readonly flag: string;
	readonly shortFlag?: string;
	readonly valueName?: string;
	readonly envVar?: string;
	readonly description: string;
}

const CLI_OPTIONS = {
	deployment: {
		flag: "--deployment",
		valueName: "<path>",
		envVar: "TRUTH_POST_DEPLOYMENT_PATH",
		description: "Path to deployment JSON record",
	},
	host: {
		flag: "--host",
		valueName: "<host>",
		envVar: "TRUTH_POST_INDEXER_HOST",
		description: `Bind host (default: ${DEFAULT_INDEXER_HOST})`,
	},
	port: {
		flag: "--port",
		valueName: "<port>",
		envVar: "TRUTH_POST_INDEXER_PORT",
		description: `Bind port (default: ${String(DEFAULT_INDEXER_PORT)})`,
	},
	rpcUrl: {
		flag: "--rpc-url",
		valueName: "<url>",
		envVar: "TRUTH_POST_RPC_URL",
		description: "JSON-RPC endpoint for live chain head & lag",
	},
	dataDir: {
		flag: "--data-dir",
		valueName: "<path>",
		envVar: "TRUTH_POST_INDEXER_DATA_DIR",
		description: "Instance state directory",
	},
	gatewayUrl: {
		flag: "--gateway-url",
		valueName: "<url>",
		envVar: "TRUTH_POST_GATEWAY_URLS",
		description: "Content gateway URL; repeatable",
	},
	id: {
		flag: "--id",
		valueName: "<indexerId>",
		envVar: "TRUTH_POST_INDEXER_ID",
		description: "Indexer instance ID",
	},
	corsOrigin: {
		flag: "--cors-origin",
		valueName: "<origin>",
		envVar: "TRUTH_POST_CORS_ORIGIN",
		description: `CORS Allow-Origin header (default: ${DEFAULT_INDEXER_CORS_ORIGIN})`,
	},
	enableFaultSwitches: {
		flag: "--enable-fault-switches",
		envVar: "TRUTH_POST_ENABLE_FAULT_SWITCHES",
		description: `Enable ${INDEXER_ROUTES.setFaults.method} ${INDEXER_ROUTES.setFaults.path}`,
	},
	help: {
		flag: "--help",
		shortFlag: "-h",
		description: "Show this help message",
	},
} as const satisfies Record<string, CliOptionSpec>;

type CliOptionKey = keyof typeof CLI_OPTIONS;

const FLAG_TO_OPTION = new Map<
	string,
	{ readonly key: CliOptionKey; readonly spec: CliOptionSpec }
>();
for (const [key, spec] of Object.entries(CLI_OPTIONS) as Array<
	[CliOptionKey, CliOptionSpec]
>) {
	FLAG_TO_OPTION.set(spec.flag, { key, spec });
	if (spec.shortFlag !== undefined) {
		FLAG_TO_OPTION.set(spec.shortFlag, { key, spec });
	}
}

function formatOptionUsage(spec: CliOptionSpec): string {
	const flagLabel = [spec.shortFlag, spec.flag].filter(Boolean).join(", ");
	const left =
		spec.valueName !== undefined ? `${flagLabel} ${spec.valueName}` : flagLabel;
	const envSuffix = spec.envVar !== undefined ? ` (env: ${spec.envVar})` : "";
	return `  ${left.padEnd(USAGE_COL_WIDTH)}${spec.description}${envSuffix}`;
}

export const INDEXER_CLI_USAGE = [
	`Usage: truth-post-indexer ${CLI_OPTIONS.deployment.flag} ${CLI_OPTIONS.deployment.valueName} [options]`,
	"",
	"Options:",
	...Object.values(CLI_OPTIONS).map(formatOptionUsage),
].join("\n");

export interface IndexerCliConfig {
	readonly host: string;
	readonly port: number;
	readonly deploymentPath: string;
	readonly rpcUrl?: string;
	readonly dataDir?: string;
	readonly gatewayUrls: readonly string[];
	readonly indexerId: string;
	readonly corsOrigin: string;
	readonly enableFaultSwitches: boolean;
	readonly help: boolean;
}

export interface IndexerCliReadModelContext {
	readonly deployment: DeploymentConfig;
	readonly indexerId: string;
	readonly rpcUrl?: string;
	readonly dataDir?: string;
}

export interface StartIndexerCliOptions {
	readonly createReadModel?: (
		ctx: IndexerCliReadModelContext,
	) => Promise<ReadModel> | ReadModel;
	readonly getChainHeadBlock?: () => Promise<bigint | null>;
	readonly pollIntervalMs?: number;
	readonly maxBlockRange?: bigint;
}

function parsePort(raw: string): number {
	if (!UNSIGNED_INT_PATTERN.test(raw)) {
		throw new Error(`Invalid port: ${raw}`);
	}
	const port = Number.parseInt(raw, BASE_TEN);
	if (port < MIN_PORT || port > MAX_PORT) {
		throw new Error(
			`Port out of range (${String(MIN_PORT)}-${String(MAX_PORT)}): ${raw}`,
		);
	}
	return port;
}

function parseBooleanEnv(
	raw: string | undefined,
	defaultValue: boolean,
): boolean {
	if (raw === undefined) {
		return defaultValue;
	}
	const normalized = raw.trim().toLowerCase();
	return normalized === "1" || normalized === "true" || normalized === "yes";
}

function parseGatewayEnv(raw: string | undefined): string[] {
	if (raw === undefined || raw.trim().length === 0) {
		return [];
	}
	return raw
		.split(",")
		.map((entry) => entry.trim())
		.filter((entry) => entry.length > 0);
}

function requireOptionValue(
	argv: readonly string[],
	index: number,
	flag: string,
): string {
	const value = argv[index + 1];
	if (value === undefined || value.startsWith("-")) {
		throw new Error(`Missing value for ${flag}`);
	}
	return value;
}

export function parseIndexerCliArgs(
	argv: readonly string[],
	env: NodeJS.ProcessEnv = process.env,
): IndexerCliConfig {
	let host = env[CLI_OPTIONS.host.envVar] ?? DEFAULT_INDEXER_HOST;
	let rawPort = env[CLI_OPTIONS.port.envVar];
	let deploymentPath = env[CLI_OPTIONS.deployment.envVar] ?? "";
	let rpcUrl = env[CLI_OPTIONS.rpcUrl.envVar];
	let dataDir = env[CLI_OPTIONS.dataDir.envVar];
	let indexerId = env[CLI_OPTIONS.id.envVar];
	let corsOrigin =
		env[CLI_OPTIONS.corsOrigin.envVar] ?? DEFAULT_INDEXER_CORS_ORIGIN;
	let enableFaultSwitches = parseBooleanEnv(
		env[CLI_OPTIONS.enableFaultSwitches.envVar],
		DEFAULT_ENABLE_FAULT_SWITCHES,
	);
	let help = false;
	const cliGateways: string[] = [];

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === undefined) {
			continue;
		}
		const entry = FLAG_TO_OPTION.get(arg);
		if (entry === undefined) {
			throw new Error(`Unknown option: ${arg}`);
		}
		const value =
			entry.spec.valueName !== undefined
				? requireOptionValue(argv, i, arg)
				: undefined;
		if (value !== undefined) {
			i += 1;
		}
		switch (entry.key) {
			case "help":
				help = true;
				break;
			case "enableFaultSwitches":
				enableFaultSwitches = true;
				break;
			case "host":
				host = value ?? host;
				break;
			case "port":
				rawPort = value;
				break;
			case "deployment":
				deploymentPath = value ?? deploymentPath;
				break;
			case "rpcUrl":
				rpcUrl = value;
				break;
			case "dataDir":
				dataDir = value;
				break;
			case "gatewayUrl":
				if (value !== undefined) {
					cliGateways.push(value);
				}
				break;
			case "id":
				indexerId = value;
				break;
			case "corsOrigin":
				corsOrigin = value ?? corsOrigin;
				break;
		}
	}

	const port =
		!help && rawPort !== undefined ? parsePort(rawPort) : DEFAULT_INDEXER_PORT;

	if (!help && deploymentPath.trim().length === 0) {
		throw new Error(
			`Missing required option: ${CLI_OPTIONS.deployment.flag} ${CLI_OPTIONS.deployment.valueName}`,
		);
	}

	const gatewayUrls =
		cliGateways.length > 0
			? cliGateways
			: parseGatewayEnv(env[CLI_OPTIONS.gatewayUrl.envVar]);

	return {
		host,
		port,
		deploymentPath,
		...(rpcUrl !== undefined && rpcUrl.length > 0 ? { rpcUrl } : {}),
		...(dataDir !== undefined && dataDir.length > 0 ? { dataDir } : {}),
		gatewayUrls,
		indexerId:
			indexerId !== undefined && indexerId.length > 0
				? indexerId
				: `indexer-${String(port)}`,
		corsOrigin,
		enableFaultSwitches,
		help,
	};
}

async function loadDeploymentRecord(path: string): Promise<DeploymentConfig> {
	const rawText = await readFile(path, "utf8");
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawText);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`Invalid JSON in deployment record ${path}: ${message}`);
	}
	return parseDeploymentConfig(parsed);
}

export async function startIndexerFromCli(
	config: IndexerCliConfig,
	options: StartIndexerCliOptions = {},
): Promise<IndexerServerHandle> {
	const deployment = await loadDeploymentRecord(config.deploymentPath);
	if (config.dataDir !== undefined) {
		await mkdir(config.dataDir, { recursive: true });
	}
	const resolvedRpcUrl = config.rpcUrl ?? deployment.rpcUrl;
	const resolvedGateways =
		config.gatewayUrls.length > 0
			? config.gatewayUrls
			: (deployment.gatewayUrls ?? []);

	const rpcClient =
		resolvedRpcUrl !== undefined
			? createPublicClient({
					transport: http(resolvedRpcUrl, { timeout: DEFAULT_RPC_TIMEOUT_MS }),
					cacheTime: NO_BLOCK_NUMBER_CACHE_MS,
				})
			: undefined;

	let follower: ChainFollower | undefined;
	let readModel: ReadModel;
	if (options.createReadModel !== undefined) {
		readModel = await options.createReadModel({
			deployment,
			indexerId: config.indexerId,
			...(resolvedRpcUrl !== undefined ? { rpcUrl: resolvedRpcUrl } : {}),
			...(config.dataDir !== undefined ? { dataDir: config.dataDir } : {}),
		});
	} else {
		const resolveBlockTimestamp =
			rpcClient !== undefined
				? createRpcBlockTimestampResolver(rpcClient)
				: undefined;
		const store = createProjectionStore({
			indexerId: config.indexerId,
			deployments: [deployment],
			...(resolveBlockTimestamp !== undefined ? { resolveBlockTimestamp } : {}),
			onFollowPausedChanged: async (paused) => {
				if (!paused && follower !== undefined) {
					await follower.syncOnce();
				}
			},
		});
		if (rpcClient !== undefined) {
			follower = createChainFollower({
				deployment,
				store,
				client: rpcClient,
				...(options.pollIntervalMs !== undefined
					? { pollIntervalMs: options.pollIntervalMs }
					: {}),
				...(options.maxBlockRange !== undefined
					? { maxBlockRange: options.maxBlockRange }
					: {}),
				...(resolveBlockTimestamp !== undefined
					? { resolveBlockTimestamp }
					: {}),
			});
			await follower.syncOnce();
		}
		readModel = store;
	}

	const getChainHeadBlock =
		options.getChainHeadBlock ??
		(rpcClient !== undefined
			? () => rpcClient.getBlockNumber({ cacheTime: NO_BLOCK_NUMBER_CACHE_MS })
			: undefined);

	const contentSearch =
		resolvedGateways.length > 0
			? createContentSearchResolver(
					createContentClient({
						gateways: resolvedGateways.map((baseUrl, index) => ({
							id: `gw-${String(index + 1)}`,
							baseUrl,
						})),
					}),
				)
			: undefined;

	const serverHandle = await createIndexerServer({
		readModel,
		host: config.host,
		port: config.port,
		indexerId: config.indexerId,
		corsOrigin: config.corsOrigin,
		enableFaultSwitches: config.enableFaultSwitches,
		...(contentSearch !== undefined ? { contentSearch } : {}),
		...(getChainHeadBlock !== undefined ? { getChainHeadBlock } : {}),
	});

	if (follower === undefined) {
		return serverHandle;
	}

	const activeFollower = follower;
	activeFollower.start();

	return {
		...serverHandle,
		async close() {
			try {
				await activeFollower.stop();
			} finally {
				await serverHandle.close();
			}
		},
	};
}

async function runMain(): Promise<void> {
	const config = parseIndexerCliArgs(
		process.argv.slice(NODE_CLI_ARGS_START_INDEX),
	);
	if (config.help) {
		process.stdout.write(`${INDEXER_CLI_USAGE}\n`);
		return;
	}
	const handle = await startIndexerFromCli(config);
	process.stdout.write(
		`${JSON.stringify({
			event: "indexer_ready",
			indexerId: handle.indexerId,
			baseUrl: handle.baseUrl,
			deploymentPath: config.deploymentPath,
			faultSwitchesEnabled: config.enableFaultSwitches,
		})}\n`,
	);

	let closing = false;
	const shutdown = (): void => {
		if (closing) {
			return;
		}
		closing = true;
		void handle.close().then(
			() => {
				process.exit(0);
			},
			() => {
				process.exit(1);
			},
		);
	};
	process.once("SIGINT", shutdown);
	process.once("SIGTERM", shutdown);
}

const entryScriptPath = process.argv[NODE_SCRIPT_PATH_INDEX];
const isMainModule =
	entryScriptPath !== undefined &&
	fileURLToPath(import.meta.url) === resolve(entryScriptPath);

if (isMainModule) {
	runMain().catch((error: unknown) => {
		const message = error instanceof Error ? error.message : String(error);
		process.stderr.write(`Indexer CLI error: ${message}\n`);
		process.exit(1);
	});
}
