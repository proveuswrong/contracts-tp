import { type ContentClient, createContentClient } from "@truth-post/content";
import {
	createIndexerClient,
	createIndexerSourceHandle,
	type DeploymentConfig,
	type ReadSource,
	type SourceHandle,
} from "@truth-post/sdk";

function hostLabel(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return url;
	}
}

function ordinal(index: number): number {
	return index + 1;
}

export function indexerHandles(
	config: DeploymentConfig,
): SourceHandle<ReadSource>[] {
	return (config.indexerUrls ?? []).map((baseUrl, index) =>
		createIndexerSourceHandle(
			baseUrl,
			`Indexer ${ordinal(index)} (${hostLabel(baseUrl)})`,
			createIndexerClient({ baseUrl }),
		),
	);
}

export type GatewayInfo = { id: string; label: string; baseUrl: string };

export function gateways(config: DeploymentConfig): GatewayInfo[] {
	return (config.gatewayUrls ?? []).map((baseUrl, index) => ({
		id: `gateway-${ordinal(index)}`,
		label: `Gateway ${ordinal(index)} (${hostLabel(baseUrl)})`,
		baseUrl,
	}));
}

export function contentClient(config: DeploymentConfig): ContentClient {
	return createContentClient({
		gateways: gateways(config).map(({ id, baseUrl }) => ({ id, baseUrl })),
	});
}
