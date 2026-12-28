// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

abstract contract NonReentrant {
    bool private transient _entered;

    error Reentered();

    modifier nonReentrant() {
        if (_entered) revert Reentered();
        _entered = true;
        _;
        _entered = false;
    }
}
