// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice Pays a receiving address; a third-party trigger (`capped`) limits but never starves the receiver.
library PullPayment {
    uint256 internal constant RECEIVER_CALL_GAS = 100_000;
    /// @dev A call may forward all but floor(L/64) of the gas L left after its own cost, which is at most
    /// 9,000 value + 2,600 cold + 25,000 new account (https://eips.ethereum.org/EIPS/eip-150, EIP-2929).
    uint256 private constant FORWARDED_NUMERATOR = 63;
    uint256 private constant FORWARDED_DENOMINATOR = 64;
    uint256 private constant CALL_OVERHEAD_BOUND = 40_000;
    uint256 private constant REQUIRED_CAPPED_GAS =
        (RECEIVER_CALL_GAS * FORWARDED_DENOMINATOR) / FORWARDED_NUMERATOR + 1 + CALL_OVERHEAD_BOUND;

    error InsufficientCollectionGas();

    function tryPay(address to, uint256 amountWei, bool capped) internal returns (bool ok) {
        uint256 gasLimit = capped ? RECEIVER_CALL_GAS : gasleft();
        if (capped && gasleft() < REQUIRED_CAPPED_GAS) revert InsufficientCollectionGas();
        assembly ("memory-safe") {
            ok := call(gasLimit, to, amountWei, 0, 0, 0, 0)
        }
    }
}
