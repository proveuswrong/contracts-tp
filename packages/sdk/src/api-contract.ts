import {
	defineOwnProperty,
	envelopeSchema,
	expectArray,
	isPlainRecord,
	type Schema,
} from "./schema.ts";
import {
	appealChainSchema,
	authorViewSchema,
	claimDetailSchema,
	curatorViewSchema,
	deploymentSummarySchema,
	type FaultConfig,
	FEED_ORDER_LABELS,
	FEED_VIEWS,
	type FeedOrder,
	type FeedView,
	faultConfigSchema,
	feedResponseSchema,
	indexerHealthSchema,
	poolHealthSchema,
	poolRecordSchema,
	poolSchema,
	relevanceRoundSchema,
	searchClaimsResponseSchema,
} from "./types.ts";

export const API_VERSION = "v1" as const;

export type HttpMethod = "GET" | "POST";

const PATH_PARAM_PREFIX = ":" as const;

type ParamFromSegment<TSegment extends string> =
	TSegment extends `${typeof PATH_PARAM_PREFIX}${infer Param}` ? Param : never;

export type ExtractPathParams<TPath extends string> =
	TPath extends `${infer Segment}/${infer Rest}`
		? ParamFromSegment<Segment> | ExtractPathParams<Rest>
		: ParamFromSegment<TPath>;

export type PathParamsRecord<TPath extends string> = [
	ExtractPathParams<TPath>,
] extends [never]
	? Record<string, never>
	: { readonly [K in ExtractPathParams<TPath>]: string };

export interface RouteDefinition<
	TPath extends string,
	TQuery extends Record<string, string | undefined>,
	TBody,
	TResponse,
> {
	readonly method: HttpMethod;
	readonly path: TPath;
	readonly validateResponse: Schema<TResponse>;
	readonly _types?: {
		readonly params: PathParamsRecord<TPath>;
		readonly query: TQuery;
		readonly body: TBody;
		readonly response: TResponse;
	};
}

function route<
	TQuery extends Record<string, string | undefined> = Record<string, never>,
	TBody = undefined,
>(method: HttpMethod) {
	return <const TPath extends string, TResponse>(
		path: TPath,
		validateResponse: Schema<TResponse>,
	): RouteDefinition<TPath, TQuery, TBody, TResponse> => ({
		method,
		path,
		validateResponse,
	});
}

type DeploymentQuery = { readonly deploymentId?: string | undefined };
const POOLS_ROUTE_PREFIX = `/${API_VERSION}/pools` as const;
const POOL_ROUTE_PREFIX =
	`${POOLS_ROUTE_PREFIX}/${PATH_PARAM_PREFIX}poolId` as const;
const POOL_ROUNDS_ROUTE_PREFIX = `${POOL_ROUTE_PREFIX}/rounds` as const;

