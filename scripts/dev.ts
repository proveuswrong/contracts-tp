import { JSON_INDENT } from "./lib/json-file.ts";
import { resolveRepoRoot, runCliMain } from "./lib/services.ts";
import {
	DEFAULT_LOCAL_STACK_OPTIONS,
	type LocalStackToggleOptions,
	startLocalStack,
} from "./lib/stack-runner.ts";
import { runReset } from "./reset.ts";

export interface DevCliOptions extends LocalStackToggleOptions {
	readonly reset: boolean;
	readonly once: boolean;
}

const DEFAULT_DEV_OPTIONS: DevCliOptions = {
	...DEFAULT_LOCAL_STACK_OPTIONS,
	reset: false,
	once: false,
};

const DEV_FLAG_HANDLERS = new Map<
	string,
	(options: DevCliOptions) => DevCliOptions
>([
	["--no-seed", (options) => ({ ...options, seed: false })],
	["--no-indexers", (options) => ({ ...options, startIndexers: false })],
	["--no-web", (options) => ({ ...options, startWeb: false })],
	["--reset", (options) => ({ ...options, reset: true })],
	["--once", (options) => ({ ...options, once: true })],
]);

const VALID_FLAGS_TEXT = Array.from(DEV_FLAG_HANDLERS.keys()).join(", ");

export function parseDevCliArgs(argv: readonly string[]): DevCliOptions {
	let options = DEFAULT_DEV_OPTIONS;
	for (const arg of argv) {
		const apply = DEV_FLAG_HANDLERS.get(arg);
		if (apply === undefined) {
			throw new Error(
				`Unknown flag "${arg}". Supported flags: ${VALID_FLAGS_TEXT}.`,
			);
		}
		options = apply(options);
	}
	return options;
}

async function main(): Promise<void> {
	const options = parseDevCliArgs(process.argv.slice(2));
	const repoRoot = resolveRepoRoot();
	if (options.reset) {
		await runReset(repoRoot);
	}

	const stack = await startLocalStack({
		repoRoot,
		seed: options.seed,
		startIndexers: options.startIndexers,
		startWeb: options.startWeb,
		installSignals: !options.once,
		onSignal(signal) {
			process.stderr.write(`Received ${signal}; stopping local stack...\n`);
		},
	});

	process.stdout.write(
		`${JSON.stringify(
			{
				deploymentId: stack.deployment.deploymentId,
				urls: stack.urls,
				logsDir: stack.logsDir,
				seededClaims: stack.seedManifest
					? Object.keys(stack.seedManifest.claimIds).length
					: 0,
			},
			null,
			JSON_INDENT,
		)}\n`,
	);

	if (options.once) {
		await stack.stop();
		return;
	}

	await new Promise<void>(() => undefined);
}

runCliMain(import.meta.url, main);
