import assert from "node:assert/strict";
import path from "node:path";
import * as sdk from "@truth-post/sdk";
import {
	adjudicationOutcomeCode,
	adjudicationOutcomeNames,
	adjudicationSourceCode,
	challengeStatusCode,
	operationalStateCode,
	poolStatusCode,
	reasonTypeCode,
	scoreOriginCode,
} from "@truth-post/sdk/abis";
import {
	type Address,
	createPublicClient,
	createWalletClient,
	http,
	parseEther,
} from "viem";
import { foundry } from "viem/chains";
import {
	decisions,
	objections,
	reasonFor,
	stories,
	tideClockCorrection,
} from "../../fixtures/scenario/stories.ts";
import { readJsonFileIfExists, writeJsonAtomic } from "../lib/json-file.ts";
import {
	CIVIC_POOL_SLUG as civic,
	DEFAULT_NEWS_POOL_SLUG,
	LEGACY_POOL_SLUG as legacy,
	POOL_SLUGS,
	type PoolSlug,
} from "../lib/policy-fixtures.ts";
import { advanceChainTime, getBlockTimestamp, rpcCall } from "../lib/rpc.ts";
import type { DeploymentRecord } from "../lib/runtime-config.ts";
import {
	DEV_PATHS,
	getSyntheticAccount,
	resolveCheckoutDir,
	STACK_CHAIN_ID,
	STACK_HOST,
	type StackUrls,
	SYNTHETIC_ACCOUNTS,
} from "../stack-config.ts";
import { openNewsroom } from "./publication.ts";
import {
	type AssessmentIds,
	contributionKeys,
	levelKeys,
	roundKeys,
	seedRounds,
	verifyRounds,
} from "./rounds.ts";

type Setup = {
	repoRoot: string;
	deployment: DeploymentRecord;
	urls: StackUrls;
	contractsDir?: string;
};
type Reads = ReturnType<typeof sdk.createContractReads>;
type State = keyof typeof stories;
type Disputed = keyof typeof objections;
const merits = Object.keys(decisions) as (keyof typeof decisions)[];
const bond = parseEther("0.1");
const deployer = getSyntheticAccount("deployer").address;
const authorOf = (key: State) => getSyntheticAccount(stories[key][0]).address;
const localReceiptPollMs = 10;
const deployedPoolCount = 1n;
const poolFor = (key: State) =>
	key === "budgetPaused" ? civic : DEFAULT_NEWS_POOL_SLUG;
const pausedPoolId = (poolIds: Record<PoolSlug, string>) =>
	BigInt(poolIds[poolFor("budgetPaused")]);
export type SeedManifest = AssessmentIds & {
	deploymentId: string;
	poolIds: Record<PoolSlug, string>;
	claimIds: Record<State, string>;
	challengeIds: Record<Disputed, string>;
};

function verifyIds(ids: Record<string, string>, keys: readonly string[]) {
	assert.deepEqual(Object.keys(ids).sort(), [...keys].sort());
	const values = Object.values(ids);
	assert.equal(new Set(values).size, values.length);
	for (const value of values) assert.match(value, /^[1-9]\d*$/);
}

