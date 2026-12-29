// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IProtocolControls} from "../core/interfaces/IProtocolControls.sol";

struct DepositCaps {
    uint256 etherWei;
    uint256 bondWei;
    uint256 stake;
}

uint256 constant NO_CAP = type(uint256).max;

function noCaps() pure returns (DepositCaps memory) {
    return DepositCaps(NO_CAP, NO_CAP, NO_CAP);
}

/// @notice The owner's and guardian's means to limit damage while the release directory's power lasts. No pause,
/// stop or cap applies once that power has ended; the clocks keep leaving out the stops there were.
interface ISafeguards is IProtocolControls {
    event PauseChanged(bool paused);
    /// @notice `endsAt` never lies after the end of the release power as it stands.
    event StopStarted(uint256 at, uint256 atBlock, uint256 endsAt);
    event StopRenewed(uint256 endsAt);
    /// @notice Totals of what `time` and `countedBlocks` leave out so far.
    event StopSettled(uint256 skippedSeconds, uint256 skippedBlocks);
    event CapsChanged(DepositCaps caps);

    error NotAllowed();
    error PowerIsOver();
    error NotStopped();

    function paused() external view returns (bool);
    function stopped() external view returns (bool);
    function caps() external view returns (DepositCaps memory);

    /// @notice Refuses new claims, larger bonds, stakes, sponsor payments and ordinary rounds at once. Challenges,
    /// appeals, running juries and exits continue.
    function pause() external;
    function unpause() external;
    /// @notice Freezes every module for up to `STOP_SECONDS`, or renews a stop in force. May follow another at once.
    function stop() external;
    function endStop() external;
    /// @notice Lets `countedBlocks` run again after a stop that ended by itself.
    function settleStop() external;
    function setCaps(DepositCaps calldata caps) external;
}
