import {
	adjudicationOutcomeNames,
	contracts,
	inflowCode,
	reasonTypeCode,
} from "@truth-post/sdk/abis";
import {
	type Abi,
	type Address,
	type ContractFunctionArgs,
	type ContractFunctionName,
	encodeFunctionData,
	type Hex,
} from "viem";
import { foundry } from "viem/chains";
import {
	assertProposalHundredths,
	assertReportThousandths,
} from "../constants.ts";
import type { DeploymentConfig } from "../deployment.ts";
import type { ChallengeReasonType } from "../types.ts";
import { wakeRequest } from "./reads.ts";
import type { PreparedCall } from "./submit.ts";

type Contract = keyof typeof contracts;
type Write = "payable" | "nonpayable";
type Args<
	K extends Contract,
	N extends ContractFunctionName<(typeof contracts)[K], Write>,
> = ContractFunctionArgs<(typeof contracts)[K], Write, N>;
function call<
	K extends Contract,
	N extends ContractFunctionName<(typeof contracts)[K], Write>,
>(
	deployment: DeploymentConfig,
	key: K,
	functionName: N,
	args: Args<K, N> & readonly unknown[],
	value = 0n,
): PreparedCall {
	if (key === "arbitrator") requireSimulation(deployment, key);
	const abi: Abi = contracts[key];
	const data = encodeFunctionData<Abi>({ abi, functionName, args });
	return {
		chainId: deployment.chainId,
		address: deployment.addresses[key],
		data,
		value,
	};
}

type Target = { deployment: DeploymentConfig };
type Pool = Target & { poolId: bigint };
type Claim = Target & { claimId: bigint };
type Challenge = Target & { challengeId: bigint };
type Round = Target & { roundId: bigint };
type Level = Target & { levelId: bigint };
type Dispute = Target & { externalDisputeId: bigint };
type Payment = { value: bigint };
type Stake = { amount: bigint };
type Receiver = Target & { receiver: Address };
type Score = { reportThousandths: number; salt: Hex };
type Leak = Round & Score & { accused: Address };
type Revision = { content: Args<"claimRegistry", "createClaim">[1] };
type Evidence = { evidence: Args<"challengeManager", "submitEvidence">[1] };

export const prepareCreatePool = ({
	deployment,
	config,
}: Target & { config: Args<"poolRegistry", "createPool">[0] }) =>
	call(deployment, "poolRegistry", "createPool", [config]);
export const prepareDeprecatePool = ({ deployment, poolId }: Pool) =>
	call(deployment, "poolRegistry", "deprecatePool", [poolId]);
export const prepareSetSuccessor = ({
	deployment,
	poolId,
	successorPoolId,
}: Pool & { successorPoolId: bigint }) =>
	call(deployment, "poolRegistry", "setSuccessor", [poolId, successorPoolId]);
export const prepareTopUp = ({ deployment, poolId, value }: Pool & Payment) =>
	call(
		deployment,
		"poolBudgetLedger",
		"credit",
		[poolId, inflowCode.TopUp],
		value,
	);

export const prepareCreateClaim = ({
	deployment,
	poolId,
	content,
	value,
}: Pool & Revision & Payment) =>
	call(deployment, "claimRegistry", "createClaim", [poolId, content], value);
export const prepareInitiateAmendment = ({ deployment, claimId }: Claim) =>
	call(deployment, "claimRegistry", "initiateAmendment", [claimId]);
export const prepareFinalizeAmendment = ({
	deployment,
	claimId,
	content,
}: Claim & Revision) =>
	call(deployment, "claimRegistry", "finalizeAmendment", [claimId, content]);
export const prepareInitiateWithdrawal = ({ deployment, claimId }: Claim) =>
	call(deployment, "claimRegistry", "initiateWithdrawal", [claimId]);
export const prepareCompleteWithdrawal = ({ deployment, claimId }: Claim) =>
	call(deployment, "claimRegistry", "completeWithdrawal", [claimId]);
export const prepareInitiateBondAdjustment = ({
	deployment,
	claimId,
	newBondWei,
	value,
}: Claim & Payment & { newBondWei: bigint }) =>
	call(
		deployment,
		"claimRegistry",
		"initiateBondAdjustment",
		[claimId, newBondWei],
		value,
	);
export const prepareApplyBondAdjustment = ({ deployment, claimId }: Claim) =>
	call(deployment, "claimRegistry", "applyBondAdjustment", [claimId]);

