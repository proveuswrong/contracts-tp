// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Controlled, IProtocolControls} from "../interfaces/IProtocolControls.sol";
import {ICuratorTax, taxOn} from "../interfaces/ICuratorTax.sol";
import {IRandomnessSource} from "../interfaces/IRandomnessSource.sol";
import {IPoolParams} from "../interfaces/IPoolParams.sol";
import {IContestFeeSink} from "../appeals/IAppealChains.sol";
import {IPoolBudgetLedger, PoolRewardBudget, EthTotals, CollectionResult, Sponsorship} from "./IPoolBudgetLedger.sol";
import {RelevanceParams} from "../PoolTypes.sol";
import {RelevanceRules} from "./RelevanceRules.sol";
import {NonReentrant} from "./NonReentrant.sol";
import {SponsorFund} from "./SponsorFund.sol";
import {PullPayment} from "../PullPayment.sol";

/// @notice Pool ETH jury-service budgets. Anyone may credit a pool; only the wired round engine reserves,
/// earns, releases and assigns, and only the wired appeal module pays a contest fee share. Recipients collect
/// through the permissionless collection rule: anyone may trigger a batch, each member settles independently,
/// payment goes to the owner's standing receiving address as resolved at execution, and a rejected transfer
/// stays owed for a later retry. Each receiver call forwards `PullPayment.RECEIVER_CALL_GAS`, except a
/// single-owner request triggered by that owner or its receiving address, which forwards all remaining gas.
/// A top-up stays its sponsor's until a round spends it. Every other inflow is the pool's for good and is spent first.
contract PoolBudgetLedger is IPoolBudgetLedger, IContestFeeSink, NonReentrant, Controlled {
    using SponsorFund for SponsorFund.Fund;

    IPoolParams public immutable pools;
    address public immutable engine;
    address public immutable appeals;
    address public immutable challenges;
    ICuratorTax public immutable curatorTax;

    struct Reservation {
        uint256 poolId;
        uint256 amount;
        uint256 sponsorWei;
        bool opened;
    }

    mapping(uint256 poolId => PoolRewardBudget) private _budgets;
    mapping(uint256 juryId => Reservation) private _reservations;
    mapping(uint256 roundId => uint256 amount) private _earned;
    mapping(address owner => uint256 amount) private _entitlements;
    mapping(address owner => address receiver) private _receivers;
    mapping(uint256 poolId => SponsorFund.Fund) private _sponsorFunds;
    EthTotals private _totals;

    error NotEngine();
    error NotAppeals();
    error UnknownPool();
    error ZeroAmount();
    error ReservationExists();
    error ExceedsReservation();
    error ExceedsEarned();
    error WithdrawalRejected();

    modifier onlyEngine() {
        if (msg.sender != engine) revert NotEngine();
        _;
    }

    constructor(
        IPoolParams pools_,
        address engine_,
        address appeals_,
        address challenges_,
        ICuratorTax curatorTax_,
        IProtocolControls controls_
    ) Controlled(controls_) {
        curatorTax = curatorTax_;
        challenges = challenges_;
        pools = pools_;
        engine = engine_;
        appeals = appeals_;
    }

    function credit(uint256 poolId, Inflow inflow) external payable {
        if (msg.value == 0) revert ZeroAmount();
        if (!pools.poolExists(poolId)) revert UnknownPool();
        if (msg.sender != challenges && msg.sender != appeals) controls.requireEtherWelcome();
        PoolRewardBudget storage pool = _budgets[poolId];
        pool.unencumberedWei += msg.value;
        pool.lastCreditedAt = uint64(_time());
        _totals.received += msg.value;
        _totals.unencumbered += msg.value;
        emit BudgetCredited(poolId, inflow, msg.sender, msg.value, pool.unencumberedWei);
        if (inflow == Inflow.TopUp) {
            uint256 shares = _sponsorFunds[poolId].pay(msg.sender, msg.value);
            emit SponsorSharesIssued(poolId, msg.sender, msg.value, shares);
        }
        _clearPauseIfFunded(poolId, pool);
    }

    function giveSponsorNotice(uint256 poolId, uint256 shares) external {
        uint64 withdrawableFrom = _sponsorFunds[poolId].giveNotice(msg.sender, shares, _time());
        emit SponsorNoticeGiven(poolId, msg.sender, shares, withdrawableFrom);
    }

    function withdrawSponsorship(uint256 poolId, address receiver) external nonReentrant returns (uint256 amount) {
        uint256 shares;
        (shares, amount) = _sponsorFunds[poolId].withdraw(msg.sender, _time());
        PoolRewardBudget storage pool = _budgets[poolId];
        pool.unencumberedWei -= amount;
        pool.lastDebitedAt = uint64(_time());
        _totals.unencumbered -= amount;
        _totals.paid += amount;
        emit SponsorshipWithdrawn(poolId, msg.sender, receiver, shares, amount, pool.unencumberedWei);
        if (!PullPayment.tryPay(receiver, amount, false)) revert WithdrawalRejected();
    }

    function setReceivingAddress(address receiver) external {
        address stored = receiver == msg.sender ? address(0) : receiver;
        _receivers[msg.sender] = stored;
        emit ReceivingAddressSet(msg.sender, receivingAddress(msg.sender));
    }

    function collect(address[] calldata owners) external nonReentrant returns (CollectionResult[] memory results) {
        results = new CollectionResult[](owners.length);
        bool batched = owners.length > 1;
        for (uint256 i; i < owners.length; ++i) {
            results[i] = _collect(owners[i], batched);
        }
    }

    function reserveOrdinary(uint256 poolId, uint256 juryId, uint256 amount)
        external
        onlyEngine
        returns (bool reserved)
    {
        PoolRewardBudget storage pool = _budgets[poolId];
        reserved = pool.unencumberedWei >= amount;
        if (!reserved) {
            pool.pausedForInsufficientFunds = true;
            emit OrdinaryReservationUnfunded(poolId, amount, pool.unencumberedWei);
            return false;
        }
        _reserve(poolId, juryId, amount);
        if (pool.pausedForInsufficientFunds) _clearPause(poolId, pool);
    }

    function reserveUpTo(uint256 poolId, uint256 juryId, uint256 maxAmount)
        external
        onlyEngine
        returns (uint256 reserved)
    {
        uint256 unencumbered = _budgets[poolId].unencumberedWei;
        reserved = unencumbered < maxAmount ? unencumbered : maxAmount;
        _reserve(poolId, juryId, reserved);
    }

    function earnFromReservation(uint256 juryId, uint256 roundId, uint256 amount) external onlyEngine {
        uint256 poolId = _debitReservation(juryId, amount);
        _recordEarned(roundId, amount);
        emit ReservationEarned(poolId, juryId, roundId, amount);
    }

    function buyRandomness(uint256 juryId, IRandomnessSource source, uint256 priceWei)
        external
        onlyEngine
        returns (uint256 requestId)
    {
        uint256 poolId = _debitReservation(juryId, priceWei);
        _totals.randomness += priceWei;
        emit RandomnessBought(poolId, juryId, priceWei);
        requestId = source.request{value: priceWei}();
    }

    function payCuratorTax(uint256 juryId, uint256 feesWei) external onlyEngine returns (uint256 newTokens) {
        uint256 taxWei = taxOn(feesWei);
        uint256 poolId = _debitReservation(juryId, taxWei);
        _totals.tax += taxWei;
        newTokens = curatorTax.payFor{value: taxWei}(feesWei);
        emit CuratorTaxPaid(poolId, juryId, feesWei, taxWei, newTokens);
    }

    function releaseReservation(uint256 juryId) external onlyEngine returns (uint256 released) {
        Reservation storage held = _reservations[juryId];
        released = held.amount;
        held.amount = 0;
        _sponsorFunds[held.poolId].release(held.sponsorWei);
        held.sponsorWei = 0;
        PoolRewardBudget storage pool = _budgets[held.poolId];
        pool.reservedWei -= released;
        pool.unencumberedWei += released;
        _totals.reserved -= released;
        _totals.unencumbered += released;
        emit ReservationReleased(held.poolId, juryId, released, pool.unencumberedWei);
        _clearPauseIfFunded(held.poolId, pool);
    }

    /// @notice The contest's share `D` of an issued appeal jury's fee, paid inside the ruling hook.
    function receiveContestFeeShare(uint256 roundId) external payable override(IContestFeeSink, IPoolBudgetLedger) {
        if (msg.sender != appeals) revert NotAppeals();
        _totals.received += msg.value;
        _recordEarned(roundId, msg.value);
        emit ContestFeeShareReceived(roundId, msg.value);
    }

    function assignFee(uint256 roundId, address recipient, address seatHolder, uint256 amount) external onlyEngine {
        if (amount > _earned[roundId]) revert ExceedsEarned();
        _earned[roundId] -= amount;
        _totals.earnedUnassigned -= amount;
        _entitlements[recipient] += amount;
        _totals.entitlements += amount;
        emit FeeAssigned(roundId, recipient, seatHolder, amount);
    }

    function budget(uint256 poolId) external view returns (PoolRewardBudget memory) {
        return _budgets[poolId];
    }

    function sponsorship(uint256 poolId, address sponsor) external view returns (Sponsorship memory) {
        SponsorFund.Fund storage fund = _sponsorFunds[poolId];
        SponsorFund.Holding memory held = fund.holding(sponsor);
        return Sponsorship({
            shares: held.shares,
            withdrawableWei: fund.worth(held.shares),
            noticedShares: held.noticedShares,
            withdrawableFrom: held.withdrawableFrom,
            withdrawableUntil: SponsorFund.withdrawableUntil(held)
        });
    }

    function sponsorNoticeSeconds() external pure returns (uint256) {
        return SponsorFund.NOTICE_SECONDS;
    }

    function sponsorFund(uint256 poolId) external view returns (uint256 freeWei, uint256 reservedWei, uint256 shares) {
        SponsorFund.Fund storage fund = _sponsorFunds[poolId];
        return (fund.freeWei, fund.reservedWei, fund.shares);
    }

    function reservation(uint256 juryId) external view returns (uint256 poolId, uint256 amount) {
        Reservation storage held = _reservations[juryId];
        return (held.poolId, held.amount);
    }

    function earnedUnassigned(uint256 roundId) external view returns (uint256) {
        return _earned[roundId];
    }

    function entitlement(address owner) external view returns (uint256) {
        return _entitlements[owner];
    }

    function receivingAddress(address owner) public view returns (address) {
        address receiver = _receivers[owner];
        return receiver == address(0) ? owner : receiver;
    }

    function totals() external view returns (EthTotals memory) {
        return _totals;
    }

    function _debitReservation(uint256 juryId, uint256 amount) private returns (uint256 poolId) {
        Reservation storage held = _reservations[juryId];
        if (amount > held.amount) revert ExceedsReservation();
        poolId = held.poolId;
        held.sponsorWei -= _sponsorFunds[poolId].spend(amount, held.amount - held.sponsorWei);
        held.amount -= amount;
        _budgets[poolId].reservedWei -= amount;
        _budgets[poolId].lastDebitedAt = uint64(_time());
        _totals.reserved -= amount;
    }

    function _recordEarned(uint256 roundId, uint256 amount) private {
        _earned[roundId] += amount;
        _totals.earnedUnassigned += amount;
    }

    function _reserve(uint256 poolId, uint256 juryId, uint256 amount) private {
        Reservation storage held = _reservations[juryId];
        if (held.opened) revert ReservationExists();
        held.opened = true;
        held.poolId = poolId;
        held.amount = amount;
        PoolRewardBudget storage pool = _budgets[poolId];
        SponsorFund.Fund storage fund = _sponsorFunds[poolId];
        held.sponsorWei = fund.reserve(amount, pool.unencumberedWei - fund.freeWei);
        pool.unencumberedWei -= amount;
        pool.reservedWei += amount;
        pool.lastDebitedAt = uint64(_time());
        _totals.unencumbered -= amount;
        _totals.reserved += amount;
        emit FeeReserved(poolId, juryId, amount, pool.unencumberedWei);
    }

    function _clearPauseIfFunded(uint256 poolId, PoolRewardBudget storage pool) private {
        if (!pool.pausedForInsufficientFunds) return;
        RelevanceParams memory params = pools.relevanceParams(poolId);
        uint256 required = RelevanceRules.ordinaryReservationWei(params, params.maxRandomnessFeeWei);
        if (pool.unencumberedWei >= required) _clearPause(poolId, pool);
    }

    function _clearPause(uint256 poolId, PoolRewardBudget storage pool) private {
        pool.pausedForInsufficientFunds = false;
        emit FundingPauseCleared(poolId);
    }

    function _collect(address owner, bool batched) private returns (CollectionResult) {
        uint256 amount = _entitlements[owner];
        if (amount == 0) return CollectionResult.NothingOwed;
        address receiver = receivingAddress(owner);
        bool uncapped = !batched && (msg.sender == owner || msg.sender == receiver);
        _entitlements[owner] = 0;
        bool ok = PullPayment.tryPay(receiver, amount, !uncapped);
        if (!ok) {
            _entitlements[owner] = amount;
            emit CollectionRejected(owner, receiver, msg.sender, amount);
            return CollectionResult.TransferRejected;
        }
        _totals.entitlements -= amount;
        _totals.paid += amount;
        emit EntitlementCollected(owner, receiver, msg.sender, amount);
        return CollectionResult.Paid;
    }
}
