// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {RelevanceParams, PROPOSAL_GRID, REPORT_GRID} from "../PoolTypes.sol";
import {Controlled, IProtocolControls} from "../interfaces/IProtocolControls.sol";
import {IRandomnessSource} from "../interfaces/IRandomnessSource.sol";
import {IPoolParams} from "../interfaces/IPoolParams.sol";
import {IPoolBudgetCredit} from "../interfaces/IPoolBudgetCredit.sol";
import {PullPayment} from "../PullPayment.sol";
import {RelevanceRules} from "../relevance/RelevanceRules.sol";
import {AppealMath} from "./AppealMath.sol";
import {
    IAppealChains,
    IAppealJuryProvider,
    IContestFeeSink,
    IssuedRuling,
    AppealJuryRequest,
    AdoptedScore,
    ScoreOrigin,
    ChainRecord,
    LevelRecord,
    PositionRecord,
    ContributionRecord,
    LevelStatus,
    EntitlementKind,
    ExitEffect
} from "./IAppealChains.sol";

/// @notice Immutable, ownerless appeal-chain engine for the relevance layer. It holds every
/// accepted backer contribution and pays refunds and payouts; the pool budget ledger holds the
/// pool budget.
contract AppealChains is IAppealChains, Controlled {
    enum CollectionResult {
        Collected,
        Rejected,
        NotCollectable
    }

    IPoolParams public immutable poolParams;
    IAppealJuryProvider public immutable relevanceEngine;
    address public immutable ordinaryRoundScheduler;
    address public immutable poolBudgetLedger;

    uint32 private constant FIRST_LEVEL_DEPTH = 1;
    uint16 private constant UNOPPOSED_POSITION_COUNT = 1;
    uint256 private constant FIRST_CONTRIBUTION_TARGET_DIVISOR = 2;
    bytes32 private constant REENTRANCY_SLOT = keccak256("truthpost.appeals.reentrancy");

    uint256 public chainCount;
    uint256 public levelCount;
    uint256 public positionCount;
    uint256 public contributionCount;

    mapping(uint256 chainId => ChainRecord) private _chains;
    mapping(uint256 levelId => LevelRecord) private _levels;
    mapping(uint256 positionId => PositionRecord) private _positions;
    mapping(uint256 contributionId => ContributionRecord) private _contributions;
    mapping(uint256 levelId => uint256[]) private _levelPositions;
    mapping(uint256 levelId => mapping(uint8 proposal => uint256)) private _positionByProposal;
    mapping(uint256 roundId => uint256 levelId) private _levelByRuling;
    mapping(uint256 poolId => mapping(uint256 itemId => uint256)) private _latestChain;
    mapping(uint256 poolId => mapping(uint256 itemId => mapping(uint32 revision => uint256))) private
        _latestChainOfRevision;
    mapping(uint256 poolId => mapping(uint256 itemId => bool)) private _exitApplied;
    mapping(address recipient => address) private _receivers;

    constructor(
        IPoolParams poolParams_,
        IAppealJuryProvider relevanceEngine_,
        address ordinaryRoundScheduler_,
        address poolBudgetLedger_,
        IProtocolControls controls_
    ) Controlled(controls_) {
        poolParams = poolParams_;
        relevanceEngine = relevanceEngine_;
        ordinaryRoundScheduler = ordinaryRoundScheduler_;
        poolBudgetLedger = poolBudgetLedger_;
    }

    modifier onlyRelevanceEngine() {
        if (msg.sender != address(relevanceEngine)) revert OnlyRelevanceEngine();
        _;
    }

    modifier nonReentrant() {
        bytes32 slot = REENTRANCY_SLOT;
        uint256 locked;
        assembly {
            locked := tload(slot)
        }
        if (locked != 0) revert Reentrancy();
        assembly {
            tstore(slot, 1)
        }
        _;
        assembly {
            tstore(slot, 0)
        }
    }

    function onRulingIssued(IssuedRuling calldata ruling, uint256 contestFeeShareWei)
        external
        onlyRelevanceEngine
        nonReentrant
    {
        if (ruling.levelId == 0) {
            _openChain(ruling, contestFeeShareWei);
        } else {
            _recordAppealRuling(ruling, contestFeeShareWei);
        }
    }

    function onJuryUndrawn(uint256 levelId) external onlyRelevanceEngine nonReentrant {
        LevelRecord storage lvl = _levelAwaitingRuling(levelId);
        lvl.undrawnAt = uint64(_time());
        recordOutcome(levelId);
        uint256 indivisibleWei = _unspentPotWei(lvl) % lvl.fullyFundedCount;
        if (indivisibleWei != 0) _creditRemainder(_chains[lvl.chainId].poolId, indivisibleWei);
    }

    function buyRandomness(uint256 levelId, IRandomnessSource source, uint256 priceWei)
        external
        onlyRelevanceEngine
        returns (uint256 requestId)
    {
        LevelRecord storage lvl = _levelAwaitingRuling(levelId);
        if (!affordsRandomness(levelId, priceWei)) revert RandomnessUnaffordable(levelId);
        lvl.randomnessWei += priceWei;
        emit RandomnessBought(levelId, priceWei);
        requestId = source.request{value: priceWei}();
    }

    function affordsRandomness(uint256 levelId, uint256 amountWei) public view returns (bool) {
        LevelRecord storage lvl = _existingLevel(levelId);
        return AppealMath.affordsBesideJury(_unspentPotWei(lvl), lvl.feeCeilingWei, amountWei);
    }

    function onItemExited(uint256 poolId, uint256 itemId) external nonReentrant {
        if (msg.sender != ordinaryRoundScheduler) revert OnlyOrdinaryRoundScheduler();
        if (_exitApplied[poolId][itemId]) return;
        _exitApplied[poolId][itemId] = true;
        uint256 chainId = _latestChain[poolId][itemId];
        ExitEffect effect;
        if (chainId == 0) {
            effect = ExitEffect.NoChain;
        } else if (_isChainFinal(chainId)) {
            effect = ExitEffect.AlreadyFinal;
        } else if (_chains[chainId].everContested) {
            effect = ExitEffect.ProtectedByContest;
        } else {
            _levels[_chains[chainId].latestLevelId].cancelledAt = uint64(_time());
            effect = ExitEffect.CancelledInitialProcess;
        }
        emit TerminalExitApplied(poolId, itemId, chainId, effect);
    }

    function fund(uint256 levelId, uint8 proposalHundredths)
        external
        payable
        nonReentrant
        returns (uint256 positionId, uint256 contributionId, uint256 acceptedWei)
    {
        LevelRecord storage lvl = _existingLevel(levelId);
        if (proposalHundredths > PROPOSAL_GRID) revert ProposalOffGrid(proposalHundredths);
        if (lvl.cancelledAt != 0 || !_isBefore(lvl.fundingClosesAt)) revert FundingClosed(levelId);
        positionId = _positionByProposal[levelId][proposalHundredths];
        if (positionId == 0) positionId = _admitPosition(lvl, levelId, proposalHundredths);
        PositionRecord storage pos = _positions[positionId];
        uint256 target = lvl.positionTargetWei;
        acceptedWei = _min(msg.value, target - pos.fundedWei);
        uint256 excessWei = msg.value - acceptedWei;
        if (acceptedWei != 0) {
            contributionId = _recordContribution(pos, positionId, acceptedWei, excessWei);
            if (_isFullyFunded(lvl, pos)) _markFullyFunded(lvl, pos, levelId, positionId);
        }
        if (excessWei != 0) _send(msg.sender, excessWei);
    }

    function collect(uint256 contributionId) external nonReentrant {
        ContributionRecord storage c = _existingContribution(contributionId);
        bool thirdParty = msg.sender != c.backer && msg.sender != receivingAddress(c.backer);
        CollectionResult result = _collect(contributionId, thirdParty);
        if (result == CollectionResult.NotCollectable) revert NothingToCollect(contributionId);
        if (result == CollectionResult.Rejected) {
            revert TransferFailed(receivingAddress(c.backer), _amountOwed(contributionId));
        }
    }

    /// @notice Unknown, locked or already collected entries are skipped, every payment to a receiver
    /// is gas-capped whoever calls, and a rejected payment leaves only its own entitlement unpaid.
    function collectMany(uint256[] calldata contributionIds) external nonReentrant {
        for (uint256 i; i < contributionIds.length; ++i) {
            _collect(contributionIds[i], true);
        }
    }

    function setReceivingAddress(address receiver) external {
        _receivers[msg.sender] = receiver == msg.sender ? address(0) : receiver;
        emit ReceivingAddressSet(msg.sender, receivingAddress(msg.sender));
    }

    function receivingAddress(address recipient) public view returns (address) {
        address receiver = _receivers[recipient];
        return receiver == address(0) ? recipient : receiver;
    }

    function commitAppealJury(uint256 levelId) external nonReentrant returns (uint256 juryId) {
        LevelRecord storage lvl = _existingLevel(levelId);
        (LevelStatus status,) = _status(lvl);
        if (status != LevelStatus.ContestedAwaitingJury) revert LevelNotReadyForJury(levelId, status);
        lvl.juryCommittedAt = uint64(_time());
        ChainRecord storage chainRecord = _chains[lvl.chainId];
        uint256 poolReservedWei;
        (juryId, poolReservedWei) = relevanceEngine.openAppealJury(
            AppealJuryRequest({
                poolId: chainRecord.poolId,
                itemId: chainRecord.itemId,
                target: chainRecord.target,
                levelId: levelId,
                plannedSeats: lvl.plannedSeats
            })
        );
        uint256 feeCeilingWei = lvl.feeCeilingWei;
        if (poolReservedWei > feeCeilingWei) revert PoolReservationExceedsCeiling(poolReservedWei, feeCeilingWei);
        lvl.juryId = juryId;
        lvl.poolReservedWei = poolReservedWei;
        lvl.potReservedWei = feeCeilingWei - poolReservedWei;
        emit AppealJuryCommitted(
            levelId, juryId, lvl.fullyFundedCount, _grossPotWei(lvl), poolReservedWei, lvl.potReservedWei
        );
    }

    function settleLevel(uint256 levelId) external nonReentrant {
        LevelRecord storage lvl = _existingLevel(levelId);
        if (!_isSettleable(lvl)) revert LevelNotSettleable(levelId);
        _settle(lvl, levelId);
    }

    function recordOutcome(uint256 levelId) public {
        (LevelStatus status, uint64 effectiveAt) = _status(_existingLevel(levelId));
        emit LevelOutcomeRecorded(levelId, status, effectiveAt);
    }

    function chain(uint256 chainId) external view returns (ChainRecord memory) {
        return _chains[chainId];
    }

    function level(uint256 levelId) external view returns (LevelRecord memory) {
        return _levels[levelId];
    }

    function position(uint256 positionId) external view returns (PositionRecord memory) {
        return _positions[positionId];
    }

    function contribution(uint256 contributionId) external view returns (ContributionRecord memory) {
        return _contributions[contributionId];
    }

    function levelPositions(uint256 levelId) external view returns (uint256[] memory) {
        return _levelPositions[levelId];
    }

    function positionOf(uint256 levelId, uint8 proposalHundredths) external view returns (uint256) {
        return _positionByProposal[levelId][proposalHundredths];
    }

    function levelReferencing(uint256 roundId) external view returns (uint256) {
        return _levelByRuling[roundId];
    }

    function latestChainOf(uint256 poolId, uint256 itemId) external view returns (uint256) {
        return _latestChain[poolId][itemId];
    }

    function levelStatus(uint256 levelId) external view returns (LevelStatus, uint64) {
        return _status(_existingLevel(levelId));
    }

    function chainFinality(uint256 chainId)
        public
        view
        returns (bool isFinal, uint64 finalAt, uint256 terminalNumerator, uint256 terminalDenominator)
    {
        uint256 latestLevelId = _chains[chainId].latestLevelId;
        if (latestLevelId == 0) revert UnknownChain(chainId);
        (AdoptedScore memory score, LevelStatus status, uint64 effectiveAt) = _chainScore(chainId);
        isFinal = _isFinalStatus(status);
        finalAt = isFinal ? effectiveAt : 0;
        (terminalNumerator, terminalDenominator) = (score.numerator, score.denominator);
    }

    function ordinaryRoundHold(uint256 poolId, uint256 itemId) external view returns (bool held, uint64 eligibleAt) {
        uint256 chainId = _latestChain[poolId][itemId];
        if (chainId == 0) return (false, 0);
        (bool isFinal, uint64 clearedAt,,) = chainFinality(chainId);
        uint64 cadence = poolParams.relevanceParams(poolId).cadenceSeconds;
        if (!isFinal) {
            return
                (
                    true,
                    RelevanceRules.oneCadenceAfter(_levels[_chains[chainId].latestLevelId].admissionClosesAt, cadence)
                );
        }
        return (false, RelevanceRules.oneCadenceAfter(clearedAt, cadence));
    }

    function committeeReference(uint256 roundId) external view returns (bool chainFinal, uint256 referenceRoundId) {
        uint256 levelId = _levelByRuling[roundId];
        if (levelId == 0) return (false, 0);
        uint256 chainId = _levels[levelId].chainId;
        chainFinal = _isChainFinal(chainId);
        referenceRoundId = _levels[_chains[chainId].latestLevelId].referencedRoundId;
    }

    function adoptedScore(uint256 poolId, uint256 itemId, uint32 revision)
        external
        view
        returns (AdoptedScore memory score)
    {
        uint256 chainId = _latestChainOfRevision[poolId][itemId][revision];
        if (chainId != 0) (score,,) = _chainScore(chainId);
    }

    function _chainScore(uint256 chainId)
        private
        view
        returns (AdoptedScore memory score, LevelStatus status, uint64 effectiveAt)
    {
        LevelRecord storage last = _levels[_chains[chainId].latestLevelId];
        (status, effectiveAt) = _status(last);
        if (status == LevelStatus.FinalForfeiture) {
            uint256 winner = last.firstFullyFundedPositionId;
            score = AdoptedScore(
                ScoreOrigin.Forfeiture, _positions[winner].proposalHundredths, PROPOSAL_GRID, chainId, winner
            );
        } else {
            score = AdoptedScore(
                ScoreOrigin.JuryRuling, last.scoreNumerator, last.scoreDenominator, chainId, last.referencedRoundId
            );
        }
    }

    function entitlement(uint256 contributionId)
        external
        view
        returns (EntitlementKind kind, uint256 amountWei, bool collected)
    {
        ContributionRecord storage c = _existingContribution(contributionId);
        (kind, amountWei) = _entitlement(c);
        collected = c.collected;
    }

    function _openChain(IssuedRuling calldata ruling, uint256 contestFeeShareWei) private {
        if (contestFeeShareWei != 0) revert ContestFeeShareExceedsReserve(contestFeeShareWei, 0);
        uint256 poolId = ruling.poolId;
        uint256 itemId = ruling.itemId;
        uint256 previous = _latestChain[poolId][itemId];
        if (previous != 0 && !_isChainFinal(previous)) revert OrdinaryRulingDuringHold(poolId, itemId);
        uint256 chainId = ++chainCount;
        ChainRecord storage chainRecord = _chains[chainId];
        chainRecord.poolId = poolId;
        chainRecord.itemId = itemId;
        chainRecord.target = ruling.target;
        chainRecord.originRoundId = ruling.roundId;
        _latestChain[poolId][itemId] = chainId;
        _latestChainOfRevision[poolId][itemId][ruling.target.revision] = chainId;
        emit ChainOpened(chainId, poolId, itemId, ruling.target.revision, ruling.target.targetId, ruling.roundId);
        _openLevel(chainId, FIRST_LEVEL_DEPTH, ruling);
    }

    function _recordAppealRuling(IssuedRuling calldata ruling, uint256 contestFeeShareWei) private {
        uint256 levelId = ruling.levelId;
        LevelRecord storage appealed = _levelAwaitingRuling(levelId);
        ChainRecord storage chainRecord = _chains[appealed.chainId];
        bool sameTarget = chainRecord.poolId == ruling.poolId && chainRecord.itemId == ruling.itemId
            && chainRecord.target.revision == ruling.target.revision
            && chainRecord.target.targetId == ruling.target.targetId && appealed.juryId == ruling.juryId;
        if (!sameTarget) revert RulingTargetMismatch(levelId);
        if (contestFeeShareWei > appealed.potReservedWei) {
            revert ContestFeeShareExceedsReserve(contestFeeShareWei, appealed.potReservedWei);
        }
        appealed.contestFeeShareWei = contestFeeShareWei;
        uint256 nextLevelId = _openLevel(appealed.chainId, appealed.depth + 1, ruling);
        appealed.nextLevelId = nextLevelId;
        emit AppealRulingRecorded(levelId, nextLevelId, ruling.roundId, contestFeeShareWei);
        if (contestFeeShareWei != 0) {
            IContestFeeSink(poolBudgetLedger).receiveContestFeeShare{value: contestFeeShareWei}(ruling.roundId);
        }
    }

    function _openLevel(uint256 chainId, uint32 depth, IssuedRuling calldata ruling) private returns (uint256 levelId) {
        RelevanceParams memory params = poolParams.relevanceParams(ruling.poolId);
        levelId = ++levelCount;
        LevelRecord storage lvl = _levels[levelId];
        lvl.chainId = chainId;
        lvl.depth = depth;
        lvl.issuedAt = uint64(_time());
        lvl.admissionClosesAt = lvl.issuedAt + params.appealAdmissionSeconds;
        lvl.fundingClosesAt = lvl.admissionClosesAt + params.appealFundingSeconds;
        lvl.referencedRoundId = ruling.roundId;
        lvl.scoreNumerator = ruling.weightedReportSum;
        lvl.scoreDenominator = REPORT_GRID * ruling.validSeats;
        lvl.plannedSeats = AppealMath.seatsToReview(ruling.plannedSeats);
        (lvl.feeCeilingWei, lvl.positionTargetWei) = AppealMath.positionTerms(params, lvl.plannedSeats);
        lvl.minFirstContributionWei =
            _min(params.minFirstContributionWei, lvl.positionTargetWei / FIRST_CONTRIBUTION_TARGET_DIVISOR);
        _chains[chainId].latestLevelId = levelId;
        _levelByRuling[ruling.roundId] = levelId;
        emit LevelOpened(
            levelId,
            chainId,
            depth,
            ruling.roundId,
            lvl.scoreNumerator,
            lvl.scoreDenominator,
            lvl.issuedAt,
            lvl.admissionClosesAt,
            lvl.fundingClosesAt,
            lvl.plannedSeats,
            lvl.feeCeilingWei,
            lvl.positionTargetWei
        );
    }

    function _admitPosition(LevelRecord storage lvl, uint256 levelId, uint8 proposalHundredths)
        private
        returns (uint256 positionId)
    {
        if (!_isBefore(lvl.admissionClosesAt)) revert AdmissionClosed(levelId);
        if (lvl.positionTargetWei == 0) revert AppealTermsUnrepresentable(levelId);
        uint256 minimumWei = lvl.minFirstContributionWei;
        if (msg.value < minimumWei) revert FirstContributionTooSmall(levelId, minimumWei);
        positionId = ++positionCount;
        _positions[positionId].levelId = levelId;
        _positions[positionId].proposalHundredths = proposalHundredths;
        _positionByProposal[levelId][proposalHundredths] = positionId;
        _levelPositions[levelId].push(positionId);
        ++lvl.admittedCount;
        emit PositionAdmitted(positionId, levelId, proposalHundredths, uint64(_time()));
    }

    function _recordContribution(PositionRecord storage pos, uint256 positionId, uint256 acceptedWei, uint256 excessWei)
        private
        returns (uint256 contributionId)
    {
        contributionId = ++contributionCount;
        uint256 intervalStart = pos.fundedWei;
        _contributions[contributionId] = ContributionRecord({
            positionId: positionId,
            backer: msg.sender,
            collected: false,
            amountWei: acceptedWei,
            intervalStart: intervalStart
        });
        pos.fundedWei = intervalStart + acceptedWei;
        ++pos.contributionCount;
        emit ContributionAccepted(
            contributionId, positionId, msg.sender, acceptedWei, intervalStart, pos.fundedWei, excessWei
        );
    }

    function _markFullyFunded(LevelRecord storage lvl, PositionRecord storage pos, uint256 levelId, uint256 positionId)
        private
    {
        uint64 nowTs = uint64(_time());
        pos.fullyFundedAt = nowTs;
        lvl.lastFullyFundedAt = nowTs;
        uint16 fullyFunded = ++lvl.fullyFundedCount;
        if (fullyFunded == UNOPPOSED_POSITION_COUNT) lvl.firstFullyFundedPositionId = positionId;
        emit PositionFullyFunded(positionId, levelId, nowTs);
        if (fullyFunded == AppealMath.CONTESTED_POSITION_COUNT) {
            _chains[lvl.chainId].everContested = true;
            emit ChainContested(lvl.chainId, levelId);
        }
    }

    function _isFullyFunded(LevelRecord storage lvl, PositionRecord storage pos) private view returns (bool) {
        return pos.fundedWei == lvl.positionTargetWei;
    }

    function _status(LevelRecord storage lvl) private view returns (LevelStatus status, uint64 effectiveAt) {
        if (lvl.cancelledAt != 0) return (LevelStatus.CancelledByExit, lvl.cancelledAt);
        if (lvl.undrawnAt != 0) return (LevelStatus.CancelledUndrawn, lvl.undrawnAt);
        if (_isBefore(lvl.admissionClosesAt)) return (LevelStatus.Admitting, lvl.issuedAt);
        if (lvl.admittedCount == 0) return (LevelStatus.FinalNoProposal, lvl.admissionClosesAt);
        uint16 fullyFunded = lvl.fullyFundedCount;
        uint64 outcomesKnownAt = fullyFunded == lvl.admittedCount
            ? _max64(lvl.admissionClosesAt, lvl.lastFullyFundedAt)
            : lvl.fundingClosesAt;
        if (_isBefore(outcomesKnownAt)) {
            return (LevelStatus.AwaitingFundingOutcomes, lvl.admissionClosesAt);
        }
        if (fullyFunded == 0) return (LevelStatus.FinalUnfunded, outcomesKnownAt);
        if (fullyFunded < AppealMath.CONTESTED_POSITION_COUNT) return (LevelStatus.FinalForfeiture, outcomesKnownAt);
        if (lvl.nextLevelId != 0) return (LevelStatus.Adjudicated, _levels[lvl.nextLevelId].issuedAt);
        if (lvl.juryCommittedAt != 0) return (LevelStatus.JuryActive, lvl.juryCommittedAt);
        return (LevelStatus.ContestedAwaitingJury, outcomesKnownAt);
    }

    function _isBefore(uint64 deadline) private view returns (bool) {
        return _time() < deadline;
    }

    function _isFinalStatus(LevelStatus status) private pure returns (bool) {
        return status == LevelStatus.FinalNoProposal || status == LevelStatus.FinalUnfunded
            || status == LevelStatus.FinalForfeiture || status == LevelStatus.CancelledByExit
            || status == LevelStatus.CancelledUndrawn;
    }

    function _isChainFinal(uint256 chainId) private view returns (bool isFinal) {
        (isFinal,,,) = chainFinality(chainId);
    }

    function _isContestedStatus(LevelStatus status) private pure returns (bool) {
        return status == LevelStatus.ContestedAwaitingJury || status == LevelStatus.JuryActive
            || status == LevelStatus.Adjudicated;
    }

    function _isSettleable(LevelRecord storage lvl) private view returns (bool) {
        return lvl.nextLevelId != 0 && !lvl.settled && _isChainFinal(lvl.chainId);
    }

    function _settle(LevelRecord storage lvl, uint256 levelId) private {
        (uint256[] memory included, uint256[] memory allocations, uint256 netPotWei, uint256 remainderWei) =
            _allocations(lvl, levelId);
        lvl.settled = true;
        for (uint256 i; i < included.length; ++i) {
            _positions[included[i]].allocationWei = allocations[i];
            emit PositionAllocated(included[i], allocations[i]);
        }
        (,, uint256 terminalNumerator, uint256 terminalDenominator) = chainFinality(lvl.chainId);
        emit LevelSettled(levelId, terminalNumerator, terminalDenominator, netPotWei, remainderWei);
        if (remainderWei != 0) {
            _creditRemainder(_chains[lvl.chainId].poolId, remainderWei);
        }
    }

    function _creditRemainder(uint256 poolId, uint256 amountWei) private {
        IPoolBudgetCredit(poolBudgetLedger).credit{value: amountWei}(
            poolId, IPoolBudgetCredit.Inflow.AppealRoundingRemainder
        );
    }

    function _allocations(LevelRecord storage lvl, uint256 levelId)
        private
        view
        returns (uint256[] memory included, uint256[] memory allocations, uint256 netPotWei, uint256 remainderWei)
    {
        (,, uint256 terminalNumerator, uint256 terminalDenominator) = chainFinality(lvl.chainId);
        uint256[] storage admitted = _levelPositions[levelId];
        included = new uint256[](lvl.fullyFundedCount);
        uint256[] memory distances = new uint256[](included.length);
        uint256 next;
        for (uint256 i; i < admitted.length; ++i) {
            PositionRecord storage pos = _positions[admitted[i]];
            if (!_isFullyFunded(lvl, pos)) continue;
            included[next] = admitted[i];
            distances[next] = AppealMath.scaledDistance(
                pos.proposalHundredths, PROPOSAL_GRID, terminalNumerator, terminalDenominator
            );
            ++next;
        }
        netPotWei = _unspentPotWei(lvl) - lvl.contestFeeShareWei;
        (allocations, remainderWei) = AppealMath.inverseDistanceAllocations(netPotWei, distances);
    }

    function _unspentPotWei(LevelRecord storage lvl) private view returns (uint256) {
        return _grossPotWei(lvl) - lvl.randomnessWei;
    }

    function _grossPotWei(LevelRecord storage lvl) private view returns (uint256) {
        return uint256(lvl.fullyFundedCount) * lvl.positionTargetWei;
    }

    function _entitlement(ContributionRecord storage c) private view returns (EntitlementKind, uint256) {
        PositionRecord storage pos = _positions[c.positionId];
        LevelRecord storage lvl = _levels[pos.levelId];
        (LevelStatus status,) = _status(lvl);
        if (status == LevelStatus.Admitting || status == LevelStatus.AwaitingFundingOutcomes) {
            return (EntitlementKind.Locked, 0);
        }
        uint256 target = lvl.positionTargetWei;
        bool fullyFunded = _isFullyFunded(lvl, pos);
        if (fullyFunded && status == LevelStatus.CancelledUndrawn) {
            uint256 refundWei = _unspentPotWei(lvl) / lvl.fullyFundedCount;
            return (EntitlementKind.Refund, AppealMath.cumulativeShare(refundWei, c.intervalStart, c.amountWei, target));
        }
        bool contestedPosition = fullyFunded && _isContestedStatus(status);
        if (!contestedPosition) return (EntitlementKind.Refund, c.amountWei);
        if (status != LevelStatus.Adjudicated || !_isChainFinal(lvl.chainId)) return (EntitlementKind.Locked, 0);
        uint256 allocationWei = lvl.settled ? pos.allocationWei : _viewAllocation(lvl, pos.levelId, c.positionId);
        return (EntitlementKind.Payout, AppealMath.cumulativeShare(allocationWei, c.intervalStart, c.amountWei, target));
    }

    function _viewAllocation(LevelRecord storage lvl, uint256 levelId, uint256 positionId)
        private
        view
        returns (uint256)
    {
        (uint256[] memory included, uint256[] memory allocations,,) = _allocations(lvl, levelId);
        for (uint256 i; i < included.length; ++i) {
            if (included[i] == positionId) return allocations[i];
        }
        return 0;
    }

    function _collect(uint256 contributionId, bool capped) private returns (CollectionResult) {
        ContributionRecord storage c = _contributions[contributionId];
        if (!_isRecorded(c) || c.collected) return CollectionResult.NotCollectable;
        LevelRecord storage lvl = _levels[_positions[c.positionId].levelId];
        if (_isSettleable(lvl)) _settle(lvl, _positions[c.positionId].levelId);
        (EntitlementKind kind, uint256 amountWei) = _entitlement(c);
        if (kind == EntitlementKind.Locked) return CollectionResult.NotCollectable;
        c.collected = true;
        address receiver = receivingAddress(c.backer);
        if (amountWei != 0) {
            if (!PullPayment.tryPay(receiver, amountWei, capped)) {
                c.collected = false;
                emit CollectionFailed(contributionId, receiver, amountWei);
                return CollectionResult.Rejected;
            }
        }
        emit EntitlementCollected(contributionId, c.backer, receiver, kind, amountWei);
        return CollectionResult.Collected;
    }

    function _amountOwed(uint256 contributionId) private view returns (uint256 amountWei) {
        (, amountWei) = _entitlement(_contributions[contributionId]);
    }

    function _levelAwaitingRuling(uint256 levelId) private view returns (LevelRecord storage lvl) {
        lvl = _levels[levelId];
        (LevelStatus status,) = _status(lvl);
        if (status != LevelStatus.JuryActive) revert LevelNotAwaitingRuling(levelId);
    }

    function _existingLevel(uint256 levelId) private view returns (LevelRecord storage lvl) {
        lvl = _levels[levelId];
        if (lvl.chainId == 0) revert UnknownLevel(levelId);
    }

    function _existingContribution(uint256 contributionId) private view returns (ContributionRecord storage c) {
        c = _contributions[contributionId];
        if (!_isRecorded(c)) revert UnknownContribution(contributionId);
    }

    function _isRecorded(ContributionRecord storage c) private view returns (bool) {
        return c.positionId != 0;
    }

    function _send(address to, uint256 amountWei) private {
        if (!PullPayment.tryPay(to, amountWei, false)) revert TransferFailed(to, amountWei);
    }

    function _min(uint256 a, uint256 b) private pure returns (uint256) {
        return a < b ? a : b;
    }

    function _max64(uint64 a, uint64 b) private pure returns (uint64) {
        return a > b ? a : b;
    }
}
