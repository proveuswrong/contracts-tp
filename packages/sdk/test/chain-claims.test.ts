import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { claimRegistryAbi, poolRegistryAbi } from "@truth-post/sdk/abis";
import { parseEther } from "viem";
import {
	MAX_CHAIN_PAGE,
	readClaim,
	readClaimsOfPool,
} from "../src/chain/index.ts";
import { evaluateConfidenceAtBlock } from "../src/feed.ts";
import {
	type LocalChain,
	NEWS_POOL,
	SECOND_POOL,
	startLocalChain,
} from "./chain-harness.ts";

const AMENDED = 1n;
const ELSEWHERE = 2n;
const ADJUSTING = 3n;
const ABSENT = 4n;
const BOND = parseEther("1");
const RAISED_BOND = parseEther("2");

describe("direct-chain claim reads", () => {
	let local: LocalChain;
	let send: (write: {
		functionName: string;
		args: readonly unknown[];
		value?: bigint;
	}) => Promise<void>;
	let firstPublication: bigint;
	let amendedPublication: bigint;

	before(async () => {
		local = await startLocalChain();
		const { client, config } = local.source;
		const registry = config.addresses.poolRegistry;
		const news = await client.readContract({
			address: registry,
			abi: poolRegistryAbi,
			functionName: "pool",
			args: [NEWS_POOL],
		});
		const article = (manifest: string) => ({
			articleBodyCid: `${manifest}:body`,
			claimManifestCid: manifest,
			initialEvidenceCids: [`${manifest}:evidence`],
			revisionHistoryCid: `${manifest}:history`,
			claimTemplateVersion: news.config.claimTemplate.version,
			evidencePolicyVersion: news.config.evidencePolicy.version,
		});
		send = async (write) => {
			const target =
				write.functionName === "createPool"
					? { address: registry, abi: poolRegistryAbi }
					: { address: config.addresses.claimRegistry, abi: claimRegistryAbi };
			await client.request({ method: "evm_mine" } as never);
			const hash = await local.wallet.writeContract({
				...target,
				chain: null,
				...write,
			} as never);
			const receipt = await client.waitForTransactionReceipt({ hash });
			assert.equal(receipt.status, "success", write.functionName);
		};
		await send({
			functionName: "createPool",
			args: [{ ...news.config, slug: "second", name: "Second pool" }],
		});
		await send({
			functionName: "createClaim",
			args: [NEWS_POOL, article("first")],
			value: BOND,
		});
		firstPublication = await client.getBlockNumber();
		await send({
			functionName: "createClaim",
			args: [SECOND_POOL, article("elsewhere")],
			value: BOND,
		});
		await send({
			functionName: "createClaim",
			args: [NEWS_POOL, article("adjusting")],
			value: BOND,
		});
		await send({ functionName: "initiateAmendment", args: [AMENDED] });
		await send({
			functionName: "finalizeAmendment",
			args: [AMENDED, article("amended")],
		});
		amendedPublication = await client.getBlockNumber();
		await send({ functionName: "initiateWithdrawal", args: [ELSEWHERE] });
		await send({
			functionName: "initiateBondAdjustment",
			args: [ADJUSTING, RAISED_BOND],
			value: RAISED_BOND - BOND,
		});
	});

	after(() => local.stop());

	it("keeps every revision and presents the current one", async () => {
		const claim = await readClaim(local.source, AMENDED);
		assert.ok(claim);
		assert.deepEqual(
			claim.revisions.map((revision) => [
				revision.revision,
				revision.claimManifestCid,
				revision.publishedAtBlock,
			]),
			[
				[1, "first", firstPublication],
				[2, "amended", amendedPublication],
			],
		);
		assert.equal(claim.currentRevision, 2);
		assert.equal(claim.claimManifestCid, "amended");
		assert.equal(claim.articleBodyCid, "amended:body");
		assert.equal(claim.operationalState, "Live");
		assert.equal(claim.relevanceScore, null);
		assert.equal(claim.hasFinalizedRoundForCurrentRevision, false);
		assert.equal(claim.revisions[0]?.adoptedScore, null);
		const [, scheduledAt] = await local.source.client.readContract({
			address: local.source.config.addresses.claimRegistry,
			abi: claimRegistryAbi,
			functionName: "nextRelevanceRoundAt",
			args: [AMENDED],
		});
		assert.equal(claim.nextRelevanceRoundAt, BigInt(scheduledAt));
	});

	it("evaluates confidence at the read block, consistent with later evaluation", async () => {
		const earlier = await readClaim(local.source, AMENDED);
		assert.ok(earlier);
		assert.equal(earlier.confidenceAccrualState, "Accruing");
		await local.source.client.request({ method: "evm_mine" } as never);
		const later = await readClaim(local.source, AMENDED);
		assert.ok(later);
		assert.ok(later.confidenceIntegral > earlier.confidenceIntegral);
		assert.equal(
			evaluateConfidenceAtBlock(earlier, later.lastConfidenceAccrualBlock)
				.rawConfidence,
			later.confidenceIntegral,
		);
	});

	it("reports pending bond adjustments and withdrawals only while they exist", async () => {
		const [amended, elsewhere, adjusting] = await Promise.all(
			[AMENDED, ELSEWHERE, ADJUSTING].map((id) => readClaim(local.source, id)),
		);
		assert.equal(amended?.pendingBondAdjustmentWei, null);
		assert.equal(amended?.bondAdjustmentEffectiveAt, null);
		assert.equal(amended?.withdrawalAvailableAt, null);
		assert.equal(adjusting?.pendingBondAdjustmentWei, RAISED_BOND);
		assert.equal(typeof adjusting?.bondAdjustmentEffectiveAt, "bigint");
		assert.equal(elsewhere?.operationalState, "WithdrawPending");
		assert.equal(elsewhere?.confidenceAccrualState, "Paused");
		assert.equal(typeof elsewhere?.withdrawalAvailableAt, "bigint");
		assert.equal(elsewhere?.nextRelevanceRoundAt, null);
	});

	it("lists a pool's claims within an id range and returns null for an absent id", async () => {
		const page = { fromId: 0n, count: MAX_CHAIN_PAGE };
		assert.deepEqual(
			(await readClaimsOfPool(local.source, NEWS_POOL, page)).map(
				(claim) => claim.claimId,
			),
			[AMENDED, ADJUSTING],
		);
		assert.deepEqual(
			(await readClaimsOfPool(local.source, SECOND_POOL, page)).map(
				(claim) => claim.claimId,
			),
			[ELSEWHERE],
		);
		assert.equal(await readClaim(local.source, ABSENT), null);
		assert.equal(
			await readClaim(local.source, AMENDED, firstPublication - 1n),
			null,
		);
	});
});
