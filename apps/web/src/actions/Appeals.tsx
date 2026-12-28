import {
	type AppealContribution,
	type AppealLevel,
	type AppealPosition,
	fundingResult,
	prepareCollectContribution,
	prepareCommitAppealJury,
	prepareFund,
	prepareRecordOutcome,
	prepareSettleLevel,
} from "@truth-post/sdk";
import { formatUnits } from "viem";
import type { SlotProps } from "../shell/index.ts";
import { DefinitionList, EthAmount, Hash, Notice, Time } from "../ui/index.ts";
import { contribution, ether, proposal, proposalDigits } from "./amounts.ts";
import { Input } from "./Fields.tsx";
import { fieldNames, positive, value } from "./input.ts";
import { Action, useActions, useContract } from "./Transaction.tsx";
import { appealStep } from "./windows.ts";

const formNames = fieldNames("score", "amount");
const missingPositionId = 0n;
const unrepresentableTarget = 0n;

function display(score: number) {
	return formatUnits(BigInt(score), proposalDigits);
}

function Funding({
	level,
	position,
}: {
	level: AppealLevel;
	position?: AppealPosition;
}) {
	const { levelId, positionTargetWei: target } = level;
	return (
		<Action
			label={position ? "Contribute" : "Propose position"}
			build={async ({ deployment, data, reads, account }) => {
				const proposalHundredths =
					position?.proposedScoreHundredths ??
					proposal(value(data, formNames.score));
				const [positionId, current] = await Promise.all([
					reads.positionOf(levelId, proposalHundredths),
					reads.level(levelId),
				]);
				if (
					current.positionTargetWei !== target ||
					current.referencedRoundId !== level.referencedRoundId
				)
					throw new Error(
						"The displayed appeal differs from the contract. Refresh and review the ruling again.",
					);
				if (!position && positionId !== missingPositionId)
					throw new Error(
						"This proposal already exists. Contribute to the existing position.",
					);
				if (position && position.positionId !== positionId)
					throw new Error(
						"The position does not match the current contract. Refresh before contributing.",
					);
				const funded = position
					? (await reads.position(positionId)).fundedWei
					: 0n;
				if (funded >= target)
					throw new Error("This position is already fully funded.");
				const amount = ether(value(data, formNames.amount) || "0");
				if (position) positive(amount);
				const contributing = amount > 0n;
				const { accepted, excess } = contribution(target, funded, amount);
				return {
					call: prepareFund({
						deployment,
						levelId,
						proposalHundredths,
						value: amount,
					}),
					review: (
						<>
							<p>
								Round #{String(current.referencedRoundId)} · Level {level.level}{" "}
								· Position {display(proposalHundredths)}. A proposal is public
								and cannot be removed.
							</p>
							<DefinitionList
								compact
								items={[
									{
										term: "Position target",
										detail: <EthAmount wei={target} />,
									},
									{
										term: "Already funded",
										detail: <EthAmount wei={funded} />,
									},
									{
										term: "Expected acceptance",
										detail: <EthAmount wei={accepted} />,
									},
									{
										term: "Excess returned",
										detail: <EthAmount wei={excess} />,
									},
								]}
							/>
							{contributing ? (
								<>
									<p>
										The accepted amount is locked. Earlier contributions can
										reduce acceptance; excess returns to the sender immediately.
										Unfunded positions, uncontested positions and pre-contest
										cancellations receive refunds after outcomes are known.
									</p>
									<Notice tone="caution" title="Principal at risk">
										In a contest, fully funded positions stay locked until the
										appeal chain is final. There is no fixed time limit because
										every ruling can be appealed again. Jury costs can reduce
										the common pot. Payouts depend on distance to the terminal
										score, not a winner-takes-all rule. Even a closer position
										can lose principal.
									</Notice>
								</>
							) : (
								<p>
									No funds are locked. Anyone can back this position until
									funding closes.
								</p>
							)}
						</>
					),
					result: (receipt) => {
						if (!contributing)
							return "This position is on the slate. No contribution was made.";
						const payment = fundingResult(
							deployment,
							receipt,
							account,
							position?.positionId,
						);
						if (!payment)
							return "No contribution was recorded. If the position filled before inclusion, the full amount was returned.";
						return (
							<p>
								Contribution #{String(payment.contributionId)} to position #
								{String(payment.positionId)}:{" "}
								<EthAmount wei={payment.acceptedWei} /> locked,{" "}
								<EthAmount wei={payment.returnedExcessWei} /> returned.
							</p>
						);
					},
				};
			}}
		>
			{!position && (
				<Input
					label="Proposed score"
					name={formNames.score}
					inputMode="decimal"
					hint={`0 through 1 in steps of ${display(1)}. Each score has one position.`}
				/>
			)}
			<Input
				label="Contribution (ETH)"
				name={formNames.amount}
				inputMode="decimal"
				required={!!position}
				hint={
					position ? (
						<>
							Remaining: <EthAmount wei={target - position.fundedWei} />. Excess
							is returned.
						</>
					) : (
						"Optional. Leave blank to propose without contributing."
					)
				}
			/>
		</Action>
	);
}

