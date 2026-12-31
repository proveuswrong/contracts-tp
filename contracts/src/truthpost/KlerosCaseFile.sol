// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {
    ANYONE,
    Challenge,
    EvidenceItem,
    IChallengeManager,
    ReasonType
} from "../core/challenge/ChallengeManagerApi.sol";
import {Claim, IClaimRegistry, Revision} from "./ClaimRegistryApi.sol";
import {IPoolRegistry} from "./PoolRegistryApi.sol";
import {SafeText} from "./SafeText.sol";

struct CaseFile {
    string claimId;
    string challengeId;
    string reason;
    string policyURI;
    string claimURI;
    string evidence;
}

/// @notice What Kleros shows its jurors about a dispute, for the template in `fixtures/kleros`. `evidence` is a JSON
/// array; every other string belongs inside a JSON string. Read as UTF-8, nothing
/// the parties wrote can end or alter either.
contract KlerosCaseFile {
    uint256 public constant SHOWN_PER_GROUP = 20;

    IChallengeManager private immutable manager;
    IClaimRegistry private immutable claims;
    IPoolRegistry private immutable pools;

    constructor(address challengeManager, address claimRegistry, address poolRegistry) {
        manager = IChallengeManager(challengeManager);
        claims = IClaimRegistry(claimRegistry);
        pools = IPoolRegistry(poolRegistry);
    }

    /// @param court the adapter that opened the dispute at Kleros.
    function read(address court, uint256 externalDisputeId) external view returns (CaseFile memory file) {
        uint256 id = manager.challengeOf(court, externalDisputeId);
        Challenge memory c = manager.challenge(id);
        file.claimId = SafeText.decimal(c.claimId);
        file.challengeId = SafeText.decimal(id);
        file.reason = _reason(c.reasonType);
        file.policyURI = SafeText.ipfsPath(pools.pool(c.poolId).config.evidencePolicy.cid);
        file.claimURI = SafeText.ipfsPath(c.challengedManifestCid);
        file.evidence = _evidence(id, c);
    }

    function _reason(ReasonType reason) private pure returns (string memory) {
        if (reason == ReasonType.Debunking) return "The claim is false or misleading.";
        if (reason == ReasonType.NonFalsifiable) return "The claim cannot be proved wrong.";
        if (reason == ReasonType.ScopeViolation) return "The claim is outside the topic of its pool.";
        return "The claim breaks the claim template of its pool.";
    }

    function _evidence(uint256 id, Challenge memory c) private view returns (string memory list) {
        (Claim memory claim,) = claims.claim(c.claimId);
        address author = claim.author;
        list = string.concat("[", _item("Objection by the challenger", c.challengedProposition, c.counterEvidenceId));
        list = string.concat(
            list,
            _published(c, author),
            _beforehand(c),
            _submitted("Evidence from the challenger", id, c, c.challenger, author)
        );
        if (author != c.challenger) {
            list = string.concat(list, _submitted("Evidence from the author", id, c, author, author));
        }
        list = string.concat(list, _submitted("Evidence from someone else", id, c, ANYONE, author), "]");
    }

    function _published(Challenge memory c, address author) private view returns (string memory list) {
        Revision memory revision = claims.revision(c.claimId, c.challengedRevision);
        string[] memory records = revision.content.initialEvidenceCids;
        for (uint256 i; i < records.length && i < SHOWN_PER_GROUP; ++i) {
            list = string.concat(
                list, ",", _entry("Record published with the claim", "", records[i], author, revision.publishedAt)
            );
        }
        string memory article = revision.content.articleBodyCid;
        list = string.concat(
            list, ",", _entry("Article published with the claim", "", article, author, revision.publishedAt)
        );
    }

    function _beforehand(Challenge memory c) private view returns (string memory list) {
        uint256[] memory latest = manager.latestPreChallengeEvidence(c.claimId, c.challengedRevision, SHOWN_PER_GROUP);
        for (uint256 i = latest.length; i != 0; --i) {
            uint256 itemId = latest[i - 1];
            if (itemId > c.counterEvidenceId) continue;
            list = string.concat(list, ",", _item("Evidence from the author, before the challenge", "", itemId));
        }
    }

    function _submitted(string memory name, uint256 id, Challenge memory c, address submitter, address author)
        private
        view
        returns (string memory list)
    {
        uint256[] memory latest = manager.latestEvidence(id, submitter, SHOWN_PER_GROUP);
        for (uint256 i = latest.length; i != 0; --i) {
            uint256 itemId = latest[i - 1];
            address by = manager.evidenceItem(itemId).submittedBy;
            bool ofAnotherGroup = submitter == ANYONE && (by == author || by == c.challenger);
            if (ofAnotherGroup || itemId == c.counterEvidenceId) continue;
            list = string.concat(list, ",", _item(name, "", itemId));
        }
    }

    function _item(string memory name, string memory description, uint256 itemId) private view returns (string memory) {
        EvidenceItem memory item = manager.evidenceItem(itemId);
        return _entry(name, description, item.evidence.uriOrCid, item.submittedBy, item.submittedAt);
    }

    function _entry(
        string memory name,
        string memory description,
        string memory document,
        address sender,
        uint256 timestamp
    ) private pure returns (string memory) {
        string memory content = string.concat(
            '{"name":"',
            name,
            '","description":"',
            SafeText.json(description),
            '","fileURI":"',
            SafeText.ipfsPath(document)
        );
        return string.concat(
            content, '","sender":"', SafeText.hexadecimal(sender), '","timestamp":', SafeText.decimal(timestamp), "}"
        );
    }
}
