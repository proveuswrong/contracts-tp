import type { FeedView } from "@truth-post/sdk";
import { buildPath } from "./router/path.ts";

export const SITE_NAME = "Truth Post";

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

export type ReadingPage = Exclude<
	keyof typeof PATTERN,
	"author" | "createPool"
>;

/** The title of each reading page: its heading, document title and navigation label. */
export const PAGE_TITLE: Readonly<Record<ReadingPage, string>> = {
	directory: "Pools",
	feed: "Main Feed",
	dispute: "Under Dispute",
	archive: "Archive",
	pending: "Awaiting relevance",
	policies: "Policies",
	health: "Pool health",
	claim: "Claim",
	round: "Relevance round",
	status: "System status",
};

/** The reading page that shows each feed view. */
export const FEED_PAGE = {
	main: "feed",
	dispute: "dispute",
	archive: "archive",
	pending: "pending",
} as const satisfies Readonly<Record<FeedView, ReadingPage>>;

export const ORDER_PARAM = "order";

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
