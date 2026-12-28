import {
	type CollectionMember,
	feeCollectionResult,
	prepareCollectContribution,
	prepareCollectFees,
	readAppealPayment,
	readCollectionReceipt,
	readFeePayment,
} from "@truth-post/sdk";
import { useState } from "react";
import type { Address, Hash as TransactionHash } from "viem";
import { useShell } from "../shell/index.ts";
import { Button, EthAmount, Hash, Section } from "../ui/index.ts";
import { Input } from "./Fields.tsx";
import { hashBytes, isHashInput, value } from "./input.ts";
import { Action, useContract } from "./Transaction.tsx";

function CollectPayment({
	label,
	owner,
	receiver,
	amount,
	contributionId,
}: {
	label: string;
	owner: Address;
	receiver: Address;
	amount: bigint;
	contributionId?: bigint | undefined;
}) {
	return (
		<Action
			label={label}
			build={({ deployment }) => ({
				call:
					contributionId === undefined
						? prepareCollectFees({ deployment, owners: [owner] })
						: prepareCollectContribution({ deployment, contributionId }),
				review: (
					<p>
						Send{" "}
						{contributionId === undefined
							? "all outstanding jury fees across pools"
							: `the proceeds of contribution #${contributionId}`}{" "}
						for <Hash value={owner} full />, currently{" "}
						<EthAmount wei={amount} />, to the standing receiver{" "}
						<Hash value={receiver} full />. Anyone can trigger collection; the
						caller cannot redirect it. The balance and receiver at inclusion
						apply.
					</p>
				),
				result: (receipt) => {
					if (contributionId !== undefined)
						return "Contribution settled to the backer’s receiving address.";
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
		/>
	);
}

function Outcome({ member }: { member: CollectionMember }) {
	if (member.status === "reverted")
		return <p>Reverted. No member of this transaction was paid.</p>;
	if (!("receiver" in member))
		return <p>No payment recorded. This entry was skipped, not rejected.</p>;
	return (
		<p>
			<strong>{member.status === "paid" ? "Paid" : "Rejected"}</strong>{" "}
			<EthAmount wei={member.amountWei} /> · Receiver at the time:{" "}
			<Hash full value={member.receiver} />
		</p>
	);
}

type Target =
	CollectionMember | { owner: Address } | { contributionId: bigint };

export function Payment({ member }: { member: Target }) {
	const { config } = useShell();
	const id = "owner" in member ? member.owner : member.contributionId;
	const previous = "status" in member ? member.status : undefined;
	const state = useContract(String(id), async (_, client) => {
		const source = { config, client };
		if (typeof id === "string") {
			const fee = await readFeePayment(source, id);
			return { ...fee, claimable: fee.amountWei > 0n, label: "Collect fee" };
		}
		const payment = await readAppealPayment(source, id);
		if (!payment) return null;
		return {
			...payment,
			claimable: !payment.collected && payment.status !== "Locked",
			label: payment.status === "Refund" ? "Claim refund" : "Claim payout",
		};
	});
	if (!state) return <p role="status">Checking current balance…</p>;
	if (state.error)
		return <p role="alert">Current balance unavailable. {state.error}</p>;
	if (!state.data) return <p>Unknown contribution #{String(id)}.</p>;
	const { owner, currentReceiver, amountWei, claimable, label } = state.data;
	if (!previous && typeof id === "bigint" && !claimable) return null;
	return (
		<>
			{!previous && typeof id === "bigint" && <p>Contribution #{String(id)}</p>}
			<p>
				Recorded recipient: <Hash full value={owner} />
			</p>
			<p>
				Current receiver: <Hash full value={currentReceiver} />
			</p>
			<p>
				{!previous && typeof id === "string"
					? "Outstanding service fees"
					: "Claimable now"}
				: <EthAmount wei={claimable ? amountWei : 0n} />
			</p>
			{claimable && (
				<>
					{previous === "rejected" && (
						<p>
							The recipient can change the standing address before retrying.
						</p>
					)}
					<CollectPayment
						label={
							!previous
								? label
								: previous === "paid"
									? "Collect new fees"
									: "Retry payment"
						}
						owner={owner}
						receiver={currentReceiver}
						amount={amountWei}
						contributionId={typeof id === "bigint" ? id : undefined}
					/>
				</>
			)}
		</>
	);
}

const pageSize = 8;
function Receipt({ hash }: { hash: TransactionHash }) {
	const { config } = useShell();
	const [start, setStart] = useState(0);
	const state = useContract(hash, (_, client) =>
		readCollectionReceipt({ deployment: config, publicClient: client, hash }),
	);
	if (state?.error)
		return <p role="alert">Could not verify this collection. {state.error}</p>;
	if (!state?.data)
		return (
			<p role="status">
				Waiting for the configured chain to verify this transaction and receipt…
			</p>
		);
	const members = state.data;
	if (!members.length) return <p>This collection contained no entries.</p>;
	const end = start + pageSize;
	return (
		<>
			<p>
				Transaction <Hash full value={hash} />
			</p>
			<p role="status">
				Entries {start + 1} to {Math.min(members.length, end)} of{" "}
				{members.length}. Fee balances include any later earnings.
			</p>
			<ol start={start + 1} aria-label="Payment outcomes" className="stack">
				{members.slice(start, end).map((member, index) => {
					const number = start + index + 1;
					return (
						<li key={`${hash}:${number}`}>
							<strong>
								{"owner" in member
									? "Jury fees"
									: `Contribution #${member.contributionId}`}
							</strong>
							<Outcome member={member} />
							<Payment member={member} />
						</li>
					);
				})}
			</ol>
			{start > 0 && (
				<Button onClick={() => setStart(start - pageSize)}>
					Previous payments
				</Button>
			)}
			{end < members.length && (
				<Button onClick={() => setStart(end)}>Next payments</Button>
			)}
		</>
	);
}

const field = "transactionHash";
export function PaymentLookup() {
	const [hash, setHash] = useState<TransactionHash>();
	const [invalid, setInvalid] = useState(false);
	return (
		<Section title="Check a collection">
			<p>
				Check a direct jury fee or appeal collection on this chain, even if
				someone else sent it. No wallet is needed to check the receipt.
			</p>
			<form
				className="stack"
				onSubmit={(event) => {
					event.preventDefault();
					const input = value(new FormData(event.currentTarget), field);
					if (!isHashInput(input)) {
						setHash(undefined);
						setInvalid(true);
						return;
					}
					setInvalid(false);
					setHash(input);
				}}
			>
				<Input
					name={field}
					label="Collection transaction hash"
					autoComplete="off"
					onChange={() => {
						setHash(undefined);
						setInvalid(false);
					}}
				/>
				{invalid && (
					<p role="alert">
						Enter a {hashBytes}-byte transaction hash starting with 0x.
					</p>
				)}
				<Button type="submit">Check payments</Button>
			</form>
			{hash && <Receipt hash={hash} key={hash} />}
		</Section>
	);
}
