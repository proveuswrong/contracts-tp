// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {DeployTestNetwork} from "../../script/DeployTestNetwork.s.sol";
import {DisputePhase} from "../../src/core/challenge/IArbitrator.sol";
import {EvidenceRef, IChallengeManager, ReasonType, filingCost} from "../../src/core/challenge/ChallengeManagerApi.sol";
import {IClaimRegistry, RevisionInput} from "../../src/truthpost/ClaimRegistryApi.sol";
import {IPoolRegistry, PoolConfig} from "../../src/truthpost/PoolRegistryApi.sol";
import {CaseFile, KlerosCaseFile} from "../../src/truthpost/KlerosCaseFile.sol";
import {KlerosV2Court} from "../../src/court/KlerosV2Court.sol";

/// @notice The deployment itself runs on a copy of Arbitrum Sepolia, skipped unless ARBITRUM_SEPOLIA_RPC_URL is set.
contract TestNetworkForkTest is Test {
    DeployTestNetwork private script;
    DeployTestNetwork.Deployed private deployed;

    function testTheDeploymentRefusesAnotherNetwork() public {
        script = new DeployTestNetwork();
        vm.expectRevert("Wrong network for these outside contracts");
        script.run();
    }

    function testBothKlerosCourtsTakeAChallengeAndCanShowItsCase() public {
        string memory url = vm.envOr("ARBITRUM_SEPOLIA_RPC_URL", string(""));
        vm.skip(bytes(url).length == 0);
        vm.createSelectFork(url);
        script = new DeployTestNetwork();
        deployed = script.deployTestNetwork(address(script), makeAddr("guardian"));
        challengeIn(deployed.fastPool, deployed.fastCourt);
        challengeIn(deployed.stablePool, deployed.stableCourt);
    }

    function challengeIn(uint256 poolId, address court) private {
        PoolConfig memory pool = IPoolRegistry(deployed.addresses.poolRegistry).pool(poolId).config;
        IClaimRegistry claims = IClaimRegistry(deployed.addresses.claimRegistry);
        IChallengeManager challenges = IChallengeManager(deployed.addresses.challengeManager);
        RevisionInput memory content;
        content.claimManifestCid = "manifest";
        content.articleBodyCid = "body";
        content.initialEvidenceCids = new string[](1);
        content.initialEvidenceCids[0] = "evidence";
        content.claimTemplateVersion = pool.claimTemplate.version;
        content.evidencePolicyVersion = pool.evidencePolicy.version;
        uint256 claimId = claims.createClaim{value: pool.minAuthorBondWei}(poolId, content);
        uint256 cost = filingCost(challenges.quoteChallenge(claimId));
        uint256 id = challenges.fileChallenge{value: cost}(
            claimId, ReasonType.Debunking, "The report is wrong", EvidenceRef("counter", sha256("counter"))
        );
        uint256 disputeId = challenges.dispute(id).externalDisputeId;
        (DisputePhase phase,) = KlerosV2Court(court).disputePhase(disputeId);
        assertEq(uint256(phase), uint256(DisputePhase.Evidence));
        CaseFile memory file = KlerosCaseFile(KlerosV2Court(court).caseFile()).read(court, disputeId);
        assertEq(file.claimId, vm.toString(claimId));
        assertEq(file.policyURI, string.concat("/ipfs/", pool.evidencePolicy.cid));
    }
}
