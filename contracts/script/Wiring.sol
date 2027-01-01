// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {CommonBase} from "forge-std/Base.sol";
import {StdCheatsSafe} from "forge-std/StdCheats.sol";
import {Assignment, ReleaseTerms} from "../src/release/IReleaseDirectory.sol";
import {DepositCaps} from "../src/release/ISafeguards.sol";

/// @dev The fee of the mock arbitrator, which local deployments and tests share.
uint256 constant MOCK_ARBITRATION_FEE = 0.005 ether;

uint256 constant DEVELOPMENT_STAKE_WAIT = 10 minutes;

struct Addresses {
    address releaseDirectory;
    address safeguards;
    address utilityToken;
    address developmentFund;
    address stakeVault;
    address curatorTax;
    address randomness;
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

struct DeploymentTerms {
    ReleaseTerms release;
    DepositCaps caps;
    uint256 stakeWaitSeconds;
}

/// @dev Deploys everything with predicted addresses, so constructors can refer to one another. The first pass only
/// predicts; the second deploys and checks each prediction.
abstract contract Wiring is CommonBase, StdCheatsSafe {
    uint256 internal constant MODULES = 9;

    struct Pass {
        address sender;
        uint256 nonce;
        bool execute;
        address directory;
        address safeguards;
        Assignment[] assignments;
        uint256 assigned;
    }

    /// @param randomness the source every draw buys from, already deployed.
    function deployProtocol(address sender, address randomness, DeploymentTerms memory terms)
        internal
        returns (Addresses memory a)
    {
        a.randomness = randomness;
        uint256 first = vm.getNonce(sender);
        Pass memory prediction = Pass(sender, first, false, address(0), address(0), new Assignment[](MODULES), 0);
        wire(a, prediction, terms);
        require(prediction.assigned == MODULES, "MODULES is not the number of modules");
        wire(a, Pass(sender, first, true, address(0), address(0), prediction.assignments, 0), terms);
    }

    function wire(Addresses memory a, Pass memory pass, DeploymentTerms memory terms) private {
        a.releaseDirectory = single(pass, "ReleaseDirectory", abi.encode(terms.release, pass.assignments));
        pass.directory = a.releaseDirectory;
        a.utilityToken = single(pass, "TestUtilityToken", abi.encode(a.curatorTax));
        a.developmentFund = single(pass, "DevelopmentFund", abi.encode(terms.release.owner));
        a.stakeVault = single(pass, "StakeVault", abi.encode(a.utilityToken));
        a.curatorTax = single(
            pass,
            "CuratorTax",
            abi.encode(a.utilityToken, a.stakeVault, a.releaseDirectory, a.developmentFund, a.poolBudgetLedger)
        );
        a.safeguards = single(pass, "Safeguards", abi.encode(a.releaseDirectory, etherHolders(a), terms.caps));
        pass.safeguards = a.safeguards;
        a.poolRegistry = module(pass, "PoolRegistry", "");
        a.reputationLedger = module(pass, "ReputationLedger", abi.encode(a.poolRegistry, a.claimRegistry));
        a.claimRegistry = module(
            pass,
            "ClaimRegistry",
            abi.encode(a.poolRegistry, a.reputationLedger, a.challengeManager, a.ordinaryRoundScheduler, a.safeguards)
        );
        a.challengeManager = module(
            pass, "ChallengeManager", abi.encode(a.poolRegistry, a.claimRegistry, a.poolBudgetLedger, a.safeguards)
        );
        a.stakeLedger = module(
            pass,
            "CuratorStakeLedger",
            abi.encode(a.stakeVault, a.poolRegistry, a.relevanceEngine, terms.stakeWaitSeconds, a.safeguards)
        );
        a.poolBudgetLedger = module(
            pass,
            "PoolBudgetLedger",
            abi.encode(
                a.poolRegistry, a.relevanceEngine, a.appealChains, a.challengeManager, a.curatorTax, a.safeguards
            )
        );
        a.relevanceEngine = module(
            pass,
            "RelevanceEngine",
            abi.encode(
                a.poolRegistry,
                a.randomness,
                a.stakeLedger,
                a.poolBudgetLedger,
                a.ordinaryRoundScheduler,
                a.appealChains,
                a.safeguards
            )
        );
        a.ordinaryRoundScheduler = module(
            pass,
            "OrdinaryRoundScheduler",
            abi.encode(a.poolRegistry, a.claimRegistry, a.relevanceEngine, a.appealChains, a.safeguards)
        );
        a.appealChains = module(
            pass,
            "AppealChains",
            abi.encode(a.poolRegistry, a.relevanceEngine, a.ordinaryRoundScheduler, a.poolBudgetLedger, a.safeguards)
        );
    }

    function etherHolders(Addresses memory a) private pure returns (address[] memory holders) {
        address[4] memory listed = [a.claimRegistry, a.challengeManager, a.poolBudgetLedger, a.appealChains];
        holders = new address[](listed.length);
        for (uint256 i; i < listed.length; ++i) {
            holders[i] = listed[i];
        }
    }

    /// @return The permanent address of the module, which runs the code deployed just before it.
    function module(Pass memory pass, string memory name, bytes memory args) private returns (address) {
        address code = single(pass, name, args);
        address permanent = single(pass, "PermanentAddress", abi.encode(pass.directory, pass.safeguards));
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
