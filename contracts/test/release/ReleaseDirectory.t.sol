// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {FixedCode} from "../../src/release/FixedCode.sol";
import {Assignment, IReleaseDirectory, ReleaseTerms} from "../../src/release/IReleaseDirectory.sol";
import {PermanentAddress} from "../../src/release/PermanentAddress.sol";
import {IProtocolControls} from "../../src/core/interfaces/IProtocolControls.sol";
import {DepositCaps} from "../../src/release/ISafeguards.sol";
import {Safeguards} from "../../src/release/Safeguards.sol";
import {ReleaseDirectory} from "../../src/release/ReleaseDirectory.sol";

contract Counter {
    error Refused(uint256 count);

    uint256 public count;

    receive() external payable {
        ++count;
    }

    function refuse() external view {
        revert Refused(count);
    }
}

contract DoubleCounter {
    uint256 public count;

    receive() external payable {
        count += 2;
    }
}

contract Borrower {
    function borrow(address code) external {
        (bool ok,) = code.delegatecall("");
        require(ok);
    }
}

contract ReleaseDirectoryTest is Test {
    uint256 private constant DEPLOYED_BEFORE_THE_ACCOUNT = 2;
    uint256 private constant WAIT = 2 days;
    uint256 private constant POWER = 540 days;

    address private owner = makeAddr("owner");
    address private guardian = makeAddr("guardian");
    address private first = address(new Counter());
    address private second = address(new DoubleCounter());
    ReleaseDirectory private directory;
    Safeguards private safeguards;
    address payable private account;

    function setUp() public {
        address predicted =
            vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + DEPLOYED_BEFORE_THE_ACCOUNT);
        directory = new ReleaseDirectory(_terms(owner, block.timestamp + POWER), _change(predicted, first));
        safeguards = new Safeguards(directory, new address[](0), DepositCaps(0, 0, 0));
        account = payable(address(new PermanentAddress(directory, safeguards)));
        assertEq(account, predicted);
    }

    function _terms(address owner_, uint256 endsAt) private view returns (ReleaseTerms memory) {
        return ReleaseTerms(owner_, guardian, WAIT, endsAt);
    }

    function _change(address target, address code) private pure returns (Assignment[] memory changes) {
        changes = new Assignment[](1);
        changes[0] = Assignment(target, code);
    }

    function _announce(address code) private returns (Assignment[] memory changes) {
        changes = _change(account, code);
        vm.prank(owner);
        directory.announce(changes);
    }

    function _pay() private {
        (bool ok,) = account.call{value: 1}("");
        assertTrue(ok);
    }

    function test_aReleaseChangesTheCodeAndKeepsTheMoneyAndRecords() public {
        _pay();
        Assignment[] memory changes = _announce(second);
        vm.warp(block.timestamp + WAIT);
        vm.prank(owner);
        directory.applyRelease(changes);
        _pay();
        assertEq(Counter(account).count(), 3);
        assertEq(account.balance, 2);
        (bytes32 left,) = directory.announced();
        assertEq(left, 0);
    }

    function test_theModulesOwnErrorsReachTheCaller() public {
        _pay();
        vm.expectRevert(abi.encodeWithSelector(Counter.Refused.selector, 1));
        Counter(account).refuse();
    }

    function test_anAddressWithoutCodeRefusesMoney() public {
        PermanentAddress unserved = new PermanentAddress(directory, safeguards);
        (bool ok, bytes memory reason) = address(unserved).call{value: 1}("");
        assertFalse(ok);
        assertEq(bytes4(reason), PermanentAddress.NoCodeAssigned.selector);
    }

    function test_aReleaseWaitsAndMustBeTheAnnouncedOne() public {
        Assignment[] memory changes = _change(account, second);
        vm.startPrank(owner);
        vm.expectRevert(IReleaseDirectory.NotAnnounced.selector);
        directory.applyRelease(changes);
        directory.announce(changes);
        vm.warp(block.timestamp + WAIT - 1);
        vm.expectRevert(IReleaseDirectory.StillWaiting.selector);
        directory.applyRelease(changes);
        vm.warp(block.timestamp + 1);
        vm.expectRevert(IReleaseDirectory.NotAnnounced.selector);
        directory.applyRelease(_change(account, first));
        directory.applyRelease(changes);
        vm.expectRevert(IReleaseDirectory.NotAnnounced.selector);
        directory.applyRelease(changes);
    }

    function test_theGuardianCanOnlyCancel() public {
        Assignment[] memory changes = _announce(second);
        vm.warp(block.timestamp + WAIT);
        vm.startPrank(guardian);
        vm.expectRevert(IReleaseDirectory.NotAllowed.selector);
        directory.announce(changes);
        vm.expectRevert(IReleaseDirectory.NotAllowed.selector);
        directory.applyRelease(changes);
        vm.expectRevert(IReleaseDirectory.NotAllowed.selector);
        directory.endPower();
        directory.cancelRelease();
        vm.expectRevert(IReleaseDirectory.NotAnnounced.selector);
        directory.cancelRelease();
        vm.stopPrank();
        vm.prank(owner);
        vm.expectRevert(IReleaseDirectory.NotAnnounced.selector);
        directory.applyRelease(changes);
    }

    function test_nobodyElseCanCancel() public {
        _announce(second);
        vm.expectRevert(IReleaseDirectory.NotAllowed.selector);
        directory.cancelRelease();
    }

    function test_thePowerEndsOnItsDateEvenForAWaitingRelease() public {
        vm.warp(directory.endsAt() - WAIT);
        Assignment[] memory changes = _announce(second);
        vm.warp(directory.endsAt());
        _assertPowerIsOver(changes);
    }

    function test_theOwnerCanEndThePowerEarlyForGood() public {
        Assignment[] memory changes = _announce(second);
        vm.warp(block.timestamp + WAIT);
        vm.prank(owner);
        directory.endPower();
        _assertPowerIsOver(changes);
    }

    function _assertPowerIsOver(Assignment[] memory changes) private {
        assertFalse(directory.powerActive());
        vm.startPrank(owner);
        vm.expectRevert(IReleaseDirectory.PowerIsOver.selector);
        directory.applyRelease(changes);
        vm.expectRevert(IReleaseDirectory.PowerIsOver.selector);
        directory.announce(changes);
        vm.expectRevert(IReleaseDirectory.PowerIsOver.selector);
        directory.endPower();
        vm.stopPrank();
        _pay();
        assertEq(Counter(account).count(), 1);
    }

    function test_codeThatCouldBecomeOtherCodeIsRefused() public {
        address delegated = makeAddr("delegated account");
        vm.etch(delegated, abi.encodePacked(hex"ef0100", second));
        address[3] memory unsuitable = [address(new Borrower()), delegated, makeAddr("no code")];
        vm.startPrank(owner);
        for (uint256 i; i < unsuitable.length; ++i) {
            vm.expectRevert(abi.encodeWithSelector(IReleaseDirectory.UnsuitableCode.selector, unsuitable[i]));
            directory.announce(_change(account, unsuitable[i]));
        }
        vm.expectRevert(IReleaseDirectory.EmptyRelease.selector);
        directory.announce(new Assignment[](0));
    }

    function test_constantsBehindTheProgramCountOnlyAfterAJumpDestination() public {
        bytes memory unreachable = hex"00f4";
        bytes memory pushed = hex"60f400";
        bytes memory behindAJumpDestination = hex"005bf4";
        address code = makeAddr("written by hand");
        vm.etch(code, unreachable);
        assertTrue(FixedCode.isFixed(code));
        vm.etch(code, pushed);
        assertTrue(FixedCode.isFixed(code));
        vm.etch(code, behindAJumpDestination);
        assertFalse(FixedCode.isFixed(code));
        vm.etch(code, hex"ff");
        assertFalse(FixedCode.isFixed(code));
    }

    function test_codeReplacedWhileAReleaseWaitsIsRefused() public {
        Assignment[] memory changes = _announce(second);
        vm.warp(block.timestamp + WAIT);
        vm.etch(second, address(new Borrower()).code);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(IReleaseDirectory.UnsuitableCode.selector, second));
        directory.applyRelease(changes);
    }

    function test_theSafeguardFunctionsModulesMayCallStayTheSame() public view {
        function() external view returns (uint256)[2] memory clocks = [safeguards.time, safeguards.countedBlocks];
        function() external view[2] memory checks = [safeguards.requireEtherWelcome, safeguards.requireRoundsWelcome];
        function(uint256) external view[2] memory amountChecks =
            [safeguards.requireBondWelcome, safeguards.requireStakeWelcome];
        function() external view returns (bool) stopped = safeguards.stopped;
        assertEq(clocks[0].selector, bytes4(keccak256("time()")));
        assertEq(clocks[1].selector, bytes4(keccak256("countedBlocks()")));
        assertEq(checks[0].selector, bytes4(keccak256("requireEtherWelcome()")));
        assertEq(checks[1].selector, bytes4(keccak256("requireRoundsWelcome()")));
        assertEq(amountChecks[0].selector, bytes4(keccak256("requireBondWelcome(uint256)")));
        assertEq(amountChecks[1].selector, bytes4(keccak256("requireStakeWelcome(uint256)")));
        assertEq(stopped.selector, bytes4(keccak256("stopped()")));
        bytes4 pinned = clocks[0].selector ^ clocks[1].selector ^ checks[0].selector ^ checks[1].selector
            ^ amountChecks[0].selector ^ amountChecks[1].selector;
        assertEq(type(IProtocolControls).interfaceId, pinned);
    }

    function test_theEndMustLeaveTimeForOneRelease() public {
        Assignment[] memory none = new Assignment[](0);
        vm.expectRevert(IReleaseDirectory.InvalidTerms.selector);
        new ReleaseDirectory(_terms(owner, block.timestamp + WAIT), none);
        vm.expectRevert(IReleaseDirectory.InvalidTerms.selector);
        new ReleaseDirectory(_terms(address(0), block.timestamp + POWER), none);
        new ReleaseDirectory(_terms(owner, block.timestamp + WAIT + 1), none);
    }
}
