// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IReleaseDirectory} from "./IReleaseDirectory.sol";

/// @notice Holds the money and records of one module for good and runs the code the directory names for it. It has
/// no functions of its own: every call goes to that code, and reverts while the directory names none.
contract PermanentAddress {
    error NoCodeAssigned();

    IReleaseDirectory private immutable directory;

    constructor(IReleaseDirectory directory_) {
        directory = directory_;
    }

    fallback() external payable {
        _run();
    }

    receive() external payable {
        _run();
    }

    function _run() private {
        address code = directory.codeOf(address(this));
        if (code.code.length == 0) revert NoCodeAssigned();
        assembly {
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), code, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            if iszero(ok) { revert(0, returndatasize()) }
            return(0, returndatasize())
        }
    }
}
