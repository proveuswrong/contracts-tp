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
	const ledger = getContract({
		client,
		abi: contracts.poolBudgetLedger,
		address: addresses.poolBudgetLedger,
	}).read;
	const claims = getContract({
		client,
		abi: contracts.claimRegistry,
		address: addresses.claimRegistry,
	}).read;
	const engine = getContract({
		client,
		abi: contracts.relevanceEngine,
		address: addresses.relevanceEngine,
	}).read;
	const appeals = getContract({
		client,
		abi: contracts.appealChains,
		address: addresses.appealChains,
	}).read;

	async function checkPool({ pool, budget, health }: sdk.PoolRecord) {
		const { poolId } = pool;
		const [stored, funds] = await Promise.all([
			registry.pool([poolId], at),
			ledger.budget([poolId], at),
		]);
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
		assert.partialDeepStrictEqual(budget, {
			...funds,
			poolId,
			deploymentId,
			lastCreditedAt: funds.lastCreditedAt || null,
			lastDebitedAt: funds.lastDebitedAt || null,
		});
		assert.partialDeepStrictEqual(health, {
			poolId,
			deploymentId,
			budget,
			indexerHeadBlock: blockNumber,
			chainHeadBlock: blockNumber,
			lagBlocks: 0n,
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

	async function checkContributions(position: sdk.AppealPosition) {
		for (const entry of position.contributions) {
			const record = await appeals.contribution([entry.contributionId], at);
			assert.equal(record.positionId, position.positionId);
			assert.partialDeepStrictEqual(entry, {
				backer: record.backer,
				amountWei: record.amountWei,
				intervalStart: record.intervalStart,
				claimed: record.collected,
			});
		}
	}

	async function checkRoundsAndAppeals({
		rounds,
		appealChains,
	}: sdk.ClaimDetail) {
		for (const round of rounds) {
			const stored = await engine.round([round.roundId], at);
			assert.partialDeepStrictEqual(round, {
				...stored.target,
				claimId: stored.itemId,
				poolId: stored.poolId,
				snapshotBlock: stored.timetable.snapshotBlock,
				targetRoundSize: Number(stored.plannedSeats),
				actualDraftSize: Number(stored.drawnSeats),
			});
		}
		for (const chain of appealChains) {
			const stored = await appeals.chain([chain.chainId], at);
			assert.partialDeepStrictEqual(chain, {
				...stored.target,
				claimId: stored.itemId,
				poolId: stored.poolId,
				originRoundId: stored.originRoundId,
			});
			for (const level of chain.levels) {
				const terms = await appeals.level([level.levelId], at);
				assert.equal(terms.chainId, chain.chainId);
				assert.partialDeepStrictEqual(level, {
					level: terms.depth,
					referencedRoundId: terms.referencedRoundId,
					maxFeeWei: terms.feeCeilingWei,
					positionTargetWei: terms.positionTargetWei,
					admissionClosesAt: terms.admissionClosesAt,
					fundingClosesAt: terms.fundingClosesAt,
				});
				assert.deepEqual(
					level.positions.map((p) => p.positionId),
					await appeals.levelPositions([level.levelId], at),
				);
				await Promise.all(level.positions.map(checkContributions));
			}
		}
	}

	return {
		checkPool,
		checkClaim,
		checkRoundsAndAppeals,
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