export const INDEXER_ROUTES = {
	health: route("GET")(`/${API_VERSION}/health`, indexerHealthSchema),
	listDeployments: route("GET")(
		`/${API_VERSION}/deployments`,
		envelopeSchema("deployments", expectArray(deploymentSummarySchema)),
	),
	listPools: route<DeploymentQuery>("GET")(
		POOLS_ROUTE_PREFIX,
		envelopeSchema("pools", expectArray(poolSchema)),
	),
	getPool: route<DeploymentQuery>("GET")(POOL_ROUTE_PREFIX, poolRecordSchema),
	getPoolHealth: route<DeploymentQuery>("GET")(
		`${POOL_ROUTE_PREFIX}/health`,
		poolHealthSchema,
	),
	getFeed: route<DeploymentQuery & { readonly order?: FeedOrder | undefined }>(
		"GET",
	)(`${POOL_ROUTE_PREFIX}/feeds/${PATH_PARAM_PREFIX}view`, feedResponseSchema),
	getClaim: route<DeploymentQuery>("GET")(
		`${POOL_ROUTE_PREFIX}/claims/${PATH_PARAM_PREFIX}claimId`,
		claimDetailSchema,
	),
	listPoolRounds: route<DeploymentQuery>("GET")(
		POOL_ROUNDS_ROUTE_PREFIX,
		envelopeSchema("rounds", expectArray(relevanceRoundSchema)),
	),
	getRound: route<DeploymentQuery>("GET")(
		`${POOL_ROUNDS_ROUTE_PREFIX}/${PATH_PARAM_PREFIX}roundId`,
		envelopeSchema("round", relevanceRoundSchema),
	),
	getAppealChain: route<DeploymentQuery>("GET")(
		`${POOL_ROUTE_PREFIX}/appeals/${PATH_PARAM_PREFIX}chainId`,
		envelopeSchema("appealChain", appealChainSchema),
	),
	getCurator: route<DeploymentQuery>("GET")(
		`${POOL_ROUTE_PREFIX}/curators/${PATH_PARAM_PREFIX}address`,
		curatorViewSchema,
	),
	getAuthor: route<DeploymentQuery>("GET")(
		`${POOL_ROUTE_PREFIX}/authors/${PATH_PARAM_PREFIX}address`,
		authorViewSchema,
	),
	searchClaims: route<
		DeploymentQuery & {
			readonly q: string;
			readonly poolId?: string | undefined;
		}
	>("GET")(`/${API_VERSION}/search`, searchClaimsResponseSchema),
	setFaults: route<Record<string, never>, Partial<FaultConfig>>("POST")(
		`/${API_VERSION}/admin/faults`,
		envelopeSchema("faults", faultConfigSchema),
	),
} as const;

export type IndexerRouteKey = keyof typeof INDEXER_ROUTES;

export type RouteParams<K extends IndexerRouteKey> = NonNullable<
	(typeof INDEXER_ROUTES)[K]["_types"]
>["params"];
export type RouteQuery<K extends IndexerRouteKey> = NonNullable<
	(typeof INDEXER_ROUTES)[K]["_types"]
>["query"];
export type RouteBody<K extends IndexerRouteKey> = NonNullable<
	(typeof INDEXER_ROUTES)[K]["_types"]
>["body"];
export type RouteResponse<K extends IndexerRouteKey> = NonNullable<
	(typeof INDEXER_ROUTES)[K]["_types"]
>["response"];

function splitRouteSegments(path: string): readonly string[] {
	return path.split("/").filter((part) => part.length > 0);
}

function paramNameFromSegment(segment: string): string | null {
	return segment.startsWith(PATH_PARAM_PREFIX)
		? segment.slice(PATH_PARAM_PREFIX.length)
		: null;
}

const DOT_PATH_SEGMENTS = new Set([".", ".."]);

export function buildRouteUrl(
	baseUrl: string,
	pathTemplate: string,
	params?: Record<string, string>,
	query?: Record<string, string | undefined>,
): string {
	const trimmedBase = baseUrl.replace(/\/+$/, "");
	const resolvedSegments = splitRouteSegments(pathTemplate).map((segment) => {
		const paramName = paramNameFromSegment(segment);
		if (paramName === null) {
			return segment;
		}
		const value =
			params !== undefined && Object.hasOwn(params, paramName)
				? params[paramName]
				: undefined;
		if (value === undefined || value.length === 0) {
			throw new Error(
				`Missing route parameter ${PATH_PARAM_PREFIX}${paramName} for ${pathTemplate}`,
			);
		}
		if (DOT_PATH_SEGMENTS.has(value)) {
			throw new Error(
				`Invalid dot-segment route parameter ${PATH_PARAM_PREFIX}${paramName} for ${pathTemplate}`,
			);
		}
		return encodeURIComponent(value);
	});
	const resolvedPath = `/${resolvedSegments.join("/")}`;
	const searchParams = new URLSearchParams();
	if (query !== undefined) {
		for (const [key, value] of Object.entries(query)) {
			if (value !== undefined) {
				searchParams.set(key, value);
			}
		}
	}
	const qs = searchParams.toString();
	return qs.length > 0
		? `${trimmedBase}${resolvedPath}?${qs}`
		: `${trimmedBase}${resolvedPath}`;
}