async function verify(read: Reads, manifest: SeedManifest, chainTime?: bigint) {
	const { poolIds, claimIds, challengeIds } = manifest;
	verifyIds(poolIds, POOL_SLUGS);
	verifyIds(claimIds, Object.keys(stories));
	verifyIds(challengeIds, Object.keys(objections));
	verifyIds(manifest.roundIds, roundKeys);
	verifyIds(manifest.levelIds, levelKeys);
	verifyIds(manifest.contributionIds, contributionKeys);
	assert.equal(
		await read.poolCount(),
		BigInt(POOL_SLUGS.length),
		"All fixture pools must be deployed",
	);
	for (const slug of POOL_SLUGS) {
		const pool = await read.pool(BigInt(poolIds[slug]));
		assert.equal(pool.config.slug, slug);
		if (slug === legacy) {
			assert.equal(pool.status, poolStatusCode.Deprecated);
			assert.equal(
				pool.successorPoolId,
				BigInt(poolIds[DEFAULT_NEWS_POOL_SLUG]),
			);
		} else assert.equal(pool.status, poolStatusCode.Active);
	}
	assert((await read.budget(pausedPoolId(poolIds))).pausedForInsufficientFunds);
	const claim = async (key: State) => read.claim(BigInt(claimIds[key]));
	for (const key of Object.keys(stories) as State[]) {
		const [current] = await claim(key);
		assert.equal(current.poolId, BigInt(poolIds[poolFor(key)]));
		const { content } = await read.revision(
			BigInt(claimIds[key]),
			current.currentRevision,
		);
		assert(content.revisionHistoryCid, key);
	}
	assert.equal(
		(await claim("withdrawn"))[0].operationalState,
		operationalStateCode.Withdrawn,
	);
	assert.equal(
		(await claim("withdrawalPending"))[0].operationalState,
		operationalStateCode.WithdrawPending,
	);
	assert.equal(
		(await claim("pendingEdit"))[0].operationalState,
		operationalStateCode.PendingEdit,
	);
	assert.equal(
		(await claim("noAssessment"))[0].operationalState,
		operationalStateCode.Live,
	);
	assert.equal(
		(await read.relevanceScore(BigInt(claimIds.noAssessment))).origin,
		scoreOriginCode.None,
	);
	assert.equal(
		(await read.relevanceScore(BigInt(claimIds.challengeFailed))).origin,
		scoreOriginCode.JuryRuling,
		"Failed challenge must return to the ranked feed",
	);
	for (const key of [...merits, "timeout"] as const) {
		const [c] = await claim(key);
		const ch = await read.challenge(BigInt(challengeIds[key]));
		const outcome = key === "timeout" ? "Debunked" : decisions[key];
		assert.equal(ch.claimId, BigInt(claimIds[key]));
		assert.equal(ch.status, challengeStatusCode.Finalized);
		assert.equal(ch.reasonType, reasonTypeCode[reasonFor(key)]);
		assert.equal(
			c.operationalState,
			outcome === "ChallengeFailed"
				? operationalStateCode.Live
				: operationalStateCode.Closed,
		);
		assert.equal(c.adjudicationOutcome, adjudicationOutcomeCode[outcome]);
		assert.equal(
			c.adjudicationSource,
			key === "timeout"
				? adjudicationSourceCode.Timeout
				: adjudicationSourceCode.DDR,
		);
	}
	const [disputed, q] = await claim("underDispute");
	assert.equal(disputed.operationalState, operationalStateCode.Challenged);
	assert.equal(q.activeChallengeId, BigInt(challengeIds.underDispute));
	assert.equal(q.queuedChallengeCount, 1n);
	assert.equal(q.firstQueuedChallengeId, BigInt(challengeIds.queued));
	assert.equal(
		(await read.challenge(q.firstQueuedChallengeId)).status,
		challengeStatusCode.Queued,
	);
	await verifyRounds(read, manifest, chainTime);
}

