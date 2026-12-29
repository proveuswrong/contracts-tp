// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

enum AdjudicationOutcome {
    Unchallenged,
    ChallengeFailed,
    Debunked
}

uint256 constant BINARY_RULINGS = uint256(AdjudicationOutcome.Debunked);

enum AdjudicationSource {
    None,
    DDR,
    Timeout,
    Refusal
}

struct ChallengeTarget {
    uint256 poolId;
    address author;
    uint32 revision;
    string manifestCid;
    uint256 bondWei;
    string evidencePolicyCid;
}

interface IChallengeSubject {
    function challengeTarget(uint256 itemId) external view returns (ChallengeTarget memory);
    function onChallengeOpened(uint256 itemId) external;
    function onAuthorEvidence(uint256 itemId, address author) external returns (uint32 revision);
    function onChallengeResolved(
        uint256 itemId,
        uint256 challengeId,
        AdjudicationOutcome outcome,
        AdjudicationSource source,
        bool queueRemains
    ) external;
    function onQueueEmptied(uint256 itemId) external;
}
