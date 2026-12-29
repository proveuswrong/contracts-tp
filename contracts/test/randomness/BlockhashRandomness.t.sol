// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {IRandomnessSource} from "../../src/core/interfaces/IRandomnessSource.sol";
import {BlockhashRandomness} from "../../src/dev/BlockhashRandomness.sol";

contract BlockhashRandomnessTest is Test {
    function test_itIsFreeAndKnowsOnlyItsOwnRequests() public {
        BlockhashRandomness source = new BlockhashRandomness();
        vm.expectRevert(IRandomnessSource.WrongPayment.selector);
        source.request{value: 1}();
        uint256 id = source.request();
        vm.roll(block.number + 1);
        (bool available,) = source.randomness(id);
        assertTrue(available);
        (available,) = source.randomness(id + 1);
        assertFalse(available);
    }
}
