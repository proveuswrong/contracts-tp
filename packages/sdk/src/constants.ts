import NEWS_PROFILES_SNAPSHOT from "./generated-news-profiles.json" with {
	type: "json",
};

export const WAD = 10n ** 18n;
export const BPS = 10_000n;
export const REPORT_GRID = 1000;
export const PROPOSAL_GRID = 100;
export const COUNTER_STAKE_BOND_DIVISOR = 4n;
export const RELEVANCE_QUORUM_NUMERATOR = 4n;
export const RELEVANCE_QUORUM_DENOMINATOR = 5n;

export const SECONDS_PER_HOUR = 3_600n;
export const SECONDS_PER_DAY = 86_400n;
export const SECONDS_PER_WEEK = 7n * SECONDS_PER_DAY;
export const SECONDS_PER_30_DAYS = 30n * SECONDS_PER_DAY;
export const SECONDS_PER_YEAR = 365n * SECONDS_PER_DAY;

type ParameterKey = keyof typeof NEWS_PROFILES_SNAPSHOT.sources;

export type NewsPoolProfileName = keyof typeof NEWS_PROFILES_SNAPSHOT.profiles;

function parseSafeNumber(raw: string, label: string): number {
	const bigintValue = BigInt(raw);
	if (bigintValue < 0n || bigintValue > BigInt(Number.MAX_SAFE_INTEGER)) {
		throw new RangeError(`News pool profile ${label} is not a safe integer`);
	}
	return Number(bigintValue);
}

const NUMBER_PARAMETERS = {
	challengeTaxBps: true,
	counterStakeAuthorSplitBps: true,
	roundTargetSize: true,
	leakSlashMultiplier: true,
	authorReputationDecayBpsPerEpoch: true,
	authorBustSlashBps: true,
} as const satisfies Partial<Record<ParameterKey, true>>;

type NumberParameterKey = keyof typeof NUMBER_PARAMETERS;

export type NewsPoolDefaults = {
	readonly illustrativeOnly: typeof NEWS_PROFILES_SNAPSHOT.illustrativeOnly;
} & {
	readonly [K in ParameterKey]: K extends NumberParameterKey ? number : bigint;
};

const PARAMETER_KEYS = Object.keys(
	NEWS_PROFILES_SNAPSHOT.sources,
) as ParameterKey[];

function isNumberParameter(key: ParameterKey): key is NumberParameterKey {
	return Object.hasOwn(NUMBER_PARAMETERS, key);
}

function buildNewsPoolProfile(profile: NewsPoolProfileName): NewsPoolDefaults {
	const rawValues = NEWS_PROFILES_SNAPSHOT.profiles[profile];
	const result: Record<string, unknown> = {
		illustrativeOnly: NEWS_PROFILES_SNAPSHOT.illustrativeOnly,
	};
	for (const key of PARAMETER_KEYS) {
		const raw = rawValues[key];
		result[key] = isNumberParameter(key)
			? parseSafeNumber(raw, `${profile}.${key}`)
			: BigInt(raw);
	}
	return result as NewsPoolDefaults;
}

const PROFILE_NAMES = Object.keys(
	NEWS_PROFILES_SNAPSHOT.profiles,
) as NewsPoolProfileName[];

export const NEWS_POOL_PROFILES = Object.fromEntries(
	PROFILE_NAMES.map((profile) => [profile, buildNewsPoolProfile(profile)]),
) as Readonly<Record<NewsPoolProfileName, NewsPoolDefaults>>;

export const REFERENCE_NEWS_POOL_DEFAULTS: NewsPoolDefaults =
	NEWS_POOL_PROFILES.reference;

export const DEVELOPMENT_NEWS_POOL_DEFAULTS: NewsPoolDefaults =
	NEWS_POOL_PROFILES.development;

export const NEWS_POOL_PROFILE_SOURCES: {
	readonly developmentSource: string;
	readonly parameters: Readonly<Record<ParameterKey, string>>;
} = {
	developmentSource: NEWS_PROFILES_SNAPSHOT.developmentSource,
	parameters: NEWS_PROFILES_SNAPSHOT.sources,
};

export function assertReportThousandths(value: number): number {
	if (!Number.isInteger(value) || value < 0 || value > REPORT_GRID) {
		throw new RangeError(
			`Curator report must be an integer in thousandths [0, ${REPORT_GRID}], received ${String(value)}`,
		);
	}
	return value;
}

export function assertProposalHundredths(value: number): number {
	if (!Number.isInteger(value) || value < 0 || value > PROPOSAL_GRID) {
		throw new RangeError(
			`Appeal proposal must be an integer in hundredths [0, ${PROPOSAL_GRID}], received ${String(value)}`,
		);
	}
	return value;
}
