import {
	prepareComplete,
	prepareDraft,
	prepareProcessDue,
	prepareRetryJury,
	prepareSettleCommittee,
	prepareSettleSeats,
	prepareWake,
	RELEVANCE_QUORUM_DENOMINATOR,
	RELEVANCE_QUORUM_NUMERATOR,
	type RelevanceRound,
	roundResult,
} from "@truth-post/sdk";
import { isAddressEqual } from "viem";
import { claimPath, roundPath } from "../routes.ts";
import { Link, type SlotProps } from "../shell/index.ts";
import { EthAmount, Hash, Section, Time } from "../ui/index.ts";
import { useWallet } from "../wallet/Wallet.tsx";
import { LeakReport } from "./Leaks.tsx";
import { Payment } from "./Payments.tsx";
import { Action, useActions, useContract } from "./Transaction.tsx";
import { Voting } from "./Voting.tsx";
import { roundStep } from "./windows.ts";

const quorum = new Intl.NumberFormat("en", { style: "percent" }).format(
	Number(RELEVANCE_QUORUM_NUMERATOR) / Number(RELEVANCE_QUORUM_DENOMINATOR),
);
const outcome =
	(deployment: Parameters<typeof roundResult>[0]) =>
	(receipt: Parameters<typeof roundResult>[1]) => {
		const event = roundResult(deployment, receipt);
		switch (event?.eventName) {
			case "RoundOpened": {
				const { poolId, itemId, roundId } = event.args;
				return (
					<p>
						<Link to={roundPath(poolId, itemId, roundId)}>
							Round #{String(roundId)}
						</Link>{" "}
						scheduled. Draft when randomness is available.
					</p>
				);
			}
			case "RoundDrafted":
				return (
					<p>
						{String(event.args.drawnSeats)} seats drawn. Check your assignment
						and commit before <Time seconds={event.args.commitDeadline} />.
					</p>
				);
			case "RoundCancelled":
				return (
					<p>
						The attempt was cancelled without a ruling. See the round for the
						reason and remaining seat obligations.
					</p>
				);
			case "RulingIssued":
				return (
					<p>
						The jury issued a ruling with {String(event.args.validSeats)} valid
						seats. <EthAmount wei={event.args.feeWei} /> in service fees earned.
						Settle seats next.
					</p>
				);
			case "CommitteeSettled":
				return <p>The committee is fully settled.</p>;
			default:
				return (
					<p>
						No change of round status was logged. Refresh to check whether more
						work remains.
					</p>
				);
		}
	};

const queueBatch = 1n;
const noRetry = 0n;

export function RequeueClaim({ detail }: SlotProps["claim.actions"]) {
	const { poolId, claimId } = detail.claim;
	const state = useContract(`wake:${poolId}:${claimId}`, (reads) =>
		reads.canWake(poolId, claimId),
	);
	if (state?.error)
		return <p role="alert">Cannot check claim eligibility. {state.error}</p>;
	if (!state?.data) return null;
	return (
		<Section title="Claim eligibility" level={3}>
			<Action
				label="Requeue claim"
				build={({ deployment }) => ({
					call: prepareWake({ deployment, poolId, itemId: claimId }),
					review: (
						<p>
							Return claim #{String(claimId)} to the queue at its original due
							time if it is still eligible. This reserves no fees. An appeal
							hold can delay the next round.
						</p>
					),
					result:
						"Eligibility checked. If still eligible, the claim is back in the due queue.",
				})}
			/>
		</Section>
	);
}

export function Schedule({ pool }: SlotProps["pool.actions"]) {
	const { poolId } = pool;
	const { now } = useActions();
	const state = useContract(`schedule:${poolId}`, (reads) =>
		reads.dueHead(poolId),
	);
	if (state?.error)
		return <p role="alert">Cannot check the round queue. {state.error}</p>;
	if (!state?.data || now === undefined) return null;
	const [exists, itemId, at] = state.data;
	if (!exists) return null;
	return (
		<Section title="Ordinary rounds" level={3}>
			<p>
				Next in {pool.name}:{" "}
				<Link to={claimPath(poolId, itemId)}>claim #{String(itemId)}</Link>, due{" "}
				<Time seconds={at} />.
			</p>
			{now >= at && (
				<Action
					label="Schedule due round"
					build={({ deployment }) => ({
						call: prepareProcessDue({
							deployment,
							poolId,
							maxItems: queueBatch,
						}),
						review: (
							<p>
								Process up to {String(queueBatch)} item(s) at the front of{" "}
								{pool.name}’s queue at inclusion, currently claim #
								{String(itemId)}. An eligible claim reserves{" "}
								<EthAmount wei={pool.roundRewardFloorWei} /> from the pool for
								jury service. If the budget falls short, ordinary rounds pause
								until a credit covers it. Later items cannot skip ahead.
								Ineligible or held claims can be deferred.
							</p>
						),
						result: outcome(deployment),
					})}
				/>
			)}
		</Section>
	);
}

