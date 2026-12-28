import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
	arbitratorAbi,
	challengeManagerAbi,
	disputePhaseNames,
} from "@truth-post/sdk/abis";
import { type Address, keccak256, parseEther, stringToHex } from "viem";
import { readClaimAdjudication } from "../src/chain/index.ts";
import {
	prepareAdvancePhase,
	prepareExecuteRuling,
	prepareFileChallenge,
	prepareGiveRuling,
	prepareSubmitEvidence,
	prepareSubmitPreChallengeEvidence,
	resolveDeploymentId,
} from "../src/index.ts";
import {
	CHAIN_SUITE,
	type LocalChain,
	startLocalChain,
} from "./chain-harness.ts";
import { driveProtocol, type Protocol } from "./chain-protocol.ts";

const BOND = parseEther("1");
const FIRST_CHALLENGE = 1n;
const SECOND_CHALLENGE = 2n;
const SETTLED_CHALLENGE = 3n;
const FINAL_RULING = "ChallengeFailed";
const NO_APPEAL_WINDOW = 0n;
const ONE_AHEAD = 1;
const UNKNOWN_CLAIM = 99n;

function evidence(name: string) {
	return { uriOrCid: name, contentHash: keccak256(stringToHex(name)) };
}

describe(
	"direct-chain challenge, dispute and evidence reads",
	CHAIN_SUITE,
	() => {
		let local: LocalChain;
		let protocol: Protocol;
		let challenged: bigint;
		let settled: bigint;
		let beforeChallenges: bigint;
		let inEvidencePhase: bigint;
		let firstChallenger: Address;
		let secondChallenger: Address;
		let author: Address;

		async function challenge(
			claimId: bigint,
			challenger: Address,
			name: string,
		) {
			const quote = await protocol.read.quoteChallenge(claimId);
			await protocol.send(
				prepareFileChallenge({
					deployment: protocol.deployment,
					claimId,
					reasonType: "Debunking",
					challengedProposition: `${name} proposition`,
					counterEvidence: evidence(`${name}:counter`),
					value:
						quote.counterStakeWei +
						quote.challengeTaxWei +
						quote.arbitrationFeeWei,
				}),
				challenger,
			);
		}

		before(async () => {
			local = await startLocalChain();
			const accounts = (await local.wallet.getAddresses()) as Address[];
			protocol = driveProtocol(local, accounts);
			const { deployment, send } = protocol;
			[author] = accounts as [Address];
			const [first, second] = protocol.participants;
			assert.ok(first && second, "anvil exposes too few accounts");
			[firstChallenger, secondChallenger] = [first, second];
			challenged = await protocol.publish("challenged", BOND);
			const elsewhere = await protocol.publish("elsewhere", BOND);
			for (const [claimId, name] of [
				[challenged, "author"],
				[elsewhere, "elsewhere"],
			] as const) {
				await send(
					prepareSubmitPreChallengeEvidence({
						deployment,
						claimId,
						evidence: evidence(name),
					}),
				);
			}
			beforeChallenges = await local.source.client.getBlockNumber();
			await challenge(challenged, firstChallenger, "first");
			await challenge(challenged, secondChallenger, "second");
			const { externalDisputeId } =
				await protocol.read.dispute(FIRST_CHALLENGE);
			await send(
				prepareSubmitEvidence({
					deployment,
					challengeId: FIRST_CHALLENGE,
					evidence: evidence("rebuttal"),
				}),
				firstChallenger,
			);
			inEvidencePhase = await local.source.client.getBlockNumber();
			await send(prepareAdvancePhase({ deployment, externalDisputeId }));
			settled = await protocol.publish("settled", BOND);
			await challenge(settled, firstChallenger, "settled");
			const ruled = {
				deployment,
				externalDisputeId: (await protocol.read.dispute(SETTLED_CHALLENGE))
					.externalDisputeId,
			};
			await send(prepareAdvancePhase(ruled));
			await send(prepareAdvancePhase(ruled));
			await send(
				prepareGiveRuling({
					...ruled,
					ruling: FINAL_RULING,
					appealWindowSeconds: NO_APPEAL_WINDOW,
				}),
			);
			await send(prepareExecuteRuling(ruled));
		});

		after(() => local.stop());

		it("lists the claim's challenges in filing order, with the queue as the views derive it", async () => {
			const { challenges } = await readClaimAdjudication(
				local.source,
				challenged,
			);
			assert.deepEqual(
				challenges.map((c) => [
					c.challengeId,
					c.challenger,
					c.status,
					c.queuePosition,
					c.linkedDisputeId,
				]),
				[
					[FIRST_CHALLENGE, firstChallenger, "Active", 0, FIRST_CHALLENGE],
					[SECOND_CHALLENGE, secondChallenger, "Queued", ONE_AHEAD, null],
				],
			);
			assert.equal(
				challenges[0]?.deploymentId,
				resolveDeploymentId(local.source.config),
			);
			assert.equal(challenges[1]?.challengedProposition, "second proposition");
		});

		it("reports a live dispute's phase from the arbitrator, not the last recorded event", async () => {
			const { client, config } = local.source;
			const { disputes } = await readClaimAdjudication(
				local.source,
				challenged,
			);
			assert.equal(disputes.length, 1);
			const [dispute] = disputes;
			assert.ok(dispute);
			const [phase] = await client.readContract({
				address: config.addresses.arbitrator,
				abi: arbitratorAbi,
				functionName: "disputePhase",
				args: [dispute.externalDisputeId],
			});
			assert.equal(dispute.phase, disputePhaseNames[phase]);
			const recorded = await client.getContractEvents({
				address: config.addresses.challengeManager,
				abi: challengeManagerAbi,
				eventName: "DisputeUpdated",
				args: { disputeId: dispute.disputeId },
				fromBlock: BigInt(config.deploymentBlock),
				strict: true,
			});
			const lastRecorded = recorded.at(-1)?.args.data.phase;
			assert.deepEqual(
				[
					lastRecorded === undefined ? null : disputePhaseNames[lastRecorded],
					dispute.phase,
				],
				["Evidence", "Commit"],
			);
			assert.deepEqual(
				[
					dispute.disputeId,
					dispute.challengeId,
					dispute.claimId,
					dispute.finalRuling,
					dispute.adjudicationSource,
				],
				[FIRST_CHALLENGE, FIRST_CHALLENGE, challenged, null, "None"],
			);
		});

		it("gathers the claim's evidence across challenges and before them, and nothing else", async () => {
			const { evidence: items } = await readClaimAdjudication(
				local.source,
				challenged,
			);
			assert.deepEqual(
				items.map((item) => [
					item.uriOrCid,
					item.challengeId,
					item.submittedBy,
				]),
				[
					["author", null, author],
					["first:counter", FIRST_CHALLENGE, firstChallenger],
					["second:counter", SECOND_CHALLENGE, secondChallenger],
					["rebuttal", FIRST_CHALLENGE, firstChallenger],
				],
			);
			assert.equal(items[0]?.contentHash, evidence("author").contentHash);
		});

		it("reports a settled challenge once, with the dispute's final ruling", async () => {
			const { challenges, disputes } = await readClaimAdjudication(
				local.source,
				settled,
			);
			assert.deepEqual(
				challenges.map((c) => [c.challengeId, c.status, c.outcome, c.source]),
				[[SETTLED_CHALLENGE, "Finalized", FINAL_RULING, "DDR"]],
			);
			assert.deepEqual(
				disputes.map((d) => [
					d.disputeId,
					d.phase,
					d.finalRuling,
					d.adjudicationSource,
				]),
				[[SETTLED_CHALLENGE, "Finalized", FINAL_RULING, "DDR"]],
			);
		});

		it("reads at the given block, and nothing for a claim without adjudication", async () => {
			const earlier = await readClaimAdjudication(
				local.source,
				challenged,
				beforeChallenges,
			);
			assert.deepEqual(
				[
					earlier.challenges,
					earlier.disputes,
					earlier.evidence.map((item) => item.uriOrCid),
				],
				[[], [], ["author"]],
			);
			const { disputes } = await readClaimAdjudication(
				local.source,
				challenged,
				inEvidencePhase,
			);
			assert.deepEqual(
				disputes.map((d) => d.phase),
				["Evidence"],
			);
			assert.deepEqual(
				await readClaimAdjudication(local.source, UNKNOWN_CLAIM),
				{
					challenges: [],
					disputes: [],
					evidence: [],
				},
			);
		});
	},
);
