import { readFile } from "node:fs/promises";
import { type DeploymentConfig, parseDeploymentConfig } from "./deployment.ts";

export async function loadDeploymentConfigFile(
	filePath: string,
): Promise<DeploymentConfig> {
	const rawText = await readFile(filePath, "utf8");
	const parsed: unknown = JSON.parse(rawText);
	return parseDeploymentConfig(parsed);
}
