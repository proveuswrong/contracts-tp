import {
	feeCollectionResult,
	type Pool,
	prepareApprove,
	prepareClaimRewards,
	prepareCollectFees,
	prepareDeposit,
	prepareExit,
	prepareMint,
	prepareSetAppealReceivingAddress,
	prepareSetFeeReceivingAddress,
	prepareWithdraw,
} from "@truth-post/sdk";
import { useState } from "react";
import { type Address, isAddressEqual } from "viem";
import { roundPath } from "../routes.ts";
import { Link, useRead, useShell } from "../shell/index.ts";
import {
	Button,
	DefinitionList,
	EthAmount,
	Hash,
	Notice,
	Section,
	Time,
} from "../ui/index.ts";
import { useWallet } from "../wallet/Wallet.tsx";
import { AccuracyCredit } from "./Accuracy.tsx";
import { integer } from "./amounts.ts";
import { Input, PoolPicker } from "./Fields.tsx";
import { address, fieldNames, positive, problem, value } from "./input.ts";
import { Action, useContract } from "./Transaction.tsx";

const formNames = fieldNames("receiver");

export const curatePath = "/curate";
export function CuratePage({ query }: { query: URLSearchParams }) {
	const { account, choose } = useWallet();
	return (
		<div className="stack">
			<h1>Curate</h1>
			<p>
				Stake utility tokens to be considered for relevance juries. Every
				drafted seat requires a commitment and a reveal. Jury fees are paid in
				ETH, separately from token rewards.
			</p>
			{account ? (
				<div key={account}>
					<PoolPicker query={query}>
						{(pool) => <Staking account={account} pool={pool} />}
					</PoolPicker>
					<Section title="Collection and standing addresses">
						<p>
							Jury service fees and appeal refunds or payouts have separate
							standing addresses across pools. Each defaults to your own wallet.
							Changing one does not change the other.
						</p>
						<FeeCollection owner={account} />
						<Receiver owner={account} kind="fee" />
						<Receiver owner={account} kind="appeal" />
						<AccuracyCredit />
					</Section>
				</div>
			) : (
				<Button onClick={choose}>
					Connect wallet to see assignments and manage stake
				</Button>
			)}
		</div>
	);
}

