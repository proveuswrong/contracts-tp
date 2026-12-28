import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
	API_VERSION,
	decodeWireJson,
	encodeWireJson,
	type FaultConfig,
	type FeedOrder,
	faultConfigSchema,
	INDEXER_ROUTES,
	type IndexerHealth,
	type IndexerRouteKey,
	isValidFeedOrder,
	isValidFeedView,
	matchRoutePath,
	type ReadSource,
	type RouteParams,
	type RouteQuery,
	type RouteResponse,
} from "@truth-post/sdk";
import { type Address, isAddress } from "viem";
import type { ContentSearchResolver } from "./content-search.ts";
import type { ReadModel } from "./read-model.ts";

export const DEFAULT_INDEXER_HOST = "127.0.0.1";
export const DEFAULT_INDEXER_PORT = 28561;
export const DEFAULT_INDEXER_CORS_ORIGIN = "*";
export const DEFAULT_ENABLE_FAULT_SWITCHES = false;
const MAX_BODY_BYTES = 1024 * 1024;
export const UNSIGNED_INT_PATTERN = /^(0|[1-9][0-9]*)$/;
const MIN_STALE_BLOCKS = 0;
const PREFLIGHT_METHOD = "OPTIONS" as const;
const ALLOWED_METHODS_HEADER = Array.from(
	new Set([
		...Object.values(INDEXER_ROUTES).map((route) => route.method),
		PREFLIGHT_METHOD,
	]),
).join(", ");
const ALLOWED_HEADERS = "content-type";

const HTTP_STATUS = {
	ok: 200,
	noContent: 204,
	badRequest: 400,
	forbidden: 403,
	notFound: 404,
	methodNotAllowed: 405,
	payloadTooLarge: 413,
	internalError: 500,
	notImplemented: 501,
	serviceUnavailable: 503,
} as const;

class HttpError extends Error {
	readonly status: number;

	constructor(status: number, message: string) {
		super(message);
		this.name = "HttpError";
		this.status = status;
	}
}

export class IndexerFaultSwitchesDisabledError extends Error {
	constructor() {
		super("Fault switches are disabled on this indexer server");
		this.name = "IndexerFaultSwitchesDisabledError";
	}
}

export interface IndexerServerOptions {
	readonly readModel: ReadModel;
	readonly host?: string;
	readonly port?: number;
	readonly indexerId?: string;
	readonly corsOrigin?: string;
	readonly enableFaultSwitches?: boolean;
	readonly initialFaults?: Partial<FaultConfig>;
	readonly contentSearch?: ContentSearchResolver;
	readonly getChainHeadBlock?: () => Promise<bigint | null>;
}

export interface IndexerServerHandle {
	readonly indexerId: string;
	readonly host: string;
	readonly port: number;
	readonly baseUrl: string;
	getFaults(): FaultConfig;
	setFaults(patch: Partial<FaultConfig>): Promise<FaultConfig>;
	close(): Promise<void>;
}

