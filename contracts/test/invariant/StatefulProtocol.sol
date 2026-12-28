// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";

abstract contract StatefulProtocol is Test {
    uint256 internal constant BINARY_CHOICES = 2;
    uint256 private steps;
    bool private unexpectedRevert;
    bytes private failure;

    function targetSteps() internal {
        bytes4[] memory selectors = new bytes4[](1);
        selectors[0] = this.step.selector;
        targetContract(address(this));
        targetSelector(FuzzSelector(address(this), selectors));
    }

    function step(uint8 operation, uint16 magnitude) external {
        try this.act(operation, magnitude) {
            ++steps;
        } catch (bytes memory reason) {
            unexpectedRevert = true;
            failure = reason;
        }
    }

    function act(uint8 operation, uint16 magnitude) external virtual;

    function checkHandler() internal view {
        if (unexpectedRevert) revert(string.concat("Handler reverted: ", vm.toString(failure)));
    }

    function afterInvariant() public view {
        checkHandler();
        assertGt(steps, 0, "No stateful actions executed");
    }
}