function Retry({ round }: { round: RelevanceRound }) {
	const { roundId } = round;
	const { now } = useActions();
	const state = useContract(`retry:${roundId}`, async (reads) => {
		const { juryId } = await reads.round(roundId);
		const [current, at] = await Promise.all([
			reads.currentAttempt(juryId),
			reads.retryAvailableAt(juryId),
		]);
		return { juryId, current, at };
	});
	if (state?.error) return <p role="alert">{state.error}</p>;
	if (!state?.data || state.data.current !== roundId || now === undefined)
		return null;
	const { juryId, at } = state.data;
	if (at === noRetry) return null;
	if (now < at)
		return (
			<p>
				Jury retry available from <Time seconds={at} />.
			</p>
		);
	return (
		<Action
			label="Retry appeal jury"
			build={({ deployment }) => ({
				call: prepareRetryJury({ deployment, juryId }),
				review: (
					<p>
						Schedule a new attempt for jury #{String(juryId)}. The contested
						principal and jury fee reserve stay committed. A fresh snapshot
						determines the next draw.
					</p>
				),
				result: outcome(deployment),
			})}
		/>
	);
}

const settlementBatch = 12;
function Settlement({ round }: { round: RelevanceRound }) {
	const { roundId, settlements, draftedCurators } = round;
	const { account } = useWallet();
	const issued = round.status === "Finalized";
	const reference = useContract(
		issued ? `committee:${roundId}` : undefined,
		async (reads) => {
			const [[final, referenceId], { committeeCursor, committeeDone }] =
				await Promise.all([
					reads.committeeReference(roundId),
					reads.round(roundId),
				]);
			return { final, referenceId, committeeCursor, committeeDone };
		},
	);
	const settled = new Set(settlements.map((s) => s.curator.toLowerCase()));
	const pending = draftedCurators
		.map((s) => s.curator)
		.filter((curator) => !settled.has(curator.toLowerCase()))
		.slice(0, settlementBatch);
	const { final, referenceId, committeeDone, committeeCursor } =
		reference?.data ?? {};
	return (
		<div className="stack">
			{!issued && round.isAppeal && <Retry round={round} />}
			{!committeeDone && pending.length > 0 && (
				<Action
					label="Settle seats"
					build={({ deployment }) => ({
						call: prepareSettleSeats({
							deployment,
							roundId,
							curators: pending,
						}),
						review: (
							<>
								<p>
									Round #{String(roundId)} · Settle up to {pending.length}{" "}
									curators. Non-participants forfeit surviving locks to the
									pool. Proven leak penalties go to the winning reporters.
								</p>
								<p>
									{issued
										? "Timely revealers earn service fees, diverted to reporters for proven leaks. Revealer locks remain until grading."
										: "No ruling and no service fees. Timely revealers recover surviving locks."}
								</p>
							</>
						),
						result:
							"The selected seats were processed. Continue with any remaining curators.",
					})}
				/>
			)}
			{reference?.error && (
				<p role="alert">Cannot verify chain finality. {reference.error}</p>
			)}
			{final === false && (
				<p>
					Coherence penalties and rewards wait until the appeal chain is final.
				</p>
			)}
			{committeeDone && <p>Committee grading and distribution are complete.</p>}
			{final && !committeeDone && (
				<>
					<p>
						Grading and distribution entries processed:{" "}
						{String(committeeCursor)}.
					</p>
					<Action
						label="Settle committee"
						build={({ deployment }) => ({
							call: prepareSettleCommittee({
								deployment,
								roundId,
								maxCurators: BigInt(settlementBatch),
							}),
							review: (
								<p>
									Grade round #{String(roundId)} against reference round #
									{String(referenceId)}. Unsettled seats settle first. Distance
									penalties can consume the entire remaining lock. A second pass
									pays coherent curators by seat weight. The pool receives
									rounding residue or all penalties if no one is coherent.
									Process up to {settlementBatch} entries now.
								</p>
							),
							result: outcome(deployment),
						})}
					/>
				</>
			)}
			{settlements.length > 0 && (
				<details>
					<summary>Curator outcomes ({settlements.length})</summary>
					<p>
						Utility amounts below are in the token’s smallest units. Fee credits
						are separate.
					</p>
					{settlements.map((s) => (
						<div key={s.curator}>
							<Hash value={s.curator} full />
							<p>
								Service fee: <EthAmount wei={s.ethFeeWei} />
								{s.ethFeeWei > 0n && (
									<>
										{" "}
										to <Hash value={s.feeRecipient} />
									</>
								)}
							</p>
							<p>
								Non-participation: {String(s.nonParticipationSlashedTokens)} ·
								Leak: {String(s.leakConfiscatedTokens)} · Distance:{" "}
								{String(s.distanceSlashedTokens)} · Returned:{" "}
								{String(s.returnedTokens)} · Reward: {String(s.tokenReward)}
							</p>
						</div>
					))}
				</details>
			)}
			{account && <Payment member={{ owner: account }} />}
		</div>
	);
}

