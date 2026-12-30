// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice Seat tickets per curator slot in a Fenwick tree whose nodes keep per-block checkpoints, so the
/// ticket pool as of any past block can be searched by ticket index in `O(log S * log H)` for `S` slots and
/// up to `H` checkpoints per node.
/// @dev Fenwick (binary indexed) tree: P. M. Fenwick, "A new data structure for cumulative frequency tables",
/// Software: Practice and Experience 24(3), 1994,
/// https://doi.org/10.1002/spe.4380240306. A value "at block b" is the last value written in block <= b.
library SeatTicketTree {
    uint256 internal constant CAPACITY = 1 << 24;

    struct Checkpoint {
        uint64 fromBlock;
        uint192 value;
    }

    struct Tree {
        mapping(uint256 node => Checkpoint[]) nodes;
        mapping(uint256 slot => Checkpoint[]) slots;
    }

    error SlotCapacityExceeded();

    function set(Tree storage tree, uint256 slot, uint256 tickets) internal {
        if (slot == 0 || slot > CAPACITY) revert SlotCapacityExceeded();
        uint256 previous = latest(tree.slots[slot]);
        if (previous == tickets) return;
        _write(tree.slots[slot], tickets);
        for (uint256 node = slot; node <= CAPACITY; node += node & (~node + 1)) {
            _write(tree.nodes[node], latest(tree.nodes[node]) + tickets - previous);
        }
    }

    function totalAt(Tree storage tree, uint256 blockNumber) internal view returns (uint256) {
        return valueAt(tree.nodes[CAPACITY], blockNumber);
    }

    function slotAt(Tree storage tree, uint256 slot, uint256 blockNumber) internal view returns (uint256) {
        return valueAt(tree.slots[slot], blockNumber);
    }

    /// @notice The slot owning zero-based `ticket` in the ticket pool as of `blockNumber`.
    function findSlot(Tree storage tree, uint256 ticket, uint256 blockNumber) internal view returns (uint256 slot) {
        uint256 remaining = ticket;
        for (uint256 step = CAPACITY; step > 0; step >>= 1) {
            uint256 candidate = slot + step;
            if (candidate > CAPACITY) continue;
            uint256 below = valueAt(tree.nodes[candidate], blockNumber);
            if (below <= remaining) {
                slot = candidate;
                remaining -= below;
            }
        }
        return slot + 1;
    }

    function latest(Checkpoint[] storage checkpoints) internal view returns (uint256) {
        uint256 length = checkpoints.length;
        return length == 0 ? 0 : checkpoints[length - 1].value;
    }

    /// @notice Looks from the newest checkpoint backwards in doubling steps and then searches the last step, so a
    /// recent block costs little however long the history is.
    function valueAt(Checkpoint[] storage checkpoints, uint256 blockNumber) internal view returns (uint256) {
        uint256 later = checkpoints.length;
        uint256 atMost;
        for (uint256 step = 1; step <= later; step *= 2) {
            uint256 candidate = later - step;
            if (checkpoints[candidate].fromBlock <= blockNumber) {
                atMost = candidate + 1;
                break;
            }
            later = candidate;
        }
        while (atMost < later) {
            uint256 mid = (atMost + later) / 2;
            if (checkpoints[mid].fromBlock <= blockNumber) atMost = mid + 1;
            else later = mid;
        }
        return atMost == 0 ? 0 : checkpoints[atMost - 1].value;
    }

    function _write(Checkpoint[] storage checkpoints, uint256 value) private {
        uint256 length = checkpoints.length;
        if (length > 0 && checkpoints[length - 1].fromBlock == block.number) {
            checkpoints[length - 1].value = uint192(value);
        } else {
            checkpoints.push(Checkpoint(uint64(block.number), uint192(value)));
        }
    }
}
