// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AdjudicationOutcome, AdjudicationSource} from "../core/challenge/IChallengeSubject.sol";

struct AuthorReputationBalance {
    uint256 repWad;
    uint256 lastDecayEpoch;
    uint256 lastUpdatedAt;
}

interface IReputationLedger {
    error InvalidResolution();

    event ReputationUpdated(
        uint256 indexed poolId, address indexed author, uint256 indexed challengeId, AuthorReputationBalance balance
    );

    function reputation(uint256 poolId, address author) external view returns (AuthorReputationBalance memory);
    function recordOutcome(
        uint256 poolId,
        address author,
        uint256 challengeId,
        AdjudicationOutcome outcome,
        AdjudicationSource source
    ) external;
}