export async function seedScenario({
	repoRoot,
	urls,
	deployment: record,
	contractsDir,
}: Setup): Promise<SeedManifest> {
	const deployment = sdk.parseDeploymentConfig(record);
	assert.equal(deployment.profile, "development");
	assert.equal(deployment.chainId, STACK_CHAIN_ID);
	assert(Object.values(deployment.developmentAdapters).every(Boolean));
	for (const endpoint of [urls.rpc, ...urls.gateways]) {
		const url = new URL(endpoint);
		assert(
			url.hostname === STACK_HOST &&
				url.protocol === "http:" &&
				endpoint === url.origin,
			"Expected local stack endpoint",
		);
	}
	const chain = foundry;
	const transport = http(urls.rpc);
	const publicClient = createPublicClient({
		chain,
		transport,
		cacheTime: 0,
		pollingInterval: localReceiptPollMs,
	});
	assert.equal(await publicClient.getChainId(), STACK_CHAIN_ID);
	const accounts = await rpcCall<Address[]>(urls.rpc, "eth_accounts");
	for (const { address } of SYNTHETIC_ACCOUNTS)
		assert(
			accounts.some((a) => a.toLowerCase() === address.toLowerCase()),
			"Missing unlocked synthetic account",
		);
	const read = sdk.createContractReads({ publicClient, deployment });
	const target = path.join(repoRoot, DEV_PATHS.seed);
	if (
		(await read.claimCount()) !== 0n ||
		(await read.poolCount()) !== deployedPoolCount
	) {
		const previous = await readJsonFileIfExists<SeedManifest>(target);
		assert(
			previous?.deploymentId === deployment.deploymentId,
			"Expected fresh development deployment or matching seed manifest",
		);
		await verify(read, previous, BigInt(await getBlockTimestamp(urls.rpc)));
		return previous;
	}
	async function send(call: sdk.PreparedCall, account: Address = deployer) {
		const walletClient = createWalletClient({ account, chain, transport });
		const tx = await sdk.submitPreparedCall({
			publicClient,
			walletClient,
			call,
		});
		const receipt = await tx.waitForReceipt();
		assert.equal(receipt.status, "success", tx.hash);
		return receipt;
	}
	async function until(deadline: bigint) {
		const seconds = Number(deadline) - (await getBlockTimestamp(urls.rpc));
		if (seconds > 0) await advanceChainTime(urls.rpc, seconds);
	}
	const newsPoolId = BigInt(deployment.newsPoolId);
	const { config } = await read.pool(newsPoolId);
	const newsroom = await openNewsroom(
		resolveCheckoutDir(repoRoot, "contractsDir", contractsDir),
		urls,
	);
	function bundle(slug: PoolSlug) {
		const pool = newsroom.bundles.find((b) => b.slug === slug);
		assert(pool, slug);
		return pool;
	}
	assert.equal(config.packageHash, bundle(DEFAULT_NEWS_POOL_SLUG).packageHash);
	async function createPool(slug: PoolSlug) {
		const { poolPackage, packageHash } = bundle(slug);
		const relevance = { ...config.relevance };
		if (slug === civic) {
			const civicScale = 2n;
			relevance.cadenceSeconds *= civicScale;
			relevance.seatSize *= civicScale;
		}
		const receipt = await send(
			sdk.prepareCreatePool({
				deployment,
				config: { ...config, ...poolPackage, packageHash, relevance },
			}),
		);
		const id = sdk.createdPoolId(deployment, receipt);
		assert(id, slug);
		return id;
	}
	const civicId = await createPool(civic);
	const legacyId = await createPool(legacy);
	await send(sdk.prepareDeprecatePool({ deployment, poolId: legacyId }));
	await send(
		sdk.prepareSetSuccessor({
			deployment,
			poolId: legacyId,
			successorPoolId: newsPoolId,
		}),
	);
	const poolIds = {
		[DEFAULT_NEWS_POOL_SLUG]: String(newsPoolId),
		[civic]: String(civicId),
		[legacy]: String(legacyId),
	};
	const claimIds = {} as SeedManifest["claimIds"];
	const challengeIds = {} as SeedManifest["challengeIds"];
	async function publish(key: State) {
		const slug = poolFor(key);
		const poolId = BigInt(poolIds[slug]);
		const content = await newsroom.revision(key, bundle(slug));
		const receipt = await send(
			sdk.prepareCreateClaim({ deployment, poolId, content, value: bond }),
			authorOf(key),
		);
		const claimId = sdk.publishedClaimId(deployment, receipt);
		assert(claimId, key);
		claimIds[key] = String(claimId);
		return claimId;
	}
	const challenger = getSyntheticAccount("challengerClara").address;
	async function amend() {
		const key = "amended";
		const claimId = BigInt(claimIds[key]);
		const [{ author, currentRevision, adjudicationOutcome }] =
			await read.claim(claimId);
		const priorAdjudicationOutcome =
			adjudicationOutcomeNames[adjudicationOutcome];
		assert(priorAdjudicationOutcome);
		const { content: predecessor } = await read.revision(
			claimId,
			currentRevision,
		);
		const content = await newsroom.revision(key, bundle(poolFor(key)), {
			predecessor,
			currentRevision,
			priorAdjudicationOutcome,
			...tideClockCorrection,
		});
		assert.equal(
			(await read.relevanceScore(claimId)).origin,
			scoreOriginCode.JuryRuling,
		);
		await send(sdk.prepareInitiateAmendment({ deployment, claimId }), author);
		await send(
			sdk.prepareFinalizeAmendment({ deployment, claimId, content }),
			author,
		);
		assert.equal(
			(await read.relevanceScore(claimId)).origin,
			scoreOriginCode.None,
		);
	}
	async function file(key: Disputed) {
		const story = key === "queued" ? "underDispute" : key;
		const claimId = BigInt(claimIds[story]);
		const [{ currentRevision }] = await read.claim(claimId);
		const { content } = await read.revision(claimId, currentRevision);
		const statement = await newsroom.counterEvidence(
			key,
			stories[story][1],
			claimId,
			currentRevision,
			content.claimManifestCid,
		);
		const { bondAtChallengeOpenWei, arbitrationFeeWei } =
			await read.quoteChallenge(claimId);
		const { totalValueWei: value } = sdk.quoteChallengePricing(
			bondAtChallengeOpenWei,
			config.challenge,
			arbitrationFeeWei,
		);
		const account =
			key === "queued"
				? getSyntheticAccount("challengerDevon").address
				: challenger;
		const receipt = await send(
			sdk.prepareFileChallenge({ deployment, claimId, ...statement, value }),
			account,
		);
		const result = sdk.filedChallengeResult(
			deployment,
			receipt,
			claimId,
			account,
		);
		assert(result, key);
		challengeIds[key] = String(result.challengeId);
		return result.challengeId;
	}
	const withdrawn = await publish("withdrawn");
	await send(
		sdk.prepareInitiateWithdrawal({ deployment, claimId: withdrawn }),
		authorOf("withdrawn"),
	);
	await publish("timeout");
	const timeout = await file("timeout");
	const { externalDisputeId } = await read.dispute(timeout);
	await send(
		sdk.prepareSetPaidShares({
			deployment,
			externalDisputeId,
			authorMet: false,
			challengerMet: true,
		}),
	);
	await until(
		(await read.challenge(timeout)).activatedAt +
			config.challenge.ddrTimeoutSeconds,
	);
	await send(
		sdk.prepareResolveTimeout({ deployment, challengeId: timeout }),
		challenger,
	);
	await send(sdk.prepareCompleteWithdrawal({ deployment, claimId: withdrawn }));

	const assessments = await seedRounds({
		deployment,
		poolId: newsPoolId,
		read,
		send,
		until,
		publish,
		amend,
		async mine() {
			await advanceChainTime(urls.rpc, 0);
		},
	});

	for (const key of merits) {
		if (!(key in claimIds)) await publish(key);
		const { externalDisputeId } = await read.dispute(await file(key));
		const dispute = { deployment, externalDisputeId };
		await send(sdk.prepareAdvancePhase(dispute));
		await send(sdk.prepareAdvancePhase(dispute));
		await send(
			sdk.prepareGiveRuling({
				...dispute,
				ruling: decisions[key],
				appealWindowSeconds: 0n,
			}),
		);
		await send(sdk.prepareExecuteRuling(dispute));
	}
	await publish("underDispute");
	await file("underDispute");
	await file("queued");
	await send(
		sdk.prepareInitiateWithdrawal({
			deployment,
			claimId: await publish("withdrawalPending"),
		}),
		authorOf("withdrawalPending"),
	);
	await send(
		sdk.prepareInitiateAmendment({
			deployment,
			claimId: await publish("pendingEdit"),
		}),
		authorOf("pendingEdit"),
	);
	await publish("noAssessment");
	await publish("budgetPaused");
	await send(
		sdk.prepareProcessDue({
			deployment,
			poolId: pausedPoolId(poolIds),
			maxItems: 1n,
		}),
	);
	const manifest = {
		deploymentId: deployment.deploymentId,
		poolIds,
		claimIds,
		challengeIds,
		...assessments,
	};
	await verify(read, manifest);
	await writeJsonAtomic(target, manifest);
	return manifest;
}
