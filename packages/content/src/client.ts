import { canonicalizeJsonBytes } from "./canonical.ts";
import {
	type Cid,
	cidFromBytes,
	cidToContentHash,
	type Hex32,
	isValidCid,
	verifyBytesAgainstCid,
} from "./cid.ts";
import {
	GATEWAY_BLOB_CONTENT_TYPE,
	GATEWAY_ENDPOINT_METHODS,
	GATEWAY_ROUTES,
	GATEWAY_UPLOAD_PATHS,
	type GatewayBlobUploadResponse,
	type GatewayHealthResponse,
} from "./protocol.ts";
import { type Schema, validate } from "./schema.ts";

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MIN_REDUNDANCY_PINS = 2;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export interface GatewayEndpoint {
	id: string;
	baseUrl: string;
}

export interface ContentClientConfig {
	gateways: readonly GatewayEndpoint[];
	timeoutMs?: number;
	minRedundancyPins?: number;
	fetchImpl?: typeof fetch;
}

export interface FetchAttempt {
	gatewayId: string;
	url: string;
	ok: boolean;
	latencyMs: number;
	error?: string;
}

export interface VerifiedFetchResult<T> {
	cid: Cid;
	contentHash: Hex32;
	value: T;
	gatewayId: string;
	attempts: FetchAttempt[];
}

export interface PublishFailure {
	gatewayId: string;
	error: string;
}

export interface PublishResult {
	cid: Cid;
	contentHash: Hex32;
	size: number;
	pinnedBy: string[];
	failed: PublishFailure[];
	meetsRedundancyTarget: boolean;
}

export interface GatewayHealthReport {
	gatewayId: string;
	baseUrl: string;
	healthy: boolean;
	latencyMs: number;
	pinCount?: number;
	error?: string;
}

export class ContentFetchError extends Error {
	readonly cid: string;
	readonly attempts: FetchAttempt[];

	constructor(cid: string, attempts: FetchAttempt[], message?: string) {
		super(
			message ??
				`Failed to fetch verified content for ${cid} across ${attempts.length} gateway(s)`,
		);
		this.name = "ContentFetchError";
		this.cid = cid;
		this.attempts = attempts;
	}
}

function trimTrailingSlash(url: string): string {
	return url.endsWith("/") ? url.slice(0, -1) : url;
}

function canonicalEndpointKey(url: string): string {
	try {
		const parsed = new URL(url);
		let pathname = parsed.pathname.replace(/\/+$/, "");
		for (const suffix of GATEWAY_UPLOAD_PATHS) {
			if (pathname.endsWith(suffix)) {
				pathname = pathname.slice(0, -suffix.length);
				break;
			}
		}
		return `${parsed.origin}${pathname}`;
	} catch {
		return trimTrailingSlash(url);
	}
}

async function withTimeout<T>(
	timeoutMs: number,
	run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		return await run(controller.signal);
	} finally {
		clearTimeout(timer);
	}
}

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

export interface ContentClient {
	fetchBytes(cid: string): Promise<VerifiedFetchResult<Uint8Array>>;
	fetchJson(cid: string): Promise<VerifiedFetchResult<unknown>>;
	fetchJson<T>(cid: string, schema: Schema<T>): Promise<VerifiedFetchResult<T>>;
	publishBytes(bytes: Uint8Array): Promise<PublishResult>;
	publishJson(value: unknown): Promise<PublishResult>;
	checkHealth(): Promise<GatewayHealthReport[]>;
}

async function requestWithTimeout<T>(
	fetchImpl: typeof fetch,
	timeoutMs: number,
	url: string,
	init: Omit<RequestInit, "signal">,
	parse: (response: Response) => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
	return withTimeout(timeoutMs, async (signal) => {
		const response = await fetchImpl(url, { ...init, signal });
		if (!response.ok) {
			await response.body?.cancel();
			return { ok: false as const, error: `HTTP ${response.status}` };
		}
		return { ok: true as const, value: await parse(response) };
	});
}

