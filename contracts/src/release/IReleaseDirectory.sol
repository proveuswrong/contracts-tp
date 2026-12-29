// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice The code that one permanent address runs.
struct Assignment {
    address account;
    address code;
}

/// @notice Who may change code, how long a change waits after its announcement, and when the power ends at the latest.
struct ReleaseTerms {
    address owner;
    address guardian;
    uint256 waitSeconds;
    uint256 endsAt;
}

/// @notice Says which code every permanent address runs. The owner may change it until `endsAt` or until giving the
/// power up, whichever comes first. Nobody can extend or restore the power.
interface IReleaseDirectory {
    event CodeAssigned(address indexed account, address code);
    event ReleaseAnnounced(bytes32 indexed release, uint256 readyAt, Assignment[] changes);
    event ReleaseCancelled(bytes32 indexed release);
    event GuardianChanged(address guardian);
    event PowerEnded();

    error NotAllowed();
    error PowerIsOver();
    error InvalidTerms();
    error EmptyRelease();
    error UnsuitableCode(address code);
    error NotAnnounced();
    error StillWaiting();

    function codeOf(address account) external view returns (address);
    function owner() external view returns (address);
    /// @notice May cancel an announced release here.
    function guardian() external view returns (address);
    function waitSeconds() external view returns (uint256);
    function endsAt() external view returns (uint256);
    function powerActive() external view returns (bool);
    /// @notice When the power ended or, while it lasts, `endsAt`.
    function powerEndsAt() external view returns (uint256);
    function announced() external view returns (bytes32 release, uint256 readyAt);

    /// @notice Starts a release's waiting period, replacing an earlier announcement. Like `applyRelease`, reverts
    /// `UnsuitableCode` for code that is missing, replaceable or able to run other code in its own name.
    function announce(Assignment[] calldata changes) external;
    /// @notice Makes all changes of the announced release in one transaction, in the order given.
    function applyRelease(Assignment[] calldata changes) external;
    function cancelRelease() external;
    /// @notice Replaces the guardian at once. Only the owner may call it, and only while the power lasts.
    function setGuardian(address guardian) external;
    function endPower() external;
}
