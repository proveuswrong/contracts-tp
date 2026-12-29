// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IReleaseDirectory, Assignment, ReleaseTerms} from "./IReleaseDirectory.sol";
import {FixedCode} from "./FixedCode.sol";

contract ReleaseDirectory is IReleaseDirectory {
    address public immutable owner;
    uint256 public immutable waitSeconds;
    uint256 public immutable endsAt;

    mapping(address account => address code) public codeOf;
    bytes32 private _release;
    uint256 private _readyAt;
    address public guardian;
    uint256 public powerEndsAt;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotAllowed();
        _;
    }

    modifier whilePowerActive() {
        if (!powerActive()) revert PowerIsOver();
        _;
    }

    /// @param first The code of a new deployment, whose addresses may be predictions not yet deployed.
    constructor(ReleaseTerms memory terms, Assignment[] memory first) {
        if (terms.owner == address(0) || terms.endsAt <= block.timestamp + terms.waitSeconds) revert InvalidTerms();
        owner = terms.owner;
        guardian = terms.guardian;
        waitSeconds = terms.waitSeconds;
        endsAt = terms.endsAt;
        powerEndsAt = terms.endsAt;
        for (uint256 i; i < first.length; ++i) {
            _assign(first[i]);
        }
    }

    function powerActive() public view returns (bool) {
        return block.timestamp < powerEndsAt;
    }

    function announced() external view returns (bytes32 release, uint256 readyAt) {
        return (_release, _readyAt);
    }

    function announce(Assignment[] calldata changes) external onlyOwner whilePowerActive {
        if (changes.length == 0) revert EmptyRelease();
        _requireFixedCode(changes);
        _release = _identify(changes);
        _readyAt = block.timestamp + waitSeconds;
        emit ReleaseAnnounced(_release, _readyAt, changes);
    }

    function applyRelease(Assignment[] calldata changes) external onlyOwner whilePowerActive {
        if (_release == 0 || _identify(changes) != _release) revert NotAnnounced();
        if (block.timestamp < _readyAt) revert StillWaiting();
        _requireFixedCode(changes);
        _clearRelease();
        for (uint256 i; i < changes.length; ++i) {
            _assign(changes[i]);
        }
    }

    function cancelRelease() external {
        if (msg.sender != owner && msg.sender != guardian) revert NotAllowed();
        if (_release == 0) revert NotAnnounced();
        emit ReleaseCancelled(_release);
        _clearRelease();
    }

    function setGuardian(address guardian_) external onlyOwner whilePowerActive {
        guardian = guardian_;
        emit GuardianChanged(guardian_);
    }

    function endPower() external onlyOwner whilePowerActive {
        powerEndsAt = block.timestamp;
        emit PowerEnded();
    }

    function _requireFixedCode(Assignment[] calldata changes) private view {
        for (uint256 i; i < changes.length; ++i) {
            if (!FixedCode.isFixed(changes[i].code)) revert UnsuitableCode(changes[i].code);
        }
    }

    function _identify(Assignment[] calldata changes) private pure returns (bytes32) {
        return keccak256(abi.encode(changes));
    }

    function _clearRelease() private {
        delete _release;
        delete _readyAt;
    }

    function _assign(Assignment memory change) private {
        codeOf[change.account] = change.code;
        emit CodeAssigned(change.account, change.code);
    }
}
