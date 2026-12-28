export const WAD = 10n ** 18n;
export const BPS = 10_000n;
export const REPORT_GRID = 1000;
export const PROPOSAL_GRID = 100;
export const COUNTER_STAKE_BOND_DIVISOR = 4n;
export const RELEVANCE_QUORUM_NUMERATOR = 4n;
export const RELEVANCE_QUORUM_DENOMINATOR = 5n;

export const SECONDS_PER_HOUR = 3_600n;
export const SECONDS_PER_DAY = 86_400n;
export const SECONDS_PER_WEEK = 7n * SECONDS_PER_DAY;
export const SECONDS_PER_30_DAYS = 30n * SECONDS_PER_DAY;
export const SECONDS_PER_YEAR = 365n * SECONDS_PER_DAY;

export const REFERENCE_NEWS_POOL_DEFAULTS = {
	illustrativeOnly: true as const,
	withdrawalCooldownSeconds: SECONDS_PER_WEEK,
	protocolGracePeriodSeconds: SECONDS_PER_WEEK,
	minChallengeStakeWei: 12_500_000_000_000_000n,
	challengeTaxBps: 50,
	counterStakeAuthorSplitBps: 8_000,
	ddrTimeoutSeconds: SECONDS_PER_YEAR,
	seatSize: 100n * WAD,
	roundTargetSize: 15,
	cadenceSeconds: SECONDS_PER_WEEK,
	commitWindowSeconds: SECONDS_PER_DAY,
	revealWindowSeconds: SECONDS_PER_DAY,
	proofWindowSeconds: 48n * SECONDS_PER_HOUR,
	randomnessDeadlineSeconds: SECONDS_PER_HOUR,
	coherenceKWad: 1_250_000_000_000_000_000n,
	epsilonSigmaWad: 20_000_000_000_000_000n,
	leakSlashMultiplier: 3,
	ethFeePerSeatWei: 5_000_000_000_000_000n,
	appealAdmissionSeconds: 72n * SECONDS_PER_HOUR,
	appealFundingSeconds: 72n * SECONDS_PER_HOUR,
	appealContributionMultiplierWad: 2n * WAD,
	authorReputationDecayBpsPerEpoch: 100,
	authorReputationDecayEpochSeconds: SECONDS_PER_30_DAYS,
	authorBustSlashBps: 5_000,
	authorChallengeFailedRepReward: WAD,
} as const;

export function assertReportThousandths(value: number): number {
	if (!Number.isInteger(value) || value < 0 || value > REPORT_GRID) {
		throw new RangeError(
			`Curator report must be an integer in thousandths [0, ${REPORT_GRID}], received ${String(value)}`,
		);
	}
	return value;
}

export function assertProposalHundredths(value: number): number {
	if (!Number.isInteger(value) || value < 0 || value > PROPOSAL_GRID) {
		throw new RangeError(
			`Appeal proposal must be an integer in hundredths [0, ${PROPOSAL_GRID}], received ${String(value)}`,
		);
	}
	return value;
}
