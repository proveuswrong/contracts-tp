// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {PullPayment} from "../core/PullPayment.sol";

/// @notice Holds the tax of the early period. Its owner announces every payment with a purpose and can make it only
/// after `PAYMENT_NOTICE_SECONDS`.
contract DevelopmentFund {
    uint256 public constant PAYMENT_NOTICE_SECONDS = 7 days;

    struct Payment {
        address to;
        uint256 amount;
        uint256 payableFrom;
    }

    address public immutable owner;
    Payment[] private _payments;

    event PaymentAnnounced(
        uint256 indexed paymentId, address indexed to, uint256 amount, uint256 payableFrom, string purpose
    );
    event PaymentCancelled(uint256 indexed paymentId);
    event PaymentMade(uint256 indexed paymentId, address indexed to, uint256 amount);

    error NotOwner();
    error StillWaiting();
    error NotAnnounced();
    error PurposeMissing();
    error PaymentRejected();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address owner_) {
        owner = owner_;
    }

    receive() external payable {}

    function announce(address to, uint256 amount, string calldata purpose)
        external
        onlyOwner
        returns (uint256 paymentId)
    {
        if (bytes(purpose).length == 0) revert PurposeMissing();
        paymentId = _payments.length;
        uint256 payableFrom = block.timestamp + PAYMENT_NOTICE_SECONDS;
        _payments.push(Payment(to, amount, payableFrom));
        emit PaymentAnnounced(paymentId, to, amount, payableFrom, purpose);
    }

    function cancel(uint256 paymentId) external onlyOwner {
        _take(paymentId);
        emit PaymentCancelled(paymentId);
    }

    function pay(uint256 paymentId) external onlyOwner {
        Payment memory due = _take(paymentId);
        if (block.timestamp < due.payableFrom) revert StillWaiting();
        if (!PullPayment.tryPay(due.to, due.amount, false)) revert PaymentRejected();
        emit PaymentMade(paymentId, due.to, due.amount);
    }

    function _take(uint256 paymentId) private returns (Payment memory taken) {
        if (paymentId >= _payments.length || _payments[paymentId].payableFrom == 0) revert NotAnnounced();
        taken = _payments[paymentId];
        delete _payments[paymentId];
    }
}
