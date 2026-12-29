// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {IRandomnessSource} from "../../src/core/interfaces/IRandomnessSource.sol";
import {ChainlinkRandomness} from "../../src/randomness/ChainlinkRandomness.sol";
import {IVRFV2PlusWrapper} from "../../src/randomness/IVRFV2PlusWrapper.sol";

/// @notice Arbitrum answers this itself, which a local copy of its state cannot.
interface IArbGasInfo {
    function getPricesInWei() external view returns (uint256, uint256, uint256, uint256, uint256, uint256);
}

/// @notice Runs against Chainlink's direct funding contract on Arbitrum Sepolia, listed at
/// https://docs.chain.link/vrf/v2-5/supported-networks. Skipped unless ARBITRUM_SEPOLIA_RPC_URL is set.
contract ChainlinkRandomnessForkTest is Test {
    address private constant ARB_GAS_INFO = 0x000000000000000000000000000000000000006C;
    uint256 private constant L1_WEI_PER_BYTE = 1 gwei;
    uint256 private constant GAS_PRICE = 0.1 gwei;
    address private wrapper;
    ChainlinkRandomness private source;

    function setUp() public {
        string memory url = vm.envOr("ARBITRUM_SEPOLIA_RPC_URL", string(""));
        vm.skip(bytes(url).length == 0);
        vm.createSelectFork(url);
        vm.txGasPrice(GAS_PRICE);
        vm.mockCall(
            ARB_GAS_INFO,
            abi.encodeCall(IArbGasInfo.getPricesInWei, ()),
            abi.encode(0, L1_WEI_PER_BYTE, 0, 0, GAS_PRICE, GAS_PRICE)
        );
        wrapper = vm.parseJsonAddress(vm.readFile("../fixtures/test-network/externals.json"), ".chainlinkWrapper");
        source = new ChainlinkRandomness(IVRFV2PlusWrapper(wrapper));
    }

    function test_theDeployedServiceTakesThePriceAndOnlyItDelivers() public {
        uint256 price = source.priceWei();
        assertGt(price, 0);
        uint256 held = wrapper.balance;
        uint256 id = source.request{value: price}();
        assertEq(wrapper.balance, held + price);
        (bool available,) = source.randomness(id);
        assertFalse(available);

        uint256[] memory words = new uint256[](1);
        vm.expectRevert(ChainlinkRandomness.NotChainlink.selector);
        source.rawFulfillRandomWords(id, words);
        words[0] = uint256(keccak256("word"));
        uint256 callbackGas = source.CALLBACK_GAS();
        vm.prank(wrapper);
        source.rawFulfillRandomWords{gas: callbackGas}(id, words);
        bytes32 value;
        (available, value) = source.randomness(id);
        assertTrue(available);
        assertEq(value, bytes32(words[0]));
    }

    function test_anyOtherPaymentIsRefused() public {
        uint256 price = source.priceWei();
        vm.expectRevert(IRandomnessSource.WrongPayment.selector);
        source.request{value: price + 1}();
        vm.expectRevert(IRandomnessSource.WrongPayment.selector);
        source.request{value: price - 1}();
    }
}
