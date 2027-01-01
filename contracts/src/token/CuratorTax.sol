// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {BPS} from "../core/PoolTypes.sol";
import {ICuratorTax, taxOn} from "../core/interfaces/ICuratorTax.sol";
import {PullPayment} from "../core/PullPayment.sol";
import {IReleaseDirectory} from "../release/IReleaseDirectory.sol";
import {StakeVault} from "./StakeVault.sol";
import {MAX_RULE_MULTIPLE, TruthToken} from "./TruthToken.sol";

/// @notice Takes the tax on curator fees and creates the curators' new tokens. While the release power lasts, its owner
/// says which addresses may pay and how many tokens they get, up to the token's own limit, and the ether goes to the
/// development fund. Afterwards anyone may pay, the last rate stays for good, and the ether goes to the
/// stakes that count in the vault.
contract CuratorTax is ICuratorTax {
    uint256 public constant MAX_RATE = MAX_RULE_MULTIPLE * BPS;

    TruthToken public immutable token;
    StakeVault public immutable vault;
    IReleaseDirectory public immutable releases;
    address public immutable fund;

    /// @notice How much of `TruthToken.tokensByRule` a payment gets, in basis points.
    uint256 public rate = BPS;
    uint256 public fundWei;
    uint256 public sharedWei;
    mapping(address payer => bool) public mayPay;

    event PayerSet(address indexed payer, bool allowed);
    event RateSet(uint256 rate);
    event TaxPaid(address indexed payer, uint256 feesWei, uint256 taxWei, uint256 tokens);
    event TaxForwarded(address indexed to, uint256 amount);

    error NotAllowed();
    error WrongTax();
    error RateTooHigh();
    error NothingToForward();
    error PaymentRejected();

    modifier onlyOwnerInPower() {
        if (msg.sender != releases.owner() || !releases.powerActive()) revert NotAllowed();
        _;
    }

    constructor(TruthToken token_, StakeVault vault_, IReleaseDirectory releases_, address fund_, address firstPayer) {
        token = token_;
        vault = vault_;
        releases = releases_;
        fund = fund_;
        mayPay[firstPayer] = true;
        emit PayerSet(firstPayer, true);
    }

    function setPayer(address payer, bool allowed) external onlyOwnerInPower {
        mayPay[payer] = allowed;
        emit PayerSet(payer, allowed);
    }

    function setRate(uint256 rate_) external onlyOwnerInPower {
        if (rate_ > MAX_RATE) revert RateTooHigh();
        rate = rate_;
        emit RateSet(rate_);
    }

    function payFor(uint256 feesWei) external payable returns (uint256 tokens) {
        if (msg.value != taxOn(feesWei)) revert WrongTax();
        if (releases.powerActive()) {
            if (!mayPay[msg.sender]) revert NotAllowed();
            fundWei += msg.value;
        } else {
            sharedWei += msg.value;
        }
        tokens = token.tokensByRule(feesWei) * rate / BPS;
        token.createForFees(address(vault), feesWei, tokens);
        emit TaxPaid(msg.sender, feesWei, msg.value, tokens);
    }

    function forwardToFund() external {
        uint256 amount = fundWei;
        if (amount == 0) revert NothingToForward();
        fundWei = 0;
        if (!PullPayment.tryPay(fund, amount, false)) revert PaymentRejected();
        emit TaxForwarded(fund, amount);
    }

    function forwardToVault() external {
        uint256 amount = sharedWei;
        if (amount == 0) revert NothingToForward();
        sharedWei = 0;
        vault.share{value: amount}();
        emit TaxForwarded(address(vault), amount);
    }
}
