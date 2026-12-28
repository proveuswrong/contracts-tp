import { CHALLENGE_REASON_TYPES } from "@truth-post/content";
import {
	type Challenge,
	type ClaimDetail,
	filedChallengeResult,
	prepareActivateChallenge,
	prepareCancelChallenge,
	prepareCollectRefund,
	prepareFileChallenge,
	prepareResolveTimeout,
	prepareSubmitEvidence,
	prepareSubmitPreChallengeEvidence,
	prepareSyncDispute,
	SECONDS_PER_HOUR,
} from "@truth-post/sdk";
import { isAddressEqual } from "viem";
import { formatDuration } from "../format/time.ts";
import { type SlotProps, useShell } from "../shell/index.ts";
import { usePolicyDocument } from "../shell/usePolicyDocument.ts";
import {
	DefinitionList,
	EthAmount,
	Field,
	Notice,
	Section,
	Time,
} from "../ui/index.ts";
import { useWallet } from "../wallet/Wallet.tsx";
import { debunkingTerms, timeoutTerms } from "./Author.tsx";
import { EvidenceFields, singleEvidence, Text } from "./Fields.tsx";
import { expectedPosition, filing } from "./filing.ts";
import { fieldNames, problem, value } from "./input.ts";
import { Simulation } from "./Simulation.tsx";
import { Action, useActions, useContract } from "./Transaction.tsx";
import { queueStep } from "./windows.ts";

const formNames = fieldNames("reason", "proposition");

function Attachment({ detail }: { detail: ClaimDetail }) {
	const policy = usePolicyDocument(detail.pool, "evidencePolicy");
	return (
		<>
			{(policy.state === "inconsistent" || policy.state === "unavailable") && (
				<Notice tone="caution" title="Evidence policy not verified">
					{policy.state === "inconsistent" && policy.problems.join(" ")} You can
					still submit evidence. Enter the source class yourself.
				</Notice>
			)}
			<EvidenceFields
				sourceClass={
					policy.state === "ok"
						? policy.value.admissibleSourceClasses[0]
						: undefined
				}
			/>
		</>
	);
}
export function EvidenceAction({
	detail,
	challenge,
}: {
	detail: ClaimDetail;
	challenge?: Challenge;
}) {
	const { claimId } = detail.claim;
	return (
		<Action
			claim={detail.claim}
			label={challenge ? "Submit dispute evidence" : "Submit author evidence"}
			build={async ({ deployment, data }) => {
				const { document, reference, documents } = await singleEvidence(
					data,
					claimId,
					challenge?.challengeId,
				);
				return {
					call: challenge
						? prepareSubmitEvidence({
								deployment,
								challengeId: challenge.challengeId,
								evidence: reference,
							})
						: prepareSubmitPreChallengeEvidence({
								deployment,
								claimId,
								evidence: reference,
							}),
					documents,
					review: (
						<p>
							Publish “{document.label}” for claim #{String(claimId)}.{" "}
							{challenge
								? `This joins the evidence for challenge #${challenge.challengeId}, even while queued.`
								: "This adds to the claim record. It is not automatically forwarded to future jurors. Submit again during a dispute."}{" "}
							This cannot replace or erase prior evidence.
						</p>
					),
					result: "The evidence reference is now public.",
				};
			}}
		>
			<Attachment detail={detail} />
		</Action>
	);
}

function TimeoutRefund({ stake }: { stake: bigint }) {
	return (
		<p>
			A timeout returns the challenger’s full counter-stake of{" "}
			<EthAmount wei={stake} /> but not the tax or arbitration fee.
		</p>
	);
}