export function matchRoutePath(
	pathTemplate: string,
	pathname: string,
): Record<string, string> | null {
	const templateParts = splitRouteSegments(pathTemplate);
	const actualParts = splitRouteSegments(pathname);
	if (templateParts.length !== actualParts.length) {
		return null;
	}
	for (let i = 0; i < templateParts.length; i += 1) {
		const tPart = templateParts[i];
		const aPart = actualParts[i];
		if (tPart === undefined || aPart === undefined) {
			return null;
		}
		if (paramNameFromSegment(tPart) === null && tPart !== aPart) {
			return null;
		}
	}
	const params: Record<string, string> = {};
	for (let i = 0; i < templateParts.length; i += 1) {
		const tPart = templateParts[i];
		const aPart = actualParts[i];
		if (tPart === undefined || aPart === undefined) {
			return null;
		}
		const paramName = paramNameFromSegment(tPart);
		if (paramName !== null) {
			try {
				defineOwnProperty(params, paramName, decodeURIComponent(aPart));
			} catch {
				return null;
			}
		}
	}
	return params;
}

const BIGINT_TAG = "$bigint";
const ESCAPED_TAG = "$escaped";
const RESERVED_WIRE_TAGS = [BIGINT_TAG, ESCAPED_TAG] as const;
const WIRE_ENVELOPE_KEY_COUNT = 1;

type ReservedWireTag = (typeof RESERVED_WIRE_TAGS)[number];

function isReservedWireTag(key: string): key is ReservedWireTag {
	return (RESERVED_WIRE_TAGS as readonly string[]).includes(key);
}

function encodeWireValue(value: unknown): unknown {
	if (typeof value === "bigint") {
		return { [BIGINT_TAG]: value.toString() };
	}
	if (Array.isArray(value)) {
		return value.map(encodeWireValue);
	}
	if (isPlainRecord(value)) {
		const out: Record<string, unknown> = {};
		for (const [key, entry] of Object.entries(value)) {
			if (entry !== undefined) {
				defineOwnProperty(out, key, encodeWireValue(entry));
			}
		}
		if (RESERVED_WIRE_TAGS.some((tag) => Object.hasOwn(out, tag))) {
			return { [ESCAPED_TAG]: out };
		}
		return out;
	}
	if (typeof value === "object" && value !== null) {
		throw new TypeError(
			`Unsupported non-plain object in wire JSON: ${Object.prototype.toString.call(value)}`,
		);
	}
	return value;
}

function decodeWireRecord(
	record: Record<string, unknown>,
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, entry] of Object.entries(record)) {
		defineOwnProperty(out, key, decodeWireValue(entry));
	}
	return out;
}

function unwrapWireEnvelope(
	record: Record<string, unknown>,
): { readonly tag: ReservedWireTag; readonly payload: unknown } | null {
	const keys = Object.keys(record);
	if (keys.length !== WIRE_ENVELOPE_KEY_COUNT) {
		return null;
	}
	const tag = keys[0];
	if (tag !== undefined && isReservedWireTag(tag)) {
		return { tag, payload: record[tag] };
	}
	return null;
}

function decodeWireValue(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(decodeWireValue);
	}
	if (isPlainRecord(value)) {
		const envelope = unwrapWireEnvelope(value);
		if (envelope?.tag === BIGINT_TAG && typeof envelope.payload === "string") {
			return BigInt(envelope.payload);
		}
		if (envelope?.tag === ESCAPED_TAG && isPlainRecord(envelope.payload)) {
			return decodeWireRecord(envelope.payload);
		}
		return decodeWireRecord(value);
	}
	return value;
}

export function encodeWireJson(value: unknown): string {
	const serialized = JSON.stringify(encodeWireValue(value));
	if (serialized === undefined) {
		throw new TypeError("Cannot encode undefined or non-serializable value");
	}
	return serialized;
}

export function decodeWireJson(text: string): unknown {
	return decodeWireValue(JSON.parse(text));
}

export function formatIdParam(id: bigint): string {
	return id.toString();
}

export function isValidFeedView(value: string): value is FeedView {
	return (FEED_VIEWS as readonly string[]).includes(value);
}

export function isValidFeedOrder(value: string): value is FeedOrder {
	return Object.hasOwn(FEED_ORDER_LABELS, value);
}
