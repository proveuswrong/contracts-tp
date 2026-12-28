import { buildPath } from "./router/path.ts";

/** Names of the route parameters; patterns, builders and views all read them from here. */
export const PARAM = {
	pool: "poolId",
	claim: "claimId",
	round: "roundId",
} as const;

const POOLS = "/pools";
const POOL = `${POOLS}/:${PARAM.pool}`;
const CLAIM = `${POOL}/claims/:${PARAM.claim}`;

/** URL patterns of the reading surfaces; build links with the functions below, never by hand. */
export const PATTERN = {
	directory: "/",
	feed: POOL,
	dispute: `${POOL}/under-dispute`,
	archive: `${POOL}/archive`,
	pending: `${POOL}/awaiting-relevance`,
	policies: `${POOL}/policies`,
	health: `${POOL}/health`,
	claim: CLAIM,
	round: `${CLAIM}/rounds/:${PARAM.round}`,
	status: "/status",
	author: "/author",
	createPool: `${POOLS}/new`,
} as const;

export const RELEVANCE_ONLY_QUERY = "relevance";

const id = (value: bigint) => value.toString();

export const poolPath = (poolId: bigint) =>
	buildPath(PATTERN.feed, { [PARAM.pool]: id(poolId) });
export const poolSubPath = (pattern: string, poolId: bigint) =>
	buildPath(pattern, { [PARAM.pool]: id(poolId) });
export const claimPath = (poolId: bigint, claimId: bigint) =>
	buildPath(PATTERN.claim, {
		[PARAM.pool]: id(poolId),
		[PARAM.claim]: id(claimId),
	});
export const roundPath = (poolId: bigint, claimId: bigint, roundId: bigint) =>
	buildPath(PATTERN.round, {
		[PARAM.pool]: id(poolId),
		[PARAM.claim]: id(claimId),
		[PARAM.round]: id(roundId),
	});
export const authorPath = (poolId: bigint) =>
	`${PATTERN.author}?${new URLSearchParams({ [PARAM.pool]: id(poolId) })}`;
export const appealLevelAnchor = (level: number) => `level-${level}`;

/** Parses a decimal identifier from a URL segment; null for anything else. */
export function parseId(segment: string | undefined): bigint | null {
	return segment !== undefined && /^\d+$/.test(segment)
		? BigInt(segment)
		: null;
}

export const RUNTIME_CONFIG_HINT =
	"Start the local stack, or run the web app with TRUTH_POST_RUNTIME_CONFIG set to the absolute path of the generated runtime configuration file.";
