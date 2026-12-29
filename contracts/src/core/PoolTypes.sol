// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice Pointer to a content-addressed policy document. Immutable once a pool references it.
struct PolicyRef {
    uint32 version;
    bytes32 contentHash;
    string cid;
}

/// @notice Accuracy-challenge economics and external dispute resolution of one pool.
struct ChallengeParams {
    uint256 minChallengeStakeWei;
    uint16 challengeTaxBps;
    uint16 counterStakeAuthorSplitBps;
    uint64 ddrTimeoutSeconds;
    address arbitrator;
    bytes arbitratorExtraData;
    bytes32 ddrProviderId;
}

/// @notice Relevance-game parameters of one pool. Utility-token amounts are in the token's
/// smallest unit, ETH amounts in wei, and `Wad` values are fixed-point with 18 decimals.
struct RelevanceParams {
    uint256 seatSize;
    uint32 roundTargetSize;
    uint64 cadenceSeconds;
    uint64 commitWindowSeconds;
    uint64 revealWindowSeconds;
    uint64 proofWindowSeconds;
    uint64 randomnessDeadlineSeconds;
    uint128 coherenceKWad;
    uint128 epsilonSigmaWad;
    uint16 leakSlashMultiplier;
    uint256 ethFeePerSeatWei;
    uint64 appealAdmissionSeconds;
    uint64 appealFundingSeconds;
    uint128 appealContributionMultiplierWad;
    uint256 minFirstContributionWei;
    uint128 maxRandomnessFeeWei;
}

uint256 constant WAD = 1e18;
uint256 constant BPS = 10_000;
/// @dev Curator reports are integer thousandths; appeal proposals are integer hundredths.
uint256 constant REPORT_GRID = 1000;
uint256 constant PROPOSAL_GRID = 100;
