// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IArbitrable, IDisputeAdapter, DisputePhase} from "../core/challenge/IArbitrator.sol";
import {IArbitrableV2, IKlerosCore} from "./IKlerosV2.sol";

/// @notice Brings disputes to Kleros v2 and its rulings back to whoever opened them. Appeals are funded at the
/// court's dispute kit, by anyone and for either side, so this contract has no part in them.
contract KlerosV2Court is IDisputeAdapter, IArbitrableV2 {
    error NotTheCourt();

    IKlerosCore private immutable core;
    uint256 private immutable templateId;
    mapping(uint256 => IArbitrable) private requesters;

    constructor(address klerosCore, uint256 disputeTemplateId) {
        core = IKlerosCore(klerosCore);
        templateId = disputeTemplateId;
    }

    /// @param extraData the Kleros court, the minimum number of jurors and the dispute kit, one word each.
    function createDispute(uint256 choices, bytes calldata extraData) external payable returns (uint256 disputeId) {
        disputeId = core.createDispute{value: msg.value}(choices, extraData);
        requesters[disputeId] = IArbitrable(msg.sender);
        emit DisputeRequest(address(core), disputeId, templateId);
    }

    function rule(uint256 disputeId, uint256 ruling) external {
        if (msg.sender != address(core)) revert NotTheCourt();
        emit IArbitrableV2.Ruling(address(core), disputeId, ruling);
        requesters[disputeId].rule(disputeId, ruling);
    }

    function arbitrationCost(bytes calldata extraData) external view returns (uint256) {
        return core.arbitrationCost(extraData);
    }

    function appealPeriod(uint256 disputeId) external view returns (uint256 start, uint256 end) {
        return core.appealPeriod(disputeId);
    }

    function disputePhase(uint256 disputeId) external view returns (DisputePhase phase, uint256 currentRound) {
        (,, IKlerosCore.Period period, bool ruled,) = core.disputes(disputeId);
        return (_phase(period, ruled), core.getNumberOfRounds(disputeId));
    }

    function _phase(IKlerosCore.Period period, bool ruled) private pure returns (DisputePhase) {
        if (period == IKlerosCore.Period.Evidence) return DisputePhase.Evidence;
        if (period == IKlerosCore.Period.Commit) return DisputePhase.Commit;
        if (period == IKlerosCore.Period.Vote) return DisputePhase.Reveal;
        if (period == IKlerosCore.Period.Appeal) return DisputePhase.Appeal;
        return ruled ? DisputePhase.Finalized : DisputePhase.Executable;
    }
}
