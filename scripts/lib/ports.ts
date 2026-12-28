import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { STACK_HOST, STACK_PORT_OFFSET_ENV_VAR } from "../stack-config.ts";
import { getChainId } from "./rpc.ts";

export const EPHEMERAL_PORT = 0;
const DEFAULT_HEALTH_TIMEOUT_MS = 15_000;
const DEFAULT_HEALTH_POLL_MS = 150;
const MIN_REQUEST_TIMEOUT_MS = 1;

export interface PortCheck {
	readonly name: string;
	readonly port: number;
}

export interface WaitHealthOptions {
	readonly timeoutMs?: number;
	readonly pollIntervalMs?: number;
	readonly label?: string;
}

export async function isPortFree(
	port: number,
	host: string = STACK_HOST,
): Promise<boolean> {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.unref();
		server.once("error", (error: NodeJS.ErrnoException) => {
			if (error.code === "EADDRINUSE") {
				resolve(false);
				return;
			}
			reject(error);
		});
		server.listen(port, host, () => {
			server.close(() => resolve(true));
		});
	});
}

export async function assertPortsFree(
	checks: readonly PortCheck[],
	host: string = STACK_HOST,
): Promise<void> {
	const occupied: string[] = [];
	for (const check of checks) {
		const free = await isPortFree(check.port, host);
		if (!free) {
			occupied.push(`${check.name} (${host}:${check.port})`);
		}
	}
	if (occupied.length > 0) {
		throw new Error(
			`Cannot start stack because required ports are already in use: ${occupied.join(", ")}. Stop the conflicting processes or set ${STACK_PORT_OFFSET_ENV_VAR}.`,
		);
	}
}

export async function findFreePort(host: string = STACK_HOST): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.unref();
		server.once("error", reject);
		server.listen(EPHEMERAL_PORT, host, () => {
			const address = server.address();
			if (address === null || typeof address === "string") {
				server.close(() =>
					reject(new Error("Could not determine allocated TCP port")),
				);
				return;
			}
			const { port } = address;
			server.close(() => resolve(port));
		});
	});
}

async function pollUntilReady<T>(
	kind: string,
	target: string,
	probe: (remainingMs: number) => Promise<T>,
	options: WaitHealthOptions,
): Promise<T> {
	const timeoutMs = options.timeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
	const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_HEALTH_POLL_MS;
	const label = options.label ?? target;
	const deadline = Date.now() + timeoutMs;
	let lastError = "no response received";

	while (Date.now() < deadline) {
		const remainingMs = Math.max(MIN_REQUEST_TIMEOUT_MS, deadline - Date.now());
		try {
			return await probe(remainingMs);
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
		}
		const sleepMs = Math.min(
			pollIntervalMs,
			Math.max(0, deadline - Date.now()),
		);
		if (sleepMs > 0) {
			await delay(sleepMs);
		}
	}

	throw new Error(
		`${kind} for ${label} at ${target} timed out after ${timeoutMs}ms (last error: ${lastError})`,
	);
}

export async function waitForHttpHealth(
	url: string,
	options: WaitHealthOptions = {},
): Promise<void> {
	await pollUntilReady(
		"Health check",
		url,
		async (remainingMs) => {
			const response = await fetch(url, {
				signal: AbortSignal.timeout(remainingMs),
			});
			if (response.ok) {
				return;
			}
			throw new Error(`HTTP ${response.status}`);
		},
		options,
	);
}

export async function waitForRpcReady(
	rpcUrl: string,
	options: WaitHealthOptions = {},
): Promise<number> {
	return pollUntilReady(
		"RPC readiness check",
		rpcUrl,
		(remainingMs) => getChainId(rpcUrl, remainingMs),
		options,
	);
}
