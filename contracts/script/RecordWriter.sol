// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {CommonBase} from "forge-std/Base.sol";
import {Addresses} from "./Wiring.sol";

struct DeploymentRecord {
    Addresses addresses;
    address arbitrator;
    bool mockArbitrator;
    bool weakRandomness;
    uint256 newsPoolId;
    string profile;
    uint256 firstBlock;
}

/// @dev Writes the record from which the indexer and the interface learn a deployment.
abstract contract RecordWriter is CommonBase {
    function recordPath() internal view returns (string memory) {
        string memory file = vm.envOr("TRUTH_POST_DEPLOYMENT_FILE", string("deployment.json"));
        bytes32 name = keccak256(bytes(file));
        bool directory =
            name == keccak256(".") || name == keccak256("..") || vm.contains(file, "/") || vm.contains(file, "\\");
        require(bytes(file).length != 0 && !directory, "TRUTH_POST_DEPLOYMENT_FILE must be a basename");
        return string.concat("../.dev/", file);
    }

    function writeRecord(DeploymentRecord memory d, string memory output) internal {
        Addresses memory a = d.addresses;
        string memory record = "deployment";
        string memory deploymentId =
            string.concat(vm.toString(block.chainid), ":", vm.toLowercase(vm.toString(a.poolRegistry)));
        vm.serializeString(record, "deploymentId", deploymentId);
        vm.serializeUint(record, "chainId", block.chainid);
        vm.serializeUint(record, "deploymentBlock", d.firstBlock);
        vm.serializeUint(record, "newsPoolId", d.newsPoolId);
        vm.serializeString(record, "profile", d.profile);
        string memory adapters = "developmentAdapters";
        vm.serializeBool(adapters, "arbitrator", d.mockArbitrator);
        vm.serializeBool(adapters, "randomness", d.weakRandomness);
        vm.serializeString(record, adapters, vm.serializeBool(adapters, "utilityToken", true));
        string memory addresses = "addresses";
        vm.serializeAddress(addresses, "releaseDirectory", a.releaseDirectory);
        vm.serializeAddress(addresses, "safeguards", a.safeguards);
        vm.serializeAddress(addresses, "utilityToken", a.utilityToken);
        vm.serializeAddress(addresses, "developmentFund", a.developmentFund);
        vm.serializeAddress(addresses, "stakeVault", a.stakeVault);
        vm.serializeAddress(addresses, "curatorTax", a.curatorTax);
        vm.serializeAddress(addresses, "randomness", a.randomness);
        vm.serializeAddress(addresses, "arbitrator", d.arbitrator);
        vm.serializeAddress(addresses, "poolRegistry", a.poolRegistry);
        vm.serializeAddress(addresses, "reputationLedger", a.reputationLedger);
        vm.serializeAddress(addresses, "claimRegistry", a.claimRegistry);
        vm.serializeAddress(addresses, "challengeManager", a.challengeManager);
        vm.serializeAddress(addresses, "stakeLedger", a.stakeLedger);
        vm.serializeAddress(addresses, "poolBudgetLedger", a.poolBudgetLedger);
        vm.serializeAddress(addresses, "relevanceEngine", a.relevanceEngine);
        vm.serializeAddress(addresses, "ordinaryRoundScheduler", a.ordinaryRoundScheduler);
        string memory deployed = vm.serializeAddress(addresses, "appealChains", a.appealChains);
        vm.writeJson(vm.serializeString(record, addresses, deployed), output);
    }
}
