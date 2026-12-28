// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {StdConstants} from "forge-std/StdConstants.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {ChallengeParams, PolicyRef, RelevanceParams} from "../src/core/PoolTypes.sol";
import {PoolConfig, ReputationParams} from "../src/truthpost/PoolRegistryApi.sol";

using stdJson for string;

enum Profile {
    Reference,
    Development
}

string constant RELEVANCE_POLICY = ".relevancePolicy";
uint256 constant LOCAL_SEAT_UNITS = 1e18;

function newsPool(Profile profile, address mockArbitrator) view returns (PoolConfig memory config) {
    string memory refs = StdConstants.VM.readFile("../fixtures/policy-refs.json");
    bool development = profile == Profile.Development;
    config.slug = refs.readString(".slug");
    config.name = refs.readString(".name");
    config.topicDescription = refs.readString(".topicDescription");
    config.packageHash = refs.readBytes32(".packageHash");
    config.claimTemplate = policyRef(refs, ".claimTemplate");
    config.evidencePolicy = policyRef(refs, ".evidencePolicy");
    config.relevancePolicy = policyRef(refs, RELEVANCE_POLICY);
    config.withdrawalCooldownSeconds = development ? 1 days : 7 days;
    config.protocolGracePeriodSeconds = development ? 1 days : 7 days;
    config.challenge = ChallengeParams({
        minChallengeStakeWei: 0.0125 ether,
        challengeTaxBps: 50,
        counterStakeAuthorSplitBps: 8000,
        ddrTimeoutSeconds: development ? 7 days : 365 days,
        arbitrator: mockArbitrator,
        arbitratorExtraData: "",
        ddrProviderId: keccak256("MockArbitrator")
    });
    config.relevance = RelevanceParams({
        seatSize: LOCAL_SEAT_UNITS,
        roundTargetSize: 15,
        cadenceSeconds: development ? 1 days : 1 weeks,
        commitWindowSeconds: abi.decode(
            refs.parseRaw(string.concat(RELEVANCE_POLICY, ".commitWindowSeconds")), (uint64)
        ),
        revealWindowSeconds: abi.decode(
            refs.parseRaw(string.concat(RELEVANCE_POLICY, ".revealWindowSeconds")), (uint64)
        ),
        proofWindowSeconds: development ? 1 hours : 48 hours,
        randomnessDeadlineSeconds: 1 hours,
        coherenceKWad: 1.25e18,
        epsilonSigmaWad: 0.02e18,
        leakSlashMultiplier: 3,
        ethFeePerSeatWei: 0.005 ether,
        appealAdmissionSeconds: development ? 1 hours : 72 hours,
        appealFundingSeconds: development ? 1 hours : 72 hours,
        appealContributionMultiplierWad: 2e18
    });
    config.reputation = ReputationParams({
        authorReputationDecayBpsPerEpoch: 100,
        authorReputationDecayEpochSeconds: 30 days,
        authorBustSlashBps: 5000,
        authorChallengeFailedRepReward: 1
    });
}

function policyRef(string memory refs, string memory key) pure returns (PolicyRef memory) {
    return PolicyRef({
        version: abi.decode(refs.parseRaw(string.concat(key, ".version")), (uint32)),
        contentHash: refs.readBytes32(string.concat(key, ".contentHash")),
        cid: refs.readString(string.concat(key, ".cid"))
    });
}
