// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {PullPayment} from "../../src/core/PullPayment.sol";

contract PullPaymentCaller {
    function pay(address to, uint256 amountWei, bool capped) external returns (bool) {
        return PullPayment.tryPay(to, amountWei, capped);
    }

    receive() external payable {}
}

/// @notice Accepts a payment only when it still has `requiredGas` on entry.
contract GasNeedingReceiver {
    uint256 public immutable requiredGas;

    constructor(uint256 requiredGas_) {
        requiredGas = requiredGas_;
    }

    receive() external payable {
        require(gasleft() >= requiredGas, "starved");
    }
}

contract PullPaymentTest is Test {
    uint256 internal constant AMOUNT = 1 ether;
    uint256 internal constant HEAVY_RECEIVER_GAS = 2 * PullPayment.RECEIVER_CALL_GAS;
    uint256 internal constant STARVED_CALL_GAS = 90_000;
    uint256 internal constant NEAR_LIMIT_CALL_GAS = 200_000;

    PullPaymentCaller internal caller;
    GasNeedingReceiver internal heavy;
    GasNeedingReceiver internal fitting;

    function setUp() public {
        caller = new PullPaymentCaller();
        heavy = new GasNeedingReceiver(HEAVY_RECEIVER_GAS);
        fitting = new GasNeedingReceiver(PullPayment.RECEIVER_CALL_GAS);
        vm.deal(address(caller), 2 * AMOUNT);
    }

    function test_cappedTransferLimitsReceiverGasAndUncappedDoesNot() public {
        assertFalse(caller.pay(address(heavy), AMOUNT, true));
        assertEq(address(heavy).balance, 0);
        assertTrue(caller.pay(address(heavy), AMOUNT, false));
        assertEq(address(heavy).balance, AMOUNT);
    }

    function test_cappedTransferRevertsWhenStarvedAndPaysWithEnoughGas() public {
        vm.expectRevert(PullPayment.InsufficientCollectionGas.selector);
        caller.pay{gas: STARVED_CALL_GAS}(address(fitting), AMOUNT, true);
        assertTrue(caller.pay{gas: NEAR_LIMIT_CALL_GAS}(address(fitting), AMOUNT, true));
    }

    function testFuzz_underGassingCannotFakeARejection(uint256 callGas) public {
        callGas = bound(callGas, STARVED_CALL_GAS, NEAR_LIMIT_CALL_GAS);
        try caller.pay{gas: callGas}(address(fitting), AMOUNT, true) returns (bool ok) {
            assertTrue(ok);
        } catch (bytes memory reason) {
            assertEq(bytes4(reason), PullPayment.InsufficientCollectionGas.selector);
        }
    }
}
