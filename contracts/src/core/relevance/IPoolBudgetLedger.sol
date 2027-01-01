// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IPoolBudgetCredit} from "../interfaces/IPoolBudgetCredit.sol";
import {IRandomnessBuyer} from "../interfaces/IRandomnessSource.sol";

struct PoolRewardBudget {
    uint256 unencumberedWei;
    uint256 reservedWei;
    uint64 lastCreditedAt;
    uint64 lastDebitedAt;
    bool pausedForInsufficientFunds;
}

/// @notice ETH conservation: `received == unencumbered + reserved + earnedUnassigned + entitlements + paid +
/// randomness + tax`.
struct EthTotals {
    uint256 received;
    uint256 unencumbered;
    uint256 reserved;
    uint256 earnedUnassigned;
    uint256 entitlements;
    uint256 paid;
    uint256 randomness;
    uint256 tax;
}

/// @notice `withdrawableWei` is what all of the sponsor's shares would pay now. A notice can be used from
/// `withdrawableFrom` until just before `withdrawableUntil`; both are zero without one.
struct Sponsorship {
    uint256 shares;
    uint256 withdrawableWei;
    uint256 noticedShares;
    uint256 withdrawableFrom;
    uint256 withdrawableUntil;
}

enum CollectionResult {
    NothingOwed,
    Paid,
    TransferRejected
}

/// @notice A pool's ETH jury-service budget, jury fee reservations keyed by jury, the fees each issued round
/// earned, and the internal ETH entitlements of their recipients under the permissionless collection rule.
/// Holds no utility tokens.
interface IPoolBudgetLedger is IPoolBudgetCredit, IRandomnessBuyer {
    event BudgetCredited(
        uint256 indexed poolId, Inflow inflow, address indexed from, uint256 amount, uint256 unencumberedAfter
    );
    event SponsorSharesIssued(uint256 indexed poolId, address indexed sponsor, uint256 amount, uint256 shares);
    event SponsorNoticeGiven(uint256 indexed poolId, address indexed sponsor, uint256 shares, uint64 withdrawableFrom);
    event SponsorshipWithdrawn(
        uint256 indexed poolId,
        address indexed sponsor,
        address receiver,
        uint256 shares,
        uint256 amount,
        uint256 unencumberedAfter
    );
    event FeeReserved(uint256 indexed poolId, uint256 indexed juryId, uint256 amount, uint256 unencumberedAfter);
    event OrdinaryReservationUnfunded(uint256 indexed poolId, uint256 required, uint256 unencumbered);
    event FundingPauseCleared(uint256 indexed poolId);
    event ReservationReleased(
        uint256 indexed poolId, uint256 indexed juryId, uint256 amount, uint256 unencumberedAfter
    );
    event RandomnessBought(uint256 indexed poolId, uint256 indexed juryId, uint256 amount);
    event CuratorTaxPaid(
        uint256 indexed poolId, uint256 indexed juryId, uint256 feesWei, uint256 taxWei, uint256 newTokens
    );
    /// @notice The part of an issued round's fee drawn from its jury's pool reservation.
    event ReservationEarned(uint256 indexed poolId, uint256 indexed juryId, uint256 indexed roundId, uint256 amount);
    /// @notice An appeal contest's share of an issued round's fee; the round's `RulingIssued` names its jury.
    event ContestFeeShareReceived(uint256 indexed roundId, uint256 amount);
    event FeeAssigned(uint256 indexed roundId, address indexed recipient, address indexed seatHolder, uint256 amount);
    event ReceivingAddressSet(address indexed owner, address indexed receiver);
    event EntitlementCollected(address indexed owner, address indexed receiver, address indexed caller, uint256 amount);
    event CollectionRejected(address indexed owner, address indexed receiver, address indexed caller, uint256 amount);

    /// @notice Announces a withdrawal of `shares`, replacing the caller's earlier notice; zero cancels it. The ether
    /// keeps paying rounds meanwhile.
    function giveSponsorNotice(uint256 poolId, uint256 shares) external;
    /// @notice Pays the noticed shares' part of the sponsors' unreserved ether, also during a pause. Shares for the
    /// reserved part stay with the sponsor and need a new notice.
    function withdrawSponsorship(uint256 poolId, address receiver) external returns (uint256 amount);
    function setReceivingAddress(address receiver) external;
    function collect(address[] calldata owners) external returns (CollectionResult[] memory);

    function budget(uint256 poolId) external view returns (PoolRewardBudget memory);
    function sponsorship(uint256 poolId, address sponsor) external view returns (Sponsorship memory);
    /// @notice How long ahead a sponsor announces a withdrawal.
    function sponsorNoticeSeconds() external view returns (uint256);
    function sponsorFund(uint256 poolId) external view returns (uint256 freeWei, uint256 reservedWei, uint256 shares);
    function reservation(uint256 juryId) external view returns (uint256 poolId, uint256 amount);
    function earnedUnassigned(uint256 roundId) external view returns (uint256);
    function entitlement(address owner) external view returns (uint256);
    function receivingAddress(address owner) external view returns (address);
    function totals() external view returns (EthTotals memory);

    function reserveOrdinary(uint256 poolId, uint256 juryId, uint256 amount) external returns (bool reserved);
    function reserveUpTo(uint256 poolId, uint256 juryId, uint256 maxAmount) external returns (uint256 reserved);
    function earnFromReservation(uint256 juryId, uint256 roundId, uint256 amount) external;
    /// @notice Pays the tax on `feesWei` from the jury's reservation.
    /// @return newTokens What was created in the stake vault for it, which the stake ledger has to book there.
    function payCuratorTax(uint256 juryId, uint256 feesWei) external returns (uint256 newTokens);
    function releaseReservation(uint256 juryId) external returns (uint256 released);
    function receiveContestFeeShare(uint256 roundId) external payable;
    function assignFee(uint256 roundId, address recipient, address seatHolder, uint256 amount) external;
}
