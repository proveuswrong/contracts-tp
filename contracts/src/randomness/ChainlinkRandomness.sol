// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ExactlyPaidRandomness} from "./ExactlyPaidRandomness.sol";
import {IVRFV2PlusWrapper} from "./IVRFV2PlusWrapper.sol";

/// @notice Verifiable randomness from Chainlink, paid per request in ether, without a subscription.
contract ChainlinkRandomness is ExactlyPaidRandomness {
    struct Delivery {
        bool available;
        bytes32 value;
    }

    uint32 public constant CALLBACK_GAS = 100_000;
    uint16 private constant CONFIRMATIONS = 3;
    uint32 private constant WORDS = 1;
    bytes4 private constant EXTRA_ARGS_V1 = bytes4(keccak256("VRF ExtraArgsV1"));
    bool private constant PAY_IN_ETHER = true;

    IVRFV2PlusWrapper public immutable wrapper;
    mapping(uint256 requestId => Delivery) private _deliveries;

    event RandomnessDelivered(uint256 indexed requestId, bytes32 value);

    error NotChainlink();

    constructor(IVRFV2PlusWrapper wrapper_) {
        wrapper = wrapper_;
    }

    function priceWei() public view override returns (uint256) {
        return wrapper.calculateRequestPriceNative(CALLBACK_GAS, WORDS);
    }

    function request() external payable exactlyPaid returns (uint256 requestId) {
        bytes memory extraArgs = abi.encodeWithSelector(EXTRA_ARGS_V1, PAY_IN_ETHER);
        requestId = wrapper.requestRandomWordsInNative{value: msg.value}(CALLBACK_GAS, CONFIRMATIONS, WORDS, extraArgs);
    }

    /// @notice Chainlink's delivery.
    function rawFulfillRandomWords(uint256 requestId, uint256[] calldata words) external {
        if (msg.sender != address(wrapper)) revert NotChainlink();
        bytes32 value = bytes32(words[0]);
        _deliveries[requestId] = Delivery(true, value);
        emit RandomnessDelivered(requestId, value);
    }

    function randomness(uint256 requestId) external view returns (bool available, bytes32 value) {
        Delivery storage delivery = _deliveries[requestId];
        return (delivery.available, delivery.value);
    }
}
