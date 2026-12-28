import fsp from "node:fs/promises";
import { type StackUrls, SYNTHETIC_ACCOUNTS } from "../stack-config.ts";
import { writeJsonAtomic } from "./json-file.ts";

const ADDRESS_HEX_DIGITS = 40;
const HEX_ADDRESS_PATTERN = new RegExp(
	`^0x[0-9a-fA-F]{${ADDRESS_HEX_DIGITS}}$`,
);

const REQUIRED_ADDRESS_KEYS = [
	"utilityToken",
	"randomness",
	"arbitrator",
	"poolRegistry",
	"reputationLedger",
	"claimRegistry",
	"challengeManager",
	"stakeLedger",
	"poolBudgetLedger",
	"relevanceEngine",
	"ordinaryRoundScheduler",
	"appealChains",
] as const;

const REQUIRED_ADAPTER_KEYS = [
	"arbitrator",
	"randomness",
	"utilityToken",
] as const;

const DEPLOYMENT_PROFILES = ["reference", "development"] as const;

export type ContractAddressKey = (typeof REQUIRED_ADDRESS_KEYS)[number];
export type DevelopmentAdapterKey = (typeof REQUIRED_ADAPTER_KEYS)[number];
export type DeploymentProfile = (typeof DEPLOYMENT_PROFILES)[number];

export type DeploymentAddresses = {
	readonly [K in ContractAddressKey]: `0x${string}`;
};

export type DevelopmentAdapters = {
	readonly [K in DevelopmentAdapterKey]: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertNonEmptyString(value: unknown, field: string): string {
	if (typeof value !== "string" || value.length === 0) {
		throw new Error(`Invalid deployment record: missing ${field}`);
	}
	return value;
}

function assertInteger(value: unknown, field: string): number {
	if (typeof value !== "number" || !Number.isInteger(value)) {
		throw new Error(`Invalid deployment record: missing integer ${field}`);
	}
	return value;
}

function assertProfile(value: unknown): DeploymentProfile {
	if (
		typeof value !== "string" ||
		!(DEPLOYMENT_PROFILES as readonly string[]).includes(value)
	) {
		throw new Error(
			`Invalid deployment record: unexpected profile ${String(value)}`,
		);
	}
	return value as DeploymentProfile;
}

function assertAdapters(value: unknown): DevelopmentAdapters {
	if (!isRecord(value)) {
		throw new Error("Invalid deployment record: missing developmentAdapters");
	}
	const adapters = {} as Record<DevelopmentAdapterKey, boolean>;
	for (const key of REQUIRED_ADAPTER_KEYS) {
		const flag = value[key];
		if (typeof flag !== "boolean") {
			throw new Error(
				`Invalid deployment record: developmentAdapters.${key} must be boolean`,
			);
		}
		adapters[key] = flag;
	}
	return adapters;
}

function assertAddresses(value: unknown): DeploymentAddresses {
	if (!isRecord(value)) {
		throw new Error("Invalid deployment record: missing addresses");
	}
	const addresses = {} as Record<ContractAddressKey, `0x${string}`>;
	for (const key of REQUIRED_ADDRESS_KEYS) {
		const address = value[key];
		if (typeof address !== "string" || !HEX_ADDRESS_PATTERN.test(address)) {
			throw new Error(
				`Invalid contract address for deployment.addresses.${key}: ${String(address)}`,
			);
		}
		addresses[key] = address as `0x${string}`;
	}
	return addresses;
}

const DEPLOYMENT_FIELD_VALIDATORS = {
	deploymentId: assertNonEmptyString,
	chainId: assertInteger,
	deploymentBlock: assertInteger,
	newsPoolId: assertInteger,
	profile: assertProfile,
	developmentAdapters: assertAdapters,
	addresses: assertAddresses,
} as const;

type DeploymentFieldKey = keyof typeof DEPLOYMENT_FIELD_VALIDATORS;

export type DeploymentRecord = {
	readonly [K in DeploymentFieldKey]: ReturnType<
		(typeof DEPLOYMENT_FIELD_VALIDATORS)[K]
	>;
};

export interface RuntimeDevelopmentAccount {
	readonly index: number;
	readonly address: `0x${string}`;
	readonly label: string;
	readonly role: string;
}

export interface RuntimeDeploymentConfig extends DeploymentRecord {
	readonly rpcUrl: string;
	readonly indexerUrls: readonly string[];
	readonly gatewayUrls: readonly string[];
	readonly developmentAccounts: readonly RuntimeDevelopmentAccount[];
}

export function validateDeploymentRecord(raw: unknown): DeploymentRecord {
	if (!isRecord(raw)) {
		throw new Error("Invalid deployment record: expected a JSON object");
	}
	const validated: Record<string, unknown> = {};
	for (const key of Object.keys(
		DEPLOYMENT_FIELD_VALIDATORS,
	) as DeploymentFieldKey[]) {
		validated[key] = DEPLOYMENT_FIELD_VALIDATORS[key](raw[key], key);
	}
	return validated as DeploymentRecord;
}

export function buildRuntimeConfig(
	deployment: DeploymentRecord,
	urls: StackUrls,
): RuntimeDeploymentConfig {
	return {
		...deployment,
		rpcUrl: urls.rpc,
		indexerUrls: [...urls.indexers],
		gatewayUrls: [...urls.gateways],
		developmentAccounts: SYNTHETIC_ACCOUNTS.map((account) => ({
			index: account.index,
			address: account.address,
			label: account.label,
			role: account.role,
		})),
	};
}

export async function readDeploymentRecord(
	deploymentPath: string,
): Promise<DeploymentRecord> {
	const raw = await fsp.readFile(deploymentPath, "utf8");
	return validateDeploymentRecord(JSON.parse(raw));
}

export async function writeRuntimeConfigFromDeployment(options: {
	readonly deploymentPath: string;
	readonly outputPath: string;
	readonly urls: StackUrls;
}): Promise<RuntimeDeploymentConfig> {
	const deployment = await readDeploymentRecord(options.deploymentPath);
	const runtimeConfig = buildRuntimeConfig(deployment, options.urls);
	await writeJsonAtomic(options.outputPath, runtimeConfig);
	return runtimeConfig;
}
