// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Assignment, ReleaseTerms} from "../../src/release/IReleaseDirectory.sol";
import {noCaps} from "../../src/release/ISafeguards.sol";
import {ReleaseDirectory} from "../../src/release/ReleaseDirectory.sol";
import {Safeguards} from "../../src/release/Safeguards.sol";

address constant NOBODY = address(1);

/// @notice The real safeguards, neither paused nor stopped nor capped, for tests of a single module.
function uncappedSafeguards() returns (Safeguards) {
    return new Safeguards(openReleases(), new address[](0), noCaps());
}

/// @notice A release directory whose power lasts and is in nobody's hands.
function openReleases() returns (ReleaseDirectory) {
    ReleaseTerms memory terms =
        ReleaseTerms({owner: NOBODY, guardian: NOBODY, waitSeconds: 0, endsAt: type(uint256).max});
    return new ReleaseDirectory(terms, new Assignment[](0));
}
