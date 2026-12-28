import type { GatewayFaultPatch } from "@truth-post/content/gateway";
import { DEFAULT_GATEWAY_FAULTS, setGatewayFaults } from "./lib/faults.ts";
import { runCliMain, SERVICE_NAMES } from "./lib/services.ts";
import { resolveStackPorts, resolveStackUrls } from "./stack-config.ts";

const MIN_DELAY_MS = 0;

const GATEWAY_TARGETS = [
	{ alias: "gw1", target: SERVICE_NAMES.gatewayPrimary },
	{ alias: "gw2", target: SERVICE_NAMES.gatewaySecondary },
] as const;

type GatewayTargetName = (typeof GATEWAY_TARGETS)[number]["target"];

export interface ParsedFaultCommand {
	readonly target: GatewayTargetName;
	readonly patch: GatewayFaultPatch;
}

const TARGET_ALIASES = new Map<string, GatewayTargetName>(
	GATEWAY_TARGETS.flatMap(({ alias, target }) => [
		[alias, target],
		[target, target],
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
	(rest: readonly string[]) => GatewayFaultPatch
>([
	["fail", () => ({ failRequests: true })],
	[
		"corrupt",
		(rest) =>
			rest.length > 0 ? { corruptCids: [...rest] } : { corruptBytes: true },
	],
	[
		"delay",
		(rest) => ({ delayMs: parseIntegerArg(rest[0], "delay", MIN_DELAY_MS) }),
	],
	["reset", () => DEFAULT_GATEWAY_FAULTS],
]);

const VALID_TARGETS_TEXT = Array.from(TARGET_ALIASES.keys()).join(", ");
const VALID_ACTIONS_TEXT = Array.from(GATEWAY_ACTION_HANDLERS.keys()).join(
	", ",
);
const REQUIRED_POSITIONS = [VALID_TARGETS_TEXT, VALID_ACTIONS_TEXT] as const;

export function parseFaultCliArgs(argv: readonly string[]): ParsedFaultCommand {
	if (argv.length < REQUIRED_POSITIONS.length) {
		const spec = REQUIRED_POSITIONS.map((item) => `<${item}>`).join(" ");
		throw new Error(`Usage: node scripts/fault.ts ${spec} [args...]`);
	}
	const [rawTarget, action, ...rest] = argv;
	const target =
		rawTarget === undefined ? undefined : TARGET_ALIASES.get(rawTarget);
	if (target === undefined) {
		throw new Error(
			`Unknown fault target "${rawTarget}". Valid targets: ${VALID_TARGETS_TEXT}.`,
		);
	}

	const handler =
		action === undefined ? undefined : GATEWAY_ACTION_HANDLERS.get(action);
	if (handler === undefined) {
		throw new Error(
			`Unsupported gateway fault action "${action}". Valid actions: ${VALID_ACTIONS_TEXT}.`,
		);
	}
	return { target, patch: handler(rest) };
}

async function main(): Promise<void> {
	const command = parseFaultCliArgs(process.argv.slice(2));
	const [primaryGatewayUrl, secondaryGatewayUrl] = resolveStackUrls(
		resolveStackPorts(process.env),
	).gateways;
	const baseUrl =
		command.target === SERVICE_NAMES.gatewayPrimary
			? primaryGatewayUrl
			: secondaryGatewayUrl;
	const result = await setGatewayFaults(baseUrl, command.patch);
	process.stdout.write(
		`${JSON.stringify({ target: command.target, baseUrl, result }, null, 2)}\n`,
	);
}

runCliMain(import.meta.url, main);
