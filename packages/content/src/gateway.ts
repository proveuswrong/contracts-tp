import { randomUUID } from "node:crypto";
import {
	link,
	mkdir,
	readdir,
	readFile,
	rename,
	stat,
	unlink,
	writeFile,
} from "node:fs/promises";
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
	GATEWAY_METHODS,
	GATEWAY_ROUTES,
	GATEWAY_UPLOAD_PATHS,
	type GatewayBlobUploadResponse,
	type GatewayHealthResponse,
} from "./protocol.ts";
import {
	type Infer,
	type OptionalSchema,
	type Schema,
	s,
	validate,
} from "./schema.ts";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 28551;
const DEFAULT_GATEWAY_ID = "local-gateway";
const STORE_ID_FILENAME = ".store-id";
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const CORRUPT_XOR_MASK = 0xff;
const IMMUTABLE_CACHE_MAX_AGE_SECONDS = 31_536_000;
const ALLOWED_METHODS_HEADER = Object.values(GATEWAY_METHODS).join(", ");
const HTTP_STATUS = {
	ok: 200,
	created: 201,
	noContent: 204,
	badRequest: 400,
	forbidden: 403,
	notFound: 404,
	internalError: 500,
	serviceUnavailable: 503,
} as const;

const MIN_FAULT_DELAY_MS = 0;

const faultFieldSchemas = {
	failRequests: s.boolean(),
	delayMs: s.integer({ min: MIN_FAULT_DELAY_MS }),
	corruptBytes: s.boolean(),
	corruptCids: s.array(s.string()),
} as const;

const GatewayFaultConfigSchema = s.object(faultFieldSchemas);

type OptionalShape<Shape extends Record<string, Schema<unknown>>> = {
	[K in keyof Shape]: OptionalSchema<Infer<Shape[K]>>;
};

function optionalShape<Shape extends Record<string, Schema<unknown>>>(
	shape: Shape,
): OptionalShape<Shape> {
	const entries = Object.entries(shape).map(([key, schema]) => [
		key,
		s.optional(schema),
	]);
	return Object.fromEntries(entries) as OptionalShape<Shape>;
}

const GatewayFaultPatchSchema = s.object(optionalShape(faultFieldSchemas));

export type GatewayFaultConfig = Infer<typeof GatewayFaultConfigSchema>;
export type GatewayFaultPatch = Infer<typeof GatewayFaultPatchSchema>;

export interface GatewayServerOptions {
	host?: string;
	port?: number;
	storeDir: string;
	gatewayId?: string;
	enableFaultSwitches?: boolean;
	initialFaults?: GatewayFaultPatch;
}

export interface GatewayServerHandle {
	gatewayId: string;
	host: string;
	port: number;
	baseUrl: string;
	storeDir: string;
	faultSwitchesEnabled: boolean;
	getFaults(): GatewayFaultConfig;
	setFaults(patch: GatewayFaultPatch): GatewayFaultConfig;
	putBlob(
		bytes: Uint8Array,
	): Promise<{ cid: Cid; contentHash: Hex32; created: boolean }>;
	listPins(): Promise<Cid[]>;
	close(): Promise<void>;
}

