import type { GatewayFaultPatch } from "@truth-post/content/gateway";
import type { FaultConfig } from "@truth-post/sdk";
import {
	DEFAULT_GATEWAY_FAULTS,
	DEFAULT_INDEXER_FAULTS,
	setGatewayFaults,
	setIndexerFaults,
} from "./lib/faults.ts";
import { JSON_INDENT } from "./lib/json-file.ts";
import { runCliMain, SERVICE_NAMES } from "./lib/services.ts";
import { resolveStackPorts, resolveStackUrls } from "./stack-config.ts";

const MIN_NON_NEGATIVE = 0;

const FAULT_TARGETS = [
	{ alias: "gw1", kind: "gateway", target: SERVICE_NAMES.gatewayPrimary },
	{ alias: "gw2", kind: "gateway", target: SERVICE_NAMES.gatewaySecondary },
	{ alias: "idx1", kind: "indexer", target: SERVICE_NAMES.indexerPrimary },
	{ alias: "idx2", kind: "indexer", target: SERVICE_NAMES.indexerSecondary },
] as const;

type FaultTargetEntry = (typeof FAULT_TARGETS)[number];
type ResolvedTarget = FaultTargetEntry extends infer Entry
	? Entry extends FaultTargetEntry
		? Omit<Entry, "alias">
		: never
	: never;

type FaultPatchByKind = {
	readonly gateway: GatewayFaultPatch;
	readonly indexer: Partial<FaultConfig>;
};

export type ParsedFaultCommand = {
	[K in ResolvedTarget["kind"]]: Extract<
		ResolvedTarget,
		{ readonly kind: K }
	> & {
		readonly patch: FaultPatchByKind[K];
	};
}[ResolvedTarget["kind"]];

const TARGET_ALIASES = new Map<string, ResolvedTarget>(
	FAULT_TARGETS.flatMap(({ alias, ...resolved }) => [
		[alias, resolved],
		[resolved.target, resolved],
	]),
);

function parseIntegerArg(raw: string | undefined, label: string, min: number) {
	const parsed = raw !== undefined && /^-?\d+$/.test(raw) ? Number(raw) : NaN;
	if (!Number.isSafeInteger(parsed) || parsed < min) {
		throw new Error(`${label} must be an integer >= ${min}, got "${raw}"`);
	}
	return parsed;
}

const GATEWAY_ACTION_HANDLERS = new Map<
	string,
	(action: string, rest: readonly string[]) => GatewayFaultPatch
>([
	["fail", () => ({ failRequests: true })],
	[
		"corrupt",
		(_action, rest) =>
			rest.length > 0 ? { corruptCids: [...rest] } : { corruptBytes: true },
	],
	[
		"delay",
		(action, rest) => ({
			delayMs: parseIntegerArg(rest[0], action, MIN_NON_NEGATIVE),
		}),
	],
	["reset", () => DEFAULT_GATEWAY_FAULTS],
]);

const INDEXER_ACTION_HANDLERS = new Map<
	string,
	(action: string, rest: readonly string[]) => Partial<FaultConfig>
>([
	["fail", () => ({ failRequests: true })],
	["stall", () => ({ stopFollowing: true })],
	[
		"stale",
		(action, rest) => ({
			serveStaleBlocks: parseIntegerArg(rest[0], action, MIN_NON_NEGATIVE),
		}),
	],
	["reset", () => DEFAULT_INDEXER_FAULTS],
]);

const VALID_TARGETS_TEXT = Array.from(TARGET_ALIASES.keys()).join(", ");
const VALID_GATEWAY_ACTIONS_TEXT = Array.from(
	GATEWAY_ACTION_HANDLERS.keys(),
).join(", ");
const VALID_INDEXER_ACTIONS_TEXT = Array.from(
	INDEXER_ACTION_HANDLERS.keys(),
).join(", ");
const REQUIRED_POSITIONS = [VALID_TARGETS_TEXT, "action"] as const;
const NODE_ARGV_OFFSET = 2;

export function parseFaultCliArgs(argv: readonly string[]): ParsedFaultCommand {
	if (argv.length < REQUIRED_POSITIONS.length) {
		const spec = REQUIRED_POSITIONS.map((item) => `<${item}>`).join(" ");
		throw new Error(`Usage: node scripts/fault.ts ${spec} [args...]`);
	}
	const [rawTarget, action, ...rest] = argv;
	const resolved =
		rawTarget === undefined ? undefined : TARGET_ALIASES.get(rawTarget);
	if (resolved === undefined) {
		throw new Error(
			`Unknown fault target "${rawTarget}". Valid targets: ${VALID_TARGETS_TEXT}.`,
		);
	}

	if (resolved.kind === "gateway") {
		const handler =
			action === undefined ? undefined : GATEWAY_ACTION_HANDLERS.get(action);
		if (action === undefined || handler === undefined) {
			throw new Error(
				`Unsupported gateway fault action "${action}". Valid actions: ${VALID_GATEWAY_ACTIONS_TEXT}.`,
			);
		}
		return {
			...resolved,
			patch: handler(action, rest),
		};
	}

	const handler =
		action === undefined ? undefined : INDEXER_ACTION_HANDLERS.get(action);
	if (action === undefined || handler === undefined) {
		throw new Error(
			`Unsupported indexer fault action "${action}". Valid actions: ${VALID_INDEXER_ACTIONS_TEXT}.`,
		);
	}
	return {
		...resolved,
		patch: handler(action, rest),
	};
}

async function main(): Promise<void> {
	const command = parseFaultCliArgs(process.argv.slice(NODE_ARGV_OFFSET));
	const urls = resolveStackUrls(resolveStackPorts(process.env));
	const [primaryGatewayUrl, secondaryGatewayUrl] = urls.gateways;
	const [primaryIndexerUrl, secondaryIndexerUrl] = urls.indexers;

	let baseUrl: string;
	let result: unknown;
	if (command.kind === "gateway") {
		baseUrl =
			command.target === SERVICE_NAMES.gatewayPrimary
				? primaryGatewayUrl
				: secondaryGatewayUrl;
		result = await setGatewayFaults(baseUrl, command.patch);
	} else {
		baseUrl =
			command.target === SERVICE_NAMES.indexerPrimary
				? primaryIndexerUrl
				: secondaryIndexerUrl;
		result = await setIndexerFaults(baseUrl, command.patch);
	}

	process.stdout.write(
		`${JSON.stringify({ target: command.target, baseUrl, result }, null, JSON_INDENT)}\n`,
	);
}

runCliMain(import.meta.url, main);
