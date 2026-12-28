import assert from "node:assert/strict";
import http from "node:http";
import { constants as http2Constants } from "node:http2";
import net from "node:net";
import { describe, it } from "node:test";
import { STACK_HOST } from "../stack-config.ts";
import {
	assertPortsFree,
	EPHEMERAL_PORT,
	findFreePort,
	waitForHttpHealth,
} from "./ports.ts";

const HEALTH_PATH = "/health";
const TIMEOUT_FAILURE_MS = 120;
const TIMEOUT_FAILURE_POLL_MS = 25;
const BECOME_HEALTHY_DELAY_MS = 40;
const READY_TIMEOUT_MS = 1_000;
const READY_POLL_INTERVAL_MS = 20;

async function listenEphemeral(server: net.Server): Promise<number> {
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(EPHEMERAL_PORT, STACK_HOST, () => resolve());
	});
	const address = server.address();
	assert.ok(address !== null && typeof address !== "string");
	return address.port;
}

describe("ports", () => {
	it("succeeds when requested ports are free and throws a clear error when one is bound", async () => {
		const freePort = await findFreePort(STACK_HOST);
		await assertPortsFree([{ name: "test-free", port: freePort }], STACK_HOST);

		const blocker = net.createServer();
		const boundPort = await listenEphemeral(blocker);

		try {
			await assert.rejects(
				() =>
					assertPortsFree([{ name: "test-busy", port: boundPort }], STACK_HOST),
				new RegExp(`test-busy.*${boundPort}`),
			);
		} finally {
			await new Promise<void>((resolve) => blocker.close(() => resolve()));
		}
	});

	it("waits for an HTTP health endpoint and rejects on timeout", async () => {
		let healthy = false;
		const server = http.createServer((req, res) => {
			if (req.url === HEALTH_PATH && healthy) {
				res.writeHead(http2Constants.HTTP_STATUS_OK);
				res.end("ok");
				return;
			}
			res.writeHead(http2Constants.HTTP_STATUS_SERVICE_UNAVAILABLE);
			res.end("starting");
		});
		const port = await listenEphemeral(server);
		const healthUrl = `http://${STACK_HOST}:${port}${HEALTH_PATH}`;

		try {
			await assert.rejects(
				() =>
					waitForHttpHealth(healthUrl, {
						timeoutMs: TIMEOUT_FAILURE_MS,
						pollIntervalMs: TIMEOUT_FAILURE_POLL_MS,
						label: "test-service",
					}),
				/test-service.*timed out/i,
			);

			setTimeout(() => {
				healthy = true;
			}, BECOME_HEALTHY_DELAY_MS);

			await waitForHttpHealth(healthUrl, {
				timeoutMs: READY_TIMEOUT_MS,
				pollIntervalMs: READY_POLL_INTERVAL_MS,
				label: "test-service",
			});
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});
