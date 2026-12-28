import {
	BPS,
	type ChallengeParams,
	type ChallengePricingQuote,
	quoteChallengePricing,
} from "@truth-post/sdk";

export function expectedPosition({
	activeChallengeId,
	queuedChallengeCount,
}: {
	activeChallengeId: bigint | null;
	queuedChallengeCount: number | bigint;
}) {
	const queued = BigInt(queuedChallengeCount);
	return activeChallengeId || queued ? queued + 1n : null;
}

export function filing(
	quote: Omit<ChallengePricingQuote, "totalValueWei">,
	policy: Pick<
		ChallengeParams,
		"minChallengeStakeWei" | "challengeTaxBps" | "counterStakeAuthorSplitBps"
	>,
) {
	const price = quoteChallengePricing(
		quote.bondAtChallengeOpenWei,
		policy,
		quote.arbitrationFeeWei,
	);
	if (
		price.counterStakeWei !== quote.counterStakeWei ||
		price.challengeTaxWei !== quote.challengeTaxWei
	)
		throw new Error(
			"The contract quote differs from the displayed pool rules. Refresh before filing.",
		);
	const authorShare =
		(price.counterStakeWei * BigInt(policy.counterStakeAuthorSplitBps)) / BPS;
	return {
		...price,
		authorShare,
		poolShare: price.counterStakeWei - authorShare,
	};
}
