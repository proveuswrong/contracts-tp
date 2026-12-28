import { advanceChainTime, getBlockTimestamp } from "./lib/rpc.ts";
import { runCliMain } from "./lib/services.ts";
import { resolveStackPorts, resolveStackUrls } from "./stack-config.ts";

const MIN_POSITIVE_INTEGER = 1;

const TIME_ARG_SPECS = [
	{ name: "seconds", optional: false },
	{ name: "blocks", optional: true, defaultValue: MIN_POSITIVE_INTEGER },
] as const;

const MIN_ARGS = TIME_ARG_SPECS.filter((spec) => !spec.optional).length;
const MAX_ARGS = TIME_ARG_SPECS.length;
const USAGE_TEXT = `Usage: node scripts/time.ts ${TIME_ARG_SPECS.map((spec) => (spec.optional ? `[${spec.name}]` : `<${spec.name}>`)).join(" ")}`;

export type ParsedTimeCommand = Record<
	(typeof TIME_ARG_SPECS)[number]["name"],
	number
>;

function parsePositiveInteger(raw: string | undefined, label: string): number {
	const parsed = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : NaN;
	if (!Number.isSafeInteger(parsed) || parsed < MIN_POSITIVE_INTEGER) {
		throw new Error(`${label} must be a positive integer, got "${raw ?? ""}"`);
	}
	return parsed;
}

export function parseTimeCliArgs(argv: readonly string[]): ParsedTimeCommand {
	if (argv.length < MIN_ARGS || argv.length > MAX_ARGS) {
		throw new Error(USAGE_TEXT);
	}
	const [secondsSpec, blocksSpec] = TIME_ARG_SPECS;
	const [rawSeconds, rawBlocks] = argv;
	return {
		[secondsSpec.name]: parsePositiveInteger(rawSeconds, secondsSpec.name),
		[blocksSpec.name]:
			rawBlocks === undefined
				? blocksSpec.defaultValue
				: parsePositiveInteger(rawBlocks, blocksSpec.name),
	};
}

async function main(): Promise<void> {
	const { seconds, blocks } = parseTimeCliArgs(process.argv.slice(2));
	const urls = resolveStackUrls(resolveStackPorts(process.env));
	const previousTimestamp = await getBlockTimestamp(urls.rpc);
	const advanced = await advanceChainTime(urls.rpc, seconds, blocks);
	process.stdout.write(
		`${JSON.stringify(
			{
				rpcUrl: urls.rpc,
				seconds,
				blocks,
				previousTimestamp,
				currentTimestamp: advanced.timestamp,
				blockNumber: advanced.blockNumber,
			},
			null,
			2,
		)}\n`,
	);
}

runCliMain(import.meta.url, main);