function setCorsHeaders(res: ServerResponse): void {
	res.setHeader("Access-Control-Allow-Origin", "*");
	res.setHeader("Access-Control-Allow-Methods", ALLOWED_METHODS_HEADER);
	res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function sendJson(
	res: ServerResponse,
	statusCode: number,
	body: unknown,
): void {
	const payload = JSON.stringify(body);
	res.statusCode = statusCode;
	res.setHeader("Content-Type", "application/json; charset=utf-8");
	res.setHeader("Content-Length", Buffer.byteLength(payload));
	res.end(payload);
}

async function readRequestBody(req: IncomingMessage): Promise<Uint8Array> {
	const chunks: Buffer[] = [];
	let total = 0;
	for await (const chunk of req) {
		const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		total += buf.length;
		if (total > MAX_BODY_BYTES) {
			throw new Error(`Payload exceeds ${MAX_BODY_BYTES} bytes`);
		}
		chunks.push(buf);
	}
	return new Uint8Array(Buffer.concat(chunks, total));
}

function delay(ms: number): Promise<void> {
	return new Promise((resolveTimer) => setTimeout(resolveTimer, ms));
}

function formatUrlHost(host: string): string {
	return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

class FaultSwitchesDisabledError extends Error {
	constructor() {
		super("Fault switches are disabled on this gateway");
		this.name = "FaultSwitchesDisabledError";
	}
}

function applyFaultPatch(
	current: GatewayFaultConfig,
	patch: GatewayFaultPatch,
	enableFaultSwitches: boolean,
): GatewayFaultConfig {
	if (!enableFaultSwitches) {
		throw new FaultSwitchesDisabledError();
	}
	const checked = validate(GatewayFaultPatchSchema, patch);
	if (!checked.ok) {
		const summary = checked.issues
			.map((issue) => `${issue.path}: ${issue.message}`)
			.join("; ");
		throw new Error(`Invalid fault patch: ${summary}`);
	}
	const next: Record<string, unknown> = {};
	const currentRecord = current as Record<string, unknown>;
	const patchRecord = checked.value as Record<string, unknown>;
	for (const key of Object.keys(faultFieldSchemas)) {
		const value =
			patchRecord[key] !== undefined ? patchRecord[key] : currentRecord[key];
		next[key] = Array.isArray(value) ? [...value] : value;
	}
	return next as GatewayFaultConfig;
}

async function loadOrCreateStoreId(storeDir: string): Promise<string> {
	const idPath = join(storeDir, STORE_ID_FILENAME);
	const generated = randomUUID();
	const tempPath = join(storeDir, `.tmp-${STORE_ID_FILENAME}-${generated}`);
	try {
		await writeFile(tempPath, generated, "utf8");
		await link(tempPath, idPath);
		return generated;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "EEXIST") {
			const existing = (await readFile(idPath, "utf8")).trim();
			if (existing.length > 0) {
				return existing;
			}
		}
		throw err;
	} finally {
		await unlink(tempPath).catch(() => {});
	}
}

export async function createGatewayServer(
	options: GatewayServerOptions,
): Promise<GatewayServerHandle> {
	const host = options.host ?? DEFAULT_HOST;
	const urlHost = formatUrlHost(host);
	const requestedPort = options.port ?? DEFAULT_PORT;
	const storeDir = resolve(options.storeDir);
	const enableFaultSwitches = options.enableFaultSwitches ?? false;

	await mkdir(storeDir, { recursive: true });
	const storeId = await loadOrCreateStoreId(storeDir);
	const gatewayId = options.gatewayId ?? `${DEFAULT_GATEWAY_ID}-${storeId}`;

	const baseFaults: GatewayFaultConfig = {
		failRequests: false,
		delayMs: MIN_FAULT_DELAY_MS,
		corruptBytes: false,
		corruptCids: [],
	};
	let faults: GatewayFaultConfig =
		enableFaultSwitches && options.initialFaults !== undefined
			? applyFaultPatch(baseFaults, options.initialFaults, enableFaultSwitches)
			: baseFaults;

	async function putBlob(
		bytes: Uint8Array,
	): ReturnType<GatewayServerHandle["putBlob"]> {
		const snapshot = new Uint8Array(bytes.byteLength);
		snapshot.set(bytes);
		const cid = await cidFromBytes(snapshot);
		const contentHash = cidToContentHash(cid);
		const filePath = join(storeDir, cid);
		const tempPath = join(storeDir, `.tmp-${cid}-${randomUUID()}`);
		try {
			await writeFile(tempPath, snapshot);
			await link(tempPath, filePath);
			return { cid, contentHash, created: true };
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "EEXIST") {
				const existing = await stat(filePath);
				if (!existing.isFile()) {
					throw new Error(`Store path for ${cid} is not a regular file`);
				}
				const existingBytes = new Uint8Array(await readFile(filePath));
				if (!(await verifyBytesAgainstCid(existingBytes, cid))) {
					await rename(tempPath, filePath);
					return { cid, contentHash, created: true };
				}
				return { cid, contentHash, created: false };
			}
			throw err;
		} finally {
			await unlink(tempPath).catch(() => {});
		}
	}

	async function listPins(): Promise<Cid[]> {
		const entries = await readdir(storeDir, { withFileTypes: true });
		const verified: Cid[] = [];
		for (const entry of entries) {
			if (!entry.isFile() || !isValidCid(entry.name)) {
				continue;
			}
			try {
				const bytes = new Uint8Array(
					await readFile(join(storeDir, entry.name)),
				);
				if (await verifyBytesAgainstCid(bytes, entry.name)) {
					verified.push(entry.name);
				}
			} catch {}
		}
		return verified.sort();
	}

	async function handleRequest(
		req: IncomingMessage,
		res: ServerResponse,
	): Promise<void> {
		setCorsHeaders(res);
		const method = req.method ?? GATEWAY_METHODS.get;
		if (method === GATEWAY_METHODS.options) {
			res.statusCode = HTTP_STATUS.noContent;
			res.end();
			return;
		}

		const url = new URL(req.url ?? "/", `http://${urlHost}`);
		const pathname = url.pathname;

		if (
			(pathname === GATEWAY_ROUTES.faultsPath ||
				pathname === GATEWAY_ROUTES.legacyFaultsPath) &&
			method === GATEWAY_METHODS.post
		) {
			const raw = await readRequestBody(req);
			let parsed: unknown;
			try {
				parsed = JSON.parse(new TextDecoder().decode(raw));
			} catch {
				sendJson(res, HTTP_STATUS.badRequest, { error: "Invalid JSON body" });
				return;
			}
			const validated = validate(GatewayFaultPatchSchema, parsed);
			if (!validated.ok) {
				sendJson(res, HTTP_STATUS.badRequest, {
					error: "Invalid fault patch body",
					issues: validated.issues,
				});
				return;
			}
			try {
				faults = applyFaultPatch(faults, validated.value, enableFaultSwitches);
			} catch (err) {
				if (err instanceof FaultSwitchesDisabledError) {
					sendJson(res, HTTP_STATUS.forbidden, { error: err.message });
					return;
				}
				throw err;
			}
			sendJson(res, HTTP_STATUS.ok, { gatewayId, faults });
			return;
		}

		if (faults.delayMs > MIN_FAULT_DELAY_MS) {
			await delay(faults.delayMs);
		}

		if (faults.failRequests) {
			sendJson(res, HTTP_STATUS.serviceUnavailable, {
				ok: false,
				gatewayId,
				error: "Gateway unavailable (fault switch)",
			});
			return;
		}

		if (
			pathname === GATEWAY_ROUTES.healthPath &&
			method === GATEWAY_ENDPOINT_METHODS.health
		) {
			const pins = await listPins();
			const health: GatewayHealthResponse = {
				ok: true,
				gatewayId,
				pinCount: pins.length,
			};
			sendJson(res, HTTP_STATUS.ok, health);
			return;
		}

		if (
			pathname === GATEWAY_ROUTES.pinsPath &&
			method === GATEWAY_METHODS.get
		) {
			const pins = await listPins();
			sendJson(res, HTTP_STATUS.ok, { gatewayId, pins });
			return;
		}

		if (
			GATEWAY_UPLOAD_PATHS.includes(pathname) &&
			(method === GATEWAY_ENDPOINT_METHODS.uploadBlob ||
				method === GATEWAY_METHODS.put)
		) {
			const body = await readRequestBody(req);
			const expectedCid = url.searchParams.get(
				GATEWAY_ROUTES.expectedCidQueryParam,
			);
			const computedCid = await cidFromBytes(body);
			if (expectedCid !== null && expectedCid !== computedCid) {
				sendJson(res, HTTP_STATUS.badRequest, {
					error: `Uploaded bytes do not match ${GATEWAY_ROUTES.expectedCidQueryParam}`,
					[GATEWAY_ROUTES.expectedCidQueryParam]: expectedCid,
					computedCid,
				});
				return;
			}
			const stored = await putBlob(body);
			const uploaded: GatewayBlobUploadResponse = {
				cid: stored.cid,
				contentHash: stored.contentHash,
				size: body.byteLength,
				gatewayId,
				storeId,
			};
			sendJson(
				res,
				stored.created ? HTTP_STATUS.created : HTTP_STATUS.ok,
				uploaded,
			);
			return;
		}

		if (
			pathname.startsWith(GATEWAY_ROUTES.ipfsPrefix) &&
			(method === GATEWAY_ENDPOINT_METHODS.readBlob ||
				method === GATEWAY_METHODS.head)
		) {
			const cid = pathname.slice(GATEWAY_ROUTES.ipfsPrefix.length);
			if (!isValidCid(cid)) {
				sendJson(res, HTTP_STATUS.badRequest, { error: "Invalid CIDv1" });
				return;
			}
			let bytes: Uint8Array;
			try {
				bytes = new Uint8Array(await readFile(join(storeDir, cid)));
			} catch {
				sendJson(res, HTTP_STATUS.notFound, { error: "Blob not found", cid });
				return;
			}
			if (!(await verifyBytesAgainstCid(bytes, cid))) {
				sendJson(res, HTTP_STATUS.internalError, {
					error: "Stored blob failed CID verification",
					cid,
				});
				return;
			}
			const corrupted = faults.corruptBytes || faults.corruptCids.includes(cid);
			if (corrupted) {
				bytes = bytes.slice();
				if (bytes.length > 0) {
					bytes[0] = (bytes[0] ?? 0) ^ CORRUPT_XOR_MASK;
				} else {
					bytes = new Uint8Array([CORRUPT_XOR_MASK]);
				}
			}
			res.statusCode = HTTP_STATUS.ok;
			res.setHeader("Content-Type", GATEWAY_BLOB_CONTENT_TYPE);
			if (corrupted) {
				res.setHeader("Cache-Control", "no-store");
			} else {
				res.setHeader(
					"Cache-Control",
					`public, max-age=${IMMUTABLE_CACHE_MAX_AGE_SECONDS}, immutable`,
				);
				res.setHeader("ETag", `"${cid}"`);
			}
			res.setHeader("Content-Length", bytes.byteLength);
			if (method === GATEWAY_METHODS.head) {
				res.end();
				return;
			}
			res.end(bytes);
			return;
		}

		sendJson(res, HTTP_STATUS.notFound, { error: "Not found" });
	}

	const server = createServer((req, res) => {
		handleRequest(req, res).catch((err) => {
			if (!res.headersSent) {
				sendJson(res, HTTP_STATUS.internalError, {
					error: err instanceof Error ? err.message : String(err),
				});
			}
		});
	});

	await new Promise<void>((resolveListen, rejectListen) => {
		server.once("error", rejectListen);
		server.listen(requestedPort, host, () => {
			server.off("error", rejectListen);
			resolveListen();
		});
	});

	const address = server.address() as AddressInfo;
	const boundPort = address.port;
	const baseUrl = `http://${urlHost}:${boundPort}`;

	const cloneFaults = (): GatewayFaultConfig => structuredClone(faults);

	return {
		gatewayId,
		host,
		port: boundPort,
		baseUrl,
		storeDir,
		faultSwitchesEnabled: enableFaultSwitches,
		getFaults: cloneFaults,
		setFaults: (patch) => {
			faults = applyFaultPatch(faults, patch, enableFaultSwitches);
			return cloneFaults();
		},
		putBlob,
		listPins,
		close: () =>
			new Promise<void>((resolveClose, rejectClose) => {
				server.close((err) => (err ? rejectClose(err) : resolveClose()));
			}),
	};
}

