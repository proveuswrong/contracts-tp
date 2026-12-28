// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice The ERC-20 subset the stake ledger uses (EIP-20).
interface ITransferToken {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @notice ERC-20 calls that revert unless the token returns success or no data (EIP-20 tokens that omit it).
library CheckedTransfer {
    error TokenTransferFailed();

    function pay(ITransferToken token, address to, uint256 amount) internal {
        _check(address(token), abi.encodeCall(ITransferToken.transfer, (to, amount)));
    }

    function pull(ITransferToken token, address from, address to, uint256 amount) internal {
        _check(address(token), abi.encodeCall(ITransferToken.transferFrom, (from, to, amount)));
    }

    function _check(address token, bytes memory data) private {
        (bool ok, bytes memory returned) = token.call(data);
        bool accepted = ok && (returned.length == 0 ? token.code.length > 0 : abi.decode(returned, (bool)));
        if (!accepted) revert TokenTransferFailed();
    }
}