function Price({ price }: { price: ReturnType<typeof filing> }) {
	return (
		<>
			<DefinitionList
				compact
				items={[
					{
						term: "Bond at filing",
						detail: <EthAmount wei={price.bondAtChallengeOpenWei} />,
					},
					{
						term: "Counter-stake",
						detail: <EthAmount wei={price.counterStakeWei} />,
					},
					{
						term: "Challenge tax",
						detail: <EthAmount wei={price.challengeTaxWei} />,
					},
					{
						term: "Arbitration fee",
						detail: <EthAmount wei={price.arbitrationFeeWei} />,
					},
					{
						term: "Total escrow",
						detail: <EthAmount wei={price.totalValueWei} />,
					},
				]}
			/>
			<p>
				On activation the pool receives the tax and the arbitrator receives its
				fee. Neither is refunded after activation. {debunkingTerms} The winning
				challenger also recovers the counter-stake as accuracy credit. If the
				challenge fails on the merits, <EthAmount wei={price.authorShare} />{" "}
				goes to the author, <EthAmount wei={price.poolShare} /> to the pool.
			</p>
			<TimeoutRefund stake={price.counterStakeWei} />
		</>
	);
}
function QueueTerms({ seconds }: { seconds: bigint }) {
	const duration =
		seconds % SECONDS_PER_HOUR === 0n
			? `${seconds / SECONDS_PER_HOUR} hours`
			: formatDuration(seconds);
	return (
		<p>
			All three amounts stay in escrow while queued. When you reach the front
			with no active challenge you have {duration} to cancel. Cancellation or an
			earlier debunking returns all three as accuracy credit. After that window
			anyone may activate.
		</p>
	);
}

export function FileChallenge({ detail }: SlotProps["claim.actions"]) {
	const { claim, pool } = detail;
	const { claimId } = claim;
	const position = expectedPosition(claim);
	const state = useContract(String(claimId), async (reads) => ({
		price: filing(await reads.quoteChallenge(claimId), pool.challengeParams),
		seconds: await reads.cancellationWindowSeconds(),
	}));
	return (
		<Section title="Challenge this revision" level={3}>
			<p>
				The bond is pinned when the filing lands, not when you start writing.
			</p>
			{state?.error && <p role="alert">Quote unavailable: {state.error}</p>}
			{state?.data && <Price price={state.data.price} />}
			{position !== null && (
				<Notice title={`Expected queue position ${position}`} tone="caution">
					{state?.data && <QueueTerms seconds={state.data.seconds} />}
				</Notice>
			)}
			<Action
				claim={claim}
				label="File challenge"
				build={async ({ deployment, data, reads, account }) => {
					const reasonType = CHALLENGE_REASON_TYPES.find(
						(reason) => reason === value(data, formNames.reason),
					);
					const challengedProposition = value(data, formNames.proposition);
					if (!reasonType || !challengedProposition)
						throw new Error(
							"Choose a reason and write the challenged proposition.",
						);
					const { documents, reference, document } = await singleEvidence(
						data,
						claimId,
					);
					const [quote, [live, queue], seconds] = await Promise.all([
						reads.quoteChallenge(claimId),
						reads.claim(claimId),
						reads.cancellationWindowSeconds(),
					]);
					if (live.currentRevision !== claim.currentRevision)
						throw new Error(
							"The claim changed. Refresh and read the new revision before challenging.",
						);
					const price = filing(quote, pool.challengeParams);
					const livePosition = expectedPosition(queue);
					return {
						call: prepareFileChallenge({
							deployment,
							claimId,
							reasonType,
							challengedProposition,
							counterEvidence: reference,
							value: price.totalValueWei,
						}),
						documents,
						review: (
							<>
								<p>
									Claim #{String(claimId)} · Revision {claim.currentRevision} ·{" "}
									{reasonType}
								</p>
								<blockquote>{challengedProposition}</blockquote>
								<p>Counter-evidence: {document.label}</p>
								<Price price={price} />
								<p>
									{livePosition !== null
										? `Estimated queue position: ${livePosition}.`
										: "Expected to activate immediately. You cannot cancel an active challenge."}{" "}
									Order and revision can change before inclusion.
								</p>
								<QueueTerms seconds={seconds} />
							</>
						),
						result: (receipt) => {
							const filed = filedChallengeResult(
								deployment,
								receipt,
								claimId,
								account,
							);
							if (!filed)
								return "Check the recorded revision, position and dispute status on the claim.";
							const { challengedRevision, queuePosition } = filed.data;
							return (
								<>
									<p>
										Challenge #{String(filed.challengeId)} filed against
										revision {challengedRevision}.{" "}
										{queuePosition > 0n
											? `Queue position: ${queuePosition}.`
											: "Arbitration is active."}
									</p>
									{challengedRevision !== claim.currentRevision && (
										<p role="alert">
											This is not the revision you reviewed. The claim changed
											before inclusion.
										</p>
									)}
								</>
							);
						},
					};
				}}
			>
				<Field label="Reason">
					{(control) => (
						<select {...control} name={formNames.reason}>
							{CHALLENGE_REASON_TYPES.map((r) => (
								<option key={r}>{r}</option>
							))}
						</select>
					)}
				</Field>
				<Text
					label="Challenged proposition"
					name={formNames.proposition}
					hint="State the specific proposition in natural language. A label or link alone is not enough."
				/>
				<h4>Counter-evidence</h4>
				<Attachment detail={detail} />
			</Action>
		</Section>
	);
}