export const prepareFileChallenge = ({
	deployment,
	claimId,
	reasonType,
	challengedProposition,
	counterEvidence,
	value,
}: Claim &
	Payment & {
		reasonType: ChallengeReasonType;
		challengedProposition: string;
		counterEvidence: Evidence["evidence"];
	}) =>
	call(
		deployment,
		"challengeManager",
		"fileChallenge",
		[
			claimId,
			reasonTypeCode[reasonType],
			challengedProposition,
			counterEvidence,
		],
		value,
	);
export const prepareSubmitEvidence = ({
	deployment,
	challengeId,
	evidence,
}: Challenge & Evidence) =>
	call(deployment, "challengeManager", "submitEvidence", [
		challengeId,
		evidence,
	]);
export const prepareSubmitPreChallengeEvidence = ({
	deployment,
	claimId,
	evidence,
}: Claim & Evidence) =>
	call(deployment, "challengeManager", "submitPreChallengeEvidence", [
		claimId,
		evidence,
	]);
export const prepareCancelChallenge = ({
	deployment,
	challengeId,
}: Challenge) =>
	call(deployment, "challengeManager", "cancelChallenge", [challengeId]);
export const prepareActivateChallenge = ({
	deployment,
	challengeId,
}: Challenge) =>
	call(deployment, "challengeManager", "activateChallenge", [challengeId]);
export const prepareCollectRefund = ({ deployment, challengeId }: Challenge) =>
	call(deployment, "challengeManager", "collectRefund", [challengeId]);
export const prepareSyncDispute = ({ deployment, challengeId }: Challenge) =>
	call(deployment, "challengeManager", "syncDispute", [challengeId]);
export const prepareResolveTimeout = ({ deployment, challengeId }: Challenge) =>
	call(deployment, "challengeManager", "resolveTimeout", [challengeId]);
export const prepareWithdrawCredit = ({ deployment, receiver }: Receiver) =>
	call(deployment, "challengeManager", "withdrawCredit", [receiver]);

function requireSimulation(
	deployment: DeploymentConfig,
	adapter: keyof DeploymentConfig["developmentAdapters"],
) {
	if (
		deployment.chainId !== foundry.id ||
		deployment.profile !== "development" ||
		!deployment.developmentAdapters[adapter]
	)
		throw new Error("This simulation requires the local development adapter.");
}
export const mockRulings = Object.freeze(
	adjudicationOutcomeNames.map((name) =>
		name === "Unchallenged" ? "Refusal" : name,
	),
);
export const prepareAdvancePhase = ({
	deployment,
	externalDisputeId,
}: Dispute) =>
	call(deployment, "arbitrator", "advancePhase", [externalDisputeId]);
export const prepareGiveRuling = ({
	deployment,
	externalDisputeId,
	ruling,
	appealWindowSeconds,
}: Dispute & {
	ruling: (typeof mockRulings)[number];
	appealWindowSeconds: bigint;
}) =>
	call(deployment, "arbitrator", "giveRuling", [
		externalDisputeId,
		BigInt(mockRulings.indexOf(ruling)),
		appealWindowSeconds,
	]);
export const prepareExecuteRuling = ({
	deployment,
	externalDisputeId,
}: Dispute) =>
	call(deployment, "arbitrator", "executeRuling", [externalDisputeId]);
export const prepareSetPaidShares = ({
	deployment,
	externalDisputeId,
	authorMet,
	challengerMet,
}: Dispute & { authorMet: boolean; challengerMet: boolean }) =>
	call(deployment, "arbitrator", "setPaidShares", [
		externalDisputeId,
		authorMet,
		challengerMet,
	]);
export const prepareAppeal = ({ deployment, externalDisputeId }: Dispute) =>
	call(deployment, "arbitrator", "appeal", [externalDisputeId, "0x"]);
export const prepareMint = ({
	deployment,
	to,
	amount,
}: Target & Stake & { to: Address }) => {
	const adapter = "utilityToken";
	requireSimulation(deployment, adapter);
	return call(deployment, adapter, "mint", [to, amount]);
};
export const prepareApprove = ({
	deployment,
	spender,
	amount,
}: Target & Stake & { spender: Address }) =>
	call(deployment, "utilityToken", "approve", [spender, amount]);
export const prepareDeposit = ({ deployment, poolId, amount }: Pool & Stake) =>
	call(deployment, "stakeLedger", "deposit", [poolId, amount]);
export const prepareWithdraw = ({ deployment, poolId, amount }: Pool & Stake) =>
	call(deployment, "stakeLedger", "withdraw", [poolId, amount]);
export const prepareExit = ({ deployment, poolId }: Pool) =>
	call(deployment, "stakeLedger", "exit", [poolId]);
export const prepareClaimRewards = ({ deployment, poolId }: Pool) =>
	call(deployment, "stakeLedger", "claimRewards", [poolId]);
