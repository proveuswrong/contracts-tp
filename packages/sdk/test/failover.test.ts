import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	API_VERSION,
	createIndexerSourceHandle,
	createInMemoryReadSource,
	isTerminalRoundStatus,
	MAX_INDEXER_LAG_BLOCKS,
	provenanceAtBlock,
	ReadUnavailableError,
	readWithFailover,
	type SourceHandle,
} from "../src/index.ts";

type TestSource = { readonly answer: () => Promise<string> };

const CHAIN_HEAD = 1_000n;
const FIRST_STALE_LAG_BLOCKS = MAX_INDEXER_LAG_BLOCKS + 1n;
const MULTI_DEPLOYMENT_LAG = MAX_INDEXER_LAG_BLOCKS + 3n;
const PROBE_BEHIND_BLOCKS = MAX_INDEXER_LAG_BLOCKS + 18n;
const SMALL_LAG_BLOCKS = 4n;

function makeIndexer(
	id: string,
	headBlock: bigint | "down",
): SourceHandle<TestSource> {
	const down = () => Promise.reject(new Error("connection refused"));
	return {
		id,
		label: `Indexer ${id}`,
		kind: "indexer",
		source: {
			answer: headBlock === "down" ? down : async () => `from ${id}`,
		},
		freshness:
			headBlock === "down"
				? down
				: async () => ({ headBlock, chainHeadBlock: headBlock }),
	};
}

const chainHandle: SourceHandle<TestSource> = {
	id: "chain",
	label: "Direct chain reader",
	kind: "chain",
	source: { answer: async () => "from chain" },
	freshness: async () => ({
		headBlock: CHAIN_HEAD,
		chainHeadBlock: CHAIN_HEAD,
	}),
};

const ask = (source: TestSource) => source.answer();
const anyRead = { indexerOnly: false };

