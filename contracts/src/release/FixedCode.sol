// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice Recognises code that can neither run other code in its own name nor be replaced.
library FixedCode {
    bytes1 private constant EIP_7702_PREFIX = 0xef;
    uint256 private constant LENGTH_BYTES = 0x20;
    uint256 private constant STOP = 0x00;
    uint256 private constant JUMP = 0x56;
    uint256 private constant JUMPDEST = 0x5b;
    uint256 private constant PUSH0 = 0x5f;
    uint256 private constant PUSH32 = 0x7f;
    uint256 private constant CALLCODE = 0xf2;
    uint256 private constant RETURN = 0xf3;
    uint256 private constant DELEGATECALL = 0xf4;
    uint256 private constant REVERT = 0xfd;
    uint256 private constant INVALID = 0xfe;
    uint256 private constant SELFDESTRUCT = 0xff;

    /// @dev Reads instructions from the start and skips `PUSH` data, as the EVM does to find valid jump destinations
    /// (section 9.4.3 of https://ethereum.github.io/yellowpaper/paper.pdf). After an instruction that never
    /// continues to the next one, code can run only from a `JUMPDEST`, so constants stored behind the program do
    /// not count. The code of an account that delegates under EIP-7702 can change.
    function isFixed(address account) internal view returns (bool ok) {
        bytes memory code = account.code;
        if (code.length == 0 || code[0] == EIP_7702_PREFIX) return false;
        uint256 forbidden = (1 << CALLCODE) | (1 << DELEGATECALL) | (1 << SELFDESTRUCT);
        uint256 stopping = (1 << STOP) | (1 << JUMP) | (1 << RETURN) | (1 << REVERT) | (1 << INVALID);
        assembly ("memory-safe") {
            let at := add(code, LENGTH_BYTES)
            let end := add(at, mload(code))
            let reachable := 1
            ok := 1
            for {} lt(at, end) { at := add(at, 1) } {
                let op := byte(0, mload(at))
                if and(gt(op, PUSH0), iszero(gt(op, PUSH32))) {
                    at := add(at, sub(op, PUSH0))
                    continue
                }
                if eq(op, JUMPDEST) { reachable := 1 }
                if and(reachable, shr(op, forbidden)) {
                    ok := 0
                    break
                }
                if and(shr(op, stopping), 1) { reachable := 0 }
            }
        }
    }
}
