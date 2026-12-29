// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IRandomnessSource} from "../core/interfaces/IRandomnessSource.sol";

abstract contract ExactlyPaidRandomness is IRandomnessSource {
    modifier exactlyPaid() {
        if (msg.value != priceWei()) revert WrongPayment();
        _;
    }

    function priceWei() public view virtual returns (uint256);
}