export function AppealActions({ chain, level }: SlotProps["appeal.actions"]) {
	const { now } = useActions();
	if (now === undefined)
		return <p>Waiting for chain time to check appeal deadlines.</p>;
	const phase = appealStep(level, now);
	const { levelId } = level;
	const expired = now >= level.fundingClosesAt;
	return (
		<div className="stack">
			{phase === "admit" && !expired && (
				<>
					<p>
						Proposals close <Time seconds={level.admissionClosesAt} />. Target
						per position: <EthAmount wei={level.positionTargetWei} />.
					</p>
					{level.positionTargetWei > unrepresentableTarget ? (
						<Funding level={level} />
					) : (
						<p>
							Funding is unavailable. This level’s target cannot be represented
							by the deployment.
						</p>
					)}
				</>
			)}
			{phase === "schedule" && (
				<Action
					label="Schedule appeal jury"
					build={({ deployment }) => ({
						call: prepareCommitAppealJury({ deployment, levelId }),
						review: (
							<p>
								Commit the appeal jury for level {level.level}. Reserve up to{" "}
								<EthAmount wei={level.maxFeeWei} /> for service fees. The pool
								pays first; the contest pot covers any shortfall. This does not
								make you a juror.
							</p>
						),
						result:
							"The appeal jury is scheduled. Draft the new round when randomness is available.",
					})}
				/>
			)}
			{phase === "wait" && (
				<p>
					The contested jury is active. Funding is closed; wait for the next
					ruling.
				</p>
			)}
			{phase === "resolve" && (
				<Action
					label="Record appeal outcome"
					build={({ deployment }) => ({
						call: prepareRecordOutcome({ deployment, levelId }),
						review: (
							<p>
								Publish the contract’s current deadline-based outcome for level{" "}
								{level.level}. This records an event, not a vote or a transfer.
							</p>
						),
						result: "Current level outcome recorded.",
					})}
				/>
			)}
			{chain.status === "Finalized" &&
				level.levelStatus === "Adjudicated" &&
				level.netPotWei === null && (
					<Action
						label="Settle appeal level"
						build={({ deployment }) => ({
							call: prepareSettleLevel({ deployment, levelId }),
							review: (
								<p>
									Fix payouts against the terminal score, deduct jury costs and
									credit rounding residue to the pool. Backers collect
									separately.
								</p>
							),
							result: "Position allocations have been recorded.",
						})}
					/>
				)}
		</div>
	);
}

function Collection({
	contribution: item,
}: {
	contribution: AppealContribution;
}) {
	const { backer, contributionId } = item;
	const state = useContract(String(contributionId), async (reads) => {
		const [claim, receiver] = await Promise.all([
			reads.contributionEntitlement(contributionId),
			reads.appealReceivingAddress(backer),
		]);
		return { claim, receiver };
	});
	if (state?.error)
		return (
			<p role="alert">
				Could not verify contribution #{String(contributionId)}. {state.error}
			</p>
		);
	if (!state?.data) return null;
	const { claim, receiver } = state.data;
	if (claim.collected || claim.kind === "Locked") return null;
	const refund = claim.kind === "Refund";
	return (
		<Action
			label={refund ? "Claim refund" : "Claim payout"}
			build={({ deployment }) => ({
				call: prepareCollectContribution({ deployment, contributionId }),
				review: (
					<p>
						Anyone may send <EthAmount wei={claim.amountWei} /> for contribution
						#{String(contributionId)} to the backer’s standing receiver,
						currently <Hash full value={receiver} />. The caller cannot redirect
						it.
					</p>
				),
				result: "Contribution settled to the backer’s receiving address.",
			})}
		>
			<p>
				#{String(contributionId)} · <EthAmount wei={claim.amountWei} /> for{" "}
				<Hash value={backer} />
			</p>
		</Action>
	);
}

export function PositionActions({
	position,
	level,
}: SlotProps["appeal.position"]) {
	const { now } = useActions();
	const phase = now !== undefined ? appealStep(level, now) : "wait";
	return (
		<div className="stack">
			{!position.fullyFunded &&
				!position.cancelled &&
				(phase === "admit" || phase === "fund") && (
					<Funding level={level} position={position} />
				)}
			{position.contributions
				.filter((item) => !item.claimed)
				.map((item) => (
					<Collection key={String(item.contributionId)} contribution={item} />
				))}
		</div>
	);
}
