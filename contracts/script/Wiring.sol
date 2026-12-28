// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {CommonBase} from "forge-std/Base.sol";
import {StdCheatsSafe} from "forge-std/StdCheats.sol";

struct Addresses {
    address utilityToken;
    address randomness;
    address arbitrator;
    address poolRegistry;
    address reputationLedger;
    address claimRegistry;
    address challengeManager;
    address stakeLedger;
    address poolBudgetLedger;
    address relevanceEngine;
    address ordinaryRoundScheduler;
    address appealChains;
}

abstract contract Wiring is CommonBase, StdCheatsSafe {
    uint256 private constant MOCK_ARBITRATION_FEE = 0.005 ether;

    struct Pass {
        address sender;
        uint256 nonce;
        bool execute;
    }

    function deployProtocol(address sender) internal returns (Addresses memory a) {
        uint256 first = vm.getNonce(sender);
        wire(a, Pass(sender, first, false));
        wire(a, Pass(sender, first, true));
    }

    function wire(Addresses memory a, Pass memory pass) private {
        a.utilityToken = module(pass, "TestUtilityToken", "");
        a.randomness = module(pass, "BlockhashRandomness", "");
        a.arbitrator = module(pass, "MockArbitrator", abi.encode(MOCK_ARBITRATION_FEE));
        a.poolRegistry = module(pass, "PoolRegistry", "");
        a.reputationLedger = module(pass, "ReputationLedger", abi.encode(a.poolRegistry, a.claimRegistry));
        a.claimRegistry = module(
            pass,
            "ClaimRegistry",
            abi.encode(a.poolRegistry, a.reputationLedger, a.challengeManager, a.ordinaryRoundScheduler)
        );
        a.challengeManager =
            module(pass, "ChallengeManager", abi.encode(a.poolRegistry, a.claimRegistry, a.poolBudgetLedger));
        a.stakeLedger =
            module(pass, "CuratorStakeLedger", abi.encode(a.utilityToken, a.poolRegistry, a.relevanceEngine));
        a.poolBudgetLedger =
            module(pass, "PoolBudgetLedger", abi.encode(a.poolRegistry, a.relevanceEngine, a.appealChains));
        a.relevanceEngine = module(
            pass,
            "RelevanceEngine",
            abi.encode(
                a.poolRegistry,
                a.randomness,
                a.stakeLedger,
                a.poolBudgetLedger,
                a.ordinaryRoundScheduler,
                a.appealChains
            )
        );
        a.ordinaryRoundScheduler = module(
            pass,
            "OrdinaryRoundScheduler",
            abi.encode(a.poolRegistry, a.claimRegistry, a.relevanceEngine, a.appealChains)
        );
        a.appealChains = module(
            pass,
            "AppealChains",
            abi.encode(a.poolRegistry, a.relevanceEngine, a.ordinaryRoundScheduler, a.poolBudgetLedger)
        );
    }

    function module(Pass memory pass, string memory name, bytes memory args) private returns (address predicted) {
        predicted = vm.computeCreateAddress(pass.sender, pass.nonce++);
        if (!pass.execute) return predicted;
        address actual = deployCode(string.concat(name, ".sol:", name), args);
        require(actual == predicted, string.concat("Unexpected CREATE address for ", name));
    }
}
