// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ExactlyPaidRandomness} from "../../src/randomness/ExactlyPaidRandomness.sol";

/// @notice Stands in for a paid service outside the protocol: it sets its price and delivers when told to.
contract PricedRandomness is ExactlyPaidRandomness {
    uint256 private _priceWei;
    uint256 public requestCount;
    mapping(uint256 requestId => bytes32) private _values;

    function setPrice(uint256 priceWei_) external {
        _priceWei = priceWei_;
    }

    function priceWei() public view override returns (uint256) {
        return _priceWei;
    }

    function request() external payable exactlyPaid returns (uint256) {
        return ++requestCount;
    }

    function deliver(uint256 requestId) external {
        _values[requestId] = keccak256(abi.encode(requestId));
    }

    function randomness(uint256 requestId) external view returns (bool, bytes32) {
        return (_values[requestId] != 0, _values[requestId]);
    }
}
