import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
	createGatewayServer,
	type GatewayServerHandle,
} from "../src/gateway.ts";
import {
	ArticleBodySchema,
	ContentFetchError,
	cidFromBytes,
	createContentClient,
} from "../src/index.ts";

describe("Local content gateway and verified fetch client", () => {
	let tempRoot: string;
	let gw1: GatewayServerHandle;
	let gw2: GatewayServerHandle;

	before(async () => {
		tempRoot = await mkdtemp(join(tmpdir(), "truth-post-content-test-"));
		gw1 = await createGatewayServer({
			host: "127.0.0.1",
			port: 0,
			storeDir: join(tempRoot, "gw1"),
			gatewayId: "gw-1",
			enableFaultSwitches: true,
		});
		gw2 = await createGatewayServer({
			host: "127.0.0.1",
			port: 0,
			storeDir: join(tempRoot, "gw2"),
			gatewayId: "gw-2",
			enableFaultSwitches: true,
		});
	});

	after(async () => {
		await gw1.close();
		await gw2.close();
		await rm(tempRoot, { recursive: true, force: true });
	});

	it("stores blobs only under the CID of their bytes and rejects mismatched expectedCid", async () => {
		const payload = new TextEncoder().encode("verified truth post blob");
		const expected = await cidFromBytes(payload);

		const uploadRes = await fetch(`${gw1.baseUrl}/blobs`, {
			method: "POST",
			body: payload,
		});
		assert.equal(uploadRes.status, 201);
		const body = (await uploadRes.json()) as { cid: string; gatewayId: string };
		assert.equal(body.cid, expected);
		assert.equal(body.gatewayId, "gw-1");

		const badRes = await fetch(
			`${gw1.baseUrl}/blobs?expectedCid=bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku`,
			{ method: "POST", body: payload },
		);
		assert.equal(badRes.status, 400);

		const pinsRes = await fetch(`${gw1.baseUrl}/pins`);
		const pinsBody = (await pinsRes.json()) as { pins: string[] };
		assert.deepEqual(pinsBody.pins, [expected]);
	});

	it("publishes JSON to both gateways and verifies redundancy target", async () => {
		const client = createContentClient({
			gateways: [
				{ id: gw1.gatewayId, baseUrl: gw1.baseUrl },
				{ id: gw2.gatewayId, baseUrl: gw2.baseUrl },
			],
		});

		const article = {
			schema: "truth-post/article-body/v1" as const,
			format: "markdown" as const,
			title: "Multi-Gateway Pinning Test",
			body: "Stored on two independent local gateways.",
		};

		const pub = await client.publishJson(article);
		assert.deepEqual(pub.pinnedBy, ["gw-1", "gw-2"]);
		assert.equal(pub.failed.length, 0);
		assert.equal(pub.meetsRedundancyTarget, true);

		const fetched = await client.fetchJson(pub.cid, ArticleBodySchema);
		assert.equal(fetched.gatewayId, "gw-1");
		assert.deepEqual(fetched.value, article);

		const sharedStoreAlias = await createGatewayServer({
			host: "127.0.0.1",
			port: 0,
			storeDir: gw1.storeDir,
			gatewayId: "gw-1-alias",
		});
		try {
			const aliasedClient = createContentClient({
				gateways: [
					{ id: gw1.gatewayId, baseUrl: gw1.baseUrl },
					{ id: sharedStoreAlias.gatewayId, baseUrl: sharedStoreAlias.baseUrl },
				],
			});
			const aliasedPub = await aliasedClient.publishJson(article);
			assert.deepEqual(aliasedPub.pinnedBy, ["gw-1", "gw-1-alias"]);
			assert.equal(aliasedPub.failed.length, 0);
			assert.equal(aliasedPub.meetsRedundancyTarget, false);
		} finally {
			await sharedStoreAlias.close();
		}
	});

	it("rejects corrupted bytes from the first gateway and falls back to the second", async () => {
		const client = createContentClient({
			gateways: [
				{ id: gw1.gatewayId, baseUrl: gw1.baseUrl },
				{ id: gw2.gatewayId, baseUrl: gw2.baseUrl },
			],
		});
		const pub = await client.publishBytes(
			new TextEncoder().encode("integrity check"),
		);

		const faultRes = await fetch(`${gw1.baseUrl}/admin/faults`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ corruptCids: [pub.cid] }),
		});
		assert.equal(faultRes.status, 200);

		try {
			const res = await client.fetchBytes(pub.cid);
			assert.equal(res.gatewayId, "gw-2");
			assert.equal(new TextDecoder().decode(res.value), "integrity check");
			assert.equal(res.attempts.length, 2);
			assert.equal(res.attempts[0]?.gatewayId, "gw-1");
			assert.match(res.attempts[0]?.error ?? "", /CID verification failed/i);
		} finally {
			gw1.setFaults({ corruptCids: [] });
		}
	});

	it("falls back when the first gateway is unavailable or times out", async () => {
		const client = createContentClient({
			gateways: [
				{ id: gw1.gatewayId, baseUrl: gw1.baseUrl },
				{ id: gw2.gatewayId, baseUrl: gw2.baseUrl },
			],
			timeoutMs: 80,
		});
		const pub = await client.publishBytes(
			new TextEncoder().encode("fallback test"),
		);

		gw1.setFaults({ failRequests: true });
		try {
			const resUnavailable = await client.fetchBytes(pub.cid);
			assert.equal(resUnavailable.gatewayId, "gw-2");

			const health = await client.checkHealth();
			assert.equal(health[0]?.healthy, false);
			assert.equal(health[1]?.healthy, true);
		} finally {
			gw1.setFaults({ failRequests: false });
		}

		gw1.setFaults({ delayMs: 250 });
		try {
			const resSlow = await client.fetchBytes(pub.cid);
			assert.equal(resSlow.gatewayId, "gw-2");
		} finally {
			gw1.setFaults({ delayMs: 0 });
		}
	});

	it("throws ContentFetchError when all gateways fail and reports degraded publish redundancy", async () => {
		const client = createContentClient({
			gateways: [
				{ id: gw1.gatewayId, baseUrl: gw1.baseUrl },
				{ id: gw2.gatewayId, baseUrl: gw2.baseUrl },
			],
		});

		gw1.setFaults({ failRequests: true });
		try {
			const degradedPub = await client.publishBytes(
				new TextEncoder().encode("single gateway only"),
			);
			assert.deepEqual(degradedPub.pinnedBy, ["gw-2"]);
			assert.equal(degradedPub.failed.length, 1);
			assert.equal(degradedPub.meetsRedundancyTarget, false);

			gw2.setFaults({ failRequests: true });
			await assert.rejects(
				() => client.fetchBytes(degradedPub.cid),
				ContentFetchError,
			);
		} finally {
			gw1.setFaults({ failRequests: false });
			gw2.setFaults({ failRequests: false });
		}
	});

	it("handles invalid/missing CIDs, HEAD requests, schema mismatch, and disabled fault switches", async () => {
		const lockedGw = await createGatewayServer({
			host: "127.0.0.1",
			port: 0,
			storeDir: join(tempRoot, "locked"),
			gatewayId: "locked",
		});
		try {
			const forbidden = await fetch(`${lockedGw.baseUrl}/admin/faults`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ failRequests: true }),
			});
			assert.equal(forbidden.status, 403);

			const badCid = await fetch(`${lockedGw.baseUrl}/ipfs/not-a-cid`);
			assert.equal(badCid.status, 400);

			const malformedFaultJson = await fetch(`${gw1.baseUrl}/admin/faults`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: "{not-json",
			});
			assert.equal(malformedFaultJson.status, 400);

			const invalidFaultShape = await fetch(`${gw1.baseUrl}/admin/faults`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ failRequests: "yes", delayMs: -5 }),
			});
			assert.equal(invalidFaultShape.status, 400);

			const missing = await fetch(
				`${lockedGw.baseUrl}/ipfs/bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku`,
			);
			assert.equal(missing.status, 404);

			const client = createContentClient({
				gateways: [{ id: lockedGw.gatewayId, baseUrl: lockedGw.baseUrl }],
				minRedundancyPins: 1,
			});
			const pub = await client.publishJson({ unrelated: true });
			const headRes = await fetch(`${lockedGw.baseUrl}/ipfs/${pub.cid}`, {
				method: "HEAD",
			});
			assert.equal(headRes.status, 200);
			assert.equal(headRes.headers.get("etag"), `"${pub.cid}"`);

			await assert.rejects(
				() => client.fetchJson(pub.cid, ArticleBodySchema),
				ContentFetchError,
			);
		} finally {
			await lockedGw.close();
		}
	});
});
