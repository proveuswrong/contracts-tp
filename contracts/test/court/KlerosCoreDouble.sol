// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IArbitrableV2, IKlerosCore} from "../../src/court/IKlerosV2.sol";

/// @notice Stands in for the deployed Kleros v2 court. Tests set the period, the round and the ruling.
contract KlerosCoreDouble is IKlerosCore {
    struct Case {
        address arbitrable;
        Period period;
        bool ruled;
        uint256 rounds;
        uint256 appealEnd;
        uint256 choices;
        bytes extraData;
    }

    uint256 public constant FEE = 13;
    uint256 private constant FIRST_DISPUTE = 290;
    Case[] private cases;

    function createDispute(uint256 choices, bytes calldata extraData) external payable returns (uint256) {
        require(msg.value == FEE, "fee");
        cases.push(Case(msg.sender, Period.Evidence, false, 1, 0, choices, extraData));
        return FIRST_DISPUTE + cases.length - 1;
    }

    function _case(uint256 id) private view returns (Case storage) {
        return cases[id - FIRST_DISPUTE];
    }

    function request(uint256 id) external view returns (uint256 choices, bytes memory extraData) {
        return (_case(id).choices, _case(id).extraData);
    }

    function setPeriod(uint256 id, Period period, uint256 appealEnd) external {
        _case(id).period = period;
        _case(id).appealEnd = appealEnd;
    }

    function openAppealRound(uint256 id) external {
        Case storage c = _case(id);
        c.period = Period.Evidence;
        c.appealEnd = 0;
        ++c.rounds;
    }

    function executeRuling(uint256 id, uint256 ruling) external {
        Case storage c = _case(id);
        c.period = Period.Execution;
        c.ruled = true;
        IArbitrableV2(c.arbitrable).rule(id, ruling);
    }

    function arbitrationCost(bytes calldata) external pure returns (uint256) {
        return FEE;
    }

    function appealPeriod(uint256 id) external view returns (uint256, uint256) {
        return (0, _case(id).appealEnd);
    }

    function getNumberOfRounds(uint256 id) external view returns (uint256) {
        return _case(id).rounds;
    }

    function disputes(uint256 id) external view returns (uint96, address, Period, bool, uint256) {
        Case storage c = _case(id);
        return (0, c.arbitrable, c.period, c.ruled, 0);
    }
}
