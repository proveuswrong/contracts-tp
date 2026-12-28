import assert from "node:assert/strict";
import * as sdk from "@truth-post/sdk";
import {
	cancelReasonCode,
	levelStatusCode,
	roundKindCode,
	roundStatusCode,
	scoreOriginCode,
} from "@truth-post/sdk/abis";
import {
	type Address,
	keccak256,
	stringToHex,
	type TransactionReceipt,
} from "viem";
import {
	appealedStory,
	appealPositions,
	appealRound,
	type RoundStory,
	reportThousandths,
	roundStories,
} from "../../fixtures/scenario/rounds.ts";
import { getSyntheticAccount, SYNTHETIC_ACCOUNTS } from "../stack-config.ts";

type Reads = ReturnType<typeof sdk.createContractReads>;
export type RoundContext = {
	deployment: sdk.DeploymentConfig;
	poolId: bigint;
	read: Reads;
	send: (
		call: sdk.PreparedCall,
		account?: Address,
	) => Promise<TransactionReceipt>;
	until: (deadline: bigint) => Promise<void>;
	mine: () => Promise<void>;
	publish: (key: RoundStory) => Promise<bigint>;
	amend: () => Promise<void>;
};

const storyKeys = Object.keys(roundStories) as RoundStory[];
export const roundKeys = [...storyKeys, appealRound] as const;
export type RoundKey = (typeof roundKeys)[number];
const unissued = ["commit", "reveal", "proof", "quorumFailure"] as const;
type Issued = Exclude<RoundKey, (typeof unissued)[number]>;
export const levelKeys = roundKeys.filter(
	(key): key is Issued => !(unissued as readonly string[]).includes(key),
);
type Funded = keyof typeof appealPositions;
export type ContributionKey = {
	[K in Funded]: `${K}:${BackerOf<K>}`;
}[Funded];
type BackerOf<K extends Funded> = (typeof appealPositions)[K][number]["backer"];
const contributionKey = <K extends Funded>(key: K, backer: BackerOf<K>) =>
	`${key}:${backer}` as ContributionKey;
const fundedKeys = Object.keys(appealPositions) as Funded[];
export const contributionKeys = fundedKeys.flatMap((key) =>
	appealPositions[key].map(({ backer }) => contributionKey(key, backer)),
);

export type AssessmentIds = {
	roundIds: Record<RoundKey, string>;
	levelIds: Record<Issued, string>;
	contributionIds: Record<ContributionKey, string>;
};
export type RoundManifest = AssessmentIds & {
	claimIds: Record<RoundStory, string>;
};

const curators = SYNTHETIC_ACCOUNTS.filter(({ role }) => role === "curator");
const reporter = getSyntheticAccount("reporterMarco").address;
const SEATS_PER_CURATOR = 200n;
const PARTIAL_FUNDING_DIVISOR = 2n;
const COMMITTEE_PASSES = 2n;
const storyOf = (key: RoundKey): RoundStory =>
	key === appealRound ? appealedStory : key;

function saltFor(key: RoundKey, roundId: bigint, curator: Address) {
	return keccak256(stringToHex(`${key}/${roundId}/${curator}`));
}