function countIndependentPins(
	receipts: readonly (readonly string[])[],
): number {
	const parent = receipts.map((_, index) => index);
	const find = (index: number): number => {
		let root = index;
		while (parent[root] !== root) {
			root = parent[root] as number;
		}
		return root;
	};
	const keyToFirstIndex = new Map<string, number>();
	for (let index = 0; index < receipts.length; index += 1) {
		for (const key of receipts[index] ?? []) {
			const prior = keyToFirstIndex.get(key);
			if (prior === undefined) {
				keyToFirstIndex.set(key, index);
			} else {
				parent[find(index)] = find(prior);
			}
		}
	}
	const roots = new Set<number>();
	for (let index = 0; index < receipts.length; index += 1) {
		roots.add(find(index));
	}
	return roots.size;
}

export function createContentClient(
	config: ContentClientConfig,
): ContentClient {
	const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const minPins = config.minRedundancyPins ?? DEFAULT_MIN_REDUNDANCY_PINS;
	const fetchImpl = config.fetchImpl ?? globalThis.fetch;

	async function fetchBytes(
		cid: string,
	): Promise<VerifiedFetchResult<Uint8Array>> {
		if (!isValidCid(cid)) {
			throw new ContentFetchError(cid, [], `Invalid CIDv1: ${cid}`);
		}
		const contentHash = cidToContentHash(cid);
		const attempts: FetchAttempt[] = [];

		for (const gateway of config.gateways) {
			const url = `${trimTrailingSlash(gateway.baseUrl)}${GATEWAY_ROUTES.ipfsPrefix}${cid}`;
			const started = Date.now();
			try {
				const outcome = await requestWithTimeout(
					fetchImpl,
					timeoutMs,
					url,
					{ method: GATEWAY_ENDPOINT_METHODS.readBlob },
					async (response) => new Uint8Array(await response.arrayBuffer()),
				);
				if (!outcome.ok) {
					attempts.push({
						gatewayId: gateway.id,
						url,
						ok: false,
						latencyMs: Date.now() - started,
						error: outcome.error,
					});
					continue;
				}
				const bytes = outcome.value;
				const verified = await verifyBytesAgainstCid(bytes, cid);
				if (!verified) {
					attempts.push({
						gatewayId: gateway.id,
						url,
						ok: false,
						latencyMs: Date.now() - started,
						error:
							"CID verification failed: response bytes do not match digest",
					});
					continue;
				}
				attempts.push({
					gatewayId: gateway.id,
					url,
					ok: true,
					latencyMs: Date.now() - started,
				});
				return {
					cid,
					contentHash,
					value: bytes,
					gatewayId: gateway.id,
					attempts,
				};
			} catch (err) {
				attempts.push({
					gatewayId: gateway.id,
					url,
					ok: false,
					latencyMs: Date.now() - started,
					error: errorMessage(err),
				});
			}
		}

		throw new ContentFetchError(cid, attempts);
	}

	async function fetchJson(cid: string): Promise<VerifiedFetchResult<unknown>>;
	async function fetchJson<T>(
		cid: string,
		schema: Schema<T>,
	): Promise<VerifiedFetchResult<T>>;
	async function fetchJson<T>(
		cid: string,
		schema?: Schema<T>,
	): Promise<VerifiedFetchResult<T | unknown>> {
		const raw = await fetchBytes(cid);
		let parsed: unknown;
		try {
			parsed = JSON.parse(utf8Decoder.decode(raw.value));
		} catch (err) {
			throw new ContentFetchError(
				cid,
				raw.attempts,
				`Failed to decode JSON for ${cid}: ${errorMessage(err)}`,
			);
		}
		if (schema) {
			const checked = validate(schema, parsed);
			if (!checked.ok) {
				const summary = checked.issues
					.map((i) => `${i.path}: ${i.message}`)
					.join("; ");
				throw new ContentFetchError(
					cid,
					raw.attempts,
					`Schema validation failed for ${cid}: ${summary}`,
				);
			}
			return { ...raw, value: checked.value };
		}
		return { ...raw, value: parsed };
	}

	async function publishBytes(bytes: Uint8Array): Promise<PublishResult> {
		const snapshot = new Uint8Array(bytes.byteLength);
		snapshot.set(bytes);
		const cid = await cidFromBytes(snapshot);
		const contentHash = cidToContentHash(cid);
		const pinnedBy: string[] = [];
		const pinIdentityKeys: string[][] = [];
		const failed: PublishFailure[] = [];

		await Promise.all(
			config.gateways.map(async (gateway) => {
				const normalizedBase = trimTrailingSlash(gateway.baseUrl);
				const url = `${normalizedBase}${GATEWAY_ROUTES.blobsPath}?${GATEWAY_ROUTES.expectedCidQueryParam}=${encodeURIComponent(cid)}`;
				try {
					const outcome = await requestWithTimeout(
						fetchImpl,
						timeoutMs,
						url,
						{
							method: GATEWAY_ENDPOINT_METHODS.uploadBlob,
							headers: { "content-type": GATEWAY_BLOB_CONTENT_TYPE },
							body: snapshot,
						},
						async (response) => ({
							body: (await response.json()) as Partial<GatewayBlobUploadResponse>,
							resolvedUrl: response.url || url,
						}),
					);
					if (!outcome.ok) {
						failed.push({
							gatewayId: gateway.id,
							error: outcome.error,
						});
						return;
					}
					if (outcome.value.body.cid !== cid) {
						failed.push({
							gatewayId: gateway.id,
							error: `Gateway returned mismatched CID ${String(outcome.value.body.cid)}`,
						});
						return;
					}
					pinnedBy.push(gateway.id);
					const keys = [
						`endpoint:${canonicalEndpointKey(outcome.value.resolvedUrl)}`,
					];
					if (
						typeof outcome.value.body.storeId === "string" &&
						outcome.value.body.storeId.length > 0
					) {
						keys.push(`store:${outcome.value.body.storeId}`);
					}
					if (
						typeof outcome.value.body.gatewayId === "string" &&
						outcome.value.body.gatewayId.length > 0
					) {
						keys.push(`gateway:${outcome.value.body.gatewayId}`);
					}
					pinIdentityKeys.push(keys);
				} catch (err) {
					failed.push({ gatewayId: gateway.id, error: errorMessage(err) });
				}
			}),
		);

		pinnedBy.sort();
		return {
			cid,
			contentHash,
			size: snapshot.byteLength,
			pinnedBy,
			failed,
			meetsRedundancyTarget: countIndependentPins(pinIdentityKeys) >= minPins,
		};
	}

	async function publishJson(value: unknown): Promise<PublishResult> {
		return publishBytes(canonicalizeJsonBytes(value));
	}

	async function checkHealth(): Promise<GatewayHealthReport[]> {
		return Promise.all(
			config.gateways.map(async (gateway) => {
				const url = `${trimTrailingSlash(gateway.baseUrl)}${GATEWAY_ROUTES.healthPath}`;
				const started = Date.now();
				try {
					const outcome = await requestWithTimeout(
						fetchImpl,
						timeoutMs,
						url,
						{ method: GATEWAY_ENDPOINT_METHODS.health },
						async (response) =>
							(await response.json()) as Partial<GatewayHealthResponse>,
					);
					const latencyMs = Date.now() - started;
					if (!outcome.ok) {
						return {
							gatewayId: gateway.id,
							baseUrl: gateway.baseUrl,
							healthy: false,
							latencyMs,
							error: outcome.error,
						};
					}
					const report: GatewayHealthReport = {
						gatewayId: gateway.id,
						baseUrl: gateway.baseUrl,
						healthy: outcome.value.ok === true,
						latencyMs,
					};
					if (typeof outcome.value.pinCount === "number") {
						report.pinCount = outcome.value.pinCount;
					}
					return report;
				} catch (err) {
					return {
						gatewayId: gateway.id,
						baseUrl: gateway.baseUrl,
						healthy: false,
						latencyMs: Date.now() - started,
						error: errorMessage(err),
					};
				}
			}),
		);
	}

	return {
		fetchBytes,
		fetchJson,
		publishBytes,
		publishJson,
		checkHealth,
	};
}
