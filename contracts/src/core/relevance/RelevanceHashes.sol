// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice Commitment and sealed leak-registration encodings, bound to the chain and the engine deployment.
library RelevanceHashes {
    bytes32 internal constant COMMITMENT_DOMAIN = keccak256("DecentralizedCuration.RelevanceCommitment.v1");
    bytes32 internal constant LEAK_SEAL_DOMAIN = keccak256("DecentralizedCuration.LeakSeal.v1");

    function commitment(address engine, uint256 roundId, address curator, uint16 reportThousandths, bytes32 salt)
        internal
        view
        returns (bytes32)
    {
        return
            keccak256(abi.encode(COMMITMENT_DOMAIN, block.chainid, engine, roundId, curator, reportThousandths, salt));
    }

    function leakSeal(
        address engine,
        uint256 roundId,
        address accused,
        address reporter,
        uint16 reportThousandths,
        bytes32 salt,
        bytes32 sealNonce
    ) internal view returns (bytes32) {
        return keccak256(
            abi.encode(
                LEAK_SEAL_DOMAIN, block.chainid, engine, roundId, accused, reporter, reportThousandths, salt, sealNonce
            )
        );
    }
}
