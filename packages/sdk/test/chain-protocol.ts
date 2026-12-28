import assert from "node:assert/strict";
import {
	type Address,
	keccak256,
	slice,
	stringToHex,
	type TransactionReceipt,
} from "viem";
import {
	computeCommitmentHash,
	createContractReads,
	type PreparedCall,
	prepareApprove,
	prepareCommit,
	prepareComplete,
	prepareCreateClaim,
	prepareDeposit,
	prepareDraft,
	prepareMint,
	prepareProcessDue,
	prepareReveal,
	prepareTopUp,
} from "../src/index.ts";
import { articleContent, type LocalChain, NEWS_POOL } from "./chain-harness.ts";

const SEATS_PER_CURATOR = 200n;
const SELECTOR_BYTES = 4;
const CURATOR_COUNT = 6;
const FIRST_CURATOR_INDEX = 1;
const ONE_ITEM = 1n;
const NOT_OPENED = 0n;

export type Protocol = ReturnType<typeof driveProtocol>;

/**
 * Drives the deployed protocol through its public calls, as its users would: the first anvil
 * account deploys, the next ones curate, and the rest are `participants` free for any other role.
 */
export function driveProtocol(local: LocalChain, accounts: readonly Address[]) {
	const { client, config: deployment } = local.source;
	const read = createContractReads({ publicClient: client, deployment });
	const curators = accounts.slice(
		FIRST_CURATOR_INDEX,
		FIRST_CURATOR_INDEX + CURATOR_COUNT,
	);
	const participants = accounts.slice(FIRST_CURATOR_INDEX + CURATOR_COUNT);
	const [deployer] = accounts;
	assert.ok(
		deployer && curators.length === CURATOR_COUNT,
		"anvil exposes too few accounts",
	);

	async function mine() {
		await client.request({ method: "evm_mine" } as never);
	}

	/** Mines a fresh block first: anvil estimates gas on the latest block, which undercounts first writes of a new block. */
	async function send(
		call: PreparedCall,
		account: Address = deployer as Address,
	): Promise<TransactionReceipt> {
		await mine();
		const hash = await local.wallet.sendTransaction({
			account,
			chain: null,
			to: call.address,
			data: call.data,
			value: call.value,
		});
		const receipt = await client.waitForTransactionReceipt({ hash });
		assert.equal(
			receipt.status,
			"success",
			slice(call.data, 0, SELECTOR_BYTES),
		);
		return receipt;
	}

	async function until(timestamp: bigint) {
		const { timestamp: now } = await client.getBlock();
		if (now >= timestamp) return;
		await client.request({
			method: "evm_setNextBlockTimestamp",
			params: [`0x${timestamp.toString(16)}`],
		} as never);
		await mine();
	}

	async function stakeCurators() {
		const { relevance } = (await read.pool(NEWS_POOL)).config;
		const amount = relevance.seatSize * SEATS_PER_CURATOR;
		const spender = deployment.addresses.stakeLedger;
		await send(
			prepareTopUp({
				deployment,
				poolId: NEWS_POOL,
				value: relevance.ethFeePerSeatWei * BigInt(relevance.roundTargetSize),
			}),
		);
		for (const curator of curators) {
			await send(prepareMint({ deployment, to: curator, amount }));
			await send(prepareApprove({ deployment, spender, amount }), curator);
			await send(
				prepareDeposit({ deployment, poolId: NEWS_POOL, amount }),
				curator,
			);
		}
	}

	async function article(manifest: string) {
		return articleContent(manifest, (await read.pool(NEWS_POOL)).config);
	}

	async function publish(manifest: string, value: bigint) {
		await send(
			prepareCreateClaim({
				deployment,
				poolId: NEWS_POOL,
				content: await article(manifest),
				value,
			}),
		);
		return read.claimCount();
	}

	/** Opens, drafts, commits, reveals and completes the ordinary round of `claimId`, every juror reporting `reportThousandths`. */
	async function runOrdinaryRound(claimId: bigint, reportThousandths: number) {
		await send(
			prepareProcessDue({ deployment, poolId: NEWS_POOL, maxItems: ONE_ITEM }),
		);
		const roundId = await read.activeOrdinaryRound(NEWS_POOL, claimId);
		assert.notEqual(roundId, NOT_OPENED, "the ordinary round did not open");
		await send(prepareDraft({ deployment, roundId }));
		const jurors = await read.draftedCurators(roundId);
		const salt = (curator: Address) =>
			keccak256(stringToHex(`${String(roundId)}/${curator}`));
		for (const curator of jurors) {
			const commitment = computeCommitmentHash({
				chainId: deployment.chainId,
				engine: deployment.addresses.relevanceEngine,
				roundId,
				curator,
				reportThousandths,
				salt: salt(curator),
			});
			await send(prepareCommit({ deployment, roundId, commitment }), curator);
		}
		await until((await read.round(roundId)).timetable.commitDeadline);
		for (const curator of jurors) {
			await send(
				prepareReveal({
					deployment,
					roundId,
					reportThousandths,
					salt: salt(curator),
				}),
				curator,
			);
		}
		await until((await read.round(roundId)).timetable.proofCutoff);
		await send(prepareComplete({ deployment, roundId }));
		return { roundId, jurors, levelId: await read.levelReferencing(roundId) };
	}

	return {
		deployment,
		read,
		curators,
		participants,
		mine,
		send,
		until,
		stakeCurators,
		article,
		publish,
		runOrdinaryRound,
	};
}
