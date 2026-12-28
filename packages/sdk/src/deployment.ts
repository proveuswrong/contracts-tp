import {
	type Address,
	type Chain,
	defineChain,
	etherUnits,
	isAddress,
} from "viem";
import {
	DEPLOYMENT_ADDRESS_KEYS,
	DEPLOYMENT_PROFILES,
	DEVELOPMENT_ADAPTER_KEYS,
	type DeploymentAddresses,
	type DeploymentProfile,
	type DevelopmentAdapters,
} from "./types.ts";

function isDeploymentProfile(value: unknown): value is DeploymentProfile {
	return (
		typeof value === "string" &&
		(DEPLOYMENT_PROFILES as readonly string[]).includes(value)
	);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertNonNegativeInteger(value: unknown, name: string): number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
		throw new Error(
			`DeploymentConfig.${name} must be a non-negative safe integer`,
		);
	}
	return value;
}

function assertAddress(value: unknown, name: string): Address {
	if (typeof value !== "string" || !isAddress(value)) {
		throw new Error(`DeploymentConfig.${name} must be a valid hex address`);
	}
	return value;
}

function assertStringArray(value: unknown, name: string): readonly string[] {
	if (
		!Array.isArray(value) ||
		!value.every((entry) => typeof entry === "string" && entry.length > 0)
	) {
		throw new Error(
			`DeploymentConfig.${name} must be an array of non-empty strings`,
		);
	}
	return value;
}

function assertDevelopmentAccounts(value: unknown) {
	if (!Array.isArray(value)) {
		throw new Error("DeploymentConfig.developmentAccounts must be an array");
	}
	return value.map((entry, idx) => {
		if (!isRecord(entry)) {
			throw new Error(
				`DeploymentConfig.developmentAccounts[${String(idx)}] must be an object`,
			);
		}
		const index = assertNonNegativeInteger(
			entry.index,
			`developmentAccounts[${String(idx)}].index`,
		);
		const address = assertAddress(
			entry.address,
			`developmentAccounts[${String(idx)}].address`,
		);
		if (typeof entry.label !== "string" || entry.label.length === 0) {
			throw new Error(
				`DeploymentConfig.developmentAccounts[${String(idx)}].label must be a non-empty string`,
			);
		}
		if (typeof entry.role !== "string" || entry.role.length === 0) {
			throw new Error(
				`DeploymentConfig.developmentAccounts[${String(idx)}].role must be a non-empty string`,
			);
		}
		return Object.freeze({
			index,
			address,
			label: entry.label,
			role: entry.role,
		});
	});
}

export type DevelopmentAccount = ReturnType<
	typeof assertDevelopmentAccounts
>[number];

export function deriveDeploymentId(
	chainId: number,
	poolRegistry: Address,
): string {
	return `${String(chainId)}:${poolRegistry.toLowerCase()}`;
}

function normalizeDeploymentId(
	explicit: unknown,
	chainId: number,
	poolRegistry: Address,
): string {
	if (typeof explicit === "string" && explicit.length > 0) {
		return explicit;
	}
	return deriveDeploymentId(chainId, poolRegistry);
}

export function parseDeploymentConfig(raw: unknown) {
	if (!isRecord(raw)) {
		throw new Error("DeploymentConfig must be an object");
	}
	const chainId = assertNonNegativeInteger(raw.chainId, "chainId");
	if (chainId === 0) {
		throw new Error("DeploymentConfig.chainId must be positive");
	}
	const deploymentBlock = assertNonNegativeInteger(
		raw.deploymentBlock,
		"deploymentBlock",
	);
	const newsPoolId = assertNonNegativeInteger(raw.newsPoolId, "newsPoolId");
	if (!isDeploymentProfile(raw.profile)) {
		throw new Error(
			`DeploymentConfig.profile must be one of ${DEPLOYMENT_PROFILES.join(", ")}`,
		);
	}
	const profile: DeploymentProfile = raw.profile;

	if (!isRecord(raw.developmentAdapters)) {
		throw new Error("DeploymentConfig.developmentAdapters must be an object");
	}
	const adaptersRecord: Record<string, boolean> = {};
	for (const key of DEVELOPMENT_ADAPTER_KEYS) {
		const value = raw.developmentAdapters[key];
		if (typeof value !== "boolean") {
			throw new Error(
				`DeploymentConfig.developmentAdapters.${key} must be a boolean`,
			);
		}
		adaptersRecord[key] = value;
	}

	if (!isRecord(raw.addresses)) {
		throw new Error("DeploymentConfig.addresses must be an object");
	}
	const addressRecord: Record<string, Address> = {};
	for (const key of DEPLOYMENT_ADDRESS_KEYS) {
		addressRecord[key] = assertAddress(raw.addresses[key], `addresses.${key}`);
	}
	const addresses = addressRecord as unknown as DeploymentAddresses;
	const deploymentId = normalizeDeploymentId(
		raw.deploymentId,
		chainId,
		addresses.poolRegistry,
	);

	if (raw.label !== undefined && typeof raw.label !== "string") {
		throw new Error("DeploymentConfig.label must be a string");
	}
	if (raw.deprecated !== undefined && typeof raw.deprecated !== "boolean") {
		throw new Error("DeploymentConfig.deprecated must be a boolean");
	}
	if (
		raw.rpcUrl !== undefined &&
		(typeof raw.rpcUrl !== "string" || raw.rpcUrl.length === 0)
	) {
		throw new Error("DeploymentConfig.rpcUrl must be a non-empty string");
	}

	return Object.freeze({
		deploymentId,
		chainId,
		deploymentBlock,
		newsPoolId,
		profile,
		developmentAdapters: adaptersRecord as unknown as DevelopmentAdapters,
		addresses,
		...(raw.label !== undefined ? { label: raw.label } : {}),
		...(raw.deprecated !== undefined ? { deprecated: raw.deprecated } : {}),
		...(raw.rpcUrl !== undefined ? { rpcUrl: raw.rpcUrl } : {}),
		...(raw.indexerUrls !== undefined
			? { indexerUrls: assertStringArray(raw.indexerUrls, "indexerUrls") }
			: {}),
		...(raw.gatewayUrls !== undefined
			? { gatewayUrls: assertStringArray(raw.gatewayUrls, "gatewayUrls") }
			: {}),
		...(raw.developmentAccounts !== undefined
			? {
					developmentAccounts: assertDevelopmentAccounts(
						raw.developmentAccounts,
					) as readonly DevelopmentAccount[],
				}
			: {}),
	});
}

export type DeploymentConfig = ReturnType<typeof parseDeploymentConfig>;

export function resolveDeploymentId(config: DeploymentConfig): string {
	return normalizeDeploymentId(
		config.deploymentId,
		config.chainId,
		config.addresses.poolRegistry,
	);
}

export function createTruthPostChain(chainId: number, rpcUrl: string): Chain {
	return defineChain({
		id: chainId,
		name: `Truth Post (${String(chainId)})`,
		nativeCurrency: { name: "Ether", symbol: "ETH", decimals: etherUnits.wei },
		rpcUrls: {
			default: { http: [rpcUrl] },
		},
	});
}
