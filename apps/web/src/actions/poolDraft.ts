import {
	buildPoolPackageBundle,
	ClaimTemplateSchema,
	EvidencePolicySchema,
	lintPolicyAgainstChain,
	PoolPackageSchema,
	RelevancePolicySchema,
	type Schema,
} from "@truth-post/content";
import {
	type ChallengeParams,
	REFERENCE_NEWS_POOL_DEFAULTS as defaults,
	deriveRoundRewardFloorWei,
	type RelevanceParams,
	type ReputationParams,
} from "@truth-post/sdk";
import { isHex, zeroHash } from "viem";
import { integer } from "./amounts.ts";
import { address, checked, value } from "./input.ts";

type Settings = Omit<typeof defaults, "illustrativeOnly">;
type FieldNames<T> = Record<keyof T, string>;
export const timing = {
	withdrawalCooldownSeconds: "Withdrawal cooldown (seconds)",
	protocolGracePeriodSeconds: "Bond adjustment grace (seconds)",
} satisfies FieldNames<
	Pick<Settings, "withdrawalCooldownSeconds" | "protocolGracePeriodSeconds">
>;
export const challenge = {
	minChallengeStakeWei: "Minimum counter-stake (wei)",
	challengeTaxBps: "Challenge tax (basis points)",
	counterStakeAuthorSplitBps:
		"Author share of failed counter-stake (basis points)",
	ddrTimeoutSeconds: "Dispute timeout (seconds)",
} satisfies FieldNames<
	Omit<ChallengeParams, "arbitrator" | "arbitratorExtraData" | "ddrProviderId">
>;
export const relevance = {
	seatSize: "Seat size (smallest token units)",
	roundTargetSize: "Target seats per round",
	cadenceSeconds: "Cadence (seconds)",
	commitWindowSeconds: "Commit window (seconds)",
	revealWindowSeconds: "Reveal window (seconds)",
	proofWindowSeconds: "Proof window (seconds)",
	randomnessDeadlineSeconds: "Randomness deadline (seconds)",
	coherenceKWad: "Coherence K (scaled)",
	epsilonSigmaWad: "Deviation floor (scaled)",
	leakSlashMultiplier: "Leak slash multiplier",
	ethFeePerSeatWei: "Service fee per seat (wei)",
	appealAdmissionSeconds: "Appeal admission (seconds)",
	appealFundingSeconds: "Appeal funding (seconds)",
	appealContributionMultiplierWad: "Appeal contribution multiplier (scaled)",
} satisfies FieldNames<RelevanceParams>;
export const reputation = {
	authorReputationDecayBpsPerEpoch: "Reputation decay per epoch (basis points)",
	authorReputationDecayEpochSeconds: "Reputation epoch (seconds)",
	authorBustSlashBps: "Reputation lost on debunking (basis points)",
	authorChallengeFailedRepReward: "Reward for a failed challenge (scaled)",
} satisfies FieldNames<ReputationParams>;

export function keys<T extends object>(object: T) {
	return Object.keys(object) as (keyof T & string)[];
}

type Parsed<T> = {
	[K in keyof T]: K extends keyof Settings
		? Settings[K] extends number
			? number
			: bigint
		: never;
};
function parameters<T extends Partial<Record<keyof Settings, string>>>(
	data: FormData,
	labels: T,
) {
	return Object.fromEntries(
		keys(labels).map((key) => {
			const input = integer(value(data, key));
			if (typeof defaults[key as keyof Settings] === "bigint")
				return [key, input];
			if (input > Number.MAX_SAFE_INTEGER)
				throw new Error(`${labels[key]} is too large.`);
			return [key, Number(input)];
		}),
	) as Parsed<T>;
}

function policy<T>(data: FormData, key: string, schema: Schema<T>) {
	try {
		return checked(schema, JSON.parse(value(data, key)));
	} catch (cause) {
		throw new Error(
			`${key}: ${cause instanceof Error ? cause.message : "Invalid policy"}`,
		);
	}
}

const hexDigitsPerByte = 2;
export async function stagePool(data: FormData) {
	const ddrProviderId = value(data, "ddrProviderId");
	const arbitratorExtraData = value(data, "arbitratorExtraData");
	if (
		!isHex(ddrProviderId) ||
		ddrProviderId.length !== zeroHash.length ||
		ddrProviderId === zeroHash
	)
		throw new Error("Enter a nonzero 32-byte provider identifier.");
	if (
		!isHex(arbitratorExtraData) ||
		(arbitratorExtraData.length - "0x".length) % hexDigitsPerByte !== 0
	)
		throw new Error("Enter whole hexadecimal bytes for arbitrator data.");
	const bundle = await buildPoolPackageBundle({
		slug: value(data, "slug"),
		name: value(data, "name"),
		topicDescription: value(data, "topicDescription"),
		claimTemplate: policy(data, "claimTemplate", ClaimTemplateSchema),
		evidencePolicy: policy(data, "evidencePolicy", EvidencePolicySchema),
		relevancePolicy: policy(data, "relevancePolicy", RelevancePolicySchema),
	});
	const pkg = checked(PoolPackageSchema, bundle.poolPackage);
	const config = {
		name: pkg.name,
		slug: pkg.slug,
		topicDescription: pkg.topicDescription,
		packageHash: bundle.packageHash,
		claimTemplate: pkg.claimTemplate,
		evidencePolicy: pkg.evidencePolicy,
		relevancePolicy: pkg.relevancePolicy,
		...parameters(data, timing),
		challenge: {
			...parameters(data, challenge),
			arbitrator: address(value(data, "arbitrator")),
			arbitratorExtraData,
			ddrProviderId,
		},
		relevance: parameters(data, relevance),
		reputation: parameters(data, reputation),
	};
	return {
		config,
		floor: deriveRoundRewardFloorWei(
			config.relevance.roundTargetSize,
			config.relevance.ethFeePerSeatWei,
		),
		documents: [
			bundle.claimTemplate,
			bundle.evidencePolicy,
			bundle.relevancePolicy,
			{ bytes: bundle.poolPackageBytes, cid: bundle.poolPackageCid },
		],
		warnings: lintPolicyAgainstChain(
			bundle.relevancePolicy.document,
			config.relevance,
		),
	};
}
