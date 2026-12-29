// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Script} from "forge-std/Script.sol";
import {IPoolRegistry} from "../src/truthpost/PoolRegistryApi.sol";
import {Profile, newsPool} from "./NewsPool.sol";
import {ReleaseTerms} from "../src/release/IReleaseDirectory.sol";
import {noCaps} from "../src/release/ISafeguards.sol";
import {Addresses, DeploymentTerms, Wiring} from "./Wiring.sol";

contract Deploy is Script, Wiring {
    string private constant REFERENCE = "reference";
    string private constant DEVELOPMENT = "development";
    uint256 private constant RELEASE_WAIT = 2 days;
    uint256 private constant RELEASE_POWER = 540 days;

    function run() external {
        require(block.chainid == getChain("anvil").chainId, "Development adapters require local Anvil");
        string memory profile = vm.envOr("TRUTH_POST_PROFILE", REFERENCE);
        bytes32 selected = keccak256(bytes(profile));
        bool development = selected == keccak256(bytes(DEVELOPMENT));
        require(development || selected == keccak256(bytes(REFERENCE)), "Unknown TRUTH_POST_PROFILE");
        string memory output = recordPath();
        uint256 firstDeploymentBlock = block.number + 1;
        vm.startBroadcast(msg.sender);
        Addresses memory a = deployProtocol(
            msg.sender,
            DeploymentTerms(
                ReleaseTerms(msg.sender, msg.sender, RELEASE_WAIT, block.timestamp + RELEASE_POWER), noCaps()
            )
        );
        uint256 poolId = IPoolRegistry(a.poolRegistry)
            .createPool(newsPool(development ? Profile.Development : Profile.Reference, a.arbitrator));
        vm.stopBroadcast();
        writeRecord(a, poolId, profile, firstDeploymentBlock, output);
    }

    function recordPath() private view returns (string memory) {
        string memory file = vm.envOr("TRUTH_POST_DEPLOYMENT_FILE", string("deployment.json"));
        bytes32 name = keccak256(bytes(file));
        bool directory =
            name == keccak256(".") || name == keccak256("..") || vm.contains(file, "/") || vm.contains(file, "\\");
        require(bytes(file).length != 0 && !directory, "TRUTH_POST_DEPLOYMENT_FILE must be a basename");
        return string.concat("../.dev/", file);
    }

    function writeRecord(
        Addresses memory a,
        uint256 poolId,
        string memory profile,
        uint256 firstBlock,
        string memory output
    ) private {
        string memory record = "deployment";
        string memory deploymentId =
            string.concat(vm.toString(block.chainid), ":", vm.toLowercase(vm.toString(a.poolRegistry)));
        vm.serializeString(record, "deploymentId", deploymentId);
        vm.serializeUint(record, "chainId", block.chainid);
        vm.serializeUint(record, "deploymentBlock", firstBlock);
        vm.serializeUint(record, "newsPoolId", poolId);
        vm.serializeString(record, "profile", profile);
        string memory adapters = "developmentAdapters";
        vm.serializeBool(adapters, "arbitrator", true);
        vm.serializeBool(adapters, "randomness", true);
        vm.serializeString(record, adapters, vm.serializeBool(adapters, "utilityToken", true));
        string memory addresses = "addresses";
        vm.serializeAddress(addresses, "releaseDirectory", a.releaseDirectory);
        vm.serializeAddress(addresses, "safeguards", a.safeguards);
        vm.serializeAddress(addresses, "utilityToken", a.utilityToken);
        vm.serializeAddress(addresses, "randomness", a.randomness);
        vm.serializeAddress(addresses, "arbitrator", a.arbitrator);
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
