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

struct NewsSettings {
    string profiles;
    string refs;
    Profile profile;
}

using {parameter} for NewsSettings;

function parameter(NewsSettings memory settings, string memory name) view returns (bytes memory) {
    string memory key = string.concat(".parameters.", name);
    if (settings.profiles.readBoolOr(string.concat(key, ".policy"), false)) {
        return settings.refs.parseRaw(string.concat(RELEVANCE_POLICY, ".", name));
    }
    string memory overrideKey = string.concat(key, ".development");
    bool useOverride = settings.profile == Profile.Development && settings.profiles.keyExists(overrideKey);
    return abi.encode(settings.profiles.readUint(useOverride ? overrideKey : string.concat(key, ".reference")));
}

function newsPool(Profile profile, address mockArbitrator) view returns (PoolConfig memory config) {
    string memory refs = StdConstants.VM.readFile("../fixtures/policy-refs.json");
    NewsSettings memory values = NewsSettings(StdConstants.VM.readFile("../fixtures/news-profiles.json"), refs, profile);
    config.slug = refs.readString(".slug");
    config.name = refs.readString(".name");
    config.topicDescription = refs.readString(".topicDescription");
    config.packageHash = refs.readBytes32(".packageHash");
    config.claimTemplate = policyRef(refs, ".claimTemplate");
    config.evidencePolicy = policyRef(refs, ".evidencePolicy");
    config.relevancePolicy = policyRef(refs, RELEVANCE_POLICY);
    config.withdrawalCooldownSeconds = abi.decode(values.parameter("withdrawalCooldownSeconds"), (uint64));
    config.protocolGracePeriodSeconds = abi.decode(values.parameter("protocolGracePeriodSeconds"), (uint64));
    config.minAuthorBondWei = abi.decode(values.parameter("minAuthorBondWei"), (uint256));
    config.challenge = ChallengeParams({
        minChallengeStakeWei: abi.decode(values.parameter("minChallengeStakeWei"), (uint256)),
        challengeTaxBps: abi.decode(values.parameter("challengeTaxBps"), (uint16)),
        counterStakeAuthorSplitBps: abi.decode(values.parameter("counterStakeAuthorSplitBps"), (uint16)),
        ddrTimeoutSeconds: abi.decode(values.parameter("ddrTimeoutSeconds"), (uint64)),
        arbitrator: mockArbitrator,
        arbitratorExtraData: "",
        ddrProviderId: keccak256("MockArbitrator")
    });
    config.relevance = RelevanceParams({
        seatSize: abi.decode(values.parameter("seatSize"), (uint256)),
        roundTargetSize: abi.decode(values.parameter("roundTargetSize"), (uint32)),
        cadenceSeconds: abi.decode(values.parameter("cadenceSeconds"), (uint64)),
        commitWindowSeconds: abi.decode(values.parameter("commitWindowSeconds"), (uint64)),
        revealWindowSeconds: abi.decode(values.parameter("revealWindowSeconds"), (uint64)),
        proofWindowSeconds: abi.decode(values.parameter("proofWindowSeconds"), (uint64)),
        randomnessDeadlineSeconds: abi.decode(values.parameter("randomnessDeadlineSeconds"), (uint64)),
        coherenceKWad: abi.decode(values.parameter("coherenceKWad"), (uint128)),
        epsilonSigmaWad: abi.decode(values.parameter("epsilonSigmaWad"), (uint128)),
        leakSlashMultiplier: abi.decode(values.parameter("leakSlashMultiplier"), (uint16)),
        ethFeePerSeatWei: abi.decode(values.parameter("ethFeePerSeatWei"), (uint256)),
        appealAdmissionSeconds: abi.decode(values.parameter("appealAdmissionSeconds"), (uint64)),
        appealFundingSeconds: abi.decode(values.parameter("appealFundingSeconds"), (uint64)),
        appealContributionMultiplierWad: abi.decode(values.parameter("appealContributionMultiplierWad"), (uint128)),
        minFirstContributionWei: abi.decode(values.parameter("minFirstContributionWei"), (uint256)),
        maxRandomnessFeeWei: abi.decode(values.parameter("maxRandomnessFeeWei"), (uint128))
    });
    config.reputation = ReputationParams({
        authorReputationDecayBpsPerEpoch: abi.decode(values.parameter("authorReputationDecayBpsPerEpoch"), (uint16)),
        authorReputationDecayEpochSeconds: abi.decode(values.parameter("authorReputationDecayEpochSeconds"), (uint64)),
        authorBustSlashBps: abi.decode(values.parameter("authorBustSlashBps"), (uint16)),
        authorChallengeFailedRepReward: abi.decode(values.parameter("authorChallengeFailedRepRewardUnits"), (uint128))
    });
}

function policyRef(string memory refs, string memory key) pure returns (PolicyRef memory) {
    return PolicyRef({
        version: abi.decode(refs.parseRaw(string.concat(key, ".version")), (uint32)),
        contentHash: refs.readBytes32(string.concat(key, ".contentHash")),
        cid: refs.readString(string.concat(key, ".cid"))
    });
}
