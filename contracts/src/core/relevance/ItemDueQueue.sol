// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice A binary min-heap of item ids ordered by `(dueAt, itemId)` ascending, with removal by item.
/// @dev Binary heap: J. W. J. Williams, "Algorithm 232: Heapsort", CACM 7(6), 1964,
/// https://doi.org/10.1145/512274.512284. Positions are 1-based
/// so that zero means "not queued".
library ItemDueQueue {
    struct Queue {
        uint256[] items;
        mapping(uint256 itemId => uint256 position) positionOf;
        mapping(uint256 itemId => uint64 dueAt) dueAtOf;
    }

    function contains(Queue storage q, uint256 itemId) internal view returns (bool) {
        return q.positionOf[itemId] != 0;
    }

    /// @notice The due time last put for the item, kept after it leaves the heap.
    function keptDueAt(Queue storage q, uint256 itemId) internal view returns (uint64) {
        return q.dueAtOf[itemId];
    }

    function head(Queue storage q) internal view returns (bool exists, uint256 itemId, uint64 dueAt) {
        if (q.items.length == 0) return (false, 0, 0);
        itemId = q.items[0];
        return (true, itemId, q.dueAtOf[itemId]);
    }

    /// @notice Inserts the item, or moves it if already queued.
    function put(Queue storage q, uint256 itemId, uint64 dueAt) internal {
        if (contains(q, itemId)) remove(q, itemId);
        q.dueAtOf[itemId] = dueAt;
        q.items.push(itemId);
        _siftUp(q, q.items.length - 1);
    }

    function remove(Queue storage q, uint256 itemId) internal {
        uint256 position = q.positionOf[itemId];
        if (position == 0) return;
        uint256 lastItem = q.items[q.items.length - 1];
        q.items.pop();
        delete q.positionOf[itemId];
        if (lastItem == itemId) return;
        _place(q, position - 1, lastItem);
        _siftUp(q, position - 1);
        _siftDown(q, q.positionOf[lastItem] - 1);
    }

    function _before(Queue storage q, uint256 a, uint256 b) private view returns (bool) {
        uint64 dueA = q.dueAtOf[a];
        uint64 dueB = q.dueAtOf[b];
        return dueA < dueB || (dueA == dueB && a < b);
    }

    function _place(Queue storage q, uint256 index, uint256 itemId) private {
        q.items[index] = itemId;
        q.positionOf[itemId] = index + 1;
    }

    function _siftUp(Queue storage q, uint256 index) private {
        uint256 itemId = q.items[index];
        while (index > 0) {
            uint256 parent = (index - 1) / 2;
            uint256 parentItem = q.items[parent];
            if (!_before(q, itemId, parentItem)) break;
            _place(q, index, parentItem);
            index = parent;
        }
        _place(q, index, itemId);
    }

    function _siftDown(Queue storage q, uint256 index) private {
        uint256 length = q.items.length;
        uint256 itemId = q.items[index];
        while (true) {
            uint256 child = 2 * index + 1;
            if (child >= length) break;
            if (child + 1 < length && _before(q, q.items[child + 1], q.items[child])) ++child;
            if (!_before(q, q.items[child], itemId)) break;
            _place(q, index, q.items[child]);
            index = child;
        }
        _place(q, index, itemId);
    }
}
