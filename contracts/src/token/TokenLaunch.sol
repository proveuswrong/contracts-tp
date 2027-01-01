// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IReleaseDirectory} from "../release/IReleaseDirectory.sol";
import {Market, PoolKeeper} from "./PoolKeeper.sol";
import {TruthToken} from "./TruthToken.sol";

/// @param salt Chooses the token's address, which has to sort before wrapped ether's.
struct TokenTerms {
    string name;
    string symbol;
    address faucet;
    address curatorTax;
    bytes32 salt;
}

/// @notice Creates the token, its Uniswap pool and the first batch in the one transaction that deploys it, so that
/// nobody can open the pool at a false price in between. If someone opened it before, another salt gives another token.
contract TokenLaunch {
    PoolKeeper public immutable keeper;
    TruthToken public immutable token;

    constructor(TokenTerms memory terms, Market memory market, IReleaseDirectory releases, address fund) {
        keeper = new PoolKeeper(market, releases, fund);
        token =
            new TruthToken{salt: terms.salt}(terms.name, terms.symbol, terms.faucet, terms.curatorTax, address(keeper));
        keeper.open(token);
    }
}
