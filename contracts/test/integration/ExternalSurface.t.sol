// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {stdJson} from "forge-std/StdJson.sol";
import {ProtocolFixture} from "./ProtocolFixture.sol";

/// @notice The names of all functions that can change protocol state, by owning contract. A new name, such as a
/// pause, an upgrade, an owner action or a transfer of reputation, has to be listed here before it can ship.
contract ExternalSurfaceTest is ProtocolFixture {
    using stdJson for string;

    bytes1 private constant PUSH1 = 0x60;
    bytes1 private constant PUSH32 = 0x7f;
    bytes1 private constant CALLCODE = 0xf2;
    bytes1 private constant DELEGATECALL = 0xf4;
    bytes1 private constant SELFDESTRUCT = 0xff;
    bytes1 private constant INVALID = 0xfe;
    bytes1 private constant JUMPDEST = 0x5b;
    uint256 private constant CONTRACTS = 9;
    uint256 private constant DEVELOPMENT_ADAPTERS = 3;
    uint256 private constant DEPLOYED_ADDRESSES = CONTRACTS + DEVELOPMENT_ADAPTERS;

    struct Deployed {
        address at;
        string writes;
    }

    function _deployed() private view returns (Deployed[CONTRACTS] memory) {
        return [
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
                "receive,activateChallenge,cancelChallenge,collectRefund,creditBondReturn,fileChallenge,resolveTimeout,rule,"
                "submitEvidence,submitPreChallengeEvidence,syncDispute,topUpArbitrationFee,withdrawCredit"
            ),
            Deployed(
                modules.stakeLedger,
                "assignCoherenceReward,claimRewards,collectCoherencePenalty,confiscateForLeak,"
                "creditCommitteeRemainder,deposit,exit,forfeitLockToPool,lockSeat,payLeakPenalty,releaseLock,withdraw"
            ),
            Deployed(
                    modules.poolBudgetLedger,
                    "assignFee,collect,credit,earnFromReservation,receiveContestFeeShare,releaseReservation,"
                    "reserveOrdinary,reserveUpTo,setReceivingAddress"
                ),
            Deployed(
                modules.relevanceEngine,
                "cancelScheduledOrdinaryRound,commit,complete,draft,openAppealJury,openOrdinaryRound,openSealedLeak,"
                "registerSealedLeak,reportLeakOpenly,retryJury,reveal,settleCommittee,settleSeats"
            ),
            Deployed(
                modules.ordinaryRoundScheduler,
                "onItemExitedByClosureOrWithdrawal,onItemResumedOrdinaryEligibility,onOrdinaryRoundCompleted,"
                "onRevisionAwaitingAssessment,processDue,wake"
            ),
            Deployed(
                modules.appealChains,
                "collect,collectMany,commitAppealJury,fund,onItemExited,onRulingIssued,recordOutcome,"
                "setReceivingAddress,settleLevel"
            )
        ];
    }

    function test_theListCoversEveryDeployedContractExceptTheDevelopmentAdapters() public view {
        address[DEPLOYED_ADDRESSES] memory all = _allAddresses();
        for (uint256 i; i < all.length; ++i) {
            bool isAdapter =
                all[i] == modules.utilityToken || all[i] == modules.randomness || all[i] == modules.arbitrator;
            assertEq(_isListed(all[i]), !isAdapter);
        }
    }

    function _allAddresses() private view returns (address[DEPLOYED_ADDRESSES] memory all) {
        all = abi.decode(abi.encode(modules), (address[12]));
        assertEq(abi.encode(all), abi.encode(modules));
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
            _assertWrites(vm.getArtifactPathByDeployedCode(deployed[i].at.code), deployed[i].writes);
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

    function test_noDeployedContractCanReplaceOrDestroyItsCode() public view {
        address[DEPLOYED_ADDRESSES] memory all = _allAddresses();
        for (uint256 i; i < all.length; ++i) {
            _assertFixedCode(all[i].code);
        }
    }

    function _assertFixedCode(bytes memory code) private pure {
        assertGt(code.length, 0);
        uint256 at;
        for (; at < code.length && code[at] != INVALID; ++at) {
            bytes1 op = code[at];
            assertTrue(op != DELEGATECALL && op != CALLCODE && op != SELFDESTRUCT);
            if (op >= PUSH1 && op <= PUSH32) at += uint8(op) - uint8(PUSH1) + 1;
        }
        for (; at < code.length; ++at) {
            assertTrue(code[at] != JUMPDEST, "A byte after INVALID could be a jump destination");
        }
    }
}
