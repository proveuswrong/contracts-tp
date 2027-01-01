// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice The part of a pool's budget that sponsors can take back, divided by shares so that every round paid
/// from it costs each sponsor the same proportion.
/// @dev A payment buys shares at the value of the whole fund, reservations included. A withdrawal pays from the
/// unreserved ether only and keeps shares for the rest, so nobody gains from the release of a reservation.
library SponsorFund {
    uint256 internal constant NOTICE_SECONDS = 7 days;
    uint256 internal constant WITHDRAWAL_WINDOW_SECONDS = 7 days;
    /// @dev Spending makes shares cheaper, so a payment would buy ever more of them. Past this bound all are exchanged
    /// for fewer.
    uint256 private constant MAX_SHARES_PER_WEI = 1e9;

    struct Holding {
        uint256 shares;
        uint256 noticedShares;
        uint256 exchanges;
        uint64 withdrawableFrom;
    }

    struct Exchange {
        uint256 oldShares;
        uint256 newShares;
    }

    struct Fund {
        uint256 freeWei;
        uint256 reservedWei;
        uint256 shares;
        Exchange[] exchanges;
        mapping(address sponsor => Holding) holdings;
    }

    error ExceedsShares();
    error NoticeNotWithdrawable();
    error NothingWithdrawable();

    function pay(Fund storage fund, address sponsor, uint256 amount) internal returns (uint256 shares) {
        uint256 value = _value(fund);
        if (fund.shares > value * MAX_SHARES_PER_WEI) {
            fund.exchanges.push(Exchange(fund.shares, value));
            fund.shares = value;
        }
        shares = value == 0 ? amount : (amount * fund.shares) / value;
        Holding memory held = holding(fund, sponsor);
        held.shares += shares;
        fund.holdings[sponsor] = held;
        fund.freeWei += amount;
        fund.shares += shares;
    }

    /// @notice Replaces an earlier notice; zero shares withdraw it.
    function giveNotice(Fund storage fund, address sponsor, uint256 shares, uint256 time)
        internal
        returns (uint64 withdrawableFrom)
    {
        Holding memory held = holding(fund, sponsor);
        if (shares > held.shares) revert ExceedsShares();
        withdrawableFrom = shares == 0 ? 0 : uint64(time + NOTICE_SECONDS);
        held.noticedShares = shares;
        held.withdrawableFrom = withdrawableFrom;
        fund.holdings[sponsor] = held;
    }

    function withdraw(Fund storage fund, address sponsor, uint256 time)
        internal
        returns (uint256 shares, uint256 amount)
    {
        Holding memory held = holding(fund, sponsor);
        shares = held.noticedShares;
        if (shares == 0 || time < held.withdrawableFrom || time >= withdrawableUntil(held)) {
            revert NoticeNotWithdrawable();
        }
        amount = worth(fund, shares);
        if (amount == 0) revert NothingWithdrawable();
        shares = (shares * fund.freeWei) / _value(fund);
        held.shares -= shares;
        held.noticedShares = 0;
        held.withdrawableFrom = 0;
        fund.holdings[sponsor] = held;
        fund.shares -= shares;
        fund.freeWei -= amount;
    }

    /// @notice Takes what `amount` needs beyond the pool's own unreserved `ownWei`.
    function reserve(Fund storage fund, uint256 amount, uint256 ownWei) internal returns (uint256 fromSponsors) {
        fromSponsors = _beyond(ownWei, amount);
        fund.freeWei -= fromSponsors;
        fund.reservedWei += fromSponsors;
    }

    /// @notice Spends `amount` of a reservation that holds `ownWei` of the pool's own ether, that ether first.
    function spend(Fund storage fund, uint256 amount, uint256 ownWei) internal returns (uint256 fromSponsors) {
        fromSponsors = _beyond(ownWei, amount);
        fund.reservedWei -= fromSponsors;
    }

    function release(Fund storage fund, uint256 amount) internal {
        fund.reservedWei -= amount;
        fund.freeWei += amount;
    }

    function worth(Fund storage fund, uint256 shares) internal view returns (uint256) {
        return shares == 0 ? 0 : (shares * fund.freeWei) / fund.shares;
    }

    function withdrawableUntil(Holding memory held) internal pure returns (uint256) {
        return held.withdrawableFrom == 0 ? 0 : held.withdrawableFrom + WITHDRAWAL_WINDOW_SECONDS;
    }

    /// @notice The sponsor's holding in today's shares.
    /// @dev Each exchange divides shares by more than `MAX_SHARES_PER_WEI`, so few of them leave any.
    function holding(Fund storage fund, address sponsor) internal view returns (Holding memory held) {
        held = fund.holdings[sponsor];
        uint256 latest = fund.exchanges.length;
        for (; held.shares > 0 && held.exchanges < latest; ++held.exchanges) {
            Exchange storage exchange = fund.exchanges[held.exchanges];
            held.shares = (held.shares * exchange.newShares) / exchange.oldShares;
            held.noticedShares = (held.noticedShares * exchange.newShares) / exchange.oldShares;
        }
        held.exchanges = latest;
        if (held.noticedShares == 0) held.withdrawableFrom = 0;
    }

    function _value(Fund storage fund) private view returns (uint256) {
        return fund.freeWei + fund.reservedWei;
    }

    function _beyond(uint256 available, uint256 amount) private pure returns (uint256) {
        return amount > available ? amount - available : 0;
    }
}
