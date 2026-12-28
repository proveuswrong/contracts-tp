import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { type Address, parseEther } from "viem";
import {
	readAppealEntitlement,
	readAppealPayment,
	readFeeEntitlement,
	readFeePayment,
} from "../src/chain/index.ts";
import {
	fundingResult,
	prepareCollectContribution,
	prepareFund,
	prepareSetAppealReceivingAddress,
	prepareSetFeeReceivingAddress,
	prepareSettleCommittee,
	resolveDeploymentId,
} from "../src/index.ts";
import {
	CHAIN_SUITE,
	type LocalChain,
	startLocalChain,
} from "./chain-harness.ts";
import { driveProtocol } from "./chain-protocol.ts";

const BOND = parseEther("1");
const RULED_THOUSANDTHS = 500;
const CONTESTED_HUNDREDTHS = 80;
const PARTIAL_FUNDING_DIVISOR = 2n;
const COMMITTEE_PASSES = 2n;
const ABSENT_CONTRIBUTION = 2n;
const ONE_BLOCK = 1n;

describe("direct-chain entitlement reads", CHAIN_SUITE, () => {
	let local: LocalChain;
	let backer: Address;
	let backerReceiver: Address;
	let juror: Address;
	let jurorReceiver: Address;
	let bystander: Address;
	let contributionId: bigint;
	let contributedWei: bigint;
	const blocks = { locked: 0n, refunded: 0n, collected: 0n };

	before(async () => {
		local = await startLocalChain();
		const accounts = (await local.wallet.getAddresses()) as Address[];
		const protocol = driveProtocol(local, accounts);
		const { deployment, read, send, until } = protocol;
		const [first, second, third, fourth] = protocol.participants;
		assert.ok(
			first && second && third && fourth,
			"anvil exposes too few accounts",
		);
		[backer, backerReceiver, bystander, jurorReceiver] = [
			first,
			second,
			third,
			fourth,
		];
		await protocol.stakeCurators();
		const claimId = await protocol.publish("entitled", BOND);
		const { roundId, jurors, levelId } = await protocol.runOrdinaryRound(
			claimId,
			RULED_THOUSANDTHS,
		);
		juror = jurors[0] as Address;
		await send(
			prepareSetFeeReceivingAddress({ deployment, receiver: jurorReceiver }),
			juror,
		);
		await send(
			prepareSetAppealReceivingAddress({
				deployment,
				receiver: backerReceiver,
			}),
			backer,
		);
		const level = await read.level(levelId);
		contributedWei = level.positionTargetWei / PARTIAL_FUNDING_DIVISOR;
		const funded = await send(
			prepareFund({
				deployment,
				levelId,
				proposalHundredths: CONTESTED_HUNDREDTHS,
				value: contributedWei,
			}),
			backer,
		);
		const accepted = fundingResult(deployment, funded, backer);
		assert.ok(accepted);
		contributionId = accepted.contributionId;
		blocks.locked = funded.blockNumber;
		await until((await read.level(levelId)).fundingClosesAt);
		await send(
			prepareSettleCommittee({
				deployment,
				roundId,
				maxCurators: COMMITTEE_PASSES * BigInt(jurors.length),
			}),
		);
		blocks.refunded = await local.source.client.getBlockNumber();
		blocks.collected = (
			await send(
				prepareCollectContribution({ deployment, contributionId }),
				backer,
			)
		).blockNumber;
	});

	after(() => local.stop());

	it("shows a locked contribution as a payment but not yet an entitlement", async () => {
		assert.deepEqual(
			await readAppealPayment(local.source, contributionId, blocks.locked),
			{
				contributionId,
				owner: backer,
				currentReceiver: backerReceiver,
				status: "Locked",
				amountWei: 0n,
				collected: false,
			},
		);
		assert.equal(
			await readAppealEntitlement(local.source, contributionId, blocks.locked),
			null,
		);
		assert.equal(
			await readAppealPayment(local.source, ABSENT_CONTRIBUTION),
			null,
		);
		assert.equal(
			await readAppealEntitlement(local.source, ABSENT_CONTRIBUTION),
			null,
		);
	});

	it("turns a refunded contribution into a claimable entitlement, then a claimed one", async () => {
		const refund = {
			deploymentId: resolveDeploymentId(local.source.config),
			entitlementId: `appeal-contribution:${String(contributionId)}`,
			kind: "EthAppealRefund",
			asset: "ETH",
			owner: backer,
			currentReceiver: backerReceiver,
			amount: contributedWei,
			claimable: true,
			claimed: false,
			sourceId: `contribution:${String(contributionId)}`,
		};
		assert.deepEqual(
			await readAppealEntitlement(
				local.source,
				contributionId,
				blocks.refunded,
			),
			refund,
		);
		assert.deepEqual(
			await readAppealEntitlement(
				local.source,
				contributionId,
				blocks.collected,
			),
			{
				...refund,
				claimable: false,
				claimed: true,
			},
		);
	});

	it("reports jury fees owed to any owner, with null entitlement when nothing is owed", async () => {
		const owed = await readFeePayment(local.source, juror, blocks.refunded);
		assert.equal(owed.currentReceiver, jurorReceiver);
		assert.ok(owed.amountWei > 0n);
		const key = juror.toLowerCase();
		assert.deepEqual(
			await readFeeEntitlement(local.source, juror, blocks.refunded),
			{
				deploymentId: resolveDeploymentId(local.source.config),
				entitlementId: `eth-jury-fee:${key}`,
				kind: "EthJuryFee",
				asset: "ETH",
				owner: juror,
				currentReceiver: jurorReceiver,
				amount: owed.amountWei,
				claimable: true,
				claimed: false,
				sourceId: `budget:${key}`,
			},
		);
		assert.deepEqual(await readFeePayment(local.source, bystander), {
			owner: bystander,
			currentReceiver: bystander,
			amountWei: 0n,
		});
		assert.equal(await readFeeEntitlement(local.source, bystander), null);
		const beforeDeployment =
			BigInt(local.source.config.deploymentBlock) - ONE_BLOCK;
		assert.deepEqual(
			await readFeePayment(local.source, juror, beforeDeployment),
			{
				owner: juror,
				currentReceiver: juror,
				amountWei: 0n,
			},
		);
		assert.equal(
			await readAppealPayment(local.source, contributionId, beforeDeployment),
			null,
		);
	});
});
