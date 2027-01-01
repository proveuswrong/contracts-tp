# Token decisions

Rules of the token, the tax on curator fees and the shared stake vault. The author decided the faucet grant, the tax and its rate,
who receives it and how long staked tokens wait; the other numbers were chosen with the author's leave and can change
until launch. After it, `contracts/src/token` can never change.

| Id | Decision | Reason |
|---|---|---|
| TOK-1 | `TruthToken` has no owner. It creates tokens only for a faucet claim, `CLAIM_GRANT` for the claimer and `POOL_GRANT` for the Uniswap pool, and for curator fees whose tax `CuratorTax` took. The pool gets the grants of the first `CLAIMS_GRANTED_IN_ADVANCE` claims at launch. Transfers are free and there is no total limit. | After launch nobody can create tokens without a claim or a payment, whatever happens to the rest of the protocol. |
| TOK-2 | An ordinary round reserves `taxOn` its seat fees, rounded up, on top of them. When it issues a score the budget pays the tax on the fees really earned, and the rest returns. Appeals pay no tax and create no tokens. | A round that fails costs nobody tax. Appeals are paid by backers, who could otherwise buy tokens with their own appeals. |
| TOK-3 | For fees `f` the rule gives `claims * f / (FEE_OFFSET_WEI + all fees so far + f)`, with one token per claim. `CuratorTax.rate` scales it, and the token refuses more than `MAX_RULE_MULTIPLE` times the rule. | Tokens from work keep pace with tokens from claims, and get dearer as more fees are paid. Counting the payment itself keeps one huge payment from getting the first, best rate. |
| TOK-4 | The new tokens of a round join what its curators share under RL-23. | RL-23 already says which curators share and pays them by seats, and so in proportion to their fee. |
| TOK-5 | While the release power lasts, its owner names the addresses that may pay and sets the rate, and the ether goes to `DevelopmentFund`. When the power ends the last rate stays, anyone may pay, and the ether goes to the stakes that count in the vault (TOK-7). | Later versions of the protocol need no one's permission. Paying the tax stays the only condition. |
| TOK-6 | `DevelopmentFund` pays only what its owner announced `PAYMENT_NOTICE_SECONDS` before, with a purpose. | The author controls the fund alone, so its payments are public in advance. |
| TOK-7 | `StakeVault` keeps tokens under the address that books them, which for a version of the protocol is its stake ledger, and shares ether among those addresses by the tokens that count. Anyone can let tokens count from `WAIT_SECONDS` after the end of the day they arrive on. A withdrawal takes tokens that do not count yet first. | Nobody reports a stake, so a fake version gains nothing it does not hold, and anyone may keep tokens here without a version. Counting whole days keeps the list of waiting deposits short for a version with many curators. |
