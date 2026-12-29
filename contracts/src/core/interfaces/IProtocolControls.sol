// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice The clock the modules run on, and what they ask before taking new money or starting ordinary rounds.
interface IProtocolControls {
    error Paused();
    error DepositCapReached();
    error BondCapExceeded();

    /// @notice Seconds since 1970 without the time spent in emergency stops, so a stop extends every deadline measured with it.
    function time() external view returns (uint256);
    /// @notice The block number less every block from the start of an emergency stop until the stop is settled.
    function countedBlocks() external view returns (uint256);

    /// @notice These four revert while paused; the first three also when a cap is exceeded.
    function requireEtherWelcome() external view;
    function requireBondWelcome(uint256 bondWei) external view;
    function requireStakeWelcome(uint256 stakeHeld) external view;
    function requireRoundsWelcome() external view;
}

/// @notice A module that runs on the protocol's clock.
abstract contract Controlled {
    IProtocolControls public immutable controls;

    constructor(IProtocolControls controls_) {
        controls = controls_;
    }

    function _time() internal view returns (uint256) {
        return controls.time();
    }
}