export const prepareCollectFees = ({
	deployment,
	owners,
}: Target & { owners: readonly Address[] }) =>
	call(deployment, "poolBudgetLedger", "collect", [owners]);
export const prepareSetFeeReceivingAddress = ({
	deployment,
	receiver,
}: Receiver) =>
	call(deployment, "poolBudgetLedger", "setReceivingAddress", [receiver]);

export const prepareProcessDue = ({
	deployment,
	poolId,
	maxItems,
}: Pool & { maxItems: bigint }) =>
	call(deployment, "ordinaryRoundScheduler", "processDue", [poolId, maxItems]);
export const prepareWake = ({
	deployment,
	poolId,
	itemId,
}: Pool & { itemId: bigint }) => {
	const { key, functionName, args } = wakeRequest(poolId, itemId);
	return call(deployment, key, functionName, args);
};
export const prepareDraft = ({ deployment, roundId }: Round) =>
	call(deployment, "relevanceEngine", "draft", [roundId]);
export const prepareRetryJury = ({
	deployment,
	juryId,
}: Target & { juryId: bigint }) =>
	call(deployment, "relevanceEngine", "retryJury", [juryId]);
export const prepareCommit = ({
	deployment,
	roundId,
	commitment,
}: Round & { commitment: Hex }) =>
	call(deployment, "relevanceEngine", "commit", [roundId, commitment]);
export const prepareReveal = ({
	deployment,
	roundId,
	reportThousandths,
	salt,
}: Round & Score) =>
	call(deployment, "relevanceEngine", "reveal", [
		roundId,
		assertReportThousandths(reportThousandths),
		salt,
	]);
export const prepareReportLeakOpenly = ({
	deployment,
	roundId,
	accused,
	reportThousandths,
	salt,
}: Leak) =>
	call(deployment, "relevanceEngine", "reportLeakOpenly", [
		roundId,
		accused,
		assertReportThousandths(reportThousandths),
		salt,
	]);
export const prepareRegisterSealedLeak = ({
	deployment,
	roundId,
	accused,
	seal,
}: Round & { accused: Address; seal: Hex }) =>
	call(deployment, "relevanceEngine", "registerSealedLeak", [
		roundId,
		accused,
		seal,
	]);
export const prepareOpenSealedLeak = ({
	deployment,
	roundId,
	accused,
	reporter,
	reportThousandths,
	salt,
	sealNonce,
}: Leak & { reporter: Address; sealNonce: Hex }) =>
	call(deployment, "relevanceEngine", "openSealedLeak", [
		roundId,
		accused,
		reporter,
		assertReportThousandths(reportThousandths),
		salt,
		sealNonce,
	]);
export const prepareComplete = ({ deployment, roundId }: Round) =>
	call(deployment, "relevanceEngine", "complete", [roundId]);
export const prepareSettleSeats = ({
	deployment,
	roundId,
	curators,
}: Round & { curators: readonly Address[] }) =>
	call(deployment, "relevanceEngine", "settleSeats", [roundId, curators]);
export const prepareSettleCommittee = ({
	deployment,
	roundId,
	maxCurators,
}: Round & { maxCurators: bigint }) =>
	call(deployment, "relevanceEngine", "settleCommittee", [
		roundId,
		maxCurators,
	]);

export const prepareFund = ({
	deployment,
	levelId,
	proposalHundredths,
	value,
}: Level & Payment & { proposalHundredths: number }) =>
	call(
		deployment,
		"appealChains",
		"fund",
		[levelId, assertProposalHundredths(proposalHundredths)],
		value,
	);
export const prepareCommitAppealJury = ({ deployment, levelId }: Level) =>
	call(deployment, "appealChains", "commitAppealJury", [levelId]);
export const prepareSettleLevel = ({ deployment, levelId }: Level) =>
	call(deployment, "appealChains", "settleLevel", [levelId]);
export const prepareRecordOutcome = ({ deployment, levelId }: Level) =>
	call(deployment, "appealChains", "recordOutcome", [levelId]);
export const prepareCollectContribution = ({
	deployment,
	contributionId,
}: Target & { contributionId: bigint }) =>
	call(deployment, "appealChains", "collect", [contributionId]);
export const prepareCollectContributions = ({
	deployment,
	contributionIds,
}: Target & { contributionIds: readonly bigint[] }) =>
	call(deployment, "appealChains", "collectMany", [contributionIds]);
export const prepareSetAppealReceivingAddress = ({
	deployment,
	receiver,
}: Receiver) =>
	call(deployment, "appealChains", "setReceivingAddress", [receiver]);
