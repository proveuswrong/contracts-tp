import {
	type Claim,
	prepareApplyBondAdjustment,
	prepareCompleteWithdrawal,
	prepareInitiateAmendment,
	prepareInitiateBondAdjustment,
	prepareInitiateWithdrawal,
	prepareWithdrawCredit,
} from "@truth-post/sdk";
import { isAddressEqual } from "viem";
import type { SlotProps } from "../shell/index.ts";
import { EthAmount, Hash, Notice, Section, Time } from "../ui/index.ts";
import { useWallet } from "../wallet/Wallet.tsx";
import { BondRisk, Publication, RevisionRisk } from "./Author.tsx";
import { bondChange, ether } from "./amounts.ts";
import { EvidenceAction, FileChallenge } from "./Challenges.tsx";
import { Input } from "./Fields.tsx";
import { address, fieldNames, positive, value } from "./input.ts";
import { Action, useActions, useContract } from "./Transaction.tsx";
import { claimActions } from "./windows.ts";

const formNames = fieldNames("receiver", "newBond");

export function AccuracyCredit() {
	const { account } = useWallet();
	const state = useContract<bigint>(account, async (reads) =>
		account ? reads.creditOf(account) : 0n,
	);
	if (!account) return null;
	if (state?.error)
		return <p role="alert">Could not read accuracy credit. {state.error}</p>;
	if (!state?.data) return null;
	const amount = state.data;
	return (
		<Section title="Accuracy credit" level={3}>
			<p>
				<EthAmount wei={amount} /> available across claims. This balance is
				separate from relevance fees.
			</p>
			<Action
				label="Withdraw accuracy credit"
				build={async ({ deployment, data, reads }) => {
					const receiver = address(value(data, formNames.receiver));
					const total = await reads.creditOf(account);
					return {
						call: prepareWithdrawCredit({ deployment, receiver }),
						review: (
							<p>
								Transfer the entire current balance, now{" "}
								<EthAmount wei={total} />, to <Hash value={receiver} full />.
								Check this address. New credits before inclusion will be sent
								too.
							</p>
						),
						result: "The full accuracy credit was withdrawn.",
					};
				}}
			>
				<Input
					label="Accuracy credit receiver"
					key={account}
					name={formNames.receiver}
					defaultValue={account}
				/>
			</Action>
		</Section>
	);
}

const adjustmentTerms =
	"A challenge, amendment or withdrawal during grace cancels the change and credits any increase back to the author. After grace these actions apply it first.";
const withdrawalTerms =
	"A challenge during cooldown cancels the withdrawal, even if it fails. After cooldown, anyone can complete withdrawal.";

function PendingAdjustment({ claim }: { claim: Claim }) {
	if (
		claim.bondAdjustmentEffectiveAt === null ||
		claim.pendingBondAdjustmentWei === null
	)
		return null;
	return (
		<Notice tone="caution" title="Bond adjustment pending">
			The bond changes to <EthAmount wei={claim.pendingBondAdjustmentWei} /> on
			application from <Time seconds={claim.bondAdjustmentEffectiveAt} />.{" "}
			{adjustmentTerms}
		</Notice>
	);
}

