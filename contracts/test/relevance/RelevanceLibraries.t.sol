// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test, stdMath} from "forge-std/Test.sol";
import {REPORT_GRID, WAD} from "../../src/core/PoolTypes.sol";
import {CoherenceMath} from "../../src/core/relevance/CoherenceMath.sol";
import {ItemDueQueue} from "../../src/core/relevance/ItemDueQueue.sol";
import {MedianVote} from "../../src/core/relevance/MedianVote.sol";
import {RelevanceRules} from "../../src/core/relevance/RelevanceRules.sol";
import {RevealAggregate} from "../../src/core/relevance/RelevanceTypes.sol";
import {SeatTicketTree} from "../../src/core/relevance/SeatTicketTree.sol";

contract RelevanceLibrariesTest is Test {
    using ItemDueQueue for ItemDueQueue.Queue;
    using SeatTicketTree for SeatTicketTree.Tree;

    uint256 internal constant WEIGHT = 100;
    uint256 internal constant HALF_WEIGHT = WEIGHT / 2;
    uint256 internal constant ROOT_LIMIT = 1 << 128;
    uint64 internal constant MAX_QUEUED = 24;
    uint128 internal constant EPSILON = 5e16;
    uint16 internal constant MEAN = 500;
    uint16 internal constant SIGMA = 100;
    uint16 internal constant FLOOR_BAND = 50;

    ItemDueQueue.Queue internal queue;
    SeatTicketTree.Tree internal tree;

    function aggregate(uint16[] memory reports) internal pure returns (RevealAggregate memory a) {
        for (uint256 i; i < reports.length; ++i) {
            a.validSeats += 1;
            a.weightedReportSum += reports[i];
            a.weightedSquareSum += uint256(reports[i]) * reports[i];
        }
    }

    function assessed(uint16 report, RevealAggregate memory ref) internal pure returns (bool, uint256) {
        CoherenceMath.Assessment memory r = CoherenceMath.assess(WEIGHT, report, ref, WAD, EPSILON);
        return (r.coherent, r.assessed);
    }

    function centred(uint16[3] memory reports, uint64[3] memory seats)
        internal
        pure
        returns (RevealAggregate memory reveals, RevealAggregate memory result)
    {
        uint256[] memory seatsAt = MedianVote.emptyTally();
        for (uint256 i; i < reports.length; ++i) {
            seatsAt[reports[i]] += seats[i];
            reveals.validSeats += seats[i];
            reveals.weightedReportSum += uint256(seats[i]) * reports[i];
            reveals.weightedSquareSum += uint256(seats[i]) * reports[i] * reports[i];
        }
        result = MedianVote.centred(seatsAt, reveals);
    }

    function test_TheMedianIgnoresHowFarAMinorityLiesAndKeepsAnEvenSplitsMidpointExact() public pure {
        (, RevealAggregate memory result) = centred([uint16(1000), 200, 300], [uint64(2), 2, 1]);
        assertEq(result.weightedReportSum, 300 * 5);
        assertEq(result.weightedSquareSum, 300 * 300 * 5 + 2 * 700 * 700 + 2 * 100 * 100);
        (, result) = centred([uint16(701), 700, 0], [uint64(2), 1, 1]);
        assertEq(result.weightedReportSum, 2 * (700 + 701));
    }

    function testFuzz_TheMedianHalvesTheSeatsAndKeepsTheSquaresAroundIt(
        uint16[3] memory reports,
        uint32[3] memory rawSeats
    ) public pure {
        uint64[3] memory seats;
        for (uint256 i; i < reports.length; ++i) {
            reports[i] = uint16(bound(reports[i], 0, REPORT_GRID));
            seats[i] = uint64(bound(rawSeats[i], 1, RelevanceRules.MAX_ROUND_SEATS / reports.length));
        }
        (RevealAggregate memory reveals, RevealAggregate memory result) = centred(reports, seats);
        uint256 total = reveals.validSeats;
        uint256 below;
        uint256 above;
        uint256 scaledSquares;
        for (uint256 i; i < reports.length; ++i) {
            uint256 scaled = reports[i] * total;
            if (scaled < result.weightedReportSum) below += seats[i];
            if (scaled > result.weightedReportSum) above += seats[i];
            uint256 distance = stdMath.delta(scaled, result.weightedReportSum);
            scaledSquares += seats[i] * distance * distance;
        }
        assertLe(2 * below, total);
        assertLe(2 * above, total);
        assertEq(
            total * (total * result.weightedSquareSum - result.weightedReportSum * result.weightedReportSum),
            scaledSquares
        );
    }

    function test_DispersionBandIsInclusiveThenLinearThenCapped() public pure {
        uint16[] memory reports = new uint16[](2);
        reports[0] = MEAN - SIGMA;
        reports[1] = MEAN + SIGMA;
        RevealAggregate memory ref = aggregate(reports);
        (bool coherent, uint256 penalty) = assessed(MEAN + SIGMA, ref);
        assertTrue(coherent);
        assertEq(penalty, 0);
        (coherent, penalty) = assessed(MEAN + SIGMA + SIGMA / 2, ref);
        assertFalse(coherent);
        assertEq(penalty, HALF_WEIGHT);
        (, penalty) = assessed(uint16(MEAN + CoherenceMath.FULL_SLASH_RATIO * SIGMA), ref);
        assertEq(penalty, WEIGHT);
        (, penalty) = assessed(uint16(MEAN + (CoherenceMath.FULL_SLASH_RATIO + 1) * SIGMA), ref);
        assertEq(penalty, WEIGHT);
    }

    function test_ZeroDispersionUsesTheEpsilonFloor() public pure {
        uint16[] memory reports = new uint16[](2);
        reports[0] = MEAN;
        reports[1] = MEAN;
        RevealAggregate memory ref = aggregate(reports);
        (bool coherent,) = assessed(MEAN + FLOOR_BAND, ref);
        assertTrue(coherent);
        (bool outside, uint256 penalty) = assessed(MEAN + FLOOR_BAND + 1, ref);
        assertFalse(outside);
        assertEq(penalty, WEIGHT / FLOOR_BAND);
    }

    function testFuzz_SqrtIsTheFloorRoot(uint256 x) public pure {
        uint256 root = CoherenceMath.sqrt(x);
        assertLt(root, ROOT_LIMIT);
        assertLe(root * root, x);
        if (root + 1 < ROOT_LIMIT) assertGt((root + 1) * (root + 1), x);
    }

    function testFuzz_MulDivUndoesAFullWidthProduct(uint256 a, uint256 b) public pure {
        vm.assume(b > 0);
        assertEq(CoherenceMath.mulDiv(a, b, b), a);
    }

    function testFuzz_DueQueueDrainsInDueThenItemOrder(
        uint64[MAX_QUEUED] memory dues,
        uint32 removeMask,
        uint32 moveMask
    ) public {
        uint256 expected;
        for (uint256 id = 1; id <= MAX_QUEUED; ++id) {
            queue.put(id, dues[id - 1] % MAX_QUEUED);
        }
        for (uint256 id = 1; id <= MAX_QUEUED; ++id) {
            uint256 bit = 1 << (id - 1);
            if (moveMask & bit != 0) queue.put(id, dues[MAX_QUEUED - id] % MAX_QUEUED);
            if (removeMask & bit != 0) queue.remove(id);
            else ++expected;
        }
        uint64 lastDue;
        uint256 lastId;
        uint256 drained;
        (bool exists, uint256 itemId, uint64 dueAt) = queue.head();
        while (exists) {
            assertTrue(dueAt > lastDue || (dueAt == lastDue && itemId > lastId), "heap order");
            assertEq(dueAt, queue.keptDueAt(itemId));
            (lastDue, lastId) = (dueAt, itemId);
            queue.remove(itemId);
            assertFalse(queue.contains(itemId));
            ++drained;
            (exists, itemId, dueAt) = queue.head();
        }
        assertEq(drained, expected);
    }

    function test_TheWholeSeatIsLostFromTwiceTheBandWidth() public pure {
        uint16[] memory reports = new uint16[](2);
        reports[0] = MEAN - SIGMA;
        reports[1] = MEAN + SIGMA;
        RevealAggregate memory ref = aggregate(reports);
        uint16 wholeSeatReport = MEAN + 2 * SIGMA;
        (, uint256 inside) = assessed(wholeSeatReport - 1, ref);
        (, uint256 at) = assessed(wholeSeatReport, ref);
        (, uint256 beyond) = assessed(wholeSeatReport + SIGMA / 2, ref);
        assertEq(inside, WEIGHT - 1);
        assertEq(at, WEIGHT);
        assertEq(beyond, WEIGHT);
    }

    function test_TicketsReachTheLastCuratorSlotAndNoFurther() public {
        uint256 last = SeatTicketTree.CAPACITY;
        uint256 firstTickets = 2;
        tree.set(1, firstTickets);
        tree.set(last, 1);
        assertEq(tree.totalAt(block.number), firstTickets + 1);
        assertEq(tree.findSlot(firstTickets - 1, block.number), 1);
        assertEq(tree.findSlot(firstTickets, block.number), last);
        vm.expectRevert(SeatTicketTree.SlotCapacityExceeded.selector);
        this.setTickets(last + 1);
    }

    function testFuzz_ThePastOfASlotIsWhatWasLastWrittenByThen(uint8[24] memory gaps, uint256 at) public {
        uint256 slot = 1;
        uint256 first = block.number;
        for (uint256 i; i < gaps.length; ++i) {
            vm.roll(block.number + gaps[i]);
            tree.set(slot, i + 1);
        }
        at = bound(at, first - 1, block.number + 1);
        uint256 expected;
        uint256 written = first;
        for (uint256 i; i < gaps.length; ++i) {
            written += gaps[i];
            if (written <= at) expected = i + 1;
        }
        assertEq(tree.slotAt(slot, at), expected);
    }

    function setTickets(uint256 slot) external {
        tree.set(slot, 1);
    }
}
