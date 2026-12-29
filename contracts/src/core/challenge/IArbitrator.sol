// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice What every court shares: opening a dispute, its price and its appeal period.
interface ICourt {
    function createDispute(uint256 choices, bytes calldata extraData) external payable returns (uint256 disputeId);
    function arbitrationCost(bytes calldata extraData) external view returns (uint256);
    function appealPeriod(uint256 disputeId) external view returns (uint256 start, uint256 end);
}

interface IArbitrator is ICourt {
    enum DisputeStatus {
        Waiting,
        Appealable,
        Solved
    }

    event DisputeCreation(uint256 indexed disputeId, IArbitrable indexed arbitrable);
    event AppealPossible(uint256 indexed disputeId, IArbitrable indexed arbitrable);
    event AppealDecision(uint256 indexed disputeId, IArbitrable indexed arbitrable);

    function appeal(uint256 disputeId, bytes calldata extraData) external payable;
    function appealCost(uint256 disputeId, bytes calldata extraData) external view returns (uint256);
    function disputeStatus(uint256 disputeId) external view returns (DisputeStatus);
    function currentRuling(uint256 disputeId) external view returns (uint256);
}

interface IArbitrable {
    event Ruling(IArbitrator indexed arbitrator, uint256 indexed disputeId, uint256 ruling);
    event MetaEvidence(uint256 indexed metaEvidenceId, string evidence);
    event Dispute(
        IArbitrator indexed arbitrator, uint256 indexed disputeId, uint256 metaEvidenceId, uint256 evidenceGroupId
    );
    event Evidence(
        IArbitrator indexed arbitrator, uint256 indexed evidenceGroupId, address indexed party, string evidenceUri
    );

    function rule(uint256 disputeId, uint256 ruling) external;
}

enum DisputePhase {
    Open,
    Evidence,
    Commit,
    Reveal,
    Appeal,
    Executable,
    Finalized
}

/// @notice What a challenge needs from any court. The court calls `IArbitrable.rule` on whoever opened the dispute.
interface IDisputeAdapter is ICourt {
    function disputePhase(uint256 disputeId) external view returns (DisputePhase phase, uint256 currentRound);
}
