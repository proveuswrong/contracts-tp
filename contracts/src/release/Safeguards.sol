// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {DepositCaps, ISafeguards} from "./ISafeguards.sol";
import {IReleaseDirectory} from "./IReleaseDirectory.sol";

interface IBalanceOf {
    function balanceOf(address account) external view returns (uint256);
}

contract Safeguards is ISafeguards {
    uint256 public constant STOP_SECONDS = 7 days;

    IReleaseDirectory public immutable directory;
    IBalanceOf private immutable token;
    address private immutable stakeHolder;
    address[] private etherHolders;

    DepositCaps private _caps;
    bool private _paused;
    uint256 private _stoppedAt;
    uint256 private _stoppedAtBlock;
    uint256 private _stopEndsAt;
    uint256 private _skippedSeconds;
    uint256 private _skippedBlocks;

    modifier onlyOwner() {
        _requirePower();
        if (msg.sender != directory.owner()) revert NotAllowed();
        _;
    }

    modifier onlyOwnerOrGuardian() {
        _requirePower();
        if (msg.sender != directory.owner() && msg.sender != directory.guardian()) revert NotAllowed();
        _;
    }

    constructor(
        IReleaseDirectory directory_,
        address[] memory etherHolders_,
        address token_,
        address stakeHolder_,
        DepositCaps memory caps_
    ) {
        directory = directory_;
        etherHolders = etherHolders_;
        token = IBalanceOf(token_);
        stakeHolder = stakeHolder_;
        _setCaps(caps_);
    }

    function pause() external onlyOwnerOrGuardian {
        _setPaused(true);
    }

    function unpause() external onlyOwner {
        _setPaused(false);
    }

    function stop() external onlyOwnerOrGuardian {
        uint256 endsAt = block.timestamp + STOP_SECONDS;
        if (stopped()) {
            _stopEndsAt = endsAt;
            emit StopRenewed(endsAt);
            return;
        }
        if (_hasUnsettledStop()) _settle();
        _stoppedAt = block.timestamp;
        _stoppedAtBlock = block.number;
        _stopEndsAt = endsAt;
        emit StopStarted(block.timestamp, block.number, endsAt);
    }

    function endStop() external onlyOwner {
        if (!stopped()) revert NotStopped();
        _stopEndsAt = block.timestamp;
        _settle();
    }

    function settleStop() external {
        if (!_hasUnsettledStop() || stopped()) revert NotStopped();
        _settle();
    }

    function setCaps(DepositCaps calldata caps_) external onlyOwner {
        _setCaps(caps_);
    }

    function paused() public view returns (bool) {
        return _paused && directory.powerActive();
    }

    function stopped() public view returns (bool) {
        return _hasUnsettledStop() && block.timestamp < _stopEnd();
    }

    function caps() external view returns (DepositCaps memory) {
        return _caps;
    }

    function time() external view returns (uint256) {
        return block.timestamp - _skippedSeconds - _unsettledSeconds();
    }

    function countedBlocks() external view returns (uint256) {
        return (_hasUnsettledStop() ? _stoppedAtBlock : block.number) - _skippedBlocks;
    }

    function requireEtherWelcome() public view {
        requireRoundsWelcome();
        if (!directory.powerActive()) return;
        uint256 held;
        for (uint256 i; i < etherHolders.length; ++i) {
            held += etherHolders[i].balance;
        }
        if (held > _caps.etherWei) revert DepositCapReached();
    }

    function requireBondWelcome(uint256 bondWei) external view {
        requireEtherWelcome();
        if (directory.powerActive() && bondWei > _caps.bondWei) revert BondCapExceeded();
    }

    function requireStakeWelcome() external view {
        requireRoundsWelcome();
        if (directory.powerActive() && token.balanceOf(stakeHolder) > _caps.stake) revert DepositCapReached();
    }

    function requireRoundsWelcome() public view {
        if (paused()) revert Paused();
    }

    function _requirePower() private view {
        if (!directory.powerActive()) revert PowerIsOver();
    }

    function _setPaused(bool paused_) private {
        _paused = paused_;
        emit PauseChanged(paused_);
    }

    function _setCaps(DepositCaps memory caps_) private {
        _caps = caps_;
        emit CapsChanged(caps_);
    }

    function _hasUnsettledStop() private view returns (bool) {
        return _stoppedAt != 0;
    }

    function _stopEnd() private view returns (uint256) {
        uint256 powerEnd = directory.powerEndsAt();
        return _stopEndsAt < powerEnd ? _stopEndsAt : powerEnd;
    }

    function _unsettledSeconds() private view returns (uint256) {
        if (!_hasUnsettledStop()) return 0;
        uint256 end = _stopEnd();
        return (block.timestamp < end ? block.timestamp : end) - _stoppedAt;
    }

    function _settle() private {
        _skippedSeconds += _unsettledSeconds();
        _skippedBlocks += block.number - _stoppedAtBlock;
        _stoppedAt = 0;
        emit StopSettled(_skippedSeconds, _skippedBlocks);
    }
}
