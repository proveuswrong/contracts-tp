import assert from "node:assert/strict";
import * as sdk from "@truth-post/sdk";
import {
	adjudicationOutcomeNames,
	adjudicationSourceNames,
	confidenceAccrualStateNames,
	contracts,
	operationalStateNames,
	poolStatusNames,
	scoreOriginCode,
} from "@truth-post/sdk/abis";
import { getContract } from "viem";

export function contractViews(
	{ client, config }: sdk.ChainSource,
	blockNumber: bigint,
) {
	const { addresses, deploymentId } = config;
	const at = { blockNumber };
	const registry = getContract({
		client,
		abi: contracts.poolRegistry,
		address: addresses.poolRegistry,
	}).read;
	const claims = getContract({
		client,
		abi: contracts.claimRegistry,
		address: addresses.claimRegistry,
	}).read;

	async function checkPool(pool: sdk.Pool) {
		const { poolId } = pool;
		const stored = await registry.pool([poolId], at);
		const { challenge, relevance, reputation, ...metadata } = stored.config;
		assert.partialDeepStrictEqual(pool, {
			...metadata,
			deploymentId,
			challengeParams: challenge,
			relevanceParams: relevance,
			reputationParams: reputation,
			createdBy: stored.createdBy,
			createdAt: stored.createdAt,
			status: poolStatusNames[stored.status],
			successorPoolId: stored.successorPoolId || null,
		});
	}

	async function checkClaim(claim: sdk.Claim) {
		const { claimId } = claim;
		const [[stored, queue], [integral, accrual], score] = await Promise.all([
			claims.claim([claimId], at),
			claims.confidence([claimId], at),
			claims.relevanceScore([claimId], at),
		]);
		assert.partialDeepStrictEqual(claim, {
			deploymentId,
			poolId: stored.poolId,
			author: stored.author,
			currentRevision: stored.currentRevision,
			authorBondWei: stored.authorBondWei,
			withdrawalAvailableAt: stored.withdrawalAvailableAt || null,
			operationalState: operationalStateNames[stored.operationalState],
			adjudicationOutcome: adjudicationOutcomeNames[stored.adjudicationOutcome],
			adjudicationSource: adjudicationSourceNames[stored.adjudicationSource],
			confidenceIntegral: integral,
			confidenceAccrualState: confidenceAccrualStateNames[accrual],
			activeChallengeId: queue.activeChallengeId || null,
			queuedChallengeCount: Number(queue.queuedChallengeCount),
			createdAtBlock: stored.createdAtBlock,
			updatedAtBlock: stored.updatedAtBlock,
		});
		if (score.origin === scoreOriginCode.None)
			assert.equal(claim.relevanceScore, null);
		else {
			assert(claim.relevanceScore);
			assert.equal(sdk.compareFractions(claim.relevanceScore, score), 0);
		}
		assert.equal(claim.revisions.length, stored.currentRevision);
		for (const [i, revision] of claim.revisions.entries()) {
			const number = i + 1;
			const { content, ...publication } = await claims.revision(
				[claimId, number],
				at,
			);
			assert.partialDeepStrictEqual(revision, {
				revision: number,
				...content,
				...publication,
			});
			if (number === stored.currentRevision)
				assert.partialDeepStrictEqual(claim, content);
		}
	}

	return {
		checkPool,
		checkClaim,
		poolCount: () => registry.poolCount(at),
		claimCount: () => claims.claimCount(at),
		async newsParameters() {
			const { config: pool } = await registry.pool(
				[BigInt(config.newsPoolId)],
				at,
			);
			const { arbitrator, ddrProviderId, arbitratorExtraData, ...challenge } =
				pool.challenge;
			return {
				withdrawalCooldownSeconds: pool.withdrawalCooldownSeconds,
				protocolGracePeriodSeconds: pool.protocolGracePeriodSeconds,
				...challenge,
				...pool.relevance,
				...pool.reputation,
			};
		},
	};
}
