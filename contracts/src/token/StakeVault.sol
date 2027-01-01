// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IStakeVault} from "../core/interfaces/IStakeVault.sol";
import {CheckedTransfer, ITransferToken} from "../core/relevance/ITransferToken.sol";
import {WaitingDeposit, WaitingStake} from "../core/relevance/WaitingStake.sol";
import {NonReentrant} from "../core/relevance/NonReentrant.sol";
import {PullPayment} from "../core/PullPayment.sol";

interface IBalances {
    function balanceOf(address account) external view returns (uint256);
}

/// @notice Keeps the staked tokens of every version of Truth Post and shares ether among those versions by the tokens
/// that count. It has no owner and trusts no version: a version counts for what it really holds.
/// @dev Tokens count once someone calls `count`, from `WAIT_SECONDS` after the end of the day they arrived on, so at
/// most nine days wait at a time.
contract StakeVault is IStakeVault, NonReentrant {
    using CheckedTransfer for ITransferToken;
    using WaitingStake for WaitingStake.Queue;

    uint256 public constant WAIT_SECONDS = 7 days;
    uint256 private constant COUNTING_PERIOD = 1 days;
    uint256 private constant SHARE_SCALE = 1 << 128;

    struct Account {
        uint256 held;
        uint256 counted;
        uint256 settledSharePerToken;
        uint256 owedWei;
        WaitingStake.Queue waiting;
    }

    ITransferToken public immutable token;
    uint256 public totalHeld;
    uint256 public totalCounted;
    uint256 private _sharePerToken;
    mapping(address account => Account) private _accounts;

    event Deposited(address indexed account, uint256 amount, uint256 countsFrom);
    event Counted(address indexed account, uint256 amount);
    event Withdrawn(address indexed account, address indexed to, uint256 amount);
    event EtherShared(uint256 amount, uint256 amongTokens);
    event EtherCollected(address indexed account, address indexed to, uint256 amount);

    error TokensNotReceived();
    error ExceedsHeld();
    error NothingCounts();
    error NothingOwed();
    error PaymentRejected();

    constructor(ITransferToken token_) {
        token = token_;
    }

    /// @notice Books `amount` of tokens that are in the vault and booked to nobody to the caller. Whoever asks first
    /// gets them, so a caller sends them in the same transaction.
    function deposit(uint256 amount) external nonReentrant {
        if (IBalances(address(token)).balanceOf(address(this)) < totalHeld + amount) revert TokensNotReceived();
        count(msg.sender);
        Account storage a = _accounts[msg.sender];
        uint256 endOfDay = (block.timestamp / COUNTING_PERIOD + 1) * COUNTING_PERIOD;
        uint256 countsFrom = endOfDay + WAIT_SECONDS;
        a.waiting.add(amount, countsFrom);
        a.held += amount;
        totalHeld += amount;
        emit Deposited(msg.sender, amount, countsFrom);
    }

    /// @notice Takes tokens that do not count yet first, the newest before older ones.
    function withdraw(address to, uint256 amount) external nonReentrant {
        Account storage a = _accounts[msg.sender];
        if (amount > a.held) revert ExceedsHeld();
        _settle(a);
        uint256 waiting = a.held - a.counted;
        uint256 fromWaiting = amount < waiting ? amount : waiting;
        a.waiting.takeNewest(fromWaiting);
        a.counted -= amount - fromWaiting;
        totalCounted -= amount - fromWaiting;
        a.held -= amount;
        totalHeld -= amount;
        token.pay(to, amount);
        emit Withdrawn(msg.sender, to, amount);
    }

    /// @notice Lets the tokens of `account` count that have waited long enough. Anyone may call it.
    function count(address account) public {
        Account storage a = _accounts[account];
        uint256 amount = a.waiting.takeDue(block.timestamp, WaitingStake.MAX_DEPOSITS);
        if (amount == 0) return;
        _settle(a);
        a.counted += amount;
        totalCounted += amount;
        emit Counted(account, amount);
    }

    /// @notice Shares the ether sent among all tokens that count now.
    function share() external payable {
        if (totalCounted == 0) revert NothingCounts();
        _sharePerToken += msg.value * SHARE_SCALE / totalCounted;
        emit EtherShared(msg.value, totalCounted);
    }

    /// @notice Pays the caller its part of the ether shared so far.
    function collect(address to) external nonReentrant returns (uint256 amount) {
        Account storage a = _accounts[msg.sender];
        _settle(a);
        amount = a.owedWei;
        if (amount == 0) revert NothingOwed();
        a.owedWei = 0;
        if (!PullPayment.tryPay(to, amount, false)) revert PaymentRejected();
        emit EtherCollected(msg.sender, to, amount);
    }

    function held(address account) external view returns (uint256) {
        return _accounts[account].held;
    }

    function counted(address account) external view returns (uint256) {
        return _accounts[account].counted;
    }

    function owed(address account) external view returns (uint256) {
        Account storage a = _accounts[account];
        return a.owedWei + _unsettled(a);
    }

    function waitingDeposits(address account) external view returns (WaitingDeposit[] memory) {
        return _accounts[account].waiting.list();
    }

    function _settle(Account storage a) private {
        a.owedWei += _unsettled(a);
        a.settledSharePerToken = _sharePerToken;
    }

    function _unsettled(Account storage a) private view returns (uint256) {
        return a.counted * (_sharePerToken - a.settledSharePerToken) / SHARE_SCALE;
    }
}
