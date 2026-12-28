import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type DeploymentConfig, parseDeploymentConfig } from "@truth-post/sdk";
import {
	resolveStackPorts,
	STACK_PORT_OFFSET_ENV_VAR,
	type StackPorts,
	type StackUrls,
} from "@truth-post/stack/config";
import {
	type LocalStackHandle,
	startLocalStack,
} from "@truth-post/stack/runner";
import type { SeedManifest } from "@truth-post/stack/seed";
import { resolveRepoRoot } from "@truth-post/stack/services";

export const E2E_PORT_OFFSET = 100;
export const E2E_CONTEXT_ENV = "TRUTH_POST_E2E_CONTEXT";

const CONTEXT_FILENAME = "context.json";

export interface E2eStackContext {
	readonly urls: StackUrls;
	readonly deployment: DeploymentConfig;
	readonly seed: SeedManifest;
}

export interface BootTempE2eStackOptions {
	readonly ports: StackPorts;
	readonly tempPrefix: string;
	readonly seed?: boolean;
	readonly startIndexers?: boolean;
	readonly startWeb?: boolean;
	readonly readyTimeoutMs?: number;
}

export interface BootedTempE2eStack {
	readonly tmpDir: string;
	readonly urls: StackUrls;
	readonly deployment: DeploymentConfig;
	readonly seed: SeedManifest | null;
	readonly stop: () => Promise<void>;
}

export function resolveE2ePorts(
	env: NodeJS.ProcessEnv = process.env,
): StackPorts {
	return resolveStackPorts({
		[STACK_PORT_OFFSET_ENV_VAR]: String(E2E_PORT_OFFSET),
		...env,
	});
}

export async function bootTempE2eStack(
	options: BootTempE2eStackOptions,
): Promise<BootedTempE2eStack> {
	const repoRoot = resolveRepoRoot();
	const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), options.tempPrefix));
	let stack: LocalStackHandle | null = null;

	try {
		const runtimeConfigPath = path.join(tmpDir, "runtime-config.json");
		stack = await startLocalStack({
			repoRoot,
			ports: options.ports,
			stateDir: path.join(tmpDir, "state"),
			logsDir: path.join(tmpDir, "logs"),
			deploymentPath: path.join(tmpDir, "deployment.json"),
			runtimeConfigPath,
			gatewayStores: [path.join(tmpDir, "gw-1"), path.join(tmpDir, "gw-2")],
			indexerDataDirs: [path.join(tmpDir, "idx-1"), path.join(tmpDir, "idx-2")],
			seed: options.seed ?? true,
			startIndexers: options.startIndexers ?? true,
			startWeb: options.startWeb ?? true,
			installSignals: true,
			...(options.readyTimeoutMs !== undefined
				? { readyTimeoutMs: options.readyTimeoutMs }
				: {}),
		});

		const deployment = parseDeploymentConfig(
			JSON.parse(await fsp.readFile(runtimeConfigPath, "utf8")),
		);

		const runningStack = stack;
		let stopped: Promise<void> | null = null;
		return {
			tmpDir,
			urls: runningStack.urls,
			deployment,
			seed: runningStack.seedManifest,
			stop() {
				stopped ??= (async () => {
					try {
						await runningStack.stop();
					} finally {
						await fsp.rm(tmpDir, { recursive: true, force: true });
					}
				})();
				return stopped;
			},
		};
	} catch (error) {
		await stack?.stop().catch(() => {});
		await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
		throw error;
	}
}

export async function readE2eStackContext(): Promise<E2eStackContext> {
	const contextPath = process.env[E2E_CONTEXT_ENV];
	if (!contextPath) {
		throw new Error(
			`Missing ${E2E_CONTEXT_ENV}; run Playwright through e2e/playwright.config.ts so global setup starts the local stack.`,
		);
	}
	const raw = JSON.parse(await fsp.readFile(contextPath, "utf8")) as Omit<
		E2eStackContext,
		"deployment"
	> & { readonly deployment: unknown };
	return {
		...raw,
		deployment: parseDeploymentConfig(raw.deployment),
	};
}

export default async function globalSetup(): Promise<() => Promise<void>> {
	const booted = await bootTempE2eStack({
		ports: resolveE2ePorts(),
		tempPrefix: "tp-e2e-stack-",
		seed: true,
		startIndexers: true,
		startWeb: true,
	});

	try {
		if (booted.seed === null) {
			throw new Error("E2E global setup expected a seeded scenario manifest.");
		}

		const contextPath = path.join(booted.tmpDir, CONTEXT_FILENAME);
		const context: E2eStackContext = {
			urls: booted.urls,
			deployment: booted.deployment,
			seed: booted.seed,
		};
		await fsp.writeFile(contextPath, JSON.stringify(context), "utf8");
		process.env[E2E_CONTEXT_ENV] = contextPath;
		return booted.stop;
	} catch (error) {
		await booted.stop().catch(() => {});
		throw error;
	}
}
