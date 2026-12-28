import fsp from "node:fs/promises";
import {
	type DeploymentConfig,
	type DevelopmentAccount,
	parseDeploymentConfig,
} from "@truth-post/sdk";
import { type StackUrls, SYNTHETIC_ACCOUNTS } from "../stack-config.ts";
import { writeJsonAtomic } from "./json-file.ts";

export type DeploymentRecord = DeploymentConfig;

export interface RuntimeDeploymentConfig extends DeploymentConfig {
	readonly rpcUrl: string;
	readonly indexerUrls: readonly string[];
	readonly gatewayUrls: readonly string[];
	readonly developmentAccounts: readonly DevelopmentAccount[];
}

export function validateDeploymentRecord(raw: unknown): DeploymentRecord {
	return parseDeploymentConfig(raw);
}

export async function readDeploymentRecord(
	deploymentPath: string,
): Promise<DeploymentRecord> {
	const rawText = await fsp.readFile(deploymentPath, "utf8");
	return validateDeploymentRecord(JSON.parse(rawText) as unknown);
}

export function buildRuntimeConfig(
	deployment: DeploymentRecord,
	urls: StackUrls,
): RuntimeDeploymentConfig {
	const developmentAccounts: readonly DevelopmentAccount[] =
		SYNTHETIC_ACCOUNTS.map(({ index, address, label, role }) => ({
			index,
			address,
			label,
			role,
		}));
	return parseDeploymentConfig({
		...deployment,
		rpcUrl: urls.rpc,
		indexerUrls: [...urls.indexers],
		gatewayUrls: [...urls.gateways],
		developmentAccounts,
	}) as RuntimeDeploymentConfig;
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