function Staking({ pool, account }: { pool: Pool; account: Address }) {
	const { config } = useShell();
	const { development } = useWallet();
	const { poolId } = pool;
	const { seatSize, leakSlashMultiplier } = pool.relevanceParams;
	const [quantity, setQuantity] = useState(String(seatSize));
	const amount = () => positive(integer(quantity));
	const view = useRead(
		(source) => source.getCurator(poolId, account),
		[poolId, account],
	);
	const balances = useContract(`${poolId}:${account}`, async (reads) => {
		const [wallet, allowance, reward] = await Promise.all([
			reads.balanceOf(account),
			reads.allowance(account, config.addresses.stakeLedger),
			reads.rewardBalance(poolId, account),
		]);
		return { wallet, allowance, reward };
	});
	const curator =
		view.state === "ok" &&
		isAddressEqual(view.data.curator, account) &&
		view.data.poolId === poolId
			? view.data
			: undefined;
	const stake = curator?.stake;
	const exitBlocked = Boolean(stake?.lockedTokens);
	return (
		<div className="stack">
			<Section title="Your stake">
				<p>
					{pool.name} · <Hash full value={account} />
				</p>
				{view.state === "error" && <p role="alert">{problem(view.error)}</p>}
				{balances?.error && <p role="alert">{balances.error}</p>}
				<p>
					All token amounts are in smallest units. Each complete{" "}
					{String(seatSize)} units gives one ticket. A seat requires enough
					unlocked collateral at draft.
				</p>
				<DefinitionList
					items={[
						{
							term: "In wallet",
							detail: balances?.data?.wallet?.toString() ?? "Unavailable",
						},
						{
							term: "Approved for staking",
							detail: balances?.data?.allowance?.toString() ?? "Unavailable",
						},
						{
							term: "Status",
							detail: curator ? (stake?.status ?? "No deposit") : "Unavailable",
						},
						{
							term: "Deposited",
							detail: curator
								? String(stake?.depositedTokens ?? 0n)
								: "Unavailable",
						},
						{
							term: "Tickets",
							detail: curator ? String(stake?.seatCount ?? 0n) : "Unavailable",
						},
						{
							term: "Locked",
							detail: curator
								? String(stake?.lockedTokens ?? 0n)
								: "Unavailable",
						},
						{
							term: "Available",
							detail: curator
								? String(stake?.availableTokens ?? 0n)
								: "Unavailable",
						},
						{
							term: "Claimable reward",
							detail: balances?.data?.reward?.toString() ?? "Unavailable",
						},
					]}
				/>
				<Input
					label="Amount (smallest token units)"
					inputMode="numeric"
					value={quantity}
					onChange={(e) => setQuantity(e.currentTarget.value)}
					hint="This amount applies to minting, approval, deposit and withdrawal."
				/>
				{development && config.developmentAdapters.utilityToken && (
					<Notice
						tone="caution"
						title="Synthetic utility-token faucet · test funds only"
					>
						<Action
							label="Mint test tokens"
							build={({ deployment }) => ({
								call: prepareMint({
									deployment,
									to: account,
									amount: amount(),
								}),
								review: (
									<p>
										Create {String(amount())} synthetic test units for your
										local account. These are not real funds and are not staked
										yet.
									</p>
								),
								result:
									"Test tokens minted. Approve the staking ledger before depositing.",
							})}
						/>
					</Notice>
				)}
				<div className="cluster">
					<Action
						label="Approve amount"
						build={({ deployment }) => ({
							call: prepareApprove({
								deployment,
								spender: deployment.addresses.stakeLedger,
								amount: integer(quantity),
							}),
							review: (
								<p>
									Replace the allowance for{" "}
									<Hash full value={deployment.addresses.stakeLedger} /> with{" "}
									{String(integer(quantity))} utility-token units. This shared
									ledger may pull that amount for deposits in any pool. Approval
									alone creates no tickets. Set zero to revoke.
								</p>
							),
							result: "Allowance updated. Deposit stake separately.",
						})}
					/>
					<Action
						label="Deposit stake"
						primary
						build={({ deployment }) => ({
							call: prepareDeposit({ deployment, poolId, amount: amount() }),
							review: (
								<>
									<p>
										Deposit {String(amount())} utility-token units in{" "}
										{pool.name}. Each drafted seat locks {String(seatSize)}.
										Miss a valid reveal and you forfeit the seat’s entire
										surviving lock to the pool. Reports far from the terminal
										score lose part or all of the lock to coherent jurors, or to
										the pool if none is coherent.
									</p>
									<p>
										If quorum fails, timely revealers recover their remaining
										locks at seat settlement. If a ruling is issued, those locks
										stay until the appeal chain is final and the committee
										settles. There is no time limit because appeal depth is
										unlimited.
									</p>
									<p>
										A valid leak report can confiscate up to{" "}
										{leakSlashMultiplier} times the assigned stake, using
										unlocked funds first, then this round’s lock, never another
										round’s. It can also redirect the ETH service fee to the
										reporter. Only unlocked funds can be withdrawn.
									</p>
								</>
							),
							result:
								"Utility tokens deposited. Future snapshots can include your tickets.",
						})}
					/>
					<Action
						label="Withdraw stake"
						build={({ deployment }) => ({
							call: prepareWithdraw({ deployment, poolId, amount: amount() }),
							review: (
								<p>
									Return {String(amount())} unlocked utility-token units from{" "}
									{pool.name} to your wallet. This may reduce your ticket count.
									Outstanding locks remain.
								</p>
							),
							result: "Unlocked tokens returned.",
						})}
					/>
					{stake?.status === "Active" && (
						<Action
							label="Exit pool"
							disabled={exitBlocked}
							build={({ deployment }) => ({
								call: prepareExit({ deployment, poolId }),
								review: (
									<p>
										Withdraw the full available deposit, currently{" "}
										{String(stake.availableTokens)} units, and retire these
										tickets in {pool.name}. You must deposit again to
										participate. Collect rewards separately.
									</p>
								),
								result: "Stake exited.",
							})}
						/>
					)}
					<Action
						label="Collect token reward"
						disabled={!balances?.data?.reward}
						build={({ deployment }) => ({
							call: prepareClaimRewards({ deployment, poolId }),
							review: (
								<p>
									Send all earned utility-token rewards from {pool.name},
									currently {String(balances?.data?.reward)} units, to your own
									wallet, not an ETH receiving address.
								</p>
							),
							result: "Token rewards collected.",
						})}
					/>
				</div>
				{exitBlocked && <p>Exit is unavailable until all seat locks clear.</p>}
			</Section>
			<Section title="Assignments">
				{!curator ? (
					<p>Assignments unavailable until the indexer responds.</p>
				) : (
					<>
						{!curator.activeAssignments.length && (
							<p>No active assignments in this pool.</p>
						)}
						{curator.activeAssignments.map((a) => (
							<p key={String(a.roundId)}>
								<Link to={roundPath(poolId, a.claimId, a.roundId)}>
									Round #{String(a.roundId)} · Claim #{String(a.claimId)},
									revision {a.revision}
								</Link>{" "}
								· {a.seats} seat(s) ·{" "}
								{a.hasRevealed
									? "Revealed"
									: a.hasCommitted
										? "Committed"
										: a.status}
								<br />
								Commit before <Time seconds={a.commitClosesAt} /> · Reveal
								before <Time seconds={a.revealClosesAt} />
							</p>
						))}
						{curator.pastRoundIds.length > 0 && (
							<details>
								<summary>
									Past assignments ({curator.pastRoundIds.length})
								</summary>
								{curator.pastRoundIds.map((roundId) => (
									<PastAssignment
										key={String(roundId)}
										poolId={poolId}
										roundId={roundId}
									/>
								))}
							</details>
						)}
					</>
				)}
			</Section>
		</div>
	);
}

