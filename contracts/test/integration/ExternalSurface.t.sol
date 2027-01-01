// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {stdJson} from "forge-std/StdJson.sol";
import {ProtocolFixture} from "./ProtocolFixture.sol";
import {FixedCode} from "../../src/release/FixedCode.sol";
import {IReleaseDirectory} from "../../src/release/IReleaseDirectory.sol";
import {ISafeguards} from "../../src/release/ISafeguards.sol";
import {PermanentAddress} from "../../src/release/PermanentAddress.sol";

/// @notice The names of all functions that can change protocol state, by owning contract. A new name, such as a
/// pause, an upgrade, an owner action or a transfer of reputation, has to be listed here before it can ship.
contract ExternalSurfaceTest is ProtocolFixture {
    using stdJson for string;

    uint256 private constant WORD_BYTES = 32;
    uint256 private constant FIXED_CONTRACTS = 5;
    uint256 private constant CONTRACTS = MODULES + FIXED_CONTRACTS;
    uint256 private constant DEVELOPMENT_ADAPTERS = 2;
    uint256 private constant DEPLOYED_ADDRESSES = CONTRACTS + DEVELOPMENT_ADAPTERS;

    struct Deployed {
        address at;
        string writes;
    }

    function _deployed() private view returns (Deployed[CONTRACTS] memory) {
        return [
            Deployed(modules.releaseDirectory, "announce,applyRelease,cancelRelease,endPower,setGuardian"),
            Deployed(modules.safeguards, "endStop,pause,setCaps,settleStop,stop,unpause"),
            Deployed(modules.developmentFund, "receive,announce,cancel,pay"),
            Deployed(modules.stakeVault, "collect,count,deposit,share,withdraw"),
            Deployed(modules.curatorTax, "forwardToFund,forwardToVault,payFor,setPayer,setRate"),
            Deployed(modules.poolRegistry, "createPool,deprecatePool,setSuccessor"),
            Deployed(modules.reputationLedger, "recordOutcome"),
            Deployed(
                modules.claimRegistry,
                "applyBondAdjustment,completeWithdrawal,createClaim,finalizeAmendment,initiateAmendment,"
                "initiateBondAdjustment,initiateWithdrawal,onAuthorEvidence,onChallengeOpened,onChallengeResolved,"
                "onQueueEmptied"
            ),
            Deployed(
                modules.challengeManager,
                "receive,activateChallenge,cancelChallenge,cancelQueue,collectRefund,creditBondReturn,fileChallenge,resolveTimeout,rule,"
                "submitEvidence,submitPreChallengeEvidence,syncDispute,topUpArbitrationFee,withdrawCredit"
            ),
            Deployed(
                modules.stakeLedger,
                "activate,addNewTokens,assignCommitteeShare,claimRewards,collectCoherencePenalty,confiscateForLeak,"
                "creditCommitteeRemainder,deposit,drawSeats,exit,forfeitLock,payLeakPenalty,releaseLock,withdraw"
            ),
            Deployed(
                    modules.poolBudgetLedger,
                    "assignFee,buyRandomness,collect,credit,earnFromReservation,giveSponsorNotice,payCuratorTax,receiveContestFeeShare,releaseReservation,"
                    "reserveOrdinary,reserveUpTo,setReceivingAddress,withdrawSponsorship"
                ),
            Deployed(
                modules.relevanceEngine,
                "cancelScheduledOrdinaryRound,commit,complete,draft,openAppealJury,openOrdinaryRound,openSealedLeak,"
                "registerSealedLeak,retryJury,reveal,settleCommittee,settleSeats"
            ),
            Deployed(
                modules.ordinaryRoundScheduler,
                "onItemExitedByClosureOrWithdrawal,onItemResumedOrdinaryEligibility,onOrdinaryRoundCompleted,"
                "onRevisionAwaitingAssessment,processDue,wake"
            ),
            Deployed(
                modules.appealChains,
                "buyRandomness,collect,collectMany,commitAppealJury,fund,onItemExited,onJuryUndrawn,onRulingIssued,recordOutcome,"
                "setReceivingAddress,settleLevel"
            )
        ];
    }

    function test_theListCoversEveryDeployedContractExceptTheDevelopmentAdapters() public view {
        address[DEPLOYED_ADDRESSES] memory all = _allAddresses();
        for (uint256 i; i < all.length; ++i) {
            bool isAdapter = all[i] == modules.utilityToken || all[i] == modules.randomness;
            assertEq(_isListed(all[i]), !isAdapter);
        }
    }

    function _allAddresses() private view returns (address[DEPLOYED_ADDRESSES] memory all) {
        bytes memory encoded = abi.encode(modules);
        assertEq(encoded.length, all.length * WORD_BYTES);
        for (uint256 i; i < all.length; ++i) {
            all[i] = address(uint160(uint256(_wordAt(encoded, i))));
        }
    }

    function _wordAt(bytes memory encoded, uint256 index) private pure returns (bytes32 word) {
        uint256 offset = (index + 1) * WORD_BYTES;
        assembly ("memory-safe") {
            word := mload(add(encoded, offset))
        }
    }

    function _isListed(address at) private view returns (bool) {
        Deployed[CONTRACTS] memory deployed = _deployed();
        for (uint256 i; i < deployed.length; ++i) {
            if (deployed[i].at == at) return true;
        }
        return false;
    }

    function test_onlyTheListedFunctionsChangeState() public view {
        Deployed[CONTRACTS] memory deployed = _deployed();
        for (uint256 i; i < deployed.length; ++i) {
            _assertWrites(vm.getArtifactPathByDeployedCode(_codeBehind(deployed[i].at).code), deployed[i].writes);
        }
    }

    function _assertWrites(string memory path, string memory expected) private view {
        string memory artifact = vm.readFile(path);
        string[] memory names = vm.split(expected, ",");
        uint256 found;
        for (uint256 i; artifact.keyExists(_abiEntry(i)); ++i) {
            string memory kind = artifact.readString(string.concat(_abiEntry(i), ".type"));
            bool isFunction = _same(kind, "function");
            if (!isFunction && !_same(kind, "receive") && !_same(kind, "fallback")) continue;
            string memory mutability = artifact.readString(string.concat(_abiEntry(i), ".stateMutability"));
            if (_same(mutability, "view") || _same(mutability, "pure")) continue;
            string memory write = isFunction ? artifact.readString(string.concat(_abiEntry(i), ".name")) : kind;
            assertLt(found, names.length, string.concat(path, " adds ", write));
            assertEq(write, names[found++], path);
        }
        assertEq(found, names.length, path);
    }

    function _same(string memory a, string memory b) private pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    function _abiEntry(uint256 index) private pure returns (string memory) {
        return string.concat(".abi[", vm.toString(index), "]");
    }

    /// @return The code assigned to `at`, or `at` itself for the contracts no release can change.
    function _codeBehind(address at) private view returns (address) {
        address code = IReleaseDirectory(modules.releaseDirectory).codeOf(at);
        return code == address(0) ? at : code;
    }

    function test_everyModuleRunsBehindTheDirectoryAndNothingElseCanChange() public {
        bytes32 permanent =
            address(new PermanentAddress(IReleaseDirectory(modules.releaseDirectory), ISafeguards(modules.safeguards)))
        .codehash;
        address[DEPLOYED_ADDRESSES] memory all = _allAddresses();
        uint256 replaceable;
        for (uint256 i; i < all.length; ++i) {
            if (all[i].codehash != permanent) {
                assertTrue(FixedCode.isFixed(all[i]));
                continue;
            }
            assertTrue(FixedCode.isFixed(_codeBehind(all[i])));
            ++replaceable;
        }
        assertEq(replaceable, MODULES);
    }
}
