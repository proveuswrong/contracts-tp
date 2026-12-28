import { relevanceEngineAbi } from "@truth-post/sdk/abis";
import { type ChainSource, collectFromDeployment } from "./source.ts";

/** Ids of every relevance round opened for the item through `blockNumber`, ordinary and appeal. */
export async function readItemRoundIds(
	source: ChainSource,
	poolId: bigint,
	itemId: bigint,
	blockNumber: bigint,
): Promise<bigint[]> {
	const address = source.config.addresses.relevanceEngine;
	const juryIds = await collectFromDeployment(
		source,
		blockNumber,
		async (window) =>
			(
				await source.client.getContractEvents({
					address,
					abi: relevanceEngineAbi,
					eventName: "JuryOpened",
					args: { poolId, itemId },
					strict: true,
					...window,
				})
			).map((log) => log.args.juryId),
	);
	if (juryIds.length === 0) return [];
	return collectFromDeployment(source, blockNumber, async (window) =>
		(
			await source.client.getContractEvents({
				address,
				abi: relevanceEngineAbi,
				eventName: "RoundOpened",
				args: { juryId: juryIds },
				strict: true,
				...window,
			})
		).map((log) => log.args.roundId),
	);
}

export function readRoundView(
	source: ChainSource,
	roundId: bigint,
	blockNumber: bigint,
) {
	return source.client.readContract({
		address: source.config.addresses.relevanceEngine,
		abi: relevanceEngineAbi,
		functionName: "round",
		args: [roundId],
		blockNumber,
	});
}