export async function seedRounds(
	context: RoundContext,
): Promise<AssessmentIds> {
	const { deployment, poolId, read, send, until, mine } = context;
	const params = (await read.pool(poolId)).config.relevance;
	const claimIds = {} as Record<RoundStory, bigint>;
	const roundIds = {} as Record<RoundKey, bigint>;
	const levelIds = {} as Record<Issued, bigint>;
	const contributionIds = {} as Record<ContributionKey, bigint>;
	const round = (key: RoundKey) => read.round(roundIds[key]);
	const level = (key: Issued) => read.level(levelIds[key]);

	await send(
		sdk.prepareTopUp({
			deployment,
			poolId,
			value:
				params.ethFeePerSeatWei *
				BigInt(params.roundTargetSize) *
				BigInt(storyKeys.length),
		}),
	);
	const stake = params.seatSize * SEATS_PER_CURATOR;
	const spender = deployment.addresses.stakeLedger;
	for (const { address } of curators) {
		await send(sdk.prepareMint({ deployment, to: address, amount: stake }));
		await send(
			sdk.prepareApprove({ deployment, spender, amount: stake }),
			address,
		);
		await send(
			sdk.prepareDeposit({ deployment, poolId, amount: stake }),
			address,
		);
	}

	async function draft(key: RoundKey) {
		await mine();
		await send(sdk.prepareDraft({ deployment, roundId: roundIds[key] }));
	}
	async function open(keys: readonly RoundStory[]) {
		for (const key of keys) claimIds[key] = await context.publish(key);
		const maxItems = BigInt(keys.length);
		await send(sdk.prepareProcessDue({ deployment, poolId, maxItems }));
		for (const key of keys) {
			roundIds[key] = await read.activeOrdinaryRound(poolId, claimIds[key]);
			assert(roundIds[key] > 0n, `${key} round did not open`);
			await draft(key);
		}
	}
	async function eachSeat(
		key: RoundKey,
		act: (opening: {
			roundId: bigint;
			curator: Address;
			reportThousandths: number;
			salt: `0x${string}`;
		}) => Promise<unknown>,
	) {
		const roundId = roundIds[key];
		const report: number =
			reportThousandths[key as keyof typeof reportThousandths];
		for (const curator of await read.draftedCurators(roundId)) {
			const salt = saltFor(key, roundId, curator);
			await act({ roundId, curator, reportThousandths: report, salt });
		}
	}
	const commitAll = (key: RoundKey) =>
		eachSeat(key, ({ curator, ...opening }) =>
			send(
				sdk.prepareCommit({
					deployment,
					roundId: opening.roundId,
					commitment: sdk.computeCommitmentHash({
						chainId: deployment.chainId,
						engine: deployment.addresses.relevanceEngine,
						curator,
						...opening,
					}),
				}),
				curator,
			),
		);
	const revealAll = (key: RoundKey) =>
		eachSeat(key, ({ curator, ...opening }) =>
			send(sdk.prepareReveal({ deployment, ...opening }), curator),
		);
	async function complete(key: RoundKey) {
		await until((await round(key)).timetable.proofCutoff);
		await send(sdk.prepareComplete({ deployment, roundId: roundIds[key] }));
		if ((levelKeys as readonly RoundKey[]).includes(key)) {
			levelIds[key as Issued] = await read.levelReferencing(roundIds[key]);
		}
	}
	async function fund(key: Funded) {
		const { positionTargetWei } = await level(key);
		for (const { backer, proposalHundredths, full } of appealPositions[key]) {
			const account = getSyntheticAccount(backer).address;
			const value = full
				? positionTargetWei
				: positionTargetWei / PARTIAL_FUNDING_DIVISOR;
			const levelId = levelIds[key];
			const receipt = await send(
				sdk.prepareFund({ deployment, levelId, proposalHundredths, value }),
				account,
			);
			const accepted = sdk.fundingResult(deployment, receipt, account);
			assert(accepted, `${key} contribution by ${backer}`);
			contributionIds[contributionKey(key, backer)] = accepted.contributionId;
		}
	}
	async function settleCommittee(key: RoundKey) {
		const drafted = await read.draftedCurators(roundIds[key]);
		const maxCurators = COMMITTEE_PASSES * BigInt(drafted.length);
		await send(
			sdk.prepareSettleCommittee({
				deployment,
				roundId: roundIds[key],
				maxCurators,
			}),
		);
	}

	const mature = [
		"adoptedScore",
		"challengeFailed",
		"frontPage",
		"routine",
		"zeroScore",
		"quorumFailure",
		"provenLeak",
		"forfeiture",
		"settled",
	] as const satisfies readonly RoundStory[];
	await open(mature);
	const revealing = mature.filter((key) => key !== "quorumFailure");
	for (const key of revealing) await commitAll(key);
	const [accused] = await read.draftedCurators(roundIds.provenLeak);
	assert(accused, "Leak round drafted nobody");
	await send(
		sdk.prepareReportLeakOpenly({
			deployment,
			roundId: roundIds.provenLeak,
			accused,
			reportThousandths: reportThousandths.provenLeak,
			salt: saltFor("provenLeak", roundIds.provenLeak, accused),
		}),
		reporter,
	);
	for (const key of revealing) {
		await until((await round(key)).timetable.commitDeadline);
		await revealAll(key);
	}
	for (const key of mature) await complete(key);
	await fund("forfeiture");
	await fund(appealedStory);
	await send(
		sdk.prepareSettleSeats({
			deployment,
			roundId: roundIds.provenLeak,
			curators: [accused],
		}),
	);

	const contested = await level(appealedStory);
	await until(contested.admissionClosesAt);
	await send(
		sdk.prepareTopUp({ deployment, poolId, value: contested.feeCeilingWei }),
	);
	await send(
		sdk.prepareCommitAppealJury({
			deployment,
			levelId: levelIds[appealedStory],
		}),
	);
	const { juryId } = await level(appealedStory);
	roundIds[appealRound] = await read.currentAttempt(juryId);
	await draft(appealRound);
	await commitAll(appealRound);
	await until((await round(appealRound)).timetable.commitDeadline);
	await revealAll(appealRound);
	await complete(appealRound);
	await until((await level(appealRound)).admissionClosesAt);
	await send(
		sdk.prepareSettleLevel({ deployment, levelId: levelIds[appealedStory] }),
	);
	for (const { backer } of appealPositions[appealedStory]) {
		const contributionId =
			contributionIds[contributionKey(appealedStory, backer)];
		await send(
			sdk.prepareCollectContribution({ deployment, contributionId }),
			getSyntheticAccount(backer).address,
		);
	}
	await settleCommittee(appealRound);
	await settleCommittee(appealedStory);

	await open(["funding", "amended"]);
	await commitAll("funding");
	await commitAll("amended");
	await until((await round("funding")).timetable.commitDeadline);
	await revealAll("funding");
	await revealAll("amended");
	await open(["admission"]);
	await commitAll("admission");
	await until((await round("admission")).timetable.commitDeadline);
	await revealAll("admission");
	await open(["proof"]);
	await commitAll("proof");
	await until((await round("proof")).timetable.commitDeadline);
	await complete("funding");
	await complete("amended");
	await fund("funding");
	await fund("amended");
	await revealAll("proof");
	await open(["reveal"]);
	await commitAll("reveal");
	await until((await round("reveal")).timetable.commitDeadline);
	await complete("admission");
	await fund("admission");
	await revealAll("reveal");
	await open(["commit"]);
	await context.amend();

	const ids = {
		roundIds: stringify(roundIds),
		levelIds: stringify(levelIds),
		contributionIds: stringify(contributionIds),
	};
	return ids;
}

