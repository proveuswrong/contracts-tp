// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice The parts of KlerosCore this protocol calls, as published in
/// https://github.com/kleros/kleros-v2/blob/dev/contracts/src/arbitration/KlerosCore.sol
interface IKlerosCore {
    enum Period {
        Evidence,
        Commit,
        Vote,
        Appeal,
        Execution
    }

    function createDispute(uint256 numberOfChoices, bytes calldata extraData)
        external
        payable
        returns (uint256 disputeId);
    function arbitrationCost(bytes calldata extraData) external view returns (uint256);
    function appealPeriod(uint256 disputeId) external view returns (uint256 start, uint256 end);
    function getNumberOfRounds(uint256 disputeId) external view returns (uint256);
    function disputes(uint256 disputeId)
        external
        view
        returns (uint96 courtId, address arbitrable, Period period, bool ruled, uint256 lastPeriodChange);
}

interface IArbitrableV2 {
    event DisputeRequest(address indexed arbitrator, uint256 indexed arbitratorDisputeId, uint256 templateId);
    event Ruling(address indexed arbitrator, uint256 indexed disputeId, uint256 ruling);

    function rule(uint256 disputeId, uint256 ruling) external;
}

/// @notice Where Kleros keeps the text jurors see, as published in
/// https://github.com/kleros/kleros-v2/blob/dev/contracts/src/arbitration/DisputeTemplateRegistry.sol
interface IDisputeTemplateRegistry {
    function setDisputeTemplate(string memory tag, string memory template, string memory dataMappings)
        external
        returns (uint256 templateId);
}