function Queued({ detail, challenge }: SlotProps["challenge.actions"]) {
	const { account } = useWallet();
	const { now } = useActions();
	const { challengeId } = challenge;
	const windowLength = useContract(
		challenge.status === "Queued" ? String(challengeId) : undefined,
		(reads) => reads.cancellationWindowSeconds(),
	);
	const refund = useContract<boolean>(String(challengeId), (reads) =>
		reads.refundAvailable(challengeId),
	);
	const step = now === undefined ? "wait" : queueStep(challenge, account, now);
	const current = useContract(
		step === "activate" && !refund?.data
			? `activation:${challengeId}`
			: undefined,
		(reads) => reads.quoteChallenge(detail.claim.claimId),
	);
	let price: ReturnType<typeof filing>;
	try {
		price = filing(challenge, detail.pool.challengeParams);
	} catch (error) {
		return <p role="alert">Cannot verify queued amounts. {problem(error)}</p>;
	}
	if (refund?.error)
		return <p role="alert">Cannot check refund status. {refund.error}</p>;
	const returned = (
		<p>
			Return <EthAmount wei={price.totalValueWei} /> to the original challenger
			as accuracy credit, including both tax and arbitration fee. Withdraw
			credit separately.
		</p>
	);
	if (refund?.data)
		return (
			<Action
				label="Collect queued refund"
				build={({ deployment }) => ({
					call: prepareCollectRefund({ deployment, challengeId }),
					review: returned,
					result: "The challenger’s accuracy balance was credited.",
				})}
			/>
		);
	if (challenge.status !== "Queued") return null;
	return (
		<div className="stack">
			{windowLength?.error && <p role="alert">{windowLength.error}</p>}
			{windowLength?.data !== undefined && (
				<QueueTerms seconds={windowLength.data} />
			)}
			{challenge.cancellationWindowEndsAt !== null && (
				<p>
					Cancellation closes at{" "}
					<Time seconds={challenge.cancellationWindowEndsAt} />.
				</p>
			)}
			<details>
				<summary>Add queued evidence</summary>
				<EvidenceAction detail={detail} challenge={challenge} />
			</details>
			{step === "cancel" && (
				<Action
					label="Cancel queued challenge"
					build={({ deployment }) => ({
						call: prepareCancelChallenge({ deployment, challengeId }),
						review: (
							<>
								<p>Give up your queue position permanently.</p>
								{returned}
							</>
						),
						result:
							"Cancelled. Withdraw the refunded accuracy credit separately.",
					})}
				/>
			)}
			{current?.error && (
				<p role="alert">
					Activation unavailable: cannot verify the current arbitration fee.{" "}
					{current.error}
				</p>
			)}
			{step === "activate" &&
				current?.data &&
				(current.data.arbitrationFeeWei > price.arbitrationFeeWei ? (
					<Notice title="Activation blocked" tone="caution">
						The arbitrator now requires{" "}
						<EthAmount wei={current.data.arbitrationFeeWei} />, above the
						escrowed <EthAmount wei={price.arbitrationFeeWei} />. The rules do
						not specify how to cover a shortfall. This queue cannot advance at
						the current fee.
					</Notice>
				) : (
					<Action
						label="Activate queued challenge"
						build={({ deployment }) => ({
							call: prepareActivateChallenge({ deployment, challengeId }),
							review: (
								<>
									<Price price={price} />
									<p>
										Start arbitration for the original challenger. The current
										fee is <EthAmount wei={current.data.arbitrationFeeWei} />.
										Any difference returns to the challenger as accuracy credit.
										A fee above escrow at inclusion blocks activation.
									</p>
								</>
							),
							result:
								"The challenge is active. The cancellation window is closed.",
						})}
					/>
				))}
		</div>
	);
}

