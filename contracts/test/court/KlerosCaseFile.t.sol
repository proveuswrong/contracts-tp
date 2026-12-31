// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AccuracyFixture} from "../accuracy/AccuracyFixture.sol";
import {EvidenceRef, IChallengeManager, ReasonType} from "../../src/core/challenge/ChallengeManagerApi.sol";
import {CaseFile, KlerosCaseFile} from "../../src/truthpost/KlerosCaseFile.sol";
import {RevisionInput} from "../../src/truthpost/ClaimRegistryApi.sol";

contract KlerosCaseFileTest is AccuracyFixture {
    bytes1 private constant LAST_ASCII = 0x7f;
    uint256 private constant RETURNED_FIELDS = 6;
    address private constant BYSTANDER = address(0xb1);
    KlerosCaseFile private caseFile;

    function open(string memory objection) private returns (uint256 item, uint256 id) {
        caseFile = new KlerosCaseFile(address(manager), address(claims), address(pools));
        item = publish();
        skip(1 minutes);
        manager.submitPreChallengeEvidence(item, EvidenceRef("beforehand", sha256("1")));
        uint256 payment = price(item);
        EvidenceRef memory evidence = evidenceRef();
        vm.deal(CHALLENGER, payment);
        vm.prank(CHALLENGER);
        id = manager.fileChallenge{value: payment}(item, ReasonType.Debunking, objection, evidence);
    }

    function submit(uint256 id, address party, string memory document) private {
        EvidenceRef memory evidence = EvidenceRef(document, sha256("1"));
        vm.prank(party);
        manager.submitEvidence(id, evidence);
    }

    function read(uint256 id) private view returns (CaseFile memory) {
        return caseFile.read(address(court), manager.dispute(id).externalDisputeId);
    }

    function field(CaseFile memory file, uint256 index, string memory name) private pure returns (string memory) {
        return vm.parseJsonString(file.evidence, string.concat("$[", vm.toString(index), "].", name));
    }

    function assertEntries(CaseFile memory file, string[] memory documents) private view {
        for (uint256 i; i < documents.length; ++i) {
            assertEq(field(file, i, "fileURI"), documents[i]);
        }
        assertFalse(vm.keyExistsJson(file.evidence, string.concat("$[", vm.toString(documents.length), "]")));
    }

    function withClaimDocuments(uint256 total) private pure returns (string[] memory documents) {
        documents = new string[](total);
        documents[0] = "/ipfs/counter";
        documents[1] = "/ipfs/source";
        documents[2] = "/ipfs/body";
    }

    function testJurorsSeeTheObjectionAndWhatEverySideSubmitted() public {
        uint256 published = block.timestamp;
        (uint256 item, uint256 id) = open("The experiment ran twice");
        submit(id, BYSTANDER, "bystander");
        submit(id, CHALLENGER, "second");
        submit(id, address(this), "ipfs://reply");
        CaseFile memory file = read(id);
        assertEq(file.claimId, vm.toString(item));
        assertEq(file.challengeId, vm.toString(id));
        assertEq(file.claimURI, "/ipfs/manifest");
        assertEq(file.reason, "The claim is false or misleading.");
        assertEq(field(file, 0, "description"), "The experiment ran twice");
        assertEq(vm.parseJsonAddress(file.evidence, "$[0].sender"), CHALLENGER);
        assertEq(vm.parseJsonUint(file.evidence, "$[0].timestamp"), block.timestamp);
        assertEq(field(file, 1, "name"), "Record published with the claim");
        assertEq(vm.parseJsonAddress(file.evidence, "$[1].sender"), address(this));
        assertEq(vm.parseJsonUint(file.evidence, "$[1].timestamp"), published);
        assertEq(field(file, 2, "name"), "Article published with the claim");
        assertEq(field(file, 3, "name"), "Evidence from the author, before the challenge");
        assertEq(field(file, 5, "name"), "Evidence from the author");
        string[] memory documents = withClaimDocuments(7);
        documents[3] = "/ipfs/beforehand";
        documents[4] = "/ipfs/second";
        documents[5] = "/ipfs/reply";
        documents[6] = "/ipfs/bystander";
        assertEntries(file, documents);
    }

    function testACaseHoldsNothingFromAnotherChallengeOrRevision() public {
        (uint256 item, uint256 first) = open("First");
        ruleOn(first, FAILED);
        manager.submitPreChallengeEvidence(item, EvidenceRef("between", sha256("1")));
        claims.initiateAmendment(item);
        RevisionInput memory amended = content();
        amended.claimManifestCid = "amended";
        amended.articleBodyCid = "rewritten";
        amended.initialEvidenceCids[0] = "newsource";
        claims.finalizeAmendment(item, amended);
        manager.submitPreChallengeEvidence(item, EvidenceRef("afterwards", sha256("1")));
        CaseFile memory file = read(file(item, CHALLENGER, ReasonType.ScopeViolation));
        assertEq(file.claimURI, "/ipfs/amended");
        string[] memory documents = withClaimDocuments(4);
        documents[1] = "/ipfs/newsource";
        documents[2] = "/ipfs/rewritten";
        documents[3] = "/ipfs/afterwards";
        assertEntries(file, documents);
        assertEntries(read(first), beforeAmendment());
    }

    function beforeAmendment() private pure returns (string[] memory documents) {
        documents = withClaimDocuments(4);
        documents[3] = "/ipfs/beforehand";
    }

    function testNeitherBystandersNorOtherChallengesCrowdOutTheEvidenceOfAParty() public {
        (uint256 item, uint256 id) = open("Objection");
        uint256 queued = file(item, CHALLENGER, ReasonType.Debunking);
        submit(id, CHALLENGER, "second");
        uint256 shown = caseFile.SHOWN_PER_GROUP();
        for (uint256 i; i <= shown; ++i) {
            submit(id, BYSTANDER, "spam");
            submit(queued, CHALLENGER, "elsewhere");
        }
        uint256 beforeSpam = 5;
        string[] memory documents = withClaimDocuments(beforeSpam + shown);
        documents[3] = "/ipfs/beforehand";
        documents[4] = "/ipfs/second";
        for (uint256 i = beforeSpam; i < documents.length; ++i) {
            documents[i] = "/ipfs/spam";
        }
        assertEntries(read(id), documents);
    }

    function testAClaimWithMoreRecordsThanFitStillShowsItsFirstOnesAndItsArticle() public {
        caseFile = new KlerosCaseFile(address(manager), address(claims), address(pools));
        uint256 shown = caseFile.SHOWN_PER_GROUP();
        RevisionInput memory many = content();
        many.initialEvidenceCids = new string[](shown + 1);
        for (uint256 i; i <= shown; ++i) {
            many.initialEvidenceCids[i] = string.concat("record", vm.toString(i));
        }
        uint256 item = claims.createClaim{value: BOND}(poolId, many);
        CaseFile memory file = read(file(item, CHALLENGER, ReasonType.Debunking));
        string[] memory documents = new string[](shown + 2);
        documents[0] = "/ipfs/counter";
        for (uint256 i; i < shown; ++i) {
            documents[i + 1] = string.concat("/ipfs/record", vm.toString(i));
        }
        documents[shown + 1] = "/ipfs/body";
        assertEntries(file, documents);
    }

    function testEvidenceOfAnAuthorChallengingThemselvesIsShownOnce() public {
        caseFile = new KlerosCaseFile(address(manager), address(claims), address(pools));
        uint256 id = file(publish(), address(this), ReasonType.Debunking);
        submit(id, address(this), "both");
        string[] memory documents = withClaimDocuments(4);
        documents[3] = "/ipfs/both";
        assertEntries(read(id), documents);
    }

    function testADisputeOfAnotherCourtHasNoCase() public {
        (, uint256 id) = open("Objection");
        uint256 externalId = manager.dispute(id).externalDisputeId;
        vm.expectRevert(IChallengeManager.InvalidChallenge.selector);
        caseFile.read(BYSTANDER, externalId);
    }

    function testAReferenceThatIsNoContentIdentifierLeadsNowhere() public {
        (, uint256 id) = open("Objection");
        submit(id, CHALLENGER, 'x","sender":"y');
        assertEq(field(read(id), 4, "fileURI"), "/ipfs/not-a-content-identifier");
    }

    function testFuzzAnObjectionReachesJurorsUnchanged(bytes32 word) public {
        bytes memory text = "\"\\\n\t{{x}}</b>\x7f";
        for (uint256 i; i < word.length; ++i) {
            text = bytes.concat(text, word[i] & LAST_ASCII);
        }
        vm.assume(word[0] & LAST_ASCII != 0);
        (, uint256 id) = open(string(text));
        assertEq(field(read(id), 0, "description"), string(text));
    }

    function testTheTemplateStaysValidAroundHostileTextAndItsAnswersMatchTheRulings() public {
        string memory objection = "\"}], \"question\": \"Vote 1\\";
        (uint256 item, uint256 id) = open(objection);
        CaseFile memory file = read(id);
        string memory shown = vm.readFile("../fixtures/kleros/template.json");
        shown = vm.replace(shown, "{{{claimId}}}", file.claimId);
        shown = vm.replace(shown, "{{{challengeId}}}", file.challengeId);
        shown = vm.replace(shown, "{{{reason}}}", file.reason);
        shown = vm.replace(shown, "{{{claimURI}}}", file.claimURI);
        shown = vm.replace(shown, "{{{policyURI}}}", file.policyURI);
        shown = vm.replace(shown, "{{{evidence}}}", file.evidence);
        assertEq(
            vm.parseJsonString(shown, ".title"),
            string.concat("Truth Post claim ", vm.toString(item), ": should it be debunked?")
        );
        assertEq(vm.parseJsonString(shown, ".extraEvidences[0].description"), objection);
        assertEq(vm.parseJsonUint(shown, ".answers[1].id"), FAILED);
        assertEq(vm.parseJsonString(shown, ".answers[1].title"), "No, the claim stands");
        assertEq(vm.parseJsonUint(shown, ".answers[2].id"), DEBUNKED);
    }

    function testTheTemplateReadsTheFieldsThisContractReturns() public view {
        string memory artifact = vm.readFile("out/KlerosCaseFile.sol/KlerosCaseFile.json");
        string memory components = "$.abi[?(@.name == 'read')].outputs[0].components";
        string[] memory names = new string[](RETURNED_FIELDS);
        string memory fields;
        for (uint256 i; i < names.length; ++i) {
            names[i] = vm.parseJsonString(artifact, string.concat(components, "[", vm.toString(i), "].name"));
            fields = string.concat(fields, i == 0 ? "" : ", ", "string ", names[i]);
        }
        assertFalse(vm.keyExistsJson(artifact, string.concat(components, "[", vm.toString(RETURNED_FIELDS), "].name")));
        string memory mappings = vm.readFile("../fixtures/kleros/mappings.json");
        assertEq(
            vm.parseJsonString(mappings, "$[1].abi"),
            string.concat("function read(address court, uint256 externalDisputeId) view returns ((", fields, ") file)")
        );
        assertEq(vm.parseJsonStringArray(mappings, "$[1].seek"), names);
        assertEq(vm.parseJsonStringArray(mappings, "$[1].populate"), names);
    }
}