function formatUrlHost(host: string): string {
	return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

function parseUnsignedBigInt(raw: string | undefined, name: string): bigint {
	if (raw === undefined || !UNSIGNED_INT_PATTERN.test(raw)) {
		throw new HttpError(
			HTTP_STATUS.badRequest,
			`Invalid ${name}: expected non-negative integer`,
		);
	}
	return BigInt(raw);
}

function parseBigIntParam<P extends Readonly<Record<string, string>>>(
	params: P,
	name: keyof P & string,
): bigint {
	return parseUnsignedBigInt(params[name], name);
}

function parseOptionalBigIntField<
	Q extends Readonly<Record<string, string | undefined>>,
>(query: Q, name: keyof Q & string): bigint | undefined {
	const raw = query[name];
	return raw !== undefined ? parseUnsignedBigInt(raw, name) : undefined;
}

function parseAddressParam<P extends Readonly<Record<string, string>>>(
	params: P,
	name: keyof P & string,
): Address {
	const raw = params[name];
	if (raw === undefined || !isAddress(raw)) {
		throw new HttpError(
			HTTP_STATUS.badRequest,
			`Invalid ${name}: expected 20-byte hex address`,
		);
	}
	return raw;
}

function parseQueryRecord(
	searchParams: URLSearchParams,
): Readonly<Record<string, string | undefined>> {
	const record: Record<string, string | undefined> = {};
	for (const [key, value] of searchParams.entries()) {
		if (value.length > 0) {
			record[key] = value;
		}
	}
	return record;
}

function mergeValidatedFaultConfig(
	current: FaultConfig,
	raw: unknown,
): FaultConfig {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		throw new HttpError(
			HTTP_STATUS.badRequest,
			"Fault patch must be a JSON object",
		);
	}
	const record = raw as Record<string, unknown>;
	for (const key of Object.keys(record)) {
		if (!Object.hasOwn(current, key)) {
			throw new HttpError(
				HTTP_STATUS.badRequest,
				`Unknown fault switch field: ${key}`,
			);
		}
	}
	const candidate = { ...current, ...record };
	let validated: FaultConfig;
	try {
		validated = faultConfigSchema(candidate);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Invalid fault switch patch";
		throw new HttpError(HTTP_STATUS.badRequest, message);
	}
	if (validated.serveStaleBlocks < MIN_STALE_BLOCKS) {
		throw new HttpError(
			HTTP_STATUS.badRequest,
			"serveStaleBlocks must be a non-negative integer",
		);
	}
	return validated;
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
	const chunks: Buffer[] = [];
	let total = 0;
	let tooLarge = false;
	for await (const chunk of req) {
		const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
		total += buf.byteLength;
		if (total > MAX_BODY_BYTES) {
			tooLarge = true;
			chunks.length = 0;
			continue;
		}
		if (!tooLarge) {
			chunks.push(buf);
		}
	}
	if (tooLarge) {
		throw new HttpError(
			HTTP_STATUS.payloadTooLarge,
			`Request body exceeds ${String(MAX_BODY_BYTES)} bytes`,
		);
	}
	const text = Buffer.concat(chunks).toString("utf8").trim();
	if (text.length === 0) {
		throw new HttpError(HTTP_STATUS.badRequest, "Request body is required");
	}
	try {
		return decodeWireJson(text);
	} catch {
		throw new HttpError(HTTP_STATUS.badRequest, "Malformed JSON request body");
	}
}

interface RouteContext<K extends IndexerRouteKey> {
	readonly params: RouteParams<K>;
	readonly query: RouteQuery<K>;
	readonly req: IncomingMessage;
}

type RouteHandler<K extends IndexerRouteKey> = (
	ctx: RouteContext<K>,
) => Promise<RouteResponse<K> | null>;

type RouteHandlerMap = {
	readonly [K in IndexerRouteKey]: RouteHandler<K>;
};

const ROUTE_ENTRIES = Object.entries(INDEXER_ROUTES) as readonly [
	IndexerRouteKey,
	(typeof INDEXER_ROUTES)[IndexerRouteKey],
][];

