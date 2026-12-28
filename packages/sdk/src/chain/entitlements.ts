import {
	appealChainsAbi,
	entitlementKindNames,
	poolBudgetLedgerAbi,
} from "@truth-post/sdk/abis";
import { type Address, isAddressEqual, zeroAddress } from "viem";
import { resolveDeploymentId } from "../deployment.ts";
import type { Entitlement, EntitlementKind } from "../types.ts";
import { blockOrHead, type ChainSource, decodeEnum } from "./source.ts";

export type AppealPaymentStatus = (typeof entitlementKindNames)[number];

/** What the pool budget ledger owes `owner` in jury fees, and where it would pay it now. */
export interface FeePayment {
	readonly owner: Address;
	readonly currentReceiver: Address;
	readonly amountWei: bigint;
}

/**
 * One appeal contribution's payment: `owner` is the recorded backer, `status` is `Locked` until
 * the level's outcome decides between a refund and a payout, and `amountWei` stays as decided
 * after collection.
 */
export interface AppealPayment {
	readonly contributionId: bigint;
	readonly owner: Address;
	readonly currentReceiver: Address;
	readonly status: AppealPaymentStatus;
	readonly amountWei: bigint;
	readonly collected: boolean;
}

const NOTHING_OWED = 0n;
const ETH = "ETH";
const appealKinds: Readonly<
	Record<Exclude<AppealPaymentStatus, "Locked">, EntitlementKind>
> = {
	Refund: "EthAppealRefund",
	Payout: "EthAppealPayout",
};

type EntitlementIds = Pick<Entitlement, "entitlementId" | "sourceId">;

/** Ids of `owner`'s jury-fee entitlement, shared by every read source so their records compare equal. */
export function juryFeeEntitlementIds(owner: Address): EntitlementIds {
	const key = owner.toLowerCase();
	return { entitlementId: `eth-jury-fee:${key}`, sourceId: `budget:${key}` };
}

/** Ids of contribution `contributionId`'s refund or payout entitlement, shared by every read source. */
export function appealEntitlementIds(contributionId: bigint): EntitlementIds {
	const id = String(contributionId);
	return {
		entitlementId: `appeal-contribution:${id}`,
		sourceId: `contribution:${id}`,
	};
}

function predatesDeployment(source: ChainSource, blockNumber: bigint) {
	return blockNumber < BigInt(source.config.deploymentBlock);
}

/** The fee payment for any `owner`, including one owed nothing, as of block `at` (default: head). */
export async function readFeePayment(
	source: ChainSource,
	owner: Address,
	at?: bigint,
): Promise<FeePayment> {
	const blockNumber = await blockOrHead(source, at);
	if (predatesDeployment(source, blockNumber)) {
		return { owner, currentReceiver: owner, amountWei: NOTHING_OWED };
	}
	const ledger = {
		address: source.config.addresses.poolBudgetLedger,
		abi: poolBudgetLedgerAbi,
		args: [owner],
		blockNumber,
	} as const;
	const [amountWei, currentReceiver] = await Promise.all([
		source.client.readContract({ ...ledger, functionName: "entitlement" }),
		source.client.readContract({ ...ledger, functionName: "receivingAddress" }),
	]);
	return { owner, currentReceiver, amountWei };
}

/** The payment of contribution `contributionId` as of block `at` (default: head), or null when no contribution has that id. */
export async function readAppealPayment(
	source: ChainSource,
	contributionId: bigint,
	at?: bigint,
): Promise<AppealPayment | null> {
	const blockNumber = await blockOrHead(source, at);
	const appeals = {
		address: source.config.addresses.appealChains,
		abi: appealChainsAbi,
		blockNumber,
	} as const;
	if (predatesDeployment(source, blockNumber)) return null;
	const { backer } = await source.client.readContract({
		...appeals,
		functionName: "contribution",
		args: [contributionId],
	});
	if (isAddressEqual(backer, zeroAddress)) return null;
	const [[code, amountWei, collected], currentReceiver] = await Promise.all([
		source.client.readContract({
			...appeals,
			functionName: "entitlement",
			args: [contributionId],
		}),
		source.client.readContract({
			...appeals,
			functionName: "receivingAddress",
			args: [backer],
		}),
	]);
	return {
		contributionId,
		owner: backer,
		currentReceiver,
		status: decodeEnum(entitlementKindNames, code, "entitlement kind"),
		amountWei,
		collected,
	};
}

/** The jury-fee entitlement of `owner`, or null while nothing is owed. */
export async function readFeeEntitlement(
	source: ChainSource,
	owner: Address,
	at?: bigint,
): Promise<Entitlement | null> {
	const payment = await readFeePayment(source, owner, at);
	if (payment.amountWei === NOTHING_OWED) return null;
	return {
		deploymentId: resolveDeploymentId(source.config),
		...juryFeeEntitlementIds(owner),
		kind: "EthJuryFee",
		asset: ETH,
		owner,
		currentReceiver: payment.currentReceiver,
		amount: payment.amountWei,
		claimable: true,
		claimed: false,
	};
}

/**
 * The entitlement of contribution `contributionId`, or null when it is unknown, still locked or
 * decided at zero; a locked contribution is visible through `readAppealPayment`.
 */
export async function readAppealEntitlement(
	source: ChainSource,
	contributionId: bigint,
	at?: bigint,
): Promise<Entitlement | null> {
	const payment = await readAppealPayment(source, contributionId, at);
	if (
		payment === null ||
		payment.status === "Locked" ||
		payment.amountWei === NOTHING_OWED
	) {
		return null;
	}
	return {
		deploymentId: resolveDeploymentId(source.config),
		...appealEntitlementIds(payment.contributionId),
		kind: appealKinds[payment.status],
		asset: ETH,
		owner: payment.owner,
		currentReceiver: payment.currentReceiver,
		amount: payment.amountWei,
		claimable: !payment.collected,
		claimed: payment.collected,
	};
}
