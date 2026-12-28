// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @param targetId Hash of the revision number, its content references and the applicable policy versions.
struct AssessmentTarget {
    uint32 revision;
    bytes32 targetId;
}

interface ICurationSubject {
    function assessmentTarget(uint256 poolId, uint256 itemId)
        external
        view
        returns (AssessmentTarget memory currentRevision, bool ordinaryRoundEligible);
}

/// @notice Item lifecycle notifications, accepted from the registered subject only.
interface IItemLifecycleListener {
    /// @notice A newly posted item or finalized amendment; never reverts for lack of budget.
    function onRevisionAwaitingAssessment(uint256 poolId, uint256 itemId) external;

    /// @notice Eligibility restored without a new revision; preserve the item's existing ordinary due time.
    function onItemResumedOrdinaryEligibility(uint256 poolId, uint256 itemId) external;

    function onItemExitedByClosureOrWithdrawal(uint256 poolId, uint256 itemId) external;
}