export function RoundActions(props: SlotProps["round.actions"]) {
	const {
		round,
		detail: { pool },
	} = props;
	const { roundId } = round;
	const { account } = useWallet();
	const { now } = useActions();
	if (now === undefined)
		return <p role="status">Round controls need a live chain clock.</p>;
	const phase = roundStep(round, now);
	const seat =
		account &&
		round.draftedCurators.find((s) => isAddressEqual(s.curator, account));
	const policy = pool.relevanceParams;
	return (
		<Section title="Round actions">
			{phase === "draft" ? (
				<Action
					label="Draft jury"
					build={async ({ deployment, reads }) => {
						const { timetable } = await reads.round(roundId);
						return {
							call: prepareDraft({ deployment, roundId }),
							review: (
								<p>
									Round #{String(roundId)} · Each drawn seat locks{" "}
									{String(policy.seatSize)} smallest utility-token units.
									Missing a reveal forfeits that lock to the pool. If randomness
									expires by <Time seconds={timetable.randomnessDeadline} /> or
									the draw fails, the attempt is cancelled.
								</p>
							),
							result: outcome(deployment),
						};
					}}
				/>
			) : phase === "issue" ? (
				<Action
					label="Issue ruling"
					build={({ deployment }) => ({
						call: prepareComplete({ deployment, roundId }),
						review: (
							<p>
								Complete round #{String(roundId)}. With at least {quorum} of
								drawn seats valid, the jury issues a ruling and valid reveals
								earn <EthAmount wei={policy.ethFeePerSeatWei} /> per seat,
								unless a proven leak redirects that fee to the reporter.
								Otherwise the attempt is cancelled without fees.
								Non-participation still costs the remaining lock.
							</p>
						),
						result: outcome(deployment),
					})}
				/>
			) : phase === "finished" ? (
				<Settlement round={round} />
			) : phase === "returned" ? (
				<>
					<p>No vote took place. There are no seats to settle.</p>
					{round.isAppeal && <Retry round={round} />}
				</>
			) : (
				<>
					{phase === "proof" ? (
						<p>
							Reporting has closed. Existing seals may still be opened until{" "}
							<Time seconds={round.proofClosesAt} />.
						</p>
					) : seat && account ? (
						<>
							<p>
								{seat.seats} assigned seats · initial lock {String(seat.weight)}{" "}
								smallest utility-token units. Distance from the final reference
								may cost up to the remaining lock. Coherent curators share
								penalties by weight.
							</p>
							<Voting
								key={`${roundId}:${account}`}
								round={round}
								account={account}
								phase={phase}
							/>
						</>
					) : (
						<p>
							{account
								? "This account was not drafted."
								: "Connect a drafted wallet to commit or reveal."}
						</p>
					)}
					<LeakReport {...props} proofOnly={phase === "proof"} />
				</>
			)}
		</Section>
	);
}