function stringify<K extends string>(ids: Record<K, bigint>) {
	return Object.fromEntries(
		Object.entries<bigint>(ids).map(([key, id]) => [key, String(id)]),
	) as Record<K, string>;
}

/**
 * Reads every seeded relevance and appeal state back from the contracts. The commit, reveal, proof,
 * admission and funding states hold only until their windows close: without `chainTime` (a fresh
 * seed) each is asserted exactly; with it, a state whose window has closed by then is checked only
 * through its recorded facts.
 */
export async function verifyRounds(
	read: Reads,
	manifest: RoundManifest,
	chainTime?: bigint,
) {
	const roundId = (key: RoundKey) => BigInt(manifest.roundIds[key]);
	const levelId = (key: Issued) => BigInt(manifest.levelIds[key]);
	const claimId = (key: RoundKey) => BigInt(manifest.claimIds[storyOf(key)]);
	const round = (key: RoundKey) => read.round(roundId(key));
	const level = (key: Issued) => read.level(levelId(key));
	const status = async (key: Issued) =>
		(await read.levelStatus(levelId(key)))[0];
	const score = (key: RoundKey) => read.relevanceScore(claimId(key));
	const position = async (key: Funded) => {
		const [{ proposalHundredths }] = appealPositions[key];
		return read.position(
			await read.positionOf(levelId(key), proposalHundredths),
		);
	};

	for (const key of roundKeys) {
		const r = await round(key);
		const [claim] = await read.claim(claimId(key));
		assert.equal(r.itemId, claimId(key), key);
		assert.equal(r.poolId, claim.poolId, key);
		assert.equal(
			r.kind,
			key === appealRound ? roundKindCode.Appeal : roundKindCode.Ordinary,
		);
		assert(r.drawnSeats > 0n, `${key} drafted`);
		if ((levelKeys as readonly RoundKey[]).includes(key)) {
			assert.equal(r.status, roundStatusCode.Finalized, key);
			assert.equal(
				await read.levelReferencing(roundId(key)),
				levelId(key as Issued),
			);
			assert.equal(r.aggregate.validSeats, r.drawnSeats, key);
		}
	}
	assert.equal((await round(appealRound)).levelId, levelId(appealedStory));

	const scored = [
		"adoptedScore",
		"frontPage",
		"routine",
		"zeroScore",
		"provenLeak",
	] as const;
	for (const key of scored) {
		const r = await round(key);
		const s = await score(key);
		assert.equal(await status(key), levelStatusCode.FinalNoProposal, key);
		assert.equal(s.origin, scoreOriginCode.JuryRuling, key);
		assert.equal(s.sourceId, roundId(key), key);
		assert.equal(
			s.numerator,
			BigInt(reportThousandths[key]) * r.aggregate.validSeats,
			key,
		);
		assert.equal(
			s.denominator,
			BigInt(sdk.REPORT_GRID) * r.aggregate.validSeats,
		);
	}
	assert.equal((await score("zeroScore")).numerator, 0n);
	const leaked = await Promise.all(
		(await read.draftedCurators(roundId("provenLeak"))).map((curator) =>
			read.seat(roundId("provenLeak"), curator),
		),
	);
	assert(
		leaked.some(
			(seat) => seat.leakReporter === reporter && seat.leakRegistrationSeq > 0n,
		),
		"Missing proven leak",
	);

	const failed = await round("quorumFailure");
	assert.equal(failed.status, roundStatusCode.Cancelled);
	assert.equal(failed.cancelReason, cancelReasonCode.QuorumFailed);
	assert.equal(failed.aggregate.validSeats, 0n);
	assert.equal(await read.levelReferencing(roundId("quorumFailure")), 0n);
	assert.equal((await score("quorumFailure")).origin, scoreOriginCode.None);

	const [forfeited] = appealPositions.forfeiture;
	const forfeiture = await score("forfeiture");
	assert.equal(await status("forfeiture"), levelStatusCode.FinalForfeiture);
	assert.equal(forfeiture.origin, scoreOriginCode.Forfeiture);
	assert.equal(forfeiture.numerator, BigInt(forfeited.proposalHundredths));
	assert.equal(forfeiture.denominator, BigInt(sdk.PROPOSAL_GRID));

	const contested = await level(appealedStory);
	const appealed = await round(appealRound);
	const settledScore = await score(appealedStory);
	assert(contested.settled, "Contested level settled");
	assert.equal(contested.nextLevelId, levelId(appealRound));
	assert.equal(await status(appealedStory), levelStatusCode.Adjudicated);
	assert.equal(await status(appealRound), levelStatusCode.FinalNoProposal);
	assert.equal(settledScore.origin, scoreOriginCode.JuryRuling);
	assert.equal(settledScore.sourceId, roundId(appealRound));
	assert.equal(
		settledScore.numerator,
		BigInt(reportThousandths[appealRound]) * appealed.aggregate.validSeats,
	);
	for (const key of [appealedStory, appealRound] as const) {
		assert((await round(key)).committeeDone, `${key} committee settled`);
	}
	for (const { backer } of appealPositions[appealedStory]) {
		const id = BigInt(
			manifest.contributionIds[contributionKey(appealedStory, backer)],
		);
		const paid = await read.contributionEntitlement(id);
		assert.equal(paid.kind, "Payout", backer);
		assert(paid.collected && paid.amountWei > 0n, `${backer} collected`);
	}

	const amended = await round("amended");
	const [current] = await read.claim(claimId("amended"));
	assert.equal(current.currentRevision, amended.target.revision + 1);
	assert.equal((await score("amended")).origin, scoreOriginCode.None);

	const commit = await round("commit");
	const reveal = await round("reveal");
	const proof = await round("proof");
	for (const curator of await read.draftedCurators(roundId("commit"))) {
		assert.equal(
			BigInt((await read.seat(roundId("commit"), curator)).commitment),
			0n,
		);
	}
	for (const r of [reveal, proof]) {
		assert.equal(r.aggregate.validSeats, r.drawnSeats);
	}
	for (const key of ["admission", "funding", "amended"] as const) {
		const { fundedWei } = await position(key);
		assert(
			fundedWei > 0n && fundedWei < (await level(key)).positionTargetWei,
			key,
		);
	}
	const live = async (end: bigint, check: () => Promise<void>) => {
		if (chainTime === undefined || chainTime < end) await check();
	};
	await live(commit.timetable.commitDeadline, async () => {
		assert.equal(commit.status, roundStatusCode.CommitOpen);
	});
	await live(reveal.timetable.revealDeadline, async () => {
		assert.equal(reveal.status, roundStatusCode.RevealOpen);
		assert.equal(reveal.timetable.completedAt, 0n);
	});
	await live(proof.timetable.proofCutoff, async () => {
		assert.equal(proof.status, roundStatusCode.Scoring);
		assert.equal(proof.timetable.completedAt, 0n);
		for (const key of ["commit", "reveal", "proof"] as const) {
			const { poolId } = await round(key);
			assert.equal(
				await read.activeOrdinaryRound(poolId, claimId(key)),
				roundId(key),
			);
		}
	});
	await live((await level("admission")).admissionClosesAt, async () => {
		assert.equal(await status("admission"), levelStatusCode.Admitting);
	});
	for (const key of ["funding", "amended"] as const) {
		await live((await level(key)).fundingClosesAt, async () => {
			assert.equal(await status(key), levelStatusCode.AwaitingFundingOutcomes);
		});
	}
}
