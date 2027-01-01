// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {EthereumHistory} from "../../src/token/EthereumHistory.sol";
import {Faucet, FaucetTerms} from "../../src/token/Faucet.sol";
import {TruthToken} from "../../src/token/TruthToken.sol";

contract HistoryReader {
    function read(bytes32 root, uint256 lastBlock, address account, EthereumHistory.Moment calldata moment)
        external
        pure
        returns (uint256, uint256, uint256)
    {
        return EthereumHistory.read(root, lastBlock, account, moment);
    }
}

/// Runs on the recorded chains of `fixtures/ethereum/record.mjs`.
contract FaucetTest is Test {
    uint256 internal constant WORK_HASHES = 8;
    uint256 internal constant NEXT_DEPLOYMENT = 1;
    string internal chain;
    bytes32[] internal hashes;
    uint256 internal snapshot;
    uint256 internal firstSentBlock;
    uint256 internal key;
    address internal account;
    address internal receiver = makeAddr("receiver");
    TruthToken internal token;
    Faucet internal faucet;
    HistoryReader internal reader;

    function setUp() public {
        chain = vm.readFile("../fixtures/ethereum/local.json");
        hashes = vm.parseJsonBytes32Array(chain, ".blockHashes");
        snapshot = hashes.length - 1;
        firstSentBlock = vm.parseJsonUint(chain, ".firstSent.number");
        key = vm.parseJsonUint(chain, ".privateKey");
        account = vm.addr(key);
        faucet = deploy(snapshot, firstSentBlock);
        token = faucet.token();
        reader = new HistoryReader();
    }

    function deploy(uint256 snapshotBlock, uint256 ageBlock) internal returns (Faucet deployed) {
        address faucetAt = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + NEXT_DEPLOYMENT);
        TruthToken fresh = new TruthToken("Token", "TKN", faucetAt, address(0), makeAddr("pool keeper"));
        deployed = new Faucet(fresh, FaucetTerms(root(), snapshotBlock, ageBlock, WORK_HASHES));
        assertEq(address(deployed), faucetAt);
    }

    function root() internal view returns (bytes32) {
        bytes32[] memory level = hashes;
        while (level.length > 1) {
            level = parents(level);
        }
        return level[0];
    }

    function leastDepth(uint256 lastBlock) internal pure returns (uint256 depth) {
        while (lastBlock >> depth != 0) ++depth;
    }

    function parents(bytes32[] memory level) internal pure returns (bytes32[] memory above) {
        above = new bytes32[](level.length / 2);
        for (uint256 i; i < above.length; ++i) {
            above[i] = keccak256(abi.encodePacked(level[2 * i], level[2 * i + 1]));
        }
    }

    function moment(string memory name) internal view returns (EthereumHistory.Moment memory m) {
        string memory at = string.concat(".", name);
        m.header = vm.parseJsonBytes(chain, string.concat(at, ".header"));
        m.accountProof = vm.parseJsonBytesArray(chain, string.concat(at, ".accountProof"));
        uint256 position = vm.parseJsonUint(chain, string.concat(at, ".number"));
        bytes32[] memory level = hashes;
        m.blockProof = new bytes32[](leastDepth(snapshot));
        for (uint256 i; level.length > 1; ++i) {
            m.blockProof[i] = level[position ^ 1];
            level = parents(level);
            position /= 2;
        }
    }

    function moments(string memory first) internal view returns (EthereumHistory.Moment[] memory list) {
        list = new EthereumHistory.Moment[](1);
        list[0] = moment(first);
    }

    function moments(string memory first, string memory second)
        internal
        view
        returns (EthereumHistory.Moment[] memory list)
    {
        list = new EthereumHistory.Moment[](2);
        list[0] = moment(first);
        list[1] = moment(second);
    }

    function workFor(Faucet at, address worker, address to, bool enough) internal view returns (uint256 nonce) {
        while (at.isEnoughWork(worker, to, nonce) != enough) ++nonce;
    }

    function claim(Faucet at, address to, EthereumHistory.Moment[] memory list, bytes4 refusal) internal {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, at.claimDigest(to));
        uint256 work = workFor(at, account, to, true);
        if (refusal != 0) vm.expectRevert(refusal);
        at.claim(to, work, v, r, s, list);
    }

    function test_AnEligibleAccountGetsOneGrantForTheReceiverItNames() public {
        vm.expectEmit(address(faucet));
        emit Faucet.Claimed(account, receiver);
        claim(faucet, receiver, moments("firstSent", "tenSentWithOneEther"), 0);
        assertEq(token.balanceOf(receiver), 1e18);
        assertEq(token.claims(), 1);
        claim(faucet, makeAddr("another"), moments("firstSent", "tenSentWithOneEther"), Faucet.AlreadyClaimed.selector);
    }

    function test_TheBalanceMayComeFromAnotherBlockThanTheTransactions() public {
        EthereumHistory.Moment[] memory list = new EthereumHistory.Moment[](3);
        list[0] = moment("tenSentWithLess");
        list[1] = moment("nineSentWithOneEther");
        list[2] = moment("firstSent");
        claim(faucet, receiver, list, 0);
        assertTrue(faucet.claimed(account));
    }

    function test_OneBlockIsEnoughIfItMeetsEveryCondition() public {
        Faucet lenient = deploy(snapshot, snapshot);
        claim(lenient, receiver, moments("tenSentWithOneEther"), 0);
        assertEq(lenient.token().balanceOf(receiver), 1e18);
    }

    function test_EveryConditionIsNeededAtItsLimit() public {
        bytes4 refusal = Faucet.NotEligible.selector;
        claim(faucet, receiver, moments("unused", "tenSentWithOneEther"), refusal);
        claim(deploy(snapshot, firstSentBlock - 1), receiver, moments("firstSent", "tenSentWithOneEther"), refusal);
        claim(faucet, receiver, moments("firstSent", "nineSentWithOneEther"), refusal);
        claim(faucet, receiver, moments("firstSent", "tenSentWithLess"), refusal);
        claim(faucet, receiver, new EthereumHistory.Moment[](0), refusal);
    }

    function test_BlocksAfterTheSnapshotDoNotCount() public {
        claim(
            deploy(snapshot - 1, firstSentBlock),
            receiver,
            moments("firstSent", "tenSentWithOneEther"),
            EthereumHistory.UnknownBlock.selector
        );
    }

    function test_TermsWithoutWorkOrWithTheAgeAfterTheSnapshotAreRefused() public {
        vm.expectRevert(Faucet.InvalidTerms.selector);
        new Faucet(token, FaucetTerms(0, snapshot, snapshot, 0));
        vm.expectRevert(Faucet.InvalidTerms.selector);
        new Faucet(token, FaucetTerms(0, snapshot, snapshot + 1, WORK_HASHES));
    }

    function test_OnlyTheAccountNamesTheReceiver() public {
        EthereumHistory.Moment[] memory list = moments("firstSent", "tenSentWithOneEther");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, faucet.claimDigest(receiver));
        address thief = makeAddr("thief");
        address recovered = ecrecover(faucet.claimDigest(thief), v, r, s);
        uint256 work = workFor(faucet, recovered, thief, true);
        vm.expectRevert(EthereumHistory.BrokenAccountProof.selector);
        faucet.claim(thief, work, v, r, s, list);
        vm.expectRevert(Faucet.InvalidSignature.selector);
        faucet.claim(receiver, work, v, r, 0, list);
        vm.expectRevert(Faucet.NoReceiver.selector);
        faucet.claim(address(0), work, v, r, s, list);
    }

    function test_AClaimNeedsItsOwnWork() public {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, faucet.claimDigest(receiver));
        uint256 work = workFor(faucet, account, receiver, false);
        vm.expectRevert(Faucet.NotEnoughWork.selector);
        faucet.claim(receiver, work, v, r, s, moments("firstSent", "tenSentWithOneEther"));
    }

    function test_WalletsSignTheClaimAsTypedData() public view {
        string memory typed = string.concat(
            '{"types":{"EIP712Domain":[{"name":"name","type":"string"},{"name":"chainId","type":"uint256"},',
            '{"name":"verifyingContract","type":"address"}],"Claim":[{"name":"receiver","type":"address"}]},',
            '"primaryType":"Claim","domain":{"name":"Truth Post faucet","chainId":',
            vm.toString(block.chainid),
            ',"verifyingContract":"',
            vm.toString(address(faucet)),
            '"},"message":{"receiver":"',
            vm.toString(receiver),
            '"}}'
        );
        assertEq(faucet.claimDigest(receiver), vm.eip712HashTypedData(typed));
    }

    function test_ReadsAnEthereumAccountInBlocksOfDifferentForks() public view {
        string memory mainnet = vm.readFile("../fixtures/ethereum/mainnet.json");
        assertReads(mainnet, ".moments[0]");
        assertReads(mainnet, ".moments[1]");
        assertReads(mainnet, ".moments[2]");
    }

    /// The block and the account are Ethereum's; the tree around the block is made up.
    function assertReads(string memory mainnet, string memory at) internal view {
        uint256 lastBlock = 25_000_000;
        EthereumHistory.Moment memory m;
        m.header = vm.parseJsonBytes(mainnet, string.concat(at, ".header"));
        m.accountProof = vm.parseJsonBytesArray(mainnet, string.concat(at, ".accountProof"));
        m.blockProof = new bytes32[](leastDepth(lastBlock));
        uint256 number = vm.parseJsonUint(mainnet, string.concat(at, ".number"));
        bytes32 node = keccak256(m.header);
        for (uint256 i; i < m.blockProof.length; ++i) {
            bool isRight = number >> i & 1 == 1;
            node = keccak256(isRight ? abi.encodePacked(bytes32(0), node) : abi.encodePacked(node, bytes32(0)));
        }
        (uint256 blockNumber, uint256 nonce, uint256 balanceWei) =
            reader.read(node, lastBlock, vm.parseJsonAddress(mainnet, ".account"), m);
        assertEq(blockNumber, number);
        assertEq(nonce, vm.parseJsonUint(mainnet, string.concat(at, ".nonce")));
        assertEq(balanceWei, vm.parseJsonUint(mainnet, string.concat(at, ".balanceWei")));
    }

    function testFuzz_AnyChangedBitBreaksAProof(uint256 part, uint256 position, uint8 bit) public {
        EthereumHistory.Moment memory m = moment("tenSentWithOneEther");
        uint256 nodes = m.accountProof.length;
        part = bound(part, 0, nodes + m.blockProof.length);
        bytes1 flip = bytes1(uint8(1 << bit % 8));
        if (part < nodes) {
            bytes memory node = m.accountProof[part];
            node[position % node.length] ^= flip;
            vm.expectRevert(EthereumHistory.BrokenAccountProof.selector);
        } else if (part == nodes) {
            m.header[position % m.header.length] ^= flip;
            vm.expectRevert();
        } else {
            m.blockProof[part - nodes - 1] ^= bytes32(flip) >> 8 * (position % 32);
            vm.expectRevert(EthereumHistory.UnknownBlock.selector);
        }
        reader.read(root(), snapshot, account, m);
    }

    function test_AnAccountCannotUseTheProofOfOneWhoseKeyStartsAlike() public {
        uint256 sharedBits = 12;
        uint256 start = keyStart(account, sharedBits);
        uint160 impostor = 1;
        while (keyStart(address(impostor), sharedBits) != start) ++impostor;
        bytes32 blocksRoot = root();
        EthereumHistory.Moment memory m = moment("tenSentWithOneEther");
        vm.expectRevert(EthereumHistory.BrokenAccountProof.selector);
        reader.read(blocksRoot, snapshot, address(impostor), m);
    }

    function keyStart(address of_, uint256 bits) internal pure returns (uint256) {
        return uint256(keccak256(abi.encodePacked(of_))) >> 256 - bits;
    }

    function test_AProofNeedsAllItsParts() public {
        bytes32 blocksRoot = root();
        EthereumHistory.Moment memory m = moment("tenSentWithOneEther");
        bytes[] memory complete = m.accountProof;
        m.accountProof = new bytes[](complete.length - 1);
        for (uint256 i; i < m.accountProof.length; ++i) {
            m.accountProof[i] = complete[i];
        }
        vm.expectRevert(EthereumHistory.BrokenAccountProof.selector);
        reader.read(blocksRoot, snapshot, account, m);
        m.accountProof = complete;
        m.blockProof = new bytes32[](0);
        vm.expectRevert(EthereumHistory.UnknownBlock.selector);
        reader.read(keccak256(m.header), snapshot, account, m);
    }
}
