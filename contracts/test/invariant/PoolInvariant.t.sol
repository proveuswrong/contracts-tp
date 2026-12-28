// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {StatefulProtocol} from "./StatefulProtocol.sol";
import {PoolFixture} from "../accuracy/PoolFixture.sol";
import {PoolRegistry} from "../../src/truthpost/PoolRegistry.sol";
import {Pool, PoolConfig, PoolStatus} from "../../src/truthpost/PoolRegistryApi.sol";

contract PoolInvariant is PoolFixture, StatefulProtocol {
    struct Snapshot {
        bytes32 configHash;
        address creator;
        uint256 successor;
        PoolStatus status;
    }

    enum Action {
        Create,
        Deprecate,
        Link
    }

    PoolRegistry private pools;
    mapping(uint256 => Snapshot) private expected;
    uint256 private created;

    function setUp() public {
        targetSteps();
        pools = new PoolRegistry();
        createPool(address(this));
        createPool(makeAddr("independent creator"));
    }

    function act(uint8 operation, uint16 magnitude) external override {
        Action action = Action(operation % (uint8(type(Action).max) + 1));
        uint256 id = magnitude % created + 1;
        Snapshot storage p = expected[id];
        if (action == Action.Create) {
            createPool(address(bytes20(keccak256(abi.encode(magnitude)))));
        } else if (action == Action.Deprecate) {
            vm.prank(p.creator);
            pools.deprecatePool(id);
            p.status = PoolStatus.Deprecated;
        } else {
            p.successor = id % created + 1;
            vm.prank(p.creator);
            pools.setSuccessor(id, p.successor);
        }
    }

    function createPool(address creator) private {
        PoolConfig memory p = config(address(this));
        p.relevancePolicy.cid = string.concat("rubric:", vm.toString(++created));
        p.relevancePolicy.contentHash = sha256(bytes(p.relevancePolicy.cid));
        p.packageHash = sha256(abi.encode(p.claimTemplate, p.evidencePolicy, p.relevancePolicy));
        vm.prank(creator);
        uint256 id = pools.createPool(p);
        expected[id] = Snapshot(keccak256(abi.encode(p)), creator, 0, PoolStatus.Active);
    }

    function invariant_successorGraphNeverChangesAnyCreatorsOriginalPolicyPackage() public view {
        checkHandler();
        assertEq(pools.poolCount(), created);
        for (uint256 id = 1; id <= created; ++id) {
            Pool memory p = pools.pool(id);
            Snapshot storage snapshot = expected[id];
            assertEq(p.createdBy, snapshot.creator);
            assertEq(keccak256(abi.encode(p.config)), snapshot.configHash);
            assertEq(p.successorPoolId, snapshot.successor);
            assertEq(uint256(p.status), uint256(snapshot.status));
        }
    }
}
