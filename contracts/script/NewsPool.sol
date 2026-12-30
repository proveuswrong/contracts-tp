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

enum TestNetworkPool {
    KlerosPace,
    Fast
}

string constant DEVELOPMENT_OVERRIDE = "development";
string constant RELEVANCE_POLICY = ".relevancePolicy";

struct CourtChoice {
    address arbitrator;
    bytes extraData;
    bytes32 providerId;
}

/// @dev `overrides` names the settings that replace the reference value, the first one present first.
struct NewsSettings {
    string profiles;
    string refs;
    string[] overrides;
}

using {parameter} for NewsSettings;

function parameter(NewsSettings memory settings, string memory name) view returns (bytes memory) {
    string memory key = string.concat(".parameters.", name);
    if (settings.profiles.readBoolOr(string.concat(key, ".policy"), false)) {
        return settings.refs.parseRaw(string.concat(RELEVANCE_POLICY, ".", name));
    }
    for (uint256 i; i < settings.overrides.length; ++i) {
        string memory overrideKey = string.concat(key, ".", settings.overrides[i]);
        if (settings.profiles.keyExists(overrideKey)) return abi.encode(settings.profiles.readUint(overrideKey));
    }
    return abi.encode(settings.profiles.readUint(string.concat(key, ".reference")));
}

function newsPool(Profile profile, address mockArbitrator) view returns (PoolConfig memory) {
    bool development = profile == Profile.Development;
    string[] memory overrides;
    if (development) overrides = StdConstants.VM.split(DEVELOPMENT_OVERRIDE, ",");
    return configuredPool(
        development ? "../fixtures/policy-refs.json" : "../fixtures/reference/policy-refs.json",
        overrides,
        CourtChoice(mockArbitrator, "", keccak256("MockArbitrator"))
    );
}

/// @notice A pool for the public test network, with small amounts and short waits.
function testNetworkPool(TestNetworkPool kind, CourtChoice memory court) view returns (PoolConfig memory) {
    bool fast = kind == TestNetworkPool.Fast;
    string memory overrides = string.concat("testNetwork,", DEVELOPMENT_OVERRIDE);
    if (fast) overrides = string.concat("testNetworkFast,", overrides);
    string memory name = fast ? "fast" : "kleros-pace";
    return configuredPool(
        string.concat("../fixtures/test-network/", name, "/policy-refs.json"),
        StdConstants.VM.split(overrides, ","),
        court
    );
}

function configuredPool(string memory refsPath, string[] memory overrides, CourtChoice memory court)
    view
    returns (PoolConfig memory config)
{
    string memory refs = StdConstants.VM.readFile(refsPath);
    NewsSettings memory values =
        NewsSettings(StdConstants.VM.readFile("../fixtures/news-profiles.json"), refs, overrides);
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
        arbitrator: court.arbitrator,
        arbitratorExtraData: court.extraData,
        ddrProviderId: court.providerId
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
