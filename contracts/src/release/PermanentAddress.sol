// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {LENGTH_BYTES} from "./FixedCode.sol";
import {IReleaseDirectory} from "./IReleaseDirectory.sol";
import {ISafeguards} from "./ISafeguards.sol";

/// @notice Holds the money and records of one module for good and runs the code the directory names for it. It has
/// no functions of its own: every call goes to that code, and reverts while the directory names none. During an
/// emergency stop it answers calls that only read and refuses all others.
contract PermanentAddress {
    error NoCodeAssigned();
    error Stopped();

    IReleaseDirectory private immutable directory;
    ISafeguards private immutable safeguards;

    constructor(IReleaseDirectory directory_, ISafeguards safeguards_) {
        directory = directory_;
        safeguards = safeguards_;
    }

    fallback() external payable {
        _run();
    }

    receive() external payable {
        _run();
    }

    function _run() private {
        if (msg.sender != address(this) && safeguards.stopped()) _answerWithoutChangingAnything();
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

    function _answerWithoutChangingAnything() private view {
        if (msg.value != 0) revert Stopped();
        (bool ok, bytes memory result) = address(this).staticcall(msg.data);
        if (!ok && result.length == 0) revert Stopped();
        assembly ("memory-safe") {
            let data := add(result, LENGTH_BYTES)
            if iszero(ok) { revert(data, mload(result)) }
            return(data, mload(result))
        }
    }
}