export async function createIndexerServer(
	options: IndexerServerOptions,
): Promise<IndexerServerHandle> {
	const host = options.host ?? DEFAULT_INDEXER_HOST;
	const urlHost = formatUrlHost(host);
	const requestedPort = options.port ?? DEFAULT_INDEXER_PORT;
	const corsOrigin = options.corsOrigin ?? DEFAULT_INDEXER_CORS_ORIGIN;
	const enableFaultSwitches =
		options.enableFaultSwitches ?? DEFAULT_ENABLE_FAULT_SWITCHES;
	const { readModel, contentSearch, getChainHeadBlock } = options;

	const initialHealth = await readModel.getHealth();
	const resolvedIndexerId = options.indexerId ?? initialHealth.indexerId;

	let faults: FaultConfig = {
		stopFollowing: false,
		serveStaleBlocks: MIN_STALE_BLOCKS,
		failRequests: false,
	};
	let pausedAtBlock: bigint | null = null;
	let faultQueue: Promise<void> = Promise.resolve();

	function assertFaultSwitchesEnabled(): void {
		if (!enableFaultSwitches) {
			throw new IndexerFaultSwitchesDisabledError();
		}
	}

	async function applyFaultPatch(
		patch: Partial<FaultConfig>,
	): Promise<FaultConfig> {
		assertFaultSwitchesEnabled();
		const run = async (): Promise<FaultConfig> => {
			const next = mergeValidatedFaultConfig(faults, patch);
			if (
				next.stopFollowing &&
				readModel.setFollowPaused === undefined &&
				readModel.getSnapshotAt === undefined
			) {
				throw new HttpError(
					HTTP_STATUS.notImplemented,
					"stopFollowing requires a read model with setFollowPaused or getSnapshotAt",
				);
			}
			if (
				next.serveStaleBlocks > MIN_STALE_BLOCKS &&
				readModel.getSnapshotAt === undefined
			) {
				throw new HttpError(
					HTTP_STATUS.notImplemented,
					"serveStaleBlocks requires a read model that supports historical snapshots",
				);
			}
			let nextPausedAtBlock = pausedAtBlock;
			if (next.stopFollowing !== faults.stopFollowing) {
				await readModel.setFollowPaused?.(next.stopFollowing);
				if (next.stopFollowing) {
					try {
						const base = await readModel.getHealth();
						nextPausedAtBlock = base.headBlock;
					} catch (error) {
						await readModel.setFollowPaused?.(faults.stopFollowing);
						throw error;
					}
				} else {
					nextPausedAtBlock = null;
				}
			}
			pausedAtBlock = nextPausedAtBlock;
			faults = next;
			return { ...faults };
		};
		const result = faultQueue.then(run, run);
		faultQueue = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	}

	async function resolveServedView(): Promise<{
		source: ReadSource | null;
		headBlock: bigint;
		baseHealth: IndexerHealth;
		snapshotError: string | null;
		activeFaults: FaultConfig;
	}> {
		const activeFaults: FaultConfig = { ...faults };
		const activePausedAtBlock = pausedAtBlock;
		const baseHealth = await readModel.getHealth();
		const rawHead =
			activeFaults.stopFollowing && activePausedAtBlock !== null
				? activePausedAtBlock
				: baseHealth.headBlock;
		const staleOffset = BigInt(activeFaults.serveStaleBlocks);
		const targetHead = rawHead > staleOffset ? rawHead - staleOffset : 0n;

		if (targetHead !== baseHealth.headBlock) {
			if (readModel.getSnapshotAt !== undefined) {
				const snapshot = await readModel.getSnapshotAt(targetHead);
				if (snapshot !== null) {
					return {
						source: snapshot,
						headBlock: targetHead,
						baseHealth,
						snapshotError: null,
						activeFaults,
					};
				}
			}
			return {
				source: null,
				headBlock: targetHead,
				baseHealth,
				snapshotError: `Historical snapshot unavailable for block ${String(targetHead)}`,
				activeFaults,
			};
		}
		return {
			source: readModel,
			headBlock: baseHealth.headBlock,
			baseHealth,
			snapshotError: null,
			activeFaults,
		};
	}

	async function computeHealth(): Promise<IndexerHealth> {
		const {
			headBlock: effectiveHead,
			baseHealth: base,
			snapshotError,
			activeFaults,
		} = await resolveServedView();
		let liveChainHead: bigint | null = null;
		if (getChainHeadBlock !== undefined) {
			try {
				liveChainHead = await getChainHeadBlock();
			} catch {
				liveChainHead = null;
			}
		}
		const chainHeadBlock =
			liveChainHead !== null && liveChainHead > base.chainHeadBlock
				? liveChainHead
				: base.chainHeadBlock;
		const staleDelta =
			base.headBlock > effectiveHead ? base.headBlock - effectiveHead : 0n;
		const computedLag =
			chainHeadBlock > effectiveHead ? chainHeadBlock - effectiveHead : 0n;
		const preservedBaseLag = base.lagBlocks + staleDelta;
		const lagBlocks =
			computedLag > preservedBaseLag ? computedLag : preservedBaseLag;
		const deployments =
			effectiveHead === base.headBlock
				? base.deployments
				: base.deployments.map((dep) => ({
						...dep,
						headBlock:
							dep.headBlock > effectiveHead ? effectiveHead : dep.headBlock,
					}));
		const lastError = snapshotError ?? base.lastError;

		return {
			...base,
			indexerId: resolvedIndexerId,
			apiVersion: API_VERSION,
			healthy: !activeFaults.failRequests && base.healthy && lastError === null,
			lastError,
			headBlock: effectiveHead,
			chainHeadBlock,
			lagBlocks,
			deployments,
			faults: activeFaults,
		};
	}

	async function resolveActiveReadSource(): Promise<ReadSource> {
		const { source, snapshotError } = await resolveServedView();
		if (source === null) {
			throw new HttpError(
				HTTP_STATUS.serviceUnavailable,
				snapshotError ?? "Historical snapshot unavailable",
			);
		}
		return source;
	}

	const handlers: RouteHandlerMap = {
		async health() {
			return computeHealth();
		},
		async listDeployments() {
			const source = await resolveActiveReadSource();
			return { deployments: await source.listDeployments() };
		},
		async listPools({ query }) {
			const source = await resolveActiveReadSource();
			return { pools: await source.getPools(query.deploymentId) };
		},
		async getPool({ params, query }) {
			const source = await resolveActiveReadSource();
			const poolId = parseBigIntParam(params, "poolId");
			return source.getPool(poolId, query.deploymentId);
		},
		async getPoolHealth({ params, query }) {
			const source = await resolveActiveReadSource();
			const poolId = parseBigIntParam(params, "poolId");
			return source.getPoolHealth(poolId, query.deploymentId);
		},
		async getFeed({ params, query }) {
			const source = await resolveActiveReadSource();
			const poolId = parseBigIntParam(params, "poolId");
			const view = params.view;
			if (view === undefined || !isValidFeedView(view)) {
				throw new HttpError(
					HTTP_STATUS.badRequest,
					`Invalid feed view: ${String(view)}`,
				);
			}
			let order: FeedOrder | undefined;
			if (query.order !== undefined) {
				if (!isValidFeedOrder(query.order)) {
					throw new HttpError(
						HTTP_STATUS.badRequest,
						`Invalid feed order: ${query.order}`,
					);
				}
				order = query.order;
			}
			return source.getFeed(poolId, view, order, query.deploymentId);
		},
		async getClaim({ params, query }) {
			const source = await resolveActiveReadSource();
			const poolId = parseBigIntParam(params, "poolId");
			const claimId = parseBigIntParam(params, "claimId");
			return source.getClaim(poolId, claimId, query.deploymentId);
		},
		async listPoolRounds({ params, query }) {
			const source = await resolveActiveReadSource();
			const poolId = parseBigIntParam(params, "poolId");
			return {
				rounds: await source.listPoolRounds(poolId, query.deploymentId),
			};
		},
		async getRound({ params, query }) {
			const source = await resolveActiveReadSource();
			const poolId = parseBigIntParam(params, "poolId");
			const roundId = parseBigIntParam(params, "roundId");
			const round = await source.getRound(poolId, roundId, query.deploymentId);
			return round === null ? null : { round };
		},
		async getAppealChain({ params, query }) {
			const source = await resolveActiveReadSource();
			const poolId = parseBigIntParam(params, "poolId");
			const chainId = parseBigIntParam(params, "chainId");
			const appealChain = await source.getAppealChain(
				poolId,
				chainId,
				query.deploymentId,
			);
			return appealChain === null ? null : { appealChain };
		},
		async getCurator({ params, query }) {
			const source = await resolveActiveReadSource();
			const poolId = parseBigIntParam(params, "poolId");
			const address = parseAddressParam(params, "address");
			return source.getCurator(poolId, address, query.deploymentId);
		},
		async getAuthor({ params, query }) {
			const source = await resolveActiveReadSource();
			const poolId = parseBigIntParam(params, "poolId");
			const address = parseAddressParam(params, "address");
			return source.getAuthor(poolId, address, query.deploymentId);
		},
		async searchClaims({ query }) {
			const q = query.q;
			if (q === undefined || q.trim().length === 0) {
				throw new HttpError(
					HTTP_STATUS.badRequest,
					"Query parameter q must be non-empty",
				);
			}
			const poolId = parseOptionalBigIntField(query, "poolId");
			const deploymentId = query.deploymentId;
			const source = await resolveActiveReadSource();
			const indexed = await source.searchClaims(q, {
				...(poolId !== undefined ? { poolId } : {}),
				...(deploymentId !== undefined ? { deploymentId } : {}),
			});
			const claimLister = source as ReadModel;
			if (contentSearch !== undefined && claimLister.listClaims !== undefined) {
				const claims = await claimLister.listClaims(deploymentId, poolId);
				const resolved = await contentSearch.searchClaims(claims, q);
				return {
					query: q,
					results: contentSearch.mergeSearchResults(indexed, resolved),
				};
			}
			return { query: q, results: indexed };
		},
		async setFaults({ req }) {
			assertFaultSwitchesEnabled();
			const body = await readJsonBody(req);
			const updated = await applyFaultPatch(body as Partial<FaultConfig>);
			return { faults: updated };
		},
	};

	function setCorsHeaders(res: ServerResponse): void {
		res.setHeader("access-control-allow-origin", corsOrigin);
		res.setHeader("access-control-allow-methods", ALLOWED_METHODS_HEADER);
		res.setHeader("access-control-allow-headers", ALLOWED_HEADERS);
	}

	function sendWireJson(
		res: ServerResponse,
		status: number,
		payload: unknown,
		extraHeaders?: Readonly<Record<string, string>>,
	): void {
		setCorsHeaders(res);
		const body = encodeWireJson(payload);
		res.writeHead(status, {
			"content-type": "application/json; charset=utf-8",
			"content-length": Buffer.byteLength(body),
			...extraHeaders,
		});
		res.end(body);
	}

	async function dispatchRoute<K extends IndexerRouteKey>(
		routeKey: K,
		params: Readonly<Record<string, string>>,
		searchParams: URLSearchParams,
		req: IncomingMessage,
	): Promise<RouteResponse<K> | null> {
		const ctx: RouteContext<K> = {
			params: params as RouteParams<K>,
			query: parseQueryRecord(searchParams) as RouteQuery<K>,
			req,
		};
		const result = await handlers[routeKey](ctx);
		if (result === null) {
			return null;
		}
		return INDEXER_ROUTES[routeKey].validateResponse(
			result,
		) as RouteResponse<K>;
	}

	async function handleRequest(
		req: IncomingMessage,
		res: ServerResponse,
	): Promise<void> {
		const method = req.method ?? "GET";
		if (method === PREFLIGHT_METHOD) {
			setCorsHeaders(res);
			res.writeHead(HTTP_STATUS.noContent);
			res.end();
			return;
		}

		const url = new URL(req.url ?? "/", `http://${urlHost}`);
		let matchedKey: IndexerRouteKey | null = null;
		let matchedParams: Record<string, string> | null = null;
		const allowedMethodsForPath: string[] = [];

		for (const [key, routeDef] of ROUTE_ENTRIES) {
			const params = matchRoutePath(routeDef.path, url.pathname);
			if (params === null) {
				continue;
			}
			allowedMethodsForPath.push(routeDef.method);
			if (routeDef.method === method && matchedKey === null) {
				matchedKey = key;
				matchedParams = params;
			}
		}

		if (matchedKey === null || matchedParams === null) {
			if (allowedMethodsForPath.length > 0) {
				sendWireJson(
					res,
					HTTP_STATUS.methodNotAllowed,
					{ error: `Method ${method} not allowed for ${url.pathname}` },
					{ allow: `${allowedMethodsForPath.join(", ")}, ${PREFLIGHT_METHOD}` },
				);
				return;
			}
			sendWireJson(res, HTTP_STATUS.notFound, {
				error: `Unknown route: ${method} ${url.pathname}`,
			});
			return;
		}

		if (
			faults.failRequests &&
			matchedKey !== "health" &&
			matchedKey !== "setFaults"
		) {
			sendWireJson(res, HTTP_STATUS.serviceUnavailable, {
				error: "Indexer fault switch active: failRequests",
			});
			return;
		}

		const payload = await dispatchRoute(
			matchedKey,
			matchedParams,
			url.searchParams,
			req,
		);
		if (payload === null) {
			sendWireJson(res, HTTP_STATUS.notFound, { error: "Resource not found" });
			return;
		}
		sendWireJson(res, HTTP_STATUS.ok, payload);
	}

	const server = createServer((req, res) => {
		void handleRequest(req, res).catch((err) => {
			if (res.headersSent) {
				res.end();
				return;
			}
			if (err instanceof IndexerFaultSwitchesDisabledError) {
				sendWireJson(res, HTTP_STATUS.forbidden, { error: err.message });
				return;
			}
			if (err instanceof HttpError) {
				sendWireJson(res, err.status, { error: err.message });
				return;
			}
			const message = err instanceof Error ? err.message : String(err);
			sendWireJson(res, HTTP_STATUS.internalError, { error: message });
		});
	});

	if (enableFaultSwitches && options.initialFaults !== undefined) {
		await applyFaultPatch(options.initialFaults);
	}

	try {
		await new Promise<void>((resolveReady, rejectReady) => {
			server.once("error", rejectReady);
			server.listen(requestedPort, host, () => {
				server.off("error", rejectReady);
				resolveReady();
			});
		});
	} catch (err) {
		if (faults.stopFollowing) {
			await readModel.setFollowPaused?.(false);
		}
		throw err;
	}

	const address = server.address() as AddressInfo;

	return {
		indexerId: resolvedIndexerId,
		host,
		port: address.port,
		baseUrl: `http://${urlHost}:${String(address.port)}`,
		getFaults() {
			return { ...faults };
		},
		setFaults(patch) {
			return applyFaultPatch(patch);
		},
		close() {
			return new Promise<void>((resolveClose, rejectClose) => {
				server.close((err) => {
					if (err !== undefined) {
						rejectClose(err);
						return;
					}
					resolveClose();
				});
			});
		},
	};
}
