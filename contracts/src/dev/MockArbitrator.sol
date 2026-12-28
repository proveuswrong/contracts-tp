// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IDisputeAdapter, IArbitrable, DisputePhase} from "../core/challenge/IArbitrator.sol";
import {BINARY_RULINGS} from "../core/challenge/IChallengeSubject.sol";

/// @notice Development only. Anyone can simulate phases, fees paid and verdicts. No jury or decentralized adjudication.
contract MockArbitrator is IDisputeAdapter {
    error NoDispute();
    error WrongPhase();
    error InvalidDispute();

    struct Case {
        IArbitrable arbitrable;
        DisputePhase phase;
        uint256 round;
        uint256 ruling;
        uint256 appealStart;
        uint256 appealEnd;
        bool authorObligationMet;
        bool challengerObligationMet;
    }

    event MockObligationsChanged(uint256 indexed disputeId, bool authorObligationMet, bool challengerObligationMet);
    event MockPhaseChanged(
        uint256 indexed disputeId, DisputePhase phase, uint256 round, uint256 ruling, uint256 appealEnd
    );

    uint256 private immutable fee;
    uint256 private constant MOCK_APPEAL_COST = 0;
    uint256 private disputeCount;
    mapping(uint256 => Case) private cases;

    constructor(uint256 arbitrationFeeWei) {
        fee = arbitrationFeeWei;
    }

    function createDispute(uint256 choices, bytes calldata) external payable returns (uint256 id) {
        if (msg.value != fee || choices != BINARY_RULINGS) revert InvalidDispute();
        id = ++disputeCount;
        Case storage c = cases[id];
        c.arbitrable = IArbitrable(msg.sender);
        emit DisputeCreation(id, c.arbitrable);
        _openRound(id, c);
    }

    function _case(uint256 id) private view returns (Case storage c) {
        c = cases[id];
        if (address(c.arbitrable) == address(0)) revert NoDispute();
    }

    function _openRound(uint256 id, Case storage c) private {
        c.round++;
        c.appealStart = 0;
        c.appealEnd = 0;
        delete c.ruling;
        _phase(id, c, DisputePhase.Evidence);
    }

    function _phase(uint256 id, Case storage c, DisputePhase next) private {
        c.phase = next;
        emit MockPhaseChanged(id, next, c.round, c.ruling, c.appealEnd);
    }

    function arbitrationCost(bytes calldata) external view returns (uint256) {
        return fee;
    }

    function appeal(uint256 id, bytes calldata) external payable {
        Case storage c = _case(id);
        if (msg.value != MOCK_APPEAL_COST || _current(c) != DisputePhase.Appeal) revert WrongPhase();
        emit AppealDecision(id, c.arbitrable);
        _openRound(id, c);
    }

    function appealCost(uint256, bytes calldata) external pure returns (uint256) {
        return MOCK_APPEAL_COST;
    }

    function appealPeriod(uint256 id) external view returns (uint256, uint256) {
        Case storage c = _case(id);
        return (c.appealStart, c.appealEnd);
    }

    function _current(Case storage c) private view returns (DisputePhase) {
        if (c.phase == DisputePhase.Appeal && block.timestamp >= c.appealEnd) return DisputePhase.Executable;
        return c.phase;
    }

    function disputeStatus(uint256 id) external view returns (DisputeStatus) {
        DisputePhase phase = _current(_case(id));
        if (phase == DisputePhase.Appeal) return DisputeStatus.Appealable;
        if (phase == DisputePhase.Finalized) return DisputeStatus.Solved;
        return DisputeStatus.Waiting;
    }

    function currentRuling(uint256 id) external view returns (uint256) {
        return _case(id).ruling;
    }

    function disputePhase(uint256 id) external view returns (DisputePhase, uint256) {
        Case storage c = _case(id);
        return (_current(c), c.round);
    }

    function paidShares(uint256 id) external view returns (bool authorObligationMet, bool challengerObligationMet) {
        Case storage c = _case(id);
        return (c.authorObligationMet, c.challengerObligationMet);
    }

    function setPaidShares(uint256 id, bool authorObligationMet, bool challengerObligationMet) external {
        Case storage c = _case(id);
        c.authorObligationMet = authorObligationMet;
        c.challengerObligationMet = challengerObligationMet;
        emit MockObligationsChanged(id, authorObligationMet, challengerObligationMet);
    }

    function advancePhase(uint256 id) external {
        Case storage c = _case(id);
        if (c.phase == DisputePhase.Evidence) _phase(id, c, DisputePhase.Commit);
        else if (c.phase == DisputePhase.Commit) _phase(id, c, DisputePhase.Reveal);
        else revert WrongPhase();
    }

    function giveRuling(uint256 id, uint256 ruling, uint256 appealWindowSeconds) external {
        Case storage c = _case(id);
        if (c.phase != DisputePhase.Reveal) revert WrongPhase();
        if (ruling > BINARY_RULINGS) revert InvalidDispute();
        c.ruling = ruling;
        if (appealWindowSeconds == 0) {
            _phase(id, c, DisputePhase.Executable);
        } else {
            c.appealStart = block.timestamp;
            c.appealEnd = block.timestamp + appealWindowSeconds;
            _phase(id, c, DisputePhase.Appeal);
            emit AppealPossible(id, c.arbitrable);
        }
    }

    function executeRuling(uint256 id) external {
        Case storage c = _case(id);
        if (_current(c) != DisputePhase.Executable) revert WrongPhase();
        _phase(id, c, DisputePhase.Finalized);
        c.arbitrable.rule(id, c.ruling);
    }
}
