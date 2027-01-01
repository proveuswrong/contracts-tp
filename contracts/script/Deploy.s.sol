// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Script} from "forge-std/Script.sol";
import {IPoolRegistry} from "../src/truthpost/PoolRegistryApi.sol";
import {Profile, newsPool} from "./NewsPool.sol";
import {ReleaseTerms} from "../src/release/IReleaseDirectory.sol";
import {noCaps} from "../src/release/ISafeguards.sol";
import {BlockhashRandomness} from "../src/dev/BlockhashRandomness.sol";
import {MockArbitrator} from "../src/dev/MockArbitrator.sol";
import {DeploymentRecord, RecordWriter} from "./RecordWriter.sol";
import {Addresses, DEVELOPMENT_STAKE_WAIT, DeploymentTerms, MOCK_ARBITRATION_FEE, Wiring} from "./Wiring.sol";

contract Deploy is Script, Wiring, RecordWriter {
    string private constant REFERENCE = "reference";
    string private constant DEVELOPMENT = "development";
    uint256 private constant RELEASE_WAIT = 2 days;
    uint256 private constant RELEASE_POWER = 540 days;
    uint256 private constant REFERENCE_STAKE_WAIT = 7 days;

    function run() external {
        require(block.chainid == getChain("anvil").chainId, "Development adapters require local Anvil");
        string memory profile = vm.envOr("TRUTH_POST_PROFILE", REFERENCE);
        bytes32 selected = keccak256(bytes(profile));
        bool development = selected == keccak256(bytes(DEVELOPMENT));
        require(development || selected == keccak256(bytes(REFERENCE)), "Unknown TRUTH_POST_PROFILE");
        string memory output = recordPath();
        uint256 firstDeploymentBlock = block.number + 1;
        vm.startBroadcast(msg.sender);
        address arbitrator = address(new MockArbitrator(MOCK_ARBITRATION_FEE));
        Addresses memory a = deployProtocol(
            msg.sender,
            address(new BlockhashRandomness()),
            DeploymentTerms(
                ReleaseTerms(msg.sender, msg.sender, RELEASE_WAIT, block.timestamp + RELEASE_POWER),
                noCaps(),
                development ? DEVELOPMENT_STAKE_WAIT : REFERENCE_STAKE_WAIT
            )
        );
        uint256 poolId = IPoolRegistry(a.poolRegistry)
            .createPool(newsPool(development ? Profile.Development : Profile.Reference, arbitrator));
        vm.stopBroadcast();
        writeRecord(DeploymentRecord(a, arbitrator, true, true, poolId, profile, firstDeploymentBlock), output);
    }
}
