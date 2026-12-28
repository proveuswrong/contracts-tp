import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { levelStatusNames } from "@truth-post/sdk/abis";
import { type Address, keccak256, parseEther, stringToHex } from "viem";
import {
	createChainSourceHandle,
	readClaim,
	readClaimAdjudication,
	readClaimDetail,
	readPool,
} from "../src/chain/index.ts";
import {
	type AppealLevelStatus,
	prepareCreatePool,
	prepareSubmitPreChallengeEvidence,
	prepareTopUp,
	readWithFailover,
} from "../src/index.ts";
import {
	CHAIN_SUITE,
	type LocalChain,
	NEWS_POOL,
	SECOND_POOL,
	startLocalChain,
} from "./chain-harness.ts";
import { driveProtocol, type Protocol } from "./chain-protocol.ts";

const BOND = parseEther("1");
const DETAILED_THOUSANDTHS = 700;
const OTHER_THOUSANDTHS = 300;
const UNKNOWN_CLAIM = 99n;
const LATE_EVIDENCE = "late";
const OTHER_DEPLOYMENT = "another-deployment";

describe("direct-chain claim detail", CHAIN_SUITE, () => {
	let local: LocalChain;
	let protocol: Protocol;
	let detailed: bigint;
	let roundId: bigint;
	let levelId: bigint;
	let jurors: readonly Address[];
	let beforeRounds: bigint;
	let other: bigint;
	let otherLevelId: bigint;

	before(async () => {
		local = await startLocalChain();
		const accounts = (await local.wallet.getAddresses()) as Address[];
		protocol = driveProtocol(local, accounts);
		const { config } = await protocol.read.pool(NEWS_POOL);
		await protocol.send(
			prepareCreatePool({
				deployment: protocol.deployment,
				config: { ...config, slug: "second", name: "Second pool" },
			}),
		);
		await protocol.stakeCurators();
		detailed = await protocol.publish("detailed", BOND);
		other = await protocol.publish("other", BOND);
		beforeRounds = await local.source.client.getBlockNumber({ cacheTime: 0 });
		({ roundId, levelId, jurors } = await protocol.runOrdinaryRound(
			detailed,
			DETAILED_THOUSANDTHS,
		));
		const { relevance } = config;
		await protocol.send(
			prepareTopUp({
				deployment: protocol.deployment,
				poolId: NEWS_POOL,
				value: relevance.ethFeePerSeatWei * BigInt(relevance.roundTargetSize),
			}),
		);
		({ levelId: otherLevelId } = await protocol.runOrdinaryRound(
			other,
			OTHER_THOUSANDTHS,
		));
		await protocol.send(
			prepareSubmitPreChallengeEvidence({
				deployment: protocol.deployment,
				claimId: detailed,
				evidence: {
					uriOrCid: LATE_EVIDENCE,
					contentHash: keccak256(stringToHex(LATE_EVIDENCE)),
				},
			}),
		);
	});

	after(() => local.stop());

	it("assembles the claim page through failover from views and the event projection", async () => {
		const handle = createChainSourceHandle(local.source);
		const { data, provenance } = await readWithFailover(
			[handle],
			(source) => source.getClaim(NEWS_POOL, detailed),
			{ indexerOnly: false },
		);
		assert.equal(provenance.kind, "chain");
		assert.ok(data);
		const at = data.currentBlock;
		assert.deepEqual(data.claim, await readClaim(local.source, detailed, at));
		assert.deepEqual(data.pool, await readPool(local.source, NEWS_POOL, at));
		const { challenges, disputes, evidence } = await readClaimAdjudication(
			local.source,
			detailed,
			at,
		);
		assert.deepEqual(
			[data.challenges, data.disputes, data.evidence],
			[challenges, disputes, evidence],
		);
		assert.equal(data.confidence.claimId, detailed);
		assert.notEqual(data.confidence.displayPercentile, null);
	});

	it("takes only the claim's rounds and appeal chains, agreeing with the views that exist", async () => {
		const detail = await readClaimDetail(local.source, NEWS_POOL, detailed);
		assert.ok(detail);
		const [round, ...otherRounds] = detail.rounds;
		assert.ok(round);
		assert.deepEqual(otherRounds, []);
		const view = await protocol.read.round(roundId);
		assert.deepEqual(
			[
				round.roundId,
				round.claimId,
				round.status,
				round.actualDraftSize,
				round.draftedCurators.map((seat) => seat.curator).sort(),
				round.revealedScores.map((score) => score.reportThousandths),
			],
			[
				roundId,
				detailed,
				"Finalized",
				Number(view.drawnSeats),
				[...jurors].sort(),
				jurors.map(() => DETAILED_THOUSANDTHS),
			],
		);
		const level = await protocol.read.level(levelId);
		assert.deepEqual(
			detail.appealChains.map((chain) => [
				chain.chainId,
				chain.originRoundId,
				chain.levels.map((entry) => [entry.levelId, entry.positionTargetWei]),
			]),
			[[level.chainId, roundId, [[levelId, level.positionTargetWei]]]],
		);
	});

	it("folds events only up to the read block", async () => {
		const earlier = await readClaimDetail(
			local.source,
			NEWS_POOL,
			detailed,
			beforeRounds,
		);
		assert.ok(earlier);
		assert.deepEqual(
			[earlier.currentBlock, earlier.rounds, earlier.appealChains],
			[beforeRounds, [], []],
		);
		assert.deepEqual(
			earlier.claim,
			await readClaim(local.source, detailed, beforeRounds),
		);
		const latest = await readClaimDetail(local.source, NEWS_POOL, detailed);
		assert.notDeepEqual(earlier.claim, latest?.claim);
		assert.deepEqual(
			[earlier.evidence, latest?.evidence.map((item) => item.uriOrCid)],
			[[], [LATE_EVIDENCE]],
		);
	});

	it("has no detail for an unknown claim or a claim of another pool", async () => {
		assert.equal(
			await readClaimDetail(local.source, NEWS_POOL, UNKNOWN_CLAIM),
			null,
		);
		assert.equal(
			await readClaimDetail(local.source, SECOND_POOL, detailed),
			null,
		);
		const { source } = createChainSourceHandle(local.source);
		assert.equal(
			await source.getClaim(NEWS_POOL, detailed, OTHER_DEPLOYMENT),
			null,
		);
	});

	it("derives appeal level status from the read block's time, with no event to mark it", async () => {
		const assertStatus = async (expected: AppealLevelStatus) => {
			const detail = await readClaimDetail(local.source, NEWS_POOL, other);
			const [viewStatus] = await protocol.read.levelStatus(otherLevelId);
			assert.equal(detail?.appealChains[0]?.levels[0]?.levelStatus, expected);
			assert.equal(levelStatusNames[viewStatus], expected);
		};
		await assertStatus("Admitting");
		await protocol.until(
			(await protocol.read.level(otherLevelId)).admissionClosesAt,
		);
		await assertStatus("FinalNoProposal");
	});
});
