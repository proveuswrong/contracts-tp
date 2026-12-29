// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {CommonBase} from "forge-std/Base.sol";
import {StdCheatsSafe} from "forge-std/StdCheats.sol";
import {Assignment, ReleaseTerms} from "../src/release/IReleaseDirectory.sol";

struct Addresses {
    address releaseDirectory;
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

/// @dev Deploys everything with predicted addresses, so constructors can refer to one another. The first pass only
/// predicts; the second deploys and checks each prediction.
abstract contract Wiring is CommonBase, StdCheatsSafe {
    uint256 private constant MOCK_ARBITRATION_FEE = 0.005 ether;
    uint256 internal constant MODULES = 9;

    struct Pass {
        address sender;
        uint256 nonce;
        bool execute;
        address directory;
        Assignment[] assignments;
        uint256 assigned;
    }

    function deployProtocol(address sender, ReleaseTerms memory terms) internal returns (Addresses memory a) {
        uint256 first = vm.getNonce(sender);
        Pass memory prediction = Pass(sender, first, false, address(0), new Assignment[](MODULES), 0);
        wire(a, prediction, terms);
        require(prediction.assigned == MODULES, "MODULES is not the number of modules");
        wire(a, Pass(sender, first, true, address(0), prediction.assignments, 0), terms);
    }

    function wire(Addresses memory a, Pass memory pass, ReleaseTerms memory terms) private {
        a.releaseDirectory = single(pass, "ReleaseDirectory", abi.encode(terms, pass.assignments));
        pass.directory = a.releaseDirectory;
        a.utilityToken = single(pass, "TestUtilityToken", "");
        a.randomness = single(pass, "BlockhashRandomness", "");
        a.arbitrator = single(pass, "MockArbitrator", abi.encode(MOCK_ARBITRATION_FEE));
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

    /// @return The permanent address of the module, which runs the code deployed just before it.
    function module(Pass memory pass, string memory name, bytes memory args) private returns (address) {
        address code = single(pass, name, args);
        address permanent = single(pass, "PermanentAddress", abi.encode(pass.directory));
        pass.assignments[pass.assigned++] = Assignment(permanent, code);
        return permanent;
    }

    function single(Pass memory pass, string memory name, bytes memory args) private returns (address predicted) {
        predicted = vm.computeCreateAddress(pass.sender, pass.nonce++);
        if (!pass.execute) return predicted;
        address actual = deployCode(string.concat(name, ".sol:", name), args);
        require(actual == predicted, string.concat("Unexpected CREATE address for ", name));
    }
}
