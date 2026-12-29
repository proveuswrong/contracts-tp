// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice Turns values and untrusted text into strings that cannot end or alter the JSON string they are placed in.
library SafeText {
    bytes7 private constant IPFS_SCHEME = "ipfs://";
    bytes16 private constant HEX_DIGITS = "0123456789abcdef";
    bytes1 private constant FIRST_PRINTABLE = 0x20;
    uint256 private constant MAX_IDENTIFIER_LENGTH = 100;
    uint256 private constant DECIMAL_BASE = 10;
    uint8 private constant BITS_PER_HEX_DIGIT = 4;
    uint8 private constant LAST_HEX_DIGIT = uint8((1 << BITS_PER_HEX_DIGIT) - 1);
    uint256 private constant HEX_DIGITS_PER_BYTE = 2;
    bytes1 private constant LOWER_CASE_BIT = 0x20;

    function decimal(uint256 value) internal pure returns (string memory) {
        uint256 length = 1;
        for (uint256 rest = value / DECIMAL_BASE; rest != 0; rest /= DECIMAL_BASE) {
            ++length;
        }
        bytes memory digits = new bytes(length);
        for (; length != 0; value /= DECIMAL_BASE) {
            digits[--length] = HEX_DIGITS[value % DECIMAL_BASE];
        }
        return string(digits);
    }

    function hexadecimal(address account) internal pure returns (string memory) {
        return string.concat("0x", string(_hex(abi.encodePacked(account))));
    }

    /// @notice The path of a document given as `ipfs://` address or bare content identifier, or one that leads nowhere
    /// unless the identifier is letters and digits of plausible length.
    function ipfsPath(string memory document) internal pure returns (string memory) {
        bytes memory cid = bytes(document);
        if (_startsWithScheme(cid)) cid = _slice(cid, IPFS_SCHEME.length, cid.length);
        return string.concat("/ipfs/", _mayIdentifyContent(cid) ? string(cid) : "not-a-content-identifier");
    }

    function _startsWithScheme(bytes memory document) private pure returns (bool) {
        return document.length > IPFS_SCHEME.length && bytes7(document) == IPFS_SCHEME;
    }

    function json(string memory text) internal pure returns (string memory) {
        bytes memory source = bytes(text);
        bytes memory escaped;
        uint256 copied;
        for (uint256 i; i < source.length; ++i) {
            bytes1 char = source[i];
            bool control = char < FIRST_PRINTABLE;
            if (!control && char != '"' && char != "\\") continue;
            escaped = bytes.concat(
                escaped, _slice(source, copied, i), control ? bytes("\\u00") : bytes("\\"), _escaped(char, control)
            );
            copied = i + 1;
        }
        return string(bytes.concat(escaped, _slice(source, copied, source.length)));
    }

    function _escaped(bytes1 char, bool control) private pure returns (bytes memory) {
        bytes memory single = abi.encodePacked(char);
        return control ? _hex(single) : single;
    }

    function _slice(bytes memory source, uint256 from, uint256 to) private pure returns (bytes memory part) {
        part = new bytes(to - from);
        for (uint256 i; i < part.length; ++i) {
            part[i] = source[from + i];
        }
    }

    function _hex(bytes memory data) private pure returns (bytes memory digits) {
        digits = new bytes(data.length * HEX_DIGITS_PER_BYTE);
        for (uint256 i; i < data.length; ++i) {
            uint256 first = i * HEX_DIGITS_PER_BYTE;
            digits[first] = HEX_DIGITS[uint8(data[i]) >> BITS_PER_HEX_DIGIT];
            digits[first + 1] = HEX_DIGITS[uint8(data[i]) & LAST_HEX_DIGIT];
        }
    }

    function _mayIdentifyContent(bytes memory data) private pure returns (bool) {
        if (data.length == 0 || data.length > MAX_IDENTIFIER_LENGTH) return false;
        for (uint256 i; i < data.length; ++i) {
            bytes1 lower = data[i] | LOWER_CASE_BIT;
            bool letter = lower >= "a" && lower <= "z";
            bool digit = data[i] >= "0" && data[i] <= "9";
            if (!letter && !digit) return false;
        }
        return true;
    }
}
