import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

type RawParameterEntry =
	| {
			readonly policy: true;
			readonly source: string;
	  }
	| {
			readonly reference: string;
			readonly development?: string;
			readonly source: string;
	  };

interface RawNewsProfiles {
	readonly illustrativeOnly: boolean;
	readonly developmentSource: string;
	readonly parameters: Readonly<Record<string, RawParameterEntry>>;
}

interface RawPolicyRefs {
	readonly relevancePolicy: Readonly<Record<string, unknown>>;
}

export const NEWS_PROFILES_SNAPSHOT_URL = new URL(
	"../src/generated-news-profiles.json",
	import.meta.url,
);

const KEY_REMAP = new Map<string, string>([
	["authorChallengeFailedRepRewardUnits", "authorChallengeFailedRepReward"],
]);

const UNSIGNED_INTEGER_PATTERN = /^\d+$/;

function parseUnsignedPolicyValue(value: unknown, key: string): string {
	if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
		return String(value);
	}
	if (typeof value === "string" && UNSIGNED_INTEGER_PATTERN.test(value)) {
		return value;
	}
	throw new Error(`Missing numeric policy-refs.json relevancePolicy.${key}`);
}

function ensureTrailingSlash(url: URL): URL {
	return url.href.endsWith("/") ? url : new URL(`${url.href}/`);
}

export function resolveFixturesDir(argv: readonly string[]): URL {
	const [, , cliFixturesDir] = argv;
	const explicit = cliFixturesDir ?? process.env.TRUTH_POST_FIXTURES_DIR;
	if (explicit !== undefined && explicit.length > 0) {
		return ensureTrailingSlash(pathToFileURL(resolve(explicit)));
	}
	return new URL("../../../fixtures/", import.meta.url);
}

export function buildNewsProfilesJson(fixturesDir: URL): string {
	const base = ensureTrailingSlash(fixturesDir);
	const rawProfiles = JSON.parse(
		readFileSync(new URL("news-profiles.json", base), "utf8"),
	) as RawNewsProfiles;
	const rawPolicyRefs = JSON.parse(
		readFileSync(new URL("policy-refs.json", base), "utf8"),
	) as RawPolicyRefs;

	const reference: Record<string, string> = {};
	const development: Record<string, string> = {};
	const sources: Record<string, string> = {};
	for (const [rawKey, entry] of Object.entries(rawProfiles.parameters)) {
		const targetKey = KEY_REMAP.get(rawKey) ?? rawKey;
		sources[targetKey] = entry.source;
		if ("policy" in entry) {
			const decimal = parseUnsignedPolicyValue(
				rawPolicyRefs.relevancePolicy[rawKey],
				rawKey,
			);
			reference[targetKey] = decimal;
			development[targetKey] = decimal;
			continue;
		}
		reference[targetKey] = entry.reference;
		development[targetKey] = entry.development ?? entry.reference;
	}

	const snapshot = {
		illustrativeOnly: rawProfiles.illustrativeOnly,
		developmentSource: rawProfiles.developmentSource,
		profiles: { reference, development },
		sources,
	};
	return `${JSON.stringify(snapshot, null, "\t")}\n`;
}

const [, entryScript] = process.argv;
if (
	entryScript !== undefined &&
	import.meta.url === pathToFileURL(resolve(entryScript)).href
) {
	const json = buildNewsProfilesJson(resolveFixturesDir(process.argv));
	writeFileSync(NEWS_PROFILES_SNAPSHOT_URL, json, "utf8");
}
