import { resolveDeploymentId } from "../deployment.ts";
import type { SourceHandle } from "../failover.ts";
import type { ReadSource } from "../read-source.ts";
import { readClaimDetail } from "./detail.ts";
import { readPool, readPoolBudget } from "./pools.ts";
import type { ChainSource } from "./source.ts";

const DEFAULT_LABEL = "Chain (direct)";

/** Thrown by the reads a direct-chain source cannot answer, such as feeds and health. */
export class IndexerRequiredError extends Error {
	constructor(read: string) {
		super(`${read} needs an indexer`);
		this.name = "IndexerRequiredError";
	}
}

export interface ChainSourceHandleOptions {
	readonly id?: string;
	readonly label?: string;
}

function indexerOnly(read: string): () => Promise<never> {
	return () => Promise.reject(new IndexerRequiredError(read));
}

/**
 * A failover source that answers pool records and claim details from one deployment's chain, with
 * no indexer. An answer read from chain is read at one head block, so its parts agree. Pool health is
 * null, since it summarizes indexed history; reads that need an indexer reject with
 * `IndexerRequiredError`.
 */
export function createChainSourceHandle(
	source: ChainSource,
	{ id, label = DEFAULT_LABEL }: ChainSourceHandleOptions = {},
): SourceHandle<ReadSource> {
	const deploymentId = resolveDeploymentId(source.config);
	const isOther = (requested: string | undefined) =>
		requested !== undefined && requested !== deploymentId;
	const head = () => source.client.getBlockNumber({ cacheTime: 0 });
	const read: ReadSource = {
		getHealth: indexerOnly("health"),
		listDeployments: indexerOnly("listing deployments"),
		getPools: indexerOnly("listing pools"),
		async getPool(poolId, requested) {
			if (isOther(requested)) return null;
			const blockNumber = await head();
			const [pool, budget] = await Promise.all([
				readPool(source, poolId, blockNumber),
				readPoolBudget(source, poolId, blockNumber),
			]);
			return pool === null || budget === null
				? null
				: { pool, budget, health: null };
		},
		getPoolHealth: indexerOnly("pool health"),
		getFeed: indexerOnly("a feed"),
		async getClaim(poolId, claimId, requested) {
			return isOther(requested)
				? null
				: readClaimDetail(source, poolId, claimId, await head());
		},
		listPoolRounds: indexerOnly("listing rounds"),
		getRound: indexerOnly("a round"),
		getAppealChain: indexerOnly("an appeal chain"),
		getCurator: indexerOnly("a curator view"),
		getAuthor: indexerOnly("an author view"),
		searchClaims: indexerOnly("search"),
	};
	return {
		id: id ?? `chain:${deploymentId}`,
		label,
		kind: "chain",
		source: read,
		freshness: async () => {
			const headBlock = await head();
			return { headBlock, chainHeadBlock: headBlock };
		},
	};
}