function PastAssignment({
	poolId,
	roundId,
}: {
	poolId: bigint;
	roundId: bigint;
}) {
	const state = useRead(
		(source) => source.getRound(poolId, roundId),
		[poolId, roundId],
	);
	if (state.state !== "ok" || !state.data)
		return (
			<p>
				Round #{String(roundId)} ·{" "}
				{state.state === "loading" ? "Loading…" : "Unavailable"}
			</p>
		);
	return (
		<p>
			<Link to={roundPath(poolId, state.data.claimId, roundId)}>
				Round #{String(roundId)} · {state.data.status} · View settlement
			</Link>
		</p>
	);
}

export function FeeCollection({ owner }: { owner: Address }) {
	const state = useContract(owner, async (reads) => {
		const [amount, receiver] = await Promise.all([
			reads.feeEntitlement(owner),
			reads.feeReceivingAddress(owner),
		]);
		return { amount, receiver };
	});
	if (state?.error) return <p role="alert">{state.error}</p>;
	if (!state?.data) return null;
	const { amount, receiver } = state.data;
	return (
		<Action
			label="Collect fee"
			disabled={!amount}
			build={({ deployment }) => ({
				call: prepareCollectFees({ deployment, owners: [owner] }),
				review: (
					<p>
						Send all outstanding jury fees across pools for{" "}
						<Hash value={owner} full />, currently <EthAmount wei={amount} />,
						to the standing receiver <Hash value={receiver} full />. Anyone can
						trigger collection; the caller cannot redirect it.
					</p>
				),
				result: (receipt) => {
					const event = feeCollectionResult(deployment, receipt, owner);
					if (!event)
						return (
							<p>
								The ledger recorded no payment for this owner. Check whether the
								balance was already collected.
							</p>
						);
					return event.eventName === "CollectionRejected" ? (
						<p role="alert">
							The receiver rejected <EthAmount wei={event.args.amount} />. The
							fee remains available. Update the receiver before retrying.
						</p>
					) : (
						<p>
							Sent <EthAmount wei={event.args.amount} /> to{" "}
							<Hash value={event.args.receiver} full />.
						</p>
					);
				},
			})}
		>
			<p>
				Outstanding service fees: <EthAmount wei={amount} />
			</p>
		</Action>
	);
}

function Receiver({ owner, kind }: { owner: Address; kind: "fee" | "appeal" }) {
	const isFee = kind === "fee";
	const state = useContract(owner, (reads) =>
		isFee
			? reads.feeReceivingAddress(owner)
			: reads.appealReceivingAddress(owner),
	);
	return (
		<Action
			label={
				isFee ? "Set fee receiving address" : "Set appeal receiving address"
			}
			build={({ deployment, data }) => {
				const receiver = address(value(data, formNames.receiver));
				return {
					call: isFee
						? prepareSetFeeReceivingAddress({ deployment, receiver })
						: prepareSetAppealReceivingAddress({ deployment, receiver }),
					review: (
						<p>
							Route all uncollected and future{" "}
							{isFee ? "jury fees" : "appeal refunds and payouts"} to{" "}
							<Hash full value={receiver} />. Anyone can trigger payment to this
							address. You can change it later but cannot recover funds already
							sent.
						</p>
					),
					result: "Standing address updated.",
				};
			}}
		>
			<Input
				label={isFee ? "Fee receiving address" : "Appeal receiving address"}
				name={formNames.receiver}
				key={String(state?.data)}
				defaultValue={String(state?.data ?? "")}
				hint="Enter your own address to restore the default."
			/>
			{state?.error && <p role="alert">{state.error}</p>}
		</Action>
	);
}