export function ClaimActions({ detail }: SlotProps["claim.actions"]) {
	const { claim, pool } = detail;
	const { claimId, authorBondWei } = claim;
	const { account } = useWallet();
	const { now } = useActions();
	const options = claimActions(claim, account, now ?? 0n);
	const owner = account && isAddressEqual(account, claim.author);
	const args = { claimId };
	return (
		<div className="stack">
			{!account && (
				<p>
					Connect a wallet to act. Only the author can amend, change the bond or
					request withdrawal.
				</p>
			)}
			<PendingAdjustment claim={claim} />
			{options.includes("finalize") && (
				<Publication pool={pool} claim={claim} />
			)}
			{options.includes("adjust") && (
				<Section title="Adjust author bond" level={3}>
					<p>
						Current bond: <EthAmount wei={authorBondWei} />. It stays at risk
						during the {String(pool.protocolGracePeriodSeconds)} second grace
						period.
					</p>
					<Action
						claim={claim}
						label="Adjust bond"
						build={({ deployment, data }) => {
							const newBondWei = positive(
								ether(value(data, formNames.newBond)),
							);
							const { send, releaseLater } = bondChange(
								authorBondWei,
								newBondWei,
							);
							return {
								call: prepareInitiateBondAdjustment({
									deployment,
									claimId,
									newBondWei,
									value: send,
								}),
								review: (
									<>
										<p>
											Claim #{String(claimId)}:{" "}
											<EthAmount wei={authorBondWei} /> to{" "}
											<EthAmount wei={newBondWei} />. Lock{" "}
											<EthAmount wei={send} /> now.{" "}
											<EthAmount wei={releaseLater} /> becomes accuracy credit
											only when the change takes effect.
										</p>
										<p>
											Anyone can apply the change after{" "}
											{String(pool.protocolGracePeriodSeconds)} seconds.{" "}
											{adjustmentTerms}
										</p>
										<BondRisk amount={newBondWei} />
									</>
								),
								result:
									"Adjustment requested. Confidence continues at the old rate until application.",
							};
						}}
					>
						<Input
							label="New bond (ETH)"
							name={formNames.newBond}
							inputMode="decimal"
						/>
					</Action>
				</Section>
			)}
			{options.includes("apply") && (
				<Action
					claim={claim}
					label="Apply bond adjustment"
					build={({ deployment }) => ({
						call: prepareApplyBondAdjustment({ deployment, ...args }),
						review: (
							<>
								<PendingAdjustment claim={claim} />
								<p>
									Change the confidence accrual rate now. Any decrease becomes
									the author’s accuracy credit, not the caller’s.
								</p>
							</>
						),
						result: "The new bond is active.",
					})}
				/>
			)}
			{options.includes("amend") && (
				<Action
					claim={claim}
					label="Start amendment"
					build={({ deployment }) => ({
						call: prepareInitiateAmendment({ deployment, ...args }),
						review: (
							<>
								<p>
									Claim #{String(claimId)} enters PendingEdit. Confidence pauses
									and the claim leaves the main feed. There is no cancel button.
								</p>
								<RevisionRisk />
								<BondRisk amount={authorBondWei} />
								<PendingAdjustment claim={claim} />
							</>
						),
						result:
							"Editing is open. Finalize a complete replacement to resume confidence.",
					})}
				/>
			)}
			{options.includes("withdraw") && (
				<Action
					claim={claim}
					label="Request withdrawal"
					build={({ deployment }) => ({
						call: prepareInitiateWithdrawal({ deployment, ...args }),
						review: (
							<>
								<p>
									Claim #{String(claimId)} enters a{" "}
									{String(pool.withdrawalCooldownSeconds)} second cooldown.
									Confidence pauses. {withdrawalTerms}
								</p>
								<BondRisk amount={authorBondWei} />
								<PendingAdjustment claim={claim} />
							</>
						),
						result:
							"Cooldown started. Check the claim for the earliest completion time.",
					})}
				/>
			)}
			{claim.withdrawalAvailableAt !== null && (
				<p>
					Withdrawal available from{" "}
					<Time seconds={claim.withdrawalAvailableAt} />. {withdrawalTerms}
				</p>
			)}
			{options.includes("complete") && (
				<Action
					claim={claim}
					label="Complete withdrawal"
					build={({ deployment }) => ({
						call: prepareCompleteWithdrawal({ deployment, ...args }),
						review: (
							<p>
								Retire claim #{String(claimId)} permanently. The author receives{" "}
								<EthAmount wei={authorBondWei} /> as accuracy credit. The public
								history remains.
							</p>
						),
						result:
							"The claim is withdrawn. The author can now withdraw the credit.",
					})}
				/>
			)}
			{owner &&
				options.includes("challenge") &&
				claim.operationalState !== "Challenged" && (
					<details>
						<summary>Add author evidence</summary>
						<EvidenceAction detail={detail} />
					</details>
				)}
			{options.includes("challenge") && <FileChallenge detail={detail} />}
			<AccuracyCredit />
		</div>
	);
}
