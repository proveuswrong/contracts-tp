// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice Reads what an Ethereum account was at a past block from proofs anyone can get from an archive node. The only
/// thing it takes on trust is the root of a tree over all block hashes.
library EthereumHistory {
    uint256 private constant STATE_ROOT_ITEM = 3;
    uint256 private constant NUMBER_ITEM = 8;
    uint256 private constant NONCE_ITEM = 0;
    uint256 private constant BALANCE_ITEM = 1;
    uint256 private constant PATH_ITEM = 0;
    uint256 private constant NEXT_ITEM = 1;
    uint256 private constant HASH_LENGTH = 32;
    uint256 private constant KEY_NIBBLES = 2 * HASH_LENGTH;
    uint256 private constant NIBBLE_BITS = 4;
    uint256 private constant LOW_NIBBLE = 0xf;
    uint256 private constant ODD_PATH_FLAG = 1;
    uint256 private constant WORD_BYTES = 32;
    uint256 private constant BITS_PER_BYTE = 8;
    uint256 private constant BYTES_PREFIX = 0x80;
    uint256 private constant LIST_PREFIX = 0xc0;
    uint256 private constant LONGEST_IN_PREFIX = 55;

    /// @param header The block's header as Ethereum encodes it.
    /// @param blockProof The siblings of the block's hash in the tree, from the leaf upwards.
    /// @param accountProof The nodes of the state trie from its root to the account, as `eth_getProof` returns them.
    struct Moment {
        bytes header;
        bytes32[] blockProof;
        bytes[] accountProof;
    }

    error UnknownBlock();
    error BrokenAccountProof();

    /// @notice The account's nonce and balance at the moment's block. Reverts unless the tree, which has the hash of
    /// block `n` at leaf `n` for every block up to `lastBlock` and the least depth that fits them, contains that block.
    function read(bytes32 blocksRoot, uint256 lastBlock, address account, Moment calldata moment)
        internal
        pure
        returns (uint256 blockNumber, uint256 nonce, uint256 balanceWei)
    {
        (bytes calldata fields,) = _nextItem(moment.header);
        blockNumber = _toUint(_itemAt(fields, NUMBER_ITEM));
        if (blockNumber > lastBlock || moment.blockProof.length != _leastDepth(lastBlock)) revert UnknownBlock();
        if (_rootFrom(keccak256(moment.header), blockNumber, moment.blockProof) != blocksRoot) revert UnknownBlock();

        bytes32 stateRoot = bytes32(_itemAt(fields, STATE_ROOT_ITEM));
        bytes calldata encoded = _find(stateRoot, keccak256(abi.encodePacked(account)), moment.accountProof);
        (bytes calldata state,) = _nextItem(encoded);
        nonce = _toUint(_itemAt(state, NONCE_ITEM));
        balanceWei = _toUint(_itemAt(state, BALANCE_ITEM));
    }

    function _leastDepth(uint256 lastBlock) private pure returns (uint256 depth) {
        while (lastBlock >> depth != 0) ++depth;
    }

    function _rootFrom(bytes32 node, uint256 position, bytes32[] calldata siblings) private pure returns (bytes32) {
        for (uint256 i; i < siblings.length; ++i) {
            bool isRightChild = position >> i & 1 == 1;
            node = isRightChild
                ? keccak256(abi.encodePacked(siblings[i], node))
                : keccak256(abi.encodePacked(node, siblings[i]));
        }
        return node;
    }

    /// @dev Walks the trie of https://ethereum.org/developers/docs/data-structures-and-encoding/patricia-merkle-trie.
    /// Nodes below 32 bytes would sit inside their parent, but an encoded account alone is longer than that.
    function _find(bytes32 root, bytes32 key, bytes[] calldata nodes) private pure returns (bytes calldata) {
        bytes32 expected = root;
        uint256 walked;
        for (uint256 i; i < nodes.length; ++i) {
            if (keccak256(nodes[i]) != expected) revert BrokenAccountProof();
            bytes calldata next;
            (next, walked) = _follow(nodes[i], key, walked);
            if (walked == KEY_NIBBLES) return next;
            if (next.length != HASH_LENGTH) revert BrokenAccountProof();
            expected = bytes32(next);
        }
        revert BrokenAccountProof();
    }

    /// @return What the node holds for the key: the hash of the next node, or the account where the key ends.
    /// @return How many half bytes of the key lead there.
    function _follow(bytes calldata node, bytes32 key, uint256 walked) private pure returns (bytes calldata, uint256) {
        (bytes calldata items,) = _nextItem(node);
        if (_isBranch(items)) return (_itemAt(items, _nibble(key, walked)), walked + 1);
        return (_itemAt(items, NEXT_ITEM), _walk(_itemAt(items, PATH_ITEM), key, walked));
    }

    /// @dev Extensions and leaves have two items, a branch more.
    function _isBranch(bytes calldata items) private pure returns (bool) {
        (, bytes calldata afterFirst) = _nextItem(items);
        (, bytes calldata afterSecond) = _nextItem(afterFirst);
        return afterSecond.length != 0;
    }

    /// @dev The first half byte of a path says in its lowest bit whether the path starts right after it or, to fill the
    /// byte, one later. Only the path of a leaf, which holds the account, can complete the key.
    function _walk(bytes calldata path, bytes32 key, uint256 walked) private pure returns (uint256) {
        bool isOdd = uint8(path[0]) >> NIBBLE_BITS & ODD_PATH_FLAG != 0;
        for (uint256 i = isOdd ? 1 : 2; i < 2 * path.length; ++i) {
            uint256 pair = uint8(path[i / 2]);
            uint256 nibble = i % 2 == 0 ? pair >> NIBBLE_BITS : pair & LOW_NIBBLE;
            if (nibble != _nibble(key, walked)) revert BrokenAccountProof();
            ++walked;
        }
        return walked;
    }

    function _nibble(bytes32 key, uint256 index) private pure returns (uint256) {
        return uint256(key) >> NIBBLE_BITS * (KEY_NIBBLES - 1 - index) & LOW_NIBBLE;
    }

    function _itemAt(bytes calldata items, uint256 index) private pure returns (bytes calldata item) {
        (item, items) = _nextItem(items);
        for (uint256 i; i < index; ++i) {
            (item, items) = _nextItem(items);
        }
    }

    /// @dev Splits off the first item of https://ethereum.org/developers/docs/data-structures-and-encoding/rlp, be it
    /// bytes or a list. It does not check the encoding: `read` returns nothing unless Ethereum committed to the hash of
    /// every input it used.
    function _nextItem(bytes calldata input) private pure returns (bytes calldata content, bytes calldata rest) {
        uint256 prefix = uint8(input[0]);
        bool isSingleByte = prefix < BYTES_PREFIX;
        if (isSingleByte) return (input[:1], input[1:]);
        uint256 length = prefix - (prefix < LIST_PREFIX ? BYTES_PREFIX : LIST_PREFIX);
        uint256 start = 1;
        if (length > LONGEST_IN_PREFIX) {
            start += length - LONGEST_IN_PREFIX;
            length = _toUint(input[1:start]);
        }
        return (input[start:start + length], input[start + length:]);
    }

    function _toUint(bytes calldata number) private pure returns (uint256) {
        return uint256(bytes32(number)) >> BITS_PER_BYTE * (WORD_BYTES - number.length);
    }
}
