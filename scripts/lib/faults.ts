import { GATEWAY_ROUTES } from "@truth-post/content";
import type {
	GatewayFaultConfig,
	GatewayFaultPatch,
} from "@truth-post/content/gateway";
import { type FaultConfig, INDEXER_ROUTES } from "@truth-post/sdk";

export const DEFAULT_GATEWAY_FAULTS: GatewayFaultConfig = {
	failRequests: false,
	delayMs: 0,
	corruptBytes: false,
	corruptCids: [],
};

export const DEFAULT_INDEXER_FAULTS: FaultConfig = {
	stopFollowing: false,
	serveStaleBlocks: 0,
	failRequests: false,
};

export interface GatewayFaultResponse {
	readonly gatewayId: string;
	readonly faults: GatewayFaultConfig;
}

function matchesTemplateValue(actual: unknown, template: unknown): boolean {
	if (Array.isArray(template)) {
		return (
			Array.isArray(actual) && actual.every((item) => typeof item === "string")
		);
	}
	return typeof actual === typeof template;
}

export function parseGatewayFaultResponse(
	raw: string,
	url: string,
): GatewayFaultResponse {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new Error(
			`Fault response from gateway (${url}) was not valid JSON: ${raw}`,
		);
	}
	if (typeof parsed !== "object" || parsed === null) {
		throw new Error(`Invalid gateway fault response from ${url}`);
	}
	const record = parsed as Record<string, unknown>;
	if (
		typeof record.gatewayId !== "string" ||
		typeof record.faults !== "object" ||
		record.faults === null
	) {
		throw new Error(`Unexpected gateway fault payload from ${url}`);
	}
	const faultsRecord = record.faults as Record<string, unknown>;
	for (const [key, templateValue] of Object.entries(DEFAULT_GATEWAY_FAULTS)) {
		if (!matchesTemplateValue(faultsRecord[key], templateValue)) {
			throw new Error(
				`Unexpected gateway fault field "${key}" in payload from ${url}`,
			);
		}
	}
	return {
		gatewayId: record.gatewayId,
		faults: faultsRecord as unknown as GatewayFaultConfig,
	};
}

export async function setGatewayFaults(
	baseUrl: string,
	patch: GatewayFaultPatch,
): Promise<GatewayFaultResponse> {
	const url = `${baseUrl.replace(/\/$/, "")}${GATEWAY_ROUTES.faultsPath}`;
	let response: Response;
	try {
		response = await fetch(url, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(patch),
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`Fault request to gateway (${url}) failed: ${message}`);
	}

	const raw = await response.text();
	if (!response.ok) {
		throw new Error(
			`Fault request to gateway (${url}) returned HTTP ${response.status}: ${raw}`,
		);
	}
	return parseGatewayFaultResponse(raw, url);
}

export async function resetGatewayFaults(
	baseUrl: string,
): Promise<GatewayFaultResponse> {
	return setGatewayFaults(baseUrl, DEFAULT_GATEWAY_FAULTS);
}

export function parseIndexerFaultResponse(
	raw: string,
	url: string,
): FaultConfig {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new Error(
			`Fault response from indexer (${url}) was not valid JSON: ${raw}`,
		);
	}
	return INDEXER_ROUTES.setFaults.validateResponse(parsed).faults;
}

export async function setIndexerFaults(
	baseUrl: string,
	patch: Partial<FaultConfig>,
): Promise<FaultConfig> {
	const url = `${baseUrl.replace(/\/$/, "")}${INDEXER_ROUTES.setFaults.path}`;
	let response: Response;
	try {
		response = await fetch(url, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(patch),
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`Fault request to indexer (${url}) failed: ${message}`);
	}

	const raw = await response.text();
	if (!response.ok) {
		throw new Error(
			`Fault request to indexer (${url}) returned HTTP ${response.status}: ${raw}`,
		);
	}
	return parseIndexerFaultResponse(raw, url);
}

export async function resetIndexerFaults(
	baseUrl: string,
): Promise<FaultConfig> {
	return setIndexerFaults(baseUrl, DEFAULT_INDEXER_FAULTS);
}