describe("readWithFailover", () => {
	it("falls back from an unreachable indexer and records skipped failures", async () => {
		const result = await readWithFailover(
			[makeIndexer("a", "down"), makeIndexer("b", CHAIN_HEAD), chainHandle],
			ask,
			anyRead,
		);
		assert.equal(result.data, "from b");
		assert.equal(result.provenance.stale, false);
		assert.deepEqual(
			result.provenance.failures.map((failure) => [failure.id, failure.reason]),
			[["a", "connection refused"]],
		);
	});

	it("measures lag against chain head and prefers direct chain one block past the threshold", async () => {
		const atThreshold = makeIndexer("a", CHAIN_HEAD - MAX_INDEXER_LAG_BLOCKS);
		const pastThreshold = makeIndexer(
			"b",
			CHAIN_HEAD - MAX_INDEXER_LAG_BLOCKS - 1n,
		);
		assert.equal(
			(await readWithFailover([atThreshold, chainHandle], ask, anyRead)).data,
			"from a",
		);
		const result = await readWithFailover(
			[pastThreshold, chainHandle],
			ask,
			anyRead,
		);
		assert.equal(result.data, "from chain");
		assert.equal(result.provenance.kind, "chain");
	});

	it("serves an indexer-only read from a stale indexer, labelled stale, rather than the chain", async () => {
		const stale = makeIndexer("a", CHAIN_HEAD - MAX_INDEXER_LAG_BLOCKS - 1n);
		const result = await readWithFailover([stale, chainHandle], ask, {
			indexerOnly: true,
		});
		assert.equal(result.data, "from a");
		assert.equal(result.provenance.stale, true);
		assert.equal(result.provenance.lagBlocks, MAX_INDEXER_LAG_BLOCKS + 1n);
	});

	it("fails an indexer-only read with every failure when all indexers are down while chain reads still work", async () => {
		const handles = [
			makeIndexer("a", "down"),
			makeIndexer("b", "down"),
			chainHandle,
		];
		await assert.rejects(
			readWithFailover(handles, ask, { indexerOnly: true }),
			(error: unknown) => {
				assert.ok(error instanceof ReadUnavailableError);
				assert.deepEqual(
					error.failures.map((failure) => failure.id),
					["a", "b"],
				);
				return true;
			},
		);
		assert.equal(
			(await readWithFailover(handles, ask, anyRead)).data,
			"from chain",
		);
	});

	it("records a fresh source whose read fails and falls over to the next candidate", async () => {
		const freshButFailing: SourceHandle<TestSource> = {
			id: "a",
			label: "Indexer a",
			kind: "indexer",
			source: {
				answer: () => Promise.reject(new Error("read timed out")),
			},
			freshness: async () => ({
				headBlock: CHAIN_HEAD,
				chainHeadBlock: CHAIN_HEAD,
			}),
		};
		const result = await readWithFailover(
			[freshButFailing, makeIndexer("b", CHAIN_HEAD)],
			ask,
			anyRead,
		);
		assert.equal(result.data, "from b");
		assert.equal(result.provenance.id, "b");
		assert.deepEqual(result.provenance.failures, [
			{
				id: "a",
				label: "Indexer a",
				kind: "indexer",
				reason: "read timed out",
			},
		]);
	});

	it("proceeds with an indexer's reported head when the chain freshness probe rejects and rejects unhealthy handles", async () => {
		const brokenChainProbe: SourceHandle<TestSource> = {
			id: "chain",
			label: "Direct chain reader",
			kind: "chain",
			source: { answer: async () => "from chain" },
			freshness: () => Promise.reject(new Error("rpc probe failed")),
		};
		const probeFallback = await readWithFailover(
			[makeIndexer("a", CHAIN_HEAD), brokenChainProbe],
			ask,
			anyRead,
		);
		assert.equal(probeFallback.data, "from a");
		assert.equal(probeFallback.provenance.stale, false);

		const stalledChainProbe: SourceHandle<TestSource> = {
			id: "stalled-chain",
			label: "Stalled chain reader",
			kind: "chain",
			source: { answer: async () => "from chain" },
			freshness: () => new Promise(() => {}),
		};
		const stalledIndexerProbe: SourceHandle<TestSource> = {
			id: "stalled-indexer",
			label: "Stalled indexer",
			kind: "indexer",
			source: { answer: async () => "from stalled" },
			freshness: () => new Promise(() => {}),
		};
		const stalledFallback = await readWithFailover(
			[stalledIndexerProbe, makeIndexer("a", CHAIN_HEAD), stalledChainProbe],
			ask,
			{ indexerOnly: true, probeTimeoutMs: 10 },
		);
		assert.equal(stalledFallback.data, "from a");
		assert.equal(stalledFallback.provenance.failures.length, 1);
		assert.equal(stalledFallback.provenance.failures[0]?.id, "stalled-indexer");

		const healthySource = createInMemoryReadSource({
			indexerId: "healthy",
			currentBlock: CHAIN_HEAD,
			deployments: [],
			pools: [],
			budgets: [],
			claims: [],
			evidence: [],
			challenges: [],
			disputes: [],
			stakes: [],
			rounds: [],
			appealChains: [],
			reputations: [],
			entitlements: [],
			manifests: [],
		});
		const unhealthySource = {
			...healthySource,
			async getHealth() {
				const base = await healthySource.getHealth();
				return {
					...base,
					apiVersion: API_VERSION,
					healthy: false,
					lastError: "sync halted",
				};
			},
		};
		const unhealthyHandle = createIndexerSourceHandle(
			"unhealthy",
			"Unhealthy Indexer",
			unhealthySource,
		);
		const healthyHandle = createIndexerSourceHandle(
			"healthy",
			"Healthy Indexer",
			healthySource,
		);
		const res = await readWithFailover(
			[unhealthyHandle, healthyHandle],
			(src) => src.listDeployments(),
			{ indexerOnly: true },
		);
		assert.equal(res.provenance.id, "healthy");
		assert.deepEqual(res.provenance.failures, [
			{
				id: "unhealthy",
				label: "Unhealthy Indexer",
				kind: "indexer",
				reason: "sync halted",
			},
		]);
	});

	it("preserves reported multi-deployment lag, recomputes provenance at response block, and classifies terminal rounds", async () => {
		const baseSource = createInMemoryReadSource({
			indexerId: "multi",
			currentBlock: CHAIN_HEAD,
			deployments: [],
			pools: [],
			budgets: [],
			claims: [],
			evidence: [],
			challenges: [],
			disputes: [],
			stakes: [],
			rounds: [],
			appealChains: [],
			reputations: [],
			entitlements: [],
			manifests: [],
		});
		const laggingMultiSource = {
			...baseSource,
			async getHealth() {
				const health = await baseSource.getHealth();
				return {
					...health,
					headBlock: CHAIN_HEAD,
					chainHeadBlock: CHAIN_HEAD,
					lagBlocks: MULTI_DEPLOYMENT_LAG,
				};
			},
		};
		const multiHandle = createIndexerSourceHandle(
			"multi",
			"Multi-deployment Indexer",
			laggingMultiSource,
		);
		const multiResult = await readWithFailover(
			[multiHandle],
			(src) => src.listDeployments(),
			{ indexerOnly: true },
		);
		assert.equal(multiResult.provenance.lagBlocks, MULTI_DEPLOYMENT_LAG);
		assert.equal(multiResult.provenance.stale, true);

		const staleHandle = makeIndexer("stale", CHAIN_HEAD - PROBE_BEHIND_BLOCKS);
		const staleResult = await readWithFailover(
			[staleHandle, chainHandle],
			ask,
			{ indexerOnly: true },
		);
		assert.equal(staleResult.provenance.stale, true);
		assert.equal(staleResult.provenance.lagBlocks, PROBE_BEHIND_BLOCKS);

		const caughtUp = provenanceAtBlock(staleResult.provenance, CHAIN_HEAD);
		assert.equal(caughtUp.lagBlocks, 0n);
		assert.equal(caughtUp.stale, false);
		assert.equal(caughtUp.freshness?.headBlock, CHAIN_HEAD);
		assert.equal(caughtUp.freshness?.chainHeadBlock, CHAIN_HEAD);

		const slightlyBehind = provenanceAtBlock(
			staleResult.provenance,
			CHAIN_HEAD - SMALL_LAG_BLOCKS,
		);
		assert.equal(slightlyBehind.lagBlocks, SMALL_LAG_BLOCKS);
		assert.equal(slightlyBehind.stale, false);

		const stillStale = provenanceAtBlock(
			staleResult.provenance,
			CHAIN_HEAD - FIRST_STALE_LAG_BLOCKS,
		);
		assert.equal(stillStale.lagBlocks, FIRST_STALE_LAG_BLOCKS);
		assert.equal(stillStale.stale, true);

		const chainResult = await readWithFailover([chainHandle], ask, anyRead);
		assert.equal(
			provenanceAtBlock(chainResult.provenance, CHAIN_HEAD),
			chainResult.provenance,
		);

		assert.equal(isTerminalRoundStatus("Finalized"), true);
		assert.equal(isTerminalRoundStatus("Cancelled"), true);
		assert.equal(isTerminalRoundStatus("CommitOpen"), false);
		assert.equal(isTerminalRoundStatus("RevealOpen"), false);
	});
});
