// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Script} from "forge-std/Script.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {KlerosV2Court} from "../src/court/KlerosV2Court.sol";
import {IDisputeTemplateRegistry} from "../src/court/IKlerosV2.sol";
import {ChainlinkRandomness} from "../src/randomness/ChainlinkRandomness.sol";
import {IVRFV2PlusWrapper} from "../src/randomness/IVRFV2PlusWrapper.sol";
import {ReleaseTerms} from "../src/release/IReleaseDirectory.sol";
import {DepositCaps, NO_CAP} from "../src/release/ISafeguards.sol";
import {KlerosCaseFile} from "../src/truthpost/KlerosCaseFile.sol";
import {IPoolRegistry} from "../src/truthpost/PoolRegistryApi.sol";
import {CourtChoice, TestNetworkPool, testNetworkPool} from "./NewsPool.sol";
import {DeploymentRecord, RecordWriter} from "./RecordWriter.sol";
import {Addresses, DEVELOPMENT_STAKE_WAIT, DeploymentTerms, Wiring} from "./Wiring.sol";

using stdJson for string;

/// @notice Deploys to Arbitrum Sepolia with the outside contracts listed in `fixtures/test-network/externals.json`: a
/// fast pool on Kleros's development court and one on its stable test court.
contract DeployTestNetwork is Script, Wiring, RecordWriter {
    string private constant EXTERNALS = "../fixtures/test-network/externals.json";
    uint256 private constant RELEASE_WAIT = 1 hours;
    uint256 private constant RELEASE_POWER = 540 days;
    uint256 private constant TOTAL_ETHER_CAP = 0.5 ether;
    uint256 private constant BOND_CAP = 0.05 ether;
    string private constant PROFILE = "development";

    struct Deployed {
        Addresses addresses;
        address fastCourt;
        address stableCourt;
        uint256 fastPool;
        uint256 stablePool;
    }

    function run() external {
        require(
            block.chainid == vm.readFile(EXTERNALS).readUint(".chainId"), "Wrong network for these outside contracts"
        );
        string memory output = recordPath();
        uint256 firstBlock = vm.parseUint(vm.toString(vm.rpc("eth_blockNumber", "[]"))) + 1;
        address guardian = vm.envOr("TRUTH_POST_GUARDIAN", msg.sender);
        vm.startBroadcast(msg.sender);
        Deployed memory d = deployTestNetwork(msg.sender, guardian);
        vm.stopBroadcast();
        writeRecord(DeploymentRecord(d.addresses, d.fastCourt, false, false, d.fastPool, PROFILE, firstBlock), output);
    }

    function deployTestNetwork(address sender, address guardian) public returns (Deployed memory d) {
        string memory externals = vm.readFile(EXTERNALS);
        address randomness =
            address(new ChainlinkRandomness(IVRFV2PlusWrapper(externals.readAddress(".chainlinkWrapper"))));
        d.addresses = deployProtocol(
            sender,
            randomness,
            DeploymentTerms(
                ReleaseTerms(sender, guardian, RELEASE_WAIT, block.timestamp + RELEASE_POWER),
                DepositCaps({etherWei: TOTAL_ETHER_CAP, bondWei: BOND_CAP, stake: NO_CAP}),
                DEVELOPMENT_STAKE_WAIT
            )
        );
        address caseFile = address(
            new KlerosCaseFile(d.addresses.challengeManager, d.addresses.claimRegistry, d.addresses.poolRegistry)
        );
        CourtChoice memory fast = _court(externals, ".developmentCourt", caseFile, d.addresses.challengeManager);
        CourtChoice memory stable = _court(externals, ".stableCourt", caseFile, d.addresses.challengeManager);
        (d.fastCourt, d.stableCourt) = (fast.arbitrator, stable.arbitrator);
        IPoolRegistry pools = IPoolRegistry(d.addresses.poolRegistry);
        d.fastPool = pools.createPool(testNetworkPool(TestNetworkPool.Fast, fast));
        d.stablePool = pools.createPool(testNetworkPool(TestNetworkPool.KlerosPace, stable));
    }

    function _court(string memory externals, string memory key, address caseFile, address challengeManager)
        private
        returns (CourtChoice memory)
    {
        address core = externals.readAddress(string.concat(key, ".core"));
        uint256 templateId = IDisputeTemplateRegistry(externals.readAddress(string.concat(key, ".templateRegistry")))
            .setDisputeTemplate(
                "Truth Post accuracy",
                vm.readFile("../fixtures/kleros/template.json"),
                vm.readFile("../fixtures/kleros/mappings.json")
            );
        bytes memory extraData = abi.encode(
            externals.readUint(string.concat(key, ".courtId")),
            externals.readUint(string.concat(key, ".jurors")),
            externals.readUint(string.concat(key, ".disputeKitId"))
        );
        KlerosV2Court adapter = new KlerosV2Court(core, templateId, caseFile, challengeManager);
        return
            CourtChoice(
                address(adapter), extraData, keccak256(bytes(externals.readString(string.concat(key, ".name"))))
            );
    }
}
