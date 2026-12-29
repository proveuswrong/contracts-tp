// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Assignment, ReleaseTerms} from "../../src/release/IReleaseDirectory.sol";
import {noCaps} from "../../src/release/ISafeguards.sol";
import {ReleaseDirectory} from "../../src/release/ReleaseDirectory.sol";
import {Safeguards} from "../../src/release/Safeguards.sol";

address constant NOBODY = address(1);

/// @notice The real safeguards, neither paused nor stopped nor capped, for tests of a single module.
function uncappedSafeguards(address token) returns (Safeguards) {
    ReleaseTerms memory terms =
        ReleaseTerms({owner: NOBODY, guardian: NOBODY, waitSeconds: 0, endsAt: type(uint256).max});
    ReleaseDirectory directory = new ReleaseDirectory(terms, new Assignment[](0));
    return new Safeguards(directory, new address[](0), token, address(0), noCaps());
}
