// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {EthereumHistory} from "./EthereumHistory.sol";
import {TruthToken} from "./TruthToken.sol";

/// @param blocksRoot The root of the tree `EthereumHistory` describes, over the hashes of all blocks up to the snapshot.
/// @param ageBlock The last block by which an eligible account had raised its nonce above zero.
/// @param workHashes How many hashes a claimer needs on average.
struct FaucetTerms {
    bytes32 blocksRoot;
    uint256 snapshotBlock;
    uint256 ageBlock;
    uint256 workHashes;
}

/// @notice Gives one grant of tokens to every Ethereum account that was old and active enough by the snapshot and had held
/// enough ether at some block until then. It has no owner and never closes. The owner of the account proves its past and signs who receives the tokens; anyone
/// may send the claim.
contract Faucet {
    /// @dev An account's nonce counts its transactions, and the delegations of https://eips.ethereum.org/EIPS/eip-7702.
    uint256 public constant MIN_NONCE = 10;
    uint256 public constant MIN_BALANCE_WEI = 1 ether;
    bytes32 public constant CLAIM_TYPEHASH = keccak256("Claim(address receiver)");
    bytes2 private constant TYPED_DATA_PREFIX = "\x19\x01";
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,uint256 chainId,address verifyingContract)");

    TruthToken public immutable token;
    bytes32 public immutable blocksRoot;
    uint256 public immutable snapshotBlock;
    uint256 public immutable ageBlock;
    uint256 public immutable workHashes;

    mapping(address => bool) public claimed;

    event Claimed(address indexed account, address indexed receiver);

    error InvalidTerms();
    error NoReceiver();
    error InvalidSignature();
    error AlreadyClaimed();
    error NotEnoughWork();
    error NotEligible();

    constructor(TruthToken token_, FaucetTerms memory terms) {
        if (terms.workHashes == 0 || terms.ageBlock > terms.snapshotBlock) revert InvalidTerms();
        token = token_;
        blocksRoot = terms.blocksRoot;
        snapshotBlock = terms.snapshotBlock;
        ageBlock = terms.ageBlock;
        workHashes = terms.workHashes;
    }

    /// @notice Creates the tokens for the account that signed `Claim(receiver)`.
    /// @param workNonce A number for which `isEnoughWork` holds.
    /// @param moments Blocks at which the account meets the conditions. One may meet several, since an account that has
    /// sent enough transactions at an earlier block has sent enough at the snapshot.
    function claim(
        address receiver,
        uint256 workNonce,
        uint8 v,
        bytes32 r,
        bytes32 s,
        EthereumHistory.Moment[] calldata moments
    ) external {
        if (receiver == address(0)) revert NoReceiver();
        address account = ecrecover(claimDigest(receiver), v, r, s);
        if (account == address(0)) revert InvalidSignature();
        if (claimed[account]) revert AlreadyClaimed();
        if (!isEnoughWork(account, receiver, workNonce)) revert NotEnoughWork();
        if (!_isEligible(account, moments)) revert NotEligible();
        claimed[account] = true;
        emit Claimed(account, receiver);
        token.createForClaim(receiver);
    }

    /// @notice What the account signs, as https://eips.ethereum.org/EIPS/eip-712 defines it.
    function claimDigest(address receiver) public view returns (bytes32) {
        bytes32 domain =
            keccak256(abi.encode(DOMAIN_TYPEHASH, keccak256(bytes("Truth Post faucet")), block.chainid, address(this)));
        return keccak256(abi.encodePacked(TYPED_DATA_PREFIX, domain, keccak256(abi.encode(CLAIM_TYPEHASH, receiver))));
    }

    function isEnoughWork(address account, address receiver, uint256 workNonce) public view returns (bool) {
        bytes32 work = keccak256(abi.encode(block.chainid, address(this), account, receiver, workNonce));
        return uint256(work) <= type(uint256).max / workHashes;
    }

    function _isEligible(address account, EthereumHistory.Moment[] calldata moments) private view returns (bool) {
        bool old;
        bool active;
        bool funded;
        for (uint256 i; i < moments.length; ++i) {
            (uint256 blockNumber, uint256 nonce, uint256 balanceWei) =
                EthereumHistory.read(blocksRoot, snapshotBlock, account, moments[i]);
            old = old || (blockNumber <= ageBlock && nonce != 0);
            active = active || nonce >= MIN_NONCE;
            funded = funded || balanceWei >= MIN_BALANCE_WEI;
        }
        return old && active && funded;
    }
}
