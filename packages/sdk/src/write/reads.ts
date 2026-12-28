import { contracts, entitlementKindNames } from "@truth-post/sdk/abis";
import {
	type Address,
	getContract,
	isAddressEqual,
	type PublicClient,
	parseEventLogs,
	type TransactionReceipt,
} from "viem";
import type { DeploymentConfig } from "../deployment.ts";

export function wakeRequest(poolId: bigint, itemId: bigint) {
	return {
		key: "ordinaryRoundScheduler",
		functionName: "wake",
		args: [poolId, itemId],
	} as const;
}

export function createContractReads({
	publicClient: client,
	deployment: { addresses: a },
}: {
	publicClient: PublicClient;
	deployment: DeploymentConfig;
}) {
	const at = <K extends keyof typeof contracts>(key: K) =>
		getContract({ client, abi: contracts[key], address: a[key] });
	const challenge = at("challengeManager").read;
	const budget = at("poolBudgetLedger").read;
	const stake = at("stakeLedger").read;
	const token = at("utilityToken").read;
	const appeals = at("appealChains").read;
	const engine = at("relevanceEngine").read;
	const scheduler = at("ordinaryRoundScheduler").read;
	const claims = at("claimRegistry").read;
	const pools = at("poolRegistry").read;
	return {
		poolCount: () => pools.poolCount(),
		pool: (id: bigint) => pools.pool([id]),
		budget: (poolId: bigint) => budget.budget([poolId]),
		claimCount: () => claims.claimCount(),
		claim: (id: bigint) => claims.claim([id]),
		revision: (claimId: bigint, revision: number) =>
			claims.revision([claimId, revision]),
		relevanceScore: (claimId: bigint) => claims.relevanceScore([claimId]),
		challenge: (id: bigint) => challenge.challenge([id]),
		quoteChallenge: (id: bigint) => challenge.quoteChallenge([id]),
		cancellationWindowSeconds: () => challenge.cancellationWindowSeconds(),
		refundAvailable: (id: bigint) => challenge.refundAvailable([id]),
		dispute: (id: bigint) => challenge.dispute([id]),
		creditOf: (account: Address) => challenge.creditOf([account]),
		balanceOf: (account: Address) => token.balanceOf([account]),
		allowance: (owner: Address, spender: Address) =>
			token.allowance([owner, spender]),
		rewardBalance: (poolId: bigint, account: Address) =>
			stake.rewardBalance([poolId, account]),
		feeEntitlement: (account: Address) => budget.entitlement([account]),
		feeReceivingAddress: (account: Address) =>
			budget.receivingAddress([account]),
		appealReceivingAddress: (account: Address) =>
			appeals.receivingAddress([account]),
		contributionEntitlement: async (id: bigint) => {
			const [code, amountWei, collected] = await appeals.entitlement([id]);
			const kind = entitlementKindNames[code];
			if (!kind) throw new Error("Unknown contribution entitlement.");
			return { kind, amountWei, collected };
		},
		levelStatus: (levelId: bigint) => appeals.levelStatus([levelId]),
		levelReferencing: (roundId: bigint) => appeals.levelReferencing([roundId]),
		level: (levelId: bigint) => appeals.level([levelId]),
		position: (positionId: bigint) => appeals.position([positionId]),
		positionOf: (levelId: bigint, proposalHundredths: number) =>
			appeals.positionOf([levelId, proposalHundredths]),
		committeeReference: (roundId: bigint) =>
			appeals.committeeReference([roundId]),
		dueHead: (poolId: bigint) => scheduler.dueHead([poolId]),
		activeOrdinaryRound: (poolId: bigint, itemId: bigint) =>
			scheduler.activeOrdinaryRound([poolId, itemId]),
		canWake: async (poolId: bigint, itemId: bigint) => {
			const { key, ...request } = wakeRequest(poolId, itemId);
			return (
				await client.simulateContract({
					address: a[key],
					abi: contracts[key],
					...request,
				})
			).result;
		},
		nextRelevanceRoundAt: (poolId: bigint, itemId: bigint) =>
			scheduler.nextRelevanceRoundAt([poolId, itemId]),
		round: (roundId: bigint) => engine.round([roundId]),
		draftedCurators: (roundId: bigint) => engine.draftedCurators([roundId]),
		seat: (roundId: bigint, curator: Address) =>
			engine.seat([roundId, curator]),
		currentAttempt: (juryId: bigint) => engine.currentAttempt([juryId]),
		retryAvailableAt: (juryId: bigint) => engine.retryAvailableAt([juryId]),
	};
}

type Receipt = Pick<TransactionReceipt, "logs">;

function events<K extends keyof typeof contracts>(
	deployment: DeploymentConfig,
	receipt: Receipt,
	key: K,
) {
	const logs = receipt.logs.filter((log) =>
		isAddressEqual(log.address, deployment.addresses[key]),
	);
	return parseEventLogs({ abi: contracts[key], logs });
}

export function feeCollectionResult(
	deployment: DeploymentConfig,
	receipt: Receipt,
	owner: Address,
) {
	return events(deployment, receipt, "poolBudgetLedger")
		.filter(
			(log) =>
				log.eventName === "CollectionRejected" ||
				log.eventName === "EntitlementCollected",
		)
		.find((log) => isAddressEqual(log.args.owner, owner));
}
export function filedChallengeResult(
	deployment: DeploymentConfig,
	receipt: Receipt,
	claimId: bigint,
	challenger: Address,
) {
	return events(deployment, receipt, "challengeManager")
		.filter((log) => log.eventName === "ChallengeUpdated")
		.find(
			({ args }) =>
				args.claimId === claimId &&
				isAddressEqual(args.data.challenger, challenger),
		)?.args;
}
export function fundingResult(
	deployment: DeploymentConfig,
	receipt: Receipt,
	backer: Address,
	positionId?: bigint,
) {
	return events(deployment, receipt, "appealChains")
		.filter((log) => log.eventName === "ContributionAccepted")
		.find(
			({ args }) =>
				isAddressEqual(args.backer, backer) &&
				(positionId === undefined || args.positionId === positionId),
		)?.args;
}
export function roundResult(deployment: DeploymentConfig, receipt: Receipt) {
	return events(deployment, receipt, "relevanceEngine").find(
		(log) =>
			log.eventName === "RoundOpened" ||
			log.eventName === "RoundDrafted" ||
			log.eventName === "RoundCancelled" ||
			log.eventName === "RulingIssued" ||
			log.eventName === "CommitteeSettled",
	);
}
export function createdPoolId(deployment: DeploymentConfig, receipt: Receipt) {
	return events(deployment, receipt, "poolRegistry").find(
		(log) => log.eventName === "PoolCreated",
	)?.args.poolId;
}
export function publishedClaimId(
	deployment: DeploymentConfig,
	receipt: Receipt,
) {
	return events(deployment, receipt, "claimRegistry").find(
		(log) => log.eventName === "RevisionPublished",
	)?.args.claimId;
}