export function ChallengeActions(props: SlotProps["challenge.actions"]) {
	const { detail, challenge } = props;
	const { challengeId, activatedAt } = challenge;
	const { account, development } = useWallet();
	const { config } = useShell();
	const { now } = useActions();
	if (challenge.status === "Queued" || challenge.status === "Refunded")
		return <Queued {...props} />;
	if (challenge.status !== "Active" || activatedAt === null) return null;
	const dispute = detail.disputes.find(
		(item) => item.challengeId === challengeId,
	);
	if (!dispute)
		return (
			<p>Waiting for the linked dispute. Refresh after indexing catches up.</p>
		);
	const simulated =
		development &&
		config.developmentAdapters.arbitrator &&
		isAddressEqual(dispute.arbitrator, config.addresses.arbitrator);
	const deadline = activatedAt + detail.pool.challengeParams.ddrTimeoutSeconds;
	const party =
		account &&
		(isAddressEqual(account, challenge.challenger) ||
			isAddressEqual(account, detail.claim.author));
	return (
		<div className="stack">
			{dispute.phase === "Evidence" && <EvidenceAction {...props} />}
			<Action
				label="Sync dispute"
				build={({ deployment }) => ({
					call: prepareSyncDispute({ deployment, challengeId }),
					review: (
						<p>
							Record the arbitrator’s latest phase on challenge #
							{String(challengeId)}. This cannot decide the dispute.
						</p>
					),
					result: "Dispute phase synchronized.",
				})}
			/>
			<p>
				Either party may resolve a timeout from <Time seconds={deadline} />.{" "}
				{timeoutTerms}
			</p>
			{now !== undefined &&
				now >= deadline &&
				party &&
				(simulated ? (
					<Action
						label="Resolve timeout"
						build={({ deployment }) => ({
							call: prepareResolveTimeout({ deployment, challengeId }),
							review: (
								<>
									<p>
										Simulation only: the payment obligations are not specified.{" "}
										{timeoutTerms} {debunkingTerms} Bond at stake:{" "}
										<EthAmount wei={challenge.bondAtChallengeOpenWei} />.
									</p>
									<TimeoutRefund stake={challenge.counterStakeWei} />
								</>
							),
							result:
								"The timeout outcome was recorded separately from a merits ruling.",
						})}
					/>
				) : (
					<p>
						Timeout unavailable. Party payment obligations have not been
						specified for this arbitrator.
					</p>
				))}
			{simulated && (
				<Simulation
					dispute={dispute}
					reviewPrice={() => (
						<Price price={filing(challenge, detail.pool.challengeParams)} />
					)}
				/>
			)}
		</div>
	);
}
