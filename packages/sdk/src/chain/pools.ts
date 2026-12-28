import { poolRegistryAbi, poolStatusNames } from "@truth-post/sdk/abis";
import { resolveDeploymentId } from "../deployment.ts";
import { deriveRoundRewardFloorWei } from "../math.ts";
import type { Pool } from "../types.ts";
import {
	blockOrHead,
	type ChainSource,
	decodeEnum,
	existingIds,
	type IdRange,
	idCountAt,
	optionalId,
} from "./source.ts";

type PoolView = Awaited<ReturnType<typeof callPool>>;

function callPool(source: ChainSource, poolId: bigint, blockNumber: bigint) {
	return source.client.readContract({
		address: source.config.addresses.poolRegistry,
		abi: poolRegistryAbi,
		functionName: "pool",
		args: [poolId],
		blockNumber,
	});
}

function poolCount(source: ChainSource, blockNumber: bigint): Promise<bigint> {
	return idCountAt(source, blockNumber, () =>
		source.client.readContract({
			address: source.config.addresses.poolRegistry,
			abi: poolRegistryAbi,
			functionName: "poolCount",
			blockNumber,
		}),
	);
}

export function toPool(
	deploymentId: string,
	poolId: bigint,
	view: PoolView,
): Pool {
	const { config } = view;
	return {
		deploymentId,
		poolId,
		slug: config.slug,
		name: config.name,
		status: decodeEnum(poolStatusNames, view.status, "pool status"),
		topicDescription: config.topicDescription,
		packageHash: config.packageHash,
		claimTemplate: config.claimTemplate,
		evidencePolicy: config.evidencePolicy,
		relevancePolicy: config.relevancePolicy,
		withdrawalCooldownSeconds: config.withdrawalCooldownSeconds,
		protocolGracePeriodSeconds: config.protocolGracePeriodSeconds,
		challengeParams: config.challenge,
		relevanceParams: config.relevance,
		reputationParams: config.reputation,
		roundRewardFloorWei: deriveRoundRewardFloorWei(
			config.relevance.roundTargetSize,
			config.relevance.ethFeePerSeatWei,
		),
		successorPoolId: optionalId(view.successorPoolId),
		createdBy: view.createdBy,
		createdAt: view.createdAt,
	};
}

/** The pool as of block `at` (default: head), or null when no pool has that id. */
export async function readPool(
	source: ChainSource,
	poolId: bigint,
	at?: bigint,
): Promise<Pool | null> {
	const blockNumber = await blockOrHead(source, at);
	const [id] = existingIds(
		{ fromId: poolId, count: 1 },
		await poolCount(source, blockNumber),
	);
	if (id === undefined) return null;
	return toPool(
		resolveDeploymentId(source.config),
		id,
		await callPool(source, id, blockNumber),
	);
}

/** The existing pools among `range`, in id order, all read at the same block. */
export async function readPools(
	source: ChainSource,
	range: IdRange,
	at?: bigint,
): Promise<readonly Pool[]> {
	const blockNumber = await blockOrHead(source, at);
	const ids = existingIds(range, await poolCount(source, blockNumber));
	const deploymentId = resolveDeploymentId(source.config);
	return Promise.all(
		ids.map(async (id) =>
			toPool(deploymentId, id, await callPool(source, id, blockNumber)),
		),
	);
}