const ENV_FLAG_ENABLED = "1";

function parseCliArgs(argv: string[]): GatewayServerOptions {
	let host = process.env.GATEWAY_HOST;
	let port = process.env.GATEWAY_PORT
		? Number.parseInt(process.env.GATEWAY_PORT, 10)
		: undefined;
	let storeDir = process.env.GATEWAY_STORE_DIR ?? ".dev/gateways/default";
	let gatewayId = process.env.GATEWAY_ID;
	let enableFaultSwitches =
		process.env.GATEWAY_ENABLE_FAULT_SWITCHES !== undefined
			? process.env.GATEWAY_ENABLE_FAULT_SWITCHES === ENV_FLAG_ENABLED
			: undefined;

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		const next = argv[i + 1];
		if (arg === "--host" && next) {
			host = next;
			i++;
		} else if (arg === "--port" && next) {
			port = Number.parseInt(next, 10);
			i++;
		} else if (arg === "--store" && next) {
			storeDir = next;
			i++;
		} else if (arg === "--id" && next) {
			gatewayId = next;
			i++;
		} else if (arg === "--enable-fault-switches") {
			enableFaultSwitches = true;
		}
	}

	const options: GatewayServerOptions = { storeDir };
	if (host !== undefined) options.host = host;
	if (port !== undefined) options.port = port;
	if (gatewayId !== undefined) options.gatewayId = gatewayId;
	if (enableFaultSwitches !== undefined) {
		options.enableFaultSwitches = enableFaultSwitches;
	}
	return options;
}

const isEntrypoint =
	process.argv[1] !== undefined &&
	resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isEntrypoint) {
	const options = parseCliArgs(process.argv.slice(2));
	const handle = await createGatewayServer(options);
	console.log(
		JSON.stringify({
			event: "gateway_started",
			gatewayId: handle.gatewayId,
			baseUrl: handle.baseUrl,
			storeDir: handle.storeDir,
			faultSwitchesEnabled: handle.faultSwitchesEnabled,
		}),
	);
	const shutdown = async () => {
		await handle.close();
		process.exit(0);
	};
	process.on("SIGINT", shutdown);
	process.on("SIGTERM", shutdown);
}
