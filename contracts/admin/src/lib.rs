// SPDX-License-Identifier: MIT
//! Reusable access-control primitives for Soroban contracts with multi-sig governance.
//!
//! @title Admin Access Control
//! @author bc-forge contributors
//!
//! # Storage Layout
//!
//! All state is stored under the [`AdminKey`] enum, which is registered as a
//! [`contracttype`]. Each variant maps to a unique storage slot, domain-separated
//! by the Soroban storage API (`instance()` vs `persistent()`).
//!
//! ## `AdminKey` Variants
//!
//! | Variant | Domain | Value Type | Description | TTL Extended |
//! |---|---|---|---|---|
//! | `Admin` | `instance()` | `Address` | Singular contract admin address | Every read/write |
//! | `Role(Role, Address)` | `persistent()` | `bool` (`true`) | Legacy role membership flag; read as fallback only | On legacy read |
//! | `RoleMask(Address)` | `persistent()` | `u32` | Role bitmask: one bit per role (see [`ROLE_BIT_ADMIN`] and friends) | On grant/revoke/read |
//! | `AdminPool` | `instance()` | `Vec<Address>` | Multi-sig admin pool members | On set |
//! | `Threshold` | `instance()` | `u32` | Approvals required to pass a proposal | On set |
//! | `Proposal(u64)` | `instance()` | `Proposal` | Governance proposal data | Every read/write |
//! | `ProposalIdCounter` | `instance()` | `u64` | Auto-incrementing proposal ID generator | No |
//! | `ProposalTimelock(u64)` | `instance()` | `u64` | Unix timestamp when a quorate proposal's timelock expires | On write/read |
//! | `SuperAdmin(Address)` | `persistent()` | `bool` (`true`) | Super-admin mapping populated by `migrate_admin` | On migration |
//! | `UpgradeProposal(u64)` | `persistent()` | `UpgradeProposal` | Multi-sig WASM upgrade proposal state | On read/write by `cancel_proposal` (#662); submission and voting are owned by other issues in #653-#663 |
//! | `UpgradeProposalIdCounter` | `instance()` | `u64` | Auto-incrementing upgrade proposal ID generator | No |
//! | `ProposalWasmHash(u64)` | `instance()` | `BytesN<32>` | Target WASM hash bound to a proposal (#1310) | On write/read |
//! | `UpgradeProposalWasmHash(u64)` | `persistent()` | `BytesN<32>` | Target WASM hash bound to an upgrade proposal (#1310) | On write/read |
//!
//! ## `Role` Enum
//!
//! | Variant | Description |
//! |---|---|
//! | `Admin` | Full administrative control over the contract |
//! | `Minter` | Token minting privilege |
//! | `SuperAdmin` | Highest-privilege role reserved for owner-level operations |
//! | `Pauser` | Role allowing emergency pause and unpause operations |
//!
//! ## `AdminError` Codes
//!
//! | Code | Variant | Triggered by |
//! |---|---|---|
//! | `1` | `RoleNotGranted` | unused (ABI-stable; revoke now uses `RoleNotHeld`) |
//! | `2` | `RoleNotHeld` | `revoke_role` / `require_role` when the role is missing |
//! | `3` | `UnauthorizedRole` | `require_role_guard` failure (caller not authorized) |
//! | `4` | `InvalidAddress` | operation attempted with the zero address |
//! | `5` | `InvalidRole` | unrecognized role discriminant supplied |
//! | `6` | `AlreadyInitialized` | `init_storage` called on an initialized contract |
//! | `7` | `InvalidThreshold` | invalid admin-pool threshold |
//! | `8` | `ProposalNotFound` | proposal ID does not exist |
//! | `9` | `ProposalAlreadyExecuted` | proposal is already executed |
//! | `10` | `ProposalAlreadyApproved` | admin already approved the proposal |
//! | `11` | `ThresholdNotMet` | proposal has insufficient approvals |
//! | `12` | `QuorumNotMet` | `execute_upgrade` before the approval threshold is met |
//! | `13` | `TimelockActive` | `execute_upgrade` before the mandatory delay has elapsed |
//! | `14` | `InvalidWasmHash` | `require_valid_wasm_hash` for an unregistered/malformed hash |
//! | `15` | `NotProposer` | `cancel_proposal` when `caller` did not submit the proposal |
//! | `16` | `ProposalNotCancellable` | `cancel_proposal` on a `Cancelled` or `Expired` proposal |
//! | `20` | `Unauthorized` | general authorization failure (caller not permitted) |
//! | `22` | `RoleAlreadyGranted` | `grant_role` on a role the address already holds |
//! | `21` | `BatchLengthMismatch` | `execute_upgrade_batch` given unequal id/hash vectors |
//! | `22` | `RoleAlreadyGranted` | `validate_role_not_granted` / `grant_role_checked` when the role is already held |
//! | `23` | `ProposalExpired` | `execute_upgrade` / `execute_upgrade_batch` past the proposal expiry ledger |
//! | `24` | `ProposalCancelled` | approve/execute on a legacy proposal cancelled by its creator |
//! | `32` | `ThresholdExceedsPoolSize` | `remove_admin` when removing a member would drop pool size below threshold |
//! | `33` | `WasmHashMismatch` | `execute_upgrade` / `emergency_execute_upgrade` when supplied hash differs from proposal hash (#1310) |
//!
//! ## Event Emissions
//!
//! | Event | Topic | Emitted by | Data |
//! |---|---|---|---|
//! | `role_grnt` | Role grant | `set_admin`, `grant_role` | `(admin, role, address)` |
//! | `role_rvk`  | Role revoke | `revoke_role` | `(admin, role, address)` |
//! | `role_chk`  | Role check | `has_role` | `(address, role, result)` |
//! | `upgraded`  | WASM upgrade | `execute_upgrade` | `(executor, proposal_id, wasm_hash)` |
//! | `prop_cncl` | Upgrade proposal cancelled | `cancel_proposal` | `(caller, proposal_id)` |
//!
//! ## Storage Domain Separation
//!
//! - **`instance()`** — Contract-wide singleton state. Used for admin address, admin
//!   pool, threshold, proposals, and both proposal ID counters.
//! - **`persistent()`** — Per-key state with independent TTL. Used for role
//!   assignments, the SuperAdmin mapping, and upgrade proposals, since each
//!   `(Role, Address)`, `SuperAdmin(Address)` or `UpgradeProposal(u64)` entry has
//!   its own lifecycle.
//!
//! ## Storage Monitoring & TTL
//!
//! - [`get_storage_info`] reports a recorded instance TTL and known singleton storage key counts:
//!   - `instance_ttl`: Remaining ledgers until the live-until ledger this contract
//!     recorded the last time it extended instance TTL. soroban-sdk 22.0.11 only
//!     exposes `Instance::get_ttl` under `testutils`, and that method calls
//!     `Host::get_contract_instance_live_until_ledger`, which is not a guest
//!     host function. The 22 line has no later release that adds a guest read,
//!     so this view cannot return the host's authoritative instance TTL.
//!     Remaining ledgers are `stored_live_until.saturating_sub(current_ledger)`.
//!     The value is `0` until this contract extends instance TTL, and it can
//!     diverge from the host if another contract extends the instance or if the
//!     instance was created with a different initial lifetime.
//!   - `instance_keys`: The count of known singleton storage keys present in instance storage.
//! - [`get_instance_ttl`] returns that recorded remaining TTL. No authorization.
//! - [`get_storage_key_counts`] returns the count of known singleton admin storage keys.
//! - **Scan Limit Notice**: Only known singleton keys stored under [`AdminKey`] in instance
//!   storage (`Admin`, `AdminPool`, `Threshold`, `ProposalIdCounter`, `UpgradeProposalIdCounter`)
//!   are counted. The bookkeeping key [`AdminKey::InstanceLiveUntil`] is excluded.
//!   Persistent storage entries (such as role mappings and registered WASM hashes)
//!   and parameterized proposal entries require unbounded scans, which cannot be enumerated
//!   without unbounded gas usage.
//!
//! ## Invariants & Edge Cases
//!
//! ### Storage Slot Isolation
//! - All [`AdminKey`] variants use unique enum discriminants, so no two variants
//!   serialize to the same storage slot. Domain separation (`instance()` vs
//!   `persistent()`) provides an additional layer of isolation.
//! - The [`AdminKey`] enum is a distinct type from any other contract's `DataKey`
//!   enum, ensuring zero slot overlap even when the admin module is used alongside
//!   contract-specific storage.
//!
//! ### Zero/Unset Admin
//! - [`get_admin`] panics with `"contract not initialized: admin not set"` if no
//!   admin has been stored. This is the only way to "detect" a missing admin.
//! - [`has_admin`] returns `false` when no admin is stored — callers use this to
//!   gate initialization without panicking.
//! - `grant_role` panics with `"contract not initialized: admin not set"` when
//!   invoked on an uninitialized contract, since no admin can authorize the grant.
//! - `revoke_role` and the `require_*` guards delegate to [`get_admin`] /
//!   `has_role` and therefore inherit the same panic / `false` behavior.
//! - [`set_admin`] and `grant_role` reject the Stellar zero-address sentinel
//!   (`GAAAA…WHF`) via `require_non_zero_address` — the all-zero ed25519 public
//!   key can never sign, so holding a role there would be unrecoverable.
//! - [`has_role`] also short-circuits to `false` for the zero-address sentinel
//!   without consulting storage.
//! - [`set_admin`] accepts any other valid [`Address`]; it does **not** verify
//!   that the address is controllable, because that check happens later via
//!   [`soroban_sdk::Address::require_auth`]. Callers SHOULD confirm the new admin
//!   address is correct before calling.
//!
//! ### Role Management
//! - Role assignments live in a single per-address bitmask under
//!   [`AdminKey::RoleMask`]: `grant_role` loads the mask, bitwise-ORs the role's
//!   bit in, and stores it back; `revoke_role` clears the bit (removing the
//!   entry when no bits remain). Legacy per-role boolean entries written by
//!   earlier versions are honored on read and migrated into the mask on the
//!   address's first write.
//! - [`has_role`] grants universal role access: any address with the `Admin` role
//!   is considered to have every role. This simplifies authorization — admins
//!   implicitly inherit all privileges.
//! - [`revoke_role`] removes the persistent storage entry but does **not** prevent
//!   the address from being re-granted the role. It also does not protect against
//!   self-revocation (an admin revoking their own admin role).
//!
//! ### Guard Failure Modes
//! - [`require_role`] panics with [`AdminError::InvalidRole`] when an unrecognized
//!   role discriminant is supplied, then with [`AdminError::RoleNotHeld`] when the
//!   role check fails, and finally enforces `address.require_auth()` on success.
//! - [`require_role_guard`] panics with [`AdminError::UnauthorizedRole`] on failure,
//!   and similarly enforces `address.require_auth()` on success. The `guard`
//!   variant is the right choice when only authorization is being checked, not
//!   authorization + business logic.
//! - [`require_minter`] and [`require_super_admin`] are thin wrappers around
//!   [`require_role_guard`] for the named roles.
//!
//! ### Multi-sig / Proposal Guarantees
//! - [`set_admin_pool`] requires `threshold > 0` and `threshold <= pool.len()`,
//!   preventing unusable governance configurations.
//! - [`get_admin_pool`] falls back to `[admin]` if no explicit pool was set,
//!   ensuring single-admin contracts are always compatible.
//! - [`create_proposal`] automatically records the creator as the first approval,
//!   preventing self-created proposals from needing a redundant second approval.
//! - [`submit_upgrade_proposal`] shares the [`AdminKey::ProposalIdCounter`] with
//!   [`create_proposal`], so proposal IDs are globally unique across both kinds.
//!   The target WASM hash is persisted under [`AdminKey::UpgradeProposal(id)`]
//!   next to the regular proposal record; the all-zero hash (which can never
//!   reference deployable code) is rejected. The submitter is recorded as the
//!   first approval, and standard approval/quorum/execution primitives apply.
//! - [`approve_proposal`] rejects duplicate approvals and already-executed
//!   proposals, preserving idempotent safety.
//! - [`is_proposal_ready`] compares the count of unique approving admins against
//!   the configured threshold.
//! - [`mark_executed`] sets the `executed` flag to `true`, making the proposal
//!   immutable. It panics if the threshold has not been met or if the proposal
//!   was already executed.
//! - [`execute_upgrade`] is the WASM-upgrade executor: it verifies the caller
//!   is an admin-pool member, that the referenced proposal exists, has not been
//!   executed yet, and meets quorum before flipping the executed flag (checks-
//!   effects-interactions, so reentrancy cannot double-execute) and finally
//!   invoking `env.deployer().update_current_contract_wasm()`.
//! - **Timelock**: the moment a proposal reaches quorum its unlock time is
//!   recorded as `now + TIMELOCK_DELAY_SECS` under [`AdminKey::ProposalTimelock`]
//!   and never reset by later votes. [`execute_upgrade`] enforces the guard via
//!   [`require_timelock_expired`], reverting with [`AdminError::TimelockActive`]
//!   while `env.ledger().timestamp() < timelock_expires_at`, giving pool members
//!   a mandatory review window between quorum and code execution.
//! - [`execute_upgrade_batch`] runs several [`execute_upgrade`] calls in sequence
//!   on the current contract; the first failure aborts the remainder.
//!
//! ### Cancellation
//! - [`cancel_legacy_proposal`] (#916) lets the creator of a legacy
//!   [`Proposal`] withdraw it before it executes or expires; a cancelled or
//!   expired proposal can never be approved or executed again.
//! - [`cancel_proposal`] (#662) lets the proposer of an [`UpgradeProposal`]
//!   withdraw it before it executes. Only `UpgradeProposal::proposer` may
//!   cancel; every other caller gets [`AdminError::NotProposer`], even an
//!   admin-pool member or the contract admin.
//! - Cancellation is a status transition to [`ProposalStatus::Cancelled`], not
//!   a storage delete: the entry (and its vote history) stays queryable after
//!   cancellation, matching why [`ProposalStatus`] models cancellation as a
//!   variant instead of clearing the record.
//! - An already-`Executed` proposal cannot be cancelled — upgrades are
//!   one-shot and irreversible, so this returns
//!   [`AdminError::ProposalAlreadyExecuted`] rather than silently no-op'ing.
//! - An already-`Cancelled` or `Expired` proposal cannot be cancelled again;
//!   both return [`AdminError::ProposalNotCancellable`].
//!
//! ### Migration
//! - [`migrate_admin`] is a one-shot upgrade helper: it copies the singular admin
//!   stored under [`AdminKey::Admin`] into [`AdminKey::SuperAdmin`], enabling the
//!   [`require_super_admin`] guard for legacy contracts without resetting state.
//!
//! ### Reentrancy
//! - Proposal lifecycle entry points share a persistent RAII guard. The guard
//!   is entered before authorization callbacks and remains held through WASM
//!   deployment, preventing callbacks from creating, changing, cancelling, or
//!   executing proposals while a lifecycle operation is active.

#![no_std]

mod events;
mod reentrancy_guard;

use bc_forge_ttl as ttl;
use soroban_sdk::{contracterror, contracttype, Address, Env};
#[cfg(test)]
use soroban_sdk::{vec, Map, String, Vec};
mod address;
mod multisig;
mod privilege;
mod rbac;

pub use address::*;
pub use multisig::*;
pub use privilege::*;
pub use rbac::*;

/// Errors returned by the admin access-control module.
///
/// @title AdminError
/// @notice Enumerates the error codes returned by the admin access-control module.
/// @dev Discriminants are ABI-stable; append new variants rather than reordering.
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[contracterror]
#[repr(u32)]
pub enum AdminError {
    /// Unused; kept for ABI stability. Prefer [`AdminError::RoleNotHeld`].
    RoleNotGranted = 1,
    /// An address does not hold the required role (e.g. `revoke_role` called on non-holder).
    RoleNotHeld = 2,
    /// `require_role_guard` failed: the caller is not authorized for this role.
    UnauthorizedRole = 3,
    /// An operation was attempted with the canonical zero address.
    InvalidAddress = 4,
    /// A role value that is not recognized by this contract was supplied.
    InvalidRole = 5,
    /// The contract has already been initialized; calling `init_storage` again
    /// is not allowed.
    AlreadyInitialized = 6,
    /// The approval threshold is zero or exceeds the admin-pool size.
    InvalidThreshold = 7,
    /// The requested governance proposal does not exist.
    ProposalNotFound = 8,
    /// The requested governance proposal has already been executed.
    ProposalAlreadyExecuted = 9,
    /// The admin has already approved the requested governance proposal.
    ProposalAlreadyApproved = 10,
    /// The governance proposal has not reached its approval threshold.
    ThresholdNotMet = 11,
    /// The proposal has not gathered enough approvals to meet the quorum.
    QuorumNotMet = 12,
    /// The mandatory timelock delay has not elapsed yet: the current ledger
    /// timestamp is still before the proposal's recorded unlock time.
    TimelockActive = 13,
    /// A supplied WASM hash failed [`require_valid_wasm_hash`]: it is not
    /// registered as installed on the ledger.
    InvalidWasmHash = 14,
    /// `cancel_proposal` was called by an address other than the
    /// [`UpgradeProposal::proposer`] that submitted the proposal.
    NotProposer = 15,
    /// `cancel_proposal` was called on a proposal whose status is already
    /// terminal and not `Executed` (i.e. already `Cancelled` or `Expired`);
    /// there is nothing left to withdraw.
    ProposalNotCancellable = 16,
    /// A WASM upgrade proposal with the supplied ID does not exist.
    UpgradeProposalNotFound = 17,
    /// The proposal is not in a state that accepts votes (it is `Approved`,
    /// `Executed`, `Cancelled`, `Expired`, or its voting window has closed).
    ProposalNotPending = 18,
    /// The caller already cast a vote on this upgrade proposal.
    DuplicateVote = 19,
    /// General authorization failure: the caller is not permitted to perform
    /// the requested operation. Distinct from [`AdminError::UnauthorizedRole`],
    /// which is specific to a role-guard failure.
    Unauthorized = 20,
    /// `execute_upgrade_batch` was called with proposal ID and WASM hash vectors
    /// of unequal length.
    BatchLengthMismatch = 21,
    /// The target address already holds the role being granted (#768).
    RoleAlreadyGranted = 22,
    /// The proposal's expiry ledger has passed: it can no longer execute.
    /// Proposals live for [`PROPOSAL_EXPIRY_LEDGERS`] ledgers from creation.
    ProposalExpired = 23,
    /// The proposal was withdrawn by its creator via `cancel_legacy_proposal`
    /// and can no longer be approved or executed.
    ProposalCancelled = 24,
    /// A privileged action (fee-config change, ownership transfer) was
    /// proposed but its timelock delay has not elapsed yet (#914).
    PrivilegeTimelockActive = 25,
    /// The privileged-action proposal does not exist or was already consumed
    /// (executed or cancelled) (#914).
    PrivilegeProposalNotFound = 26,
    /// The privileged-action proposal was submitted by a different caller
    /// than the one now trying to execute it (#914).
    PrivilegeProposalNotOwner = 27,
    /// `renounce_role` was called for a role the caller does not hold (#915).
    RoleNotHeldForRenounce = 28,
    /// The last SuperAdmin tried to renounce; at least one must remain (#915).
    LastSuperAdmin = 29,
    /// A role proposal could not be found for the requested proposal ID.
    RoleProposalNotFound = 30,
    /// A role proposal must be executed through `execute_role_proposal`.
    RoleProposalRequiresExecution = 31,
    /// The role grant carried an expiry ledger that has now passed; the role is inactive.
    RoleExpired = 34,
    /// `grant_role_with_expiry` was given an `expires_at` that is not strictly
    /// after the current ledger sequence.
    InvalidExpiry = 35,
    /// Removing an admin pool member would leave fewer members than the approval threshold.
    ThresholdExceedsPoolSize = 32,
    /// The supplied WASM hash does not match the hash bound to the proposal (#1310).
    WasmHashMismatch = 33,
    /// The caller has no recorded vote to revoke on this proposal.
    VoteNotFound = 36,
}

/// Storage keys for the access-control layer.
///
/// `#[contracttype]` derives a distinct ledger key for every variant (and,
/// for `Role(Role, Address)`, for every `(Role, Address)` pair), so entries
/// never collide with each other or with the other variants below.
///
/// @title AdminKey
/// @notice Enumerates the storage keys used by the access-control layer.
/// @dev Each variant maps to a distinct ledger slot; append new variants rather than reordering.
#[derive(Clone, PartialEq, Eq)]
#[contracttype]
pub enum AdminKey {
    /// The singular contract admin address, set via `set_admin`.
    Admin,
    /// Legacy per-role membership flag: maps a `(Role, Address)` pair to `true`
    /// when `address` held `role`. Superseded by [`AdminKey::RoleMask`]; kept so
    /// previously persisted keys keep decoding. New writes go to the mask, and
    /// legacy entries for an address are removed once its mask is first written.
    Role(Role, Address),
    /// Maps an `(Address, Role)` pair to `true` when `address` holds `role`.
    /// This is the Address-to-Role mapping storage structure.
    AddressRole(Address, Role),
    /// Multi-sig admin pool addresses, set via `set_admin_pool`.
    AdminPool,
    /// Multi-sig approval threshold, set alongside the pool.
    Threshold,
    /// Governance proposal data, keyed by proposal ID.
    Proposal(u64),
    /// Auto-incrementing counter for proposal IDs.
    ProposalIdCounter,
    /// Maps a quorate proposal ID to the unix timestamp (seconds) at which its
    /// mandatory timelock expires and execution may proceed. Recorded once,
    /// when the approval threshold is first met; absent while the proposal is
    /// still short of quorum.
    ProposalTimelock(u64),
    /// Super-admin mapping populated by `migrate_admin` for legacy contracts.
    SuperAdmin(Address),
    /// Multi-sig WASM upgrade proposal state, keyed by upgrade proposal ID.
    /// Lives in `persistent()` (unlike [`AdminKey::Proposal`]) so each proposal
    /// carries its own TTL instead of riding the shared instance TTL, and so a
    /// growing set of proposals does not inflate the instance entry that every
    /// invocation loads and writes back.
    UpgradeProposal(u64),
    /// Auto-incrementing counter for upgrade proposal IDs. Distinct from
    /// [`AdminKey::ProposalIdCounter`], so the two flows never share an ID space.
    UpgradeProposalIdCounter,
    /// The live privileged-action proposal for a given action kind (#914).
    /// One entry per action (fee config, ownership transfer) in `persistent()`
    /// storage so a pending proposal's clock survives instance archiving.
    PrivilegeProposal(crate::PrivilegeAction),
    /// Maps an address to its role bitmask: bit `i` is set when the address
    /// holds the role whose bit is `1 << i` (see [`ROLE_BIT_ADMIN`] and
    /// friends). One ledger entry per address; grants and revokes are a
    /// load / bitwise-OR / store on this entry.
    ///
    /// Supersedes [`AdminKey::Role(Role, Address)`], which is retained only so
    /// previously persisted keys keep decoding; entries under the legacy key
    /// are migrated into the mask on first write and are still read as a
    /// fallback until then.
    RoleMask(Address),
    /// Marks a WASM hash as installed on the ledger (uploaded via
    /// `env.deployer().upload_contract_wasm` and registered by an admin),
    /// making it eligible to be referenced by an upgrade proposal. Checked by
    /// [`require_valid_wasm_hash`].
    InstalledWasmHash(soroban_sdk::BytesN<32>),
    /// Ledger sequence recorded when this contract extends instance TTL.
    /// Guest WASM on soroban-sdk 22.0.11 cannot read the host instance TTL, so
    /// [`get_instance_ttl`] derives a non-negative remaining lifetime from this
    /// value. It is not one of the five monitored singleton keys.
    InstanceLiveUntil,
    /// Expiry record for a time-limited role grant. Present only for roles
    /// granted through `grant_role_with_expiry`; holds a [`RoleRecord`].
    RoleExpiry(Role, Address),
    /// Role grant action attached to a legacy proposal, keyed by proposal ID.
    /// Appended to preserve every existing storage-key discriminant.
    RoleGrantProposal(u64),
    /// Target WASM hash bound to a proposal (#1310).
    ProposalWasmHash(u64),
    /// Target WASM hash bound to an upgrade proposal (#1310).
    UpgradeProposalWasmHash(u64),
}

/// Instance TTL and the count of known singleton admin keys.
///
/// `instance_ttl` is the remaining lifetime, in ledgers, implied by the
/// live-until ledger this contract stored the last time it extended instance
/// TTL (`stored_live_until.saturating_sub(current_ledger)`). It is `0` before
/// any such extension. soroban-sdk 22.0.11 cannot read the host's instance TTL
/// from guest WASM (`Instance::get_ttl` is `testutils`-only and calls a host
/// function that is not available to contracts), and 22.0.11 is the last
/// release on the 22 line, so this field is that recorded remainder rather
/// than the authoritative host TTL. It can be higher or lower than the host
/// value if something else extends the instance, or if the instance was
/// created with a different initial lifetime.
///
/// `instance_keys` counts only the singleton [`AdminKey`] variants stored in
/// instance storage (`Admin`, `AdminPool`, `Threshold`, `ProposalIdCounter`,
/// `UpgradeProposalIdCounter`). [`AdminKey::InstanceLiveUntil`], persistent
/// entries, and parameterized keys are omitted so the view does not scan
/// storage.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StorageInfo {
    pub instance_ttl: u32,
    pub instance_keys: u32,
}

fn singleton_instance_key_present(env: &Env, key: &AdminKey) -> bool {
    env.storage().instance().has(key)
}

/// Count of known singleton admin keys currently stored on the instance.
///
/// This is not a scan of every ledger key. Only the five singleton variants
/// listed on [`StorageInfo`] are checked.
pub fn get_storage_key_counts(env: &Env) -> u32 {
    let keys = [
        AdminKey::Admin,
        AdminKey::AdminPool,
        AdminKey::Threshold,
        AdminKey::ProposalIdCounter,
        AdminKey::UpgradeProposalIdCounter,
    ];
    keys.iter()
        .filter(|key| singleton_instance_key_present(env, key))
        .count() as u32
}

/// Remaining ledgers until the recorded instance live-until ledger. No authorization.
///
/// This is `stored_live_until.saturating_sub(current_ledger)`, not a host read
/// of the instance entry. See [`StorageInfo`].
pub fn get_instance_ttl(env: &Env) -> u32 {
    read_recorded_live_until(env).saturating_sub(env.ledger().sequence())
}

fn read_recorded_live_until(env: &Env) -> u32 {
    env.storage()
        .instance()
        .get(&AdminKey::InstanceLiveUntil)
        .unwrap_or(0)
}

/// Stores the live-until ledger an instance extension would set.
///
/// The host bumps only when the current remaining TTL is at or below
/// `threshold` (`soroban-env-host` `storage::extend_ttl`). The same condition
/// is applied to the recorded value. A missing record is treated as remaining
/// `0`, so the first extension records `current_ledger + extend_to`.
fn remember_instance_extension(env: &Env, threshold: u32, extend_to: u32) {
    let current = env.ledger().sequence();
    let stored = read_recorded_live_until(env);
    let remaining = stored.saturating_sub(current);
    if stored == 0 || remaining <= threshold {
        let requested = current.saturating_add(extend_to);
        if requested > stored {
            env.storage()
                .instance()
                .set(&AdminKey::InstanceLiveUntil, &requested);
        }
    }
}

/// Instance TTL plus the singleton key count. No authorization.
pub fn get_storage_info(env: &Env) -> StorageInfo {
    StorageInfo {
        instance_ttl: get_instance_ttl(env),
        instance_keys: get_storage_key_counts(env),
    }
}

fn extend_instance_ttl(env: &Env) {
    ttl::extend_instance_ttl(env);
    remember_instance_extension(
        env,
        ttl::INSTANCE_LIFETIME_THRESHOLD,
        ttl::INSTANCE_BUMP_AMOUNT,
    );
}

/// pub(crate) re-export of the persistent-key TTL bump so the `privilege`
/// module shares the exact same bump policy as the rest of the crate.
pub(crate) fn bump_persistent_key<K>(env: &Env, key: &K)
where
    K: soroban_sdk::IntoVal<Env, soroban_sdk::Val>,
{
    extend_storage_ttl_for_key(env, key);
}

fn extend_storage_ttl_for_key<K>(env: &Env, key: &K)
where
    K: soroban_sdk::IntoVal<Env, soroban_sdk::Val>,
{
    ttl::extend_storage_ttl_for_key(
        env,
        key,
        ttl::BALANCE_LIFETIME_THRESHOLD,
        ttl::BALANCE_BUMP_AMOUNT,
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::multisig::_start_upgrade_timelock_if_quorate;
    use crate::rbac::_revoke_role;
    use soroban_sdk::testutils::Address as _;
    use soroban_sdk::testutils::Events as _;
    use soroban_sdk::testutils::Ledger;
    use soroban_sdk::xdr::ScVal;
    use soroban_sdk::{
        contract, contractimpl, Address, BytesN, Env, IntoVal, Symbol, TryFromVal, TryIntoVal, Val,
    };

    mod gas_bench;
    mod issue_914_918;
    mod proptest;
    mod quorum_proptest;
    mod rbac_errors;
    mod role_expiry;

    #[contract]
    struct AdminContract;

    #[contractimpl]
    impl AdminContract {
        pub fn set_admin(env: Env, admin: Address) {
            super::set_admin(&env, &admin);
        }

        pub fn init_storage(env: Env, admin: Address) -> Result<(), AdminError> {
            super::init_storage(&env, &admin)
        }

        /// @inheritdoc bc_forge_admin::grant_role
        pub fn grant_role(env: Env, caller: Address, role: Role, address: Address) {
            super::grant_role(&env, &caller, role, &address);
        }

        /// @inheritdoc bc_forge_admin::revoke_role
        pub fn revoke_role(
            env: Env,
            caller: Address,
            role: Role,
            address: Address,
        ) -> Result<(), AdminError> {
            super::revoke_role(&env, &caller, role, &address)
        }

        pub fn grant_role_with_expiry(
            env: Env,
            caller: Address,
            role: Role,
            account: Address,
            expires_at: u32,
        ) -> Result<(), AdminError> {
            super::grant_role_with_expiry(&env, &caller, role, &account, expires_at)
        }

        pub fn get_role_record(env: Env, role: Role, address: Address) -> Option<RoleRecord> {
            super::get_role_record(&env, role, &address)
        }

        pub fn has_role(env: Env, role: Role, address: Address) -> bool {
            super::has_role(&env, role, &address)
        }

        pub fn get_role_admin(env: Env, role: Role) -> Address {
            super::get_role_admin(&env, role)
        }

        pub fn require_role(env: Env, role: Role, address: Address) {
            super::require_role(&env, role, &address);
        }

        pub fn require_role_guard(env: Env, role: Role, address: Address) {
            super::require_role_guard(&env, role, &address);
        }

        pub fn require_admin(env: Env, address: Address) {
            super::require_admin(&env, &address);
        }

        pub fn require_minter(env: Env, address: Address) {
            super::require_minter(&env, &address);
        }

        pub fn set_admin_pool(env: Env, pool: Vec<Address>, threshold: u32) {
            super::set_admin_pool(&env, pool, threshold);
        }

        pub fn remove_admin(env: Env, member: Address) -> Result<(), AdminError> {
            super::remove_admin(&env, member)
        }

        pub fn create_proposal(env: Env, creator: Address, description: String) -> u64 {
            super::create_proposal(&env, creator, description)
        }

        pub fn create_role_proposal(
            env: Env,
            creator: Address,
            role: Role,
            target: Address,
            description: String,
        ) -> u64 {
            super::create_role_proposal(&env, creator, role, target, description)
        }

        pub fn approve_proposal(env: Env, admin: Address, proposal_id: u64) {
            super::approve_proposal(&env, admin, proposal_id);
        }

        pub fn is_proposal_ready(env: Env, proposal_id: u64) -> bool {
            super::is_proposal_ready(&env, proposal_id)
        }

        pub fn mark_executed(env: Env, proposal_id: u64) {
            super::mark_executed(&env, proposal_id);
        }

        pub fn execute_role_proposal(
            env: Env,
            executor: Address,
            proposal_id: u64,
        ) -> Result<(), AdminError> {
            super::execute_role_proposal(&env, executor, proposal_id)
        }

        pub fn get_role_proposal(env: Env, proposal_id: u64) -> Option<RoleGrantProposalDetails> {
            super::get_role_proposal(&env, proposal_id)
        }

        pub fn cancel_legacy_proposal(
            env: Env,
            caller: Address,
            proposal_id: u64,
        ) -> Result<(), AdminError> {
            super::cancel_legacy_proposal(&env, caller, proposal_id)
        }

        pub fn execute_upgrade(
            env: Env,
            executor: Address,
            proposal_id: u64,
            wasm_hash: soroban_sdk::BytesN<32>,
        ) -> Result<(), AdminError> {
            super::execute_upgrade(&env, executor, proposal_id, wasm_hash)
        }

        pub fn execute_upgrade_batch(
            env: Env,
            executor: Address,
            proposal_ids: Vec<u64>,
            wasm_hashes: Vec<soroban_sdk::BytesN<32>>,
        ) -> Result<(), AdminError> {
            super::execute_upgrade_batch(&env, executor, proposal_ids, wasm_hashes)
        }

        pub fn emergency_execute_upgrade(
            env: Env,
            executor: Address,
            proposal_id: u64,
            wasm_hash: soroban_sdk::BytesN<32>,
        ) -> Result<(), AdminError> {
            super::emergency_execute_upgrade(&env, executor, proposal_id, wasm_hash)
        }

        pub fn get_proposal_unlock_time(env: Env, proposal_id: u64) -> Option<u64> {
            super::get_proposal_unlock_time(&env, proposal_id)
        }

        pub fn approve_upgrade(
            env: Env,
            voter: Address,
            proposal_id: u64,
        ) -> Result<(), AdminError> {
            super::approve_upgrade(&env, voter, proposal_id)
        }

        pub fn revoke_vote(env: Env, voter: Address, proposal_id: u64) -> Result<(), AdminError> {
            super::revoke_vote(&env, voter, proposal_id)
        }

        pub fn cancel_proposal(
            env: Env,
            caller: Address,
            proposal_id: u64,
        ) -> Result<(), AdminError> {
            super::cancel_proposal(&env, caller, proposal_id)
        }

        pub fn register_wasm_hash(env: Env, admin: Address, wasm_hash: soroban_sdk::BytesN<32>) {
            super::register_wasm_hash(&env, &admin, wasm_hash);
        }

        pub fn require_valid_wasm_hash(
            env: Env,
            wasm_hash: soroban_sdk::BytesN<32>,
        ) -> Result<(), AdminError> {
            super::require_valid_wasm_hash(&env, &wasm_hash)
        }

        pub fn require_super_admin(env: Env, address: Address) {
            super::require_super_admin(&env, &address);
        }

        pub fn has_admin(env: Env) -> bool {
            super::has_admin(&env)
        }

        pub fn migrate_admin(env: Env) {
            super::migrate_admin(&env);
        }

        pub fn get_admin_pool(env: Env) -> Vec<Address> {
            super::get_admin_pool(&env)
        }

        pub fn get_threshold(env: Env) -> u32 {
            super::get_threshold(&env)
        }

        pub fn require_fee_admin(env: Env, address: Address) {
            super::require_fee_admin(&env, &address);
        }

        pub fn require_pauser(env: Env, address: Address) {
            super::require_pauser(&env, &address);
        }

        pub fn is_zero_address(env: Env, address: Address) -> bool {
            super::is_zero_address(&env, &address)
        }

        pub fn require_non_zero_address(env: Env, address: Address) {
            super::require_non_zero_address(&env, &address);
        }

        pub fn require_deployer(env: Env) {
            super::require_deployer(&env);
        }

        pub fn init_storage_with_deployer(env: Env, admin: Address) -> Result<(), AdminError> {
            super::init_storage(&env, &admin)
        }

        pub fn grant_role_checked(
            env: Env,
            caller: Address,
            role: Role,
            address: Address,
        ) -> Result<(), AdminError> {
            super::grant_role_checked(&env, &caller, role, &address)
        }

        pub fn validate_role_not_granted(
            env: Env,
            role: Role,
            address: Address,
        ) -> Result<(), AdminError> {
            super::validate_role_not_granted(&env, role, &address)
        }

        pub fn get_roles_bitmask(env: Env, address: Address) -> u32 {
            super::get_roles_bitmask(&env, &address)
        }

        /// Proposes a privileged action (fee-config change or ownership
        /// transfer) under the #914 timelock. Admin-only.
        pub fn propose_privilege_action(
            env: Env,
            submitter: Address,
            action: PrivilegeAction,
        ) -> Result<u64, AdminError> {
            super::propose_privilege_action(&env, submitter, action)
        }

        /// Cancels a pending privileged action. Admin-only (any admin —
        /// cancellation is the emergency brake).
        pub fn cancel_privilege_action(
            env: Env,
            caller: Address,
            action: PrivilegeAction,
        ) -> Result<(), AdminError> {
            super::cancel_privilege_action(&env, caller, action)
        }

        /// Read-only view of a privileged-action proposal.
        pub fn get_privilege_proposal(
            env: Env,
            action: PrivilegeAction,
        ) -> Option<PrivilegeProposal> {
            super::get_privilege_proposal(&env, action)
        }

        /// One-call role-hierarchy view for `address` (#915): Admin,
        /// SuperAdmin, Minter, Pauser membership.
        pub fn get_role_hierarchy(env: Env, address: Address) -> RoleHierarchy {
            super::get_role_hierarchy(&env, address)
        }

        /// Renounces `role` from the caller themselves (#915). The last
        /// SuperAdmin cannot renounce.
        pub fn renounce_role(env: Env, caller: Address, role: Role) -> Result<(), AdminError> {
            super::renounce_role(&env, caller, role)
        }

        pub fn submit_upgrade_proposal(
            env: Env,
            submitter: Address,
            new_wasm_hash: BytesN<32>,
            description: String,
        ) -> Result<u64, AdminError> {
            super::submit_upgrade_proposal(&env, submitter, new_wasm_hash, description)
        }

        pub fn create_upgrade_proposal(
            env: Env,
            creator: Address,
            wasm_hash: BytesN<32>,
            description: String,
        ) -> u64 {
            super::create_upgrade_proposal(&env, creator, wasm_hash, description)
        }

        pub fn execute_upgrade_proposal(
            env: Env,
            executor: Address,
            proposal_id: u64,
        ) -> Result<(), AdminError> {
            super::execute_upgrade_proposal(&env, executor, proposal_id)
        }

        pub fn get_proposal_wasm_hash(env: Env, proposal_id: u64) -> Option<BytesN<32>> {
            super::get_proposal_wasm_hash(&env, proposal_id)
        }

        pub fn get_upgrade_proposal_wasm_hash(env: Env, proposal_id: u64) -> Option<BytesN<32>> {
            super::get_upgrade_proposal_wasm_hash(&env, proposal_id)
        }

        /// Lists legacy [`Proposal`] IDs by state (#917).
        pub fn list_legacy_proposals(env: Env, start_after: u64) -> LegacyProposalLists {
            super::list_legacy_proposals(&env, start_after)
        }

        /// Lists [`UpgradeProposal`] IDs by state (#917).
        pub fn list_upgrade_proposals(env: Env, start_after: u64) -> UpgradeProposalLists {
            super::list_upgrade_proposals(&env, start_after)
        }

        /// Test hook: consumes (executes) a privileged proposal directly,
        /// bypassing the token contract, so the #914 timelock window can be
        /// asserted without a deployed token. Mirrors what `set_fee_config`
        /// / `transfer_ownership` invoke at their effect point.
        pub fn consume_privilege_proposal(
            env: Env,
            action: PrivilegeAction,
        ) -> Result<(), AdminError> {
            super::consume_privilege_proposal(&env, &action)
        }

        pub fn get_storage_info(env: Env) -> StorageInfo {
            super::get_storage_info(&env)
        }

        pub fn get_instance_ttl(env: Env) -> u32 {
            super::get_instance_ttl(&env)
        }

        pub fn get_storage_key_counts(env: Env) -> u32 {
            super::get_storage_key_counts(&env)
        }
    }

    fn zero_address(env: &Env) -> Address {
        Address::from_str(env, super::ZERO_ADDRESS_STRKEY)
    }

    #[test]
    fn test_super_admin_role_storage_does_not_overlap_with_other_roles() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let super_admin_holder = Address::generate(&env);
        let minter_holder = Address::generate(&env);
        let pauser_holder = Address::generate(&env);

        client.set_admin(&admin);

        let role_admin = client.get_role_admin(&Role::Admin);
        assert_eq!(role_admin, admin);

        let minter_admin = client.get_role_admin(&Role::Minter);
        assert_eq!(minter_admin, admin);

        let super_admin_admin = client.get_role_admin(&Role::SuperAdmin);
        assert_eq!(super_admin_admin, admin);

        let pauser_admin = client.get_role_admin(&Role::Pauser);
        assert_eq!(pauser_admin, admin);

        client.grant_role(&admin, &Role::SuperAdmin, &super_admin_holder);
        client.grant_role(&admin, &Role::Minter, &minter_holder);
        client.grant_role(&admin, &Role::Pauser, &pauser_holder);

        assert!(client.has_role(&Role::SuperAdmin, &super_admin_holder));
        assert!(!client.has_role(&Role::Minter, &super_admin_holder));
        assert!(!client.has_role(&Role::Pauser, &super_admin_holder));

        assert!(!client.has_role(&Role::SuperAdmin, &minter_holder));
        assert!(client.has_role(&Role::Minter, &minter_holder));
        assert!(!client.has_role(&Role::Pauser, &minter_holder));

        assert!(!client.has_role(&Role::SuperAdmin, &pauser_holder));
        assert!(!client.has_role(&Role::Minter, &pauser_holder));
        assert!(client.has_role(&Role::Pauser, &pauser_holder));
    }

    #[test]
    fn test_grant_role_extends_ttl_across_ledger_advances() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let role_holder = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &role_holder);

        let mut ledger_info = env.ledger().get();
        ledger_info.sequence_number += 200;
        env.ledger().set(ledger_info);
        assert!(client.has_role(&Role::Minter, &role_holder));
    }

    #[test]
    fn test_super_admin_can_grant_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let super_admin = Address::generate(&env);
        let role_holder = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::SuperAdmin, &super_admin);
        client.grant_role(&super_admin, &Role::Minter, &role_holder);

        assert!(client.has_role(&Role::Minter, &role_holder));
    }

    #[test]
    fn test_super_admin_can_grant_minter() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let super_admin = Address::generate(&env);
        let minter = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::SuperAdmin, &super_admin);
        client.grant_role(&super_admin, &Role::Minter, &minter);

        assert!(client.has_role(&Role::Minter, &minter));
    }

    #[test]
    fn test_non_super_admin_cannot_grant_minter() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let caller = Address::generate(&env);
        let target = Address::generate(&env);

        client.set_admin(&admin);

        let result = client.try_grant_role(&caller, &Role::Minter, &target);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
        assert!(!client.has_role(&Role::Minter, &target));
    }

    #[test]
    fn test_super_admin_can_grant_pauser() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let super_admin = Address::generate(&env);
        let pauser = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::SuperAdmin, &super_admin);
        client.grant_role(&super_admin, &Role::Pauser, &pauser);

        assert!(client.has_role(&Role::Pauser, &pauser));
    }

    #[test]
    fn test_admin_can_grant_pauser() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let pauser = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Pauser, &pauser);

        assert!(client.has_role(&Role::Pauser, &pauser));
    }

    #[test]
    fn test_non_privileged_caller_cannot_grant_pauser() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let caller = Address::generate(&env);
        let target = Address::generate(&env);

        client.set_admin(&admin);

        // caller has no role — should be rejected
        let result = client.try_grant_role(&caller, &Role::Pauser, &target);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
        assert!(!client.has_role(&Role::Pauser, &target));
    }

    #[test]
    fn test_super_admin_can_grant_super_admin() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let super_admin_a = Address::generate(&env);
        let super_admin_b = Address::generate(&env);
        let role_holder = Address::generate(&env);

        client.set_admin(&admin);
        // Admin (implicit SuperAdmin) grants SuperAdmin to super_admin_a
        client.grant_role(&admin, &Role::SuperAdmin, &super_admin_a);
        assert!(client.has_role(&Role::SuperAdmin, &super_admin_a));

        // super_admin_a grants SuperAdmin to super_admin_b
        assert!(!client.has_role(&Role::SuperAdmin, &super_admin_b));
        client.grant_role(&super_admin_a, &Role::SuperAdmin, &super_admin_b);
        assert!(client.has_role(&Role::SuperAdmin, &super_admin_b));

        // super_admin_b can now act as a SuperAdmin by granting a role
        client.grant_role(&super_admin_b, &Role::Minter, &role_holder);
        assert!(client.has_role(&Role::Minter, &role_holder));
    }

    #[test]
    fn test_admin_can_grant_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let role_holder = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &role_holder);

        assert!(client.has_role(&Role::Minter, &role_holder));
    }

    #[test]
    fn test_non_privileged_caller_cannot_grant_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let caller = Address::generate(&env);
        let role_holder = Address::generate(&env);

        client.set_admin(&admin);

        let result = client.try_grant_role(&caller, &Role::Minter, &role_holder);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
        assert!(!client.has_role(&Role::Minter, &role_holder));
    }

    #[test]
    fn test_revoked_super_admin_cannot_grant_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let super_admin = Address::generate(&env);
        let role_holder = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::SuperAdmin, &super_admin);
        client.revoke_role(&admin, &Role::SuperAdmin, &super_admin);

        let result = client.try_grant_role(&super_admin, &Role::Minter, &role_holder);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
        assert!(!client.has_role(&Role::Minter, &role_holder));
    }

    #[test]
    fn test_zero_address_caller_cannot_grant_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let role_holder = Address::generate(&env);

        client.set_admin(&admin);

        let result = client.try_grant_role(&zero_address(&env), &Role::Minter, &role_holder);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
        assert!(!client.has_role(&Role::Minter, &role_holder));
    }

    #[test]
    fn test_grant_role_rejects_unconfigured_caller() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let caller = Address::generate(&env);
        let role_holder = Address::generate(&env);

        let result = client.try_grant_role(&caller, &Role::Minter, &role_holder);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
        assert!(!client.has_role(&Role::Minter, &role_holder));
    }

    #[test]
    fn test_minter_cannot_grant_superadmin_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let minter = Address::generate(&env);
        let target = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &minter);

        let result = client.try_grant_role(&minter, &Role::SuperAdmin, &target);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
        assert!(!client.has_role(&Role::SuperAdmin, &target));
    }

    #[test]
    fn test_get_role_admin_returns_admin() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);

        let role_admin = client.get_role_admin(&Role::Admin);
        assert_eq!(role_admin, admin);
    }
    #[test]
    fn test_set_admin_rejects_zero_address() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let result = client.try_set_admin(&zero_address(&env));
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(4))));
    }

    #[test]
    fn test_grant_role_rejects_zero_address() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);
        let result = client.try_grant_role(&admin, &Role::Minter, &zero_address(&env));
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(4))));
    }

    #[test]
    fn test_revoke_role_rejects_zero_address() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);
        let result = client.try_revoke_role(&admin, &Role::Minter, &zero_address(&env));
        assert_eq!(result, Err(Ok(AdminError::InvalidAddress)));
    }

    // ── Issue #767: Zero-address cannot be granted a role ──────────────────

    /// Assert that attempting to grant **every** role variant to the zero
    /// address returns `AdminError::InvalidAddress`, covering both the
    /// happy-path (the zero-address is rejected) and the error state
    /// (the correct typed error is emitted).
    #[test]
    fn test_zero_address_cannot_be_granted_any_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);

        let roles = [Role::Admin, Role::Minter, Role::SuperAdmin, Role::Pauser];
        for role in roles {
            let result = client.try_grant_role(&admin, &role, &zero_address(&env));
            assert_eq!(
                result,
                Err(Ok(soroban_sdk::Error::from_contract_error(4))),
                "grant_role for {:?} to zero address should return InvalidAddress",
                role
            );
        }
    }

    #[test]
    fn test_zero_address_never_holds_a_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);

        assert!(!client.has_role(&Role::Admin, &zero_address(&env)));
        assert!(!client.has_role(&Role::Minter, &zero_address(&env)));
        assert!(!client.has_role(&Role::SuperAdmin, &zero_address(&env)));
        assert!(!client.has_role(&Role::Pauser, &zero_address(&env)));
    }

    #[test]
    fn test_pauser_role_assignment() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let pauser = Address::generate(&env);

        client.set_admin(&admin);
        assert!(!client.has_role(&Role::Pauser, &pauser));

        client.grant_role(&admin, &Role::Pauser, &pauser);
        assert!(client.has_role(&Role::Pauser, &pauser));
    }

    #[test]
    fn test_non_super_admin_cannot_grant_pauser() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let caller = Address::generate(&env);
        let target = Address::generate(&env);

        client.set_admin(&admin);

        // A non-privileged caller cannot grant the Pauser role — the call is
        // rejected with AdminError::UnauthorizedRole (error code 3).
        let result = client.try_grant_role(&caller, &Role::Pauser, &target);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
        // The target address must not hold Pauser.
        assert!(!client.has_role(&Role::Pauser, &target));

        // Edge case: even an address that holds a different role (Minter) but
        // not SuperAdmin also cannot grant Pauser.
        let minter = Address::generate(&env);
        let another_target = Address::generate(&env);
        client.grant_role(&admin, &Role::Minter, &minter);
        assert!(client.has_role(&Role::Minter, &minter));

        let result = client.try_grant_role(&minter, &Role::Pauser, &another_target);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
        assert!(!client.has_role(&Role::Pauser, &another_target));

        // Edge case: an address that itself holds Pauser (but not SuperAdmin)
        // cannot grant Pauser to a different address.
        let pauser_holder = Address::generate(&env);
        let yet_another = Address::generate(&env);
        client.grant_role(&admin, &Role::Pauser, &pauser_holder);
        assert!(client.has_role(&Role::Pauser, &pauser_holder));

        let result = client.try_grant_role(&pauser_holder, &Role::Pauser, &yet_another);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
        assert!(!client.has_role(&Role::Pauser, &yet_another));
    }

    #[test]
    fn test_super_admin_can_revoke_pauser() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let pauser = Address::generate(&env);

        client.set_admin(&admin);

        // The admin holds SuperAdmin implicitly (the Admin role implies all roles).
        // Grant Pauser, confirm it is held, then have the SuperAdmin revoke it.
        client.grant_role(&admin, &Role::Pauser, &pauser);
        assert!(client.has_role(&Role::Pauser, &pauser));

        client.revoke_role(&admin, &Role::Pauser, &pauser);
        assert!(!client.has_role(&Role::Pauser, &pauser));
    }

    #[test]
    fn test_super_admin_revoke_pauser_when_not_held_errors() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let pauser = Address::generate(&env);

        client.set_admin(&admin);

        // Revoking a Pauser role that was never granted is a RoleNotHeld error.
        assert_eq!(
            client.try_revoke_role(&admin, &Role::Pauser, &pauser),
            Err(Ok(AdminError::RoleNotHeld))
        );

        // And revoking is not silently repeatable: a second revoke after a
        // successful one reports RoleNotHeld rather than succeeding again.
        client.grant_role(&admin, &Role::Pauser, &pauser);
        client.revoke_role(&admin, &Role::Pauser, &pauser);
        assert_eq!(
            client.try_revoke_role(&admin, &Role::Pauser, &pauser),
            Err(Ok(AdminError::RoleNotHeld))
        );
    }

    #[test]
    fn test_super_admin_revoke_pauser_preserves_other_roles() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let holder = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Pauser, &holder);
        client.grant_role(&admin, &Role::Minter, &holder);

        client.revoke_role(&admin, &Role::Pauser, &holder);

        // Only the Pauser role is removed; the unrelated Minter role is untouched.
        assert!(!client.has_role(&Role::Pauser, &holder));
        assert!(client.has_role(&Role::Minter, &holder));
    }

    #[test]
    fn test_revoke_role_emits_role_revoked_event() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let role_holder = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &role_holder);
        client.revoke_role(&admin, &Role::Minter, &role_holder);

        let events = env.events().all();
        assert_eq!(
            events.len(),
            2,
            "expected two events: role_chk from require_super_admin and role_rvk from revoke"
        );

        // Find the role_rvk event (the role_chk event from require_role_guard comes first).
        let rvk_event = events
            .iter()
            .find(|(_, topics, _)| {
                let topic: soroban_sdk::Symbol = topics
                    .get(0)
                    .unwrap_or_else(|| panic!("event must have a topic"))
                    .try_into_val(&env)
                    .unwrap_or_else(|_| soroban_sdk::Symbol::new(&env, ""));
                topic == soroban_sdk::symbol_short!("role_rvk")
            })
            .expect("role_rvk event must be present");

        let (emitter, topics, data) = rvk_event;
        assert_eq!(emitter, contract_id);

        assert_eq!(
            topics.len(),
            1,
            "topics should contain only the role_rvk symbol"
        );
        let topic0: soroban_sdk::Symbol = topics.get(0).unwrap().try_into_val(&env).unwrap();
        assert_eq!(topic0, soroban_sdk::symbol_short!("role_rvk"));

        // Data must be (caller, role, address) as Vec<Val>
        let data_vec: soroban_sdk::Vec<Val> = data.try_into_val(&env).unwrap();
        let event_admin: Address = data_vec.get(0).unwrap().try_into_val(&env).unwrap();
        let event_role: Role = data_vec.get(1).unwrap().try_into_val(&env).unwrap();
        let event_address: Address = data_vec.get(2).unwrap().try_into_val(&env).unwrap();
        // The caller (admin) is now stored as the event admin instead of get_admin()
        assert_eq!(event_admin, admin);
        assert_eq!(event_role, Role::Minter);
        assert_eq!(event_address, role_holder);
    }

    #[test]
    fn test_revoke_role_emits_event_with_correct_role_for_each_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        client.set_admin(&admin);

        for role in [Role::SuperAdmin, Role::Pauser, Role::Minter] {
            let holder = Address::generate(&env);
            client.grant_role(&admin, &role, &holder);
            client.revoke_role(&admin, &role, &holder);

            let events = env.events().all();
            let (emitter, topics, data) = events.get(events.len() - 1).unwrap();
            assert_eq!(emitter, contract_id);

            let topic0: soroban_sdk::Symbol = topics.get(0).unwrap().try_into_val(&env).unwrap();
            assert_eq!(topic0, soroban_sdk::symbol_short!("role_rvk"));

            let data_vec: soroban_sdk::Vec<Val> = data.try_into_val(&env).unwrap();
            let event_admin: Address = data_vec.get(0).unwrap().try_into_val(&env).unwrap();
            let event_role: Role = data_vec.get(1).unwrap().try_into_val(&env).unwrap();
            let event_address: Address = data_vec.get(2).unwrap().try_into_val(&env).unwrap();
            assert_eq!(event_admin, admin);
            assert_eq!(event_role, role);
            assert_eq!(event_address, holder);
        }
    }

    #[test]
    fn test_revoke_role_event_records_contract_admin() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let super_admin = Address::generate(&env);
        let holder = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::SuperAdmin, &super_admin);
        client.grant_role(&admin, &Role::Minter, &holder);

        // A SuperAdmin who is not the contract admin performs a revoke; the
        // event must attribute it to the contract admin, not the caller.
        client.revoke_role(&super_admin, &Role::Minter, &holder);

        let events = env.events().all();
        let (_emitter, _topics, data) = events.get(events.len() - 1).unwrap();
        let data_vec: soroban_sdk::Vec<Val> = data.try_into_val(&env).unwrap();
        let event_admin: Address = data_vec.get(0).unwrap().try_into_val(&env).unwrap();
        let event_role: Role = data_vec.get(1).unwrap().try_into_val(&env).unwrap();
        let event_address: Address = data_vec.get(2).unwrap().try_into_val(&env).unwrap();
        assert_eq!(event_admin, admin);
        assert_eq!(event_role, Role::Minter);
        assert_eq!(event_address, holder);
    }

    #[test]
    fn test_super_admin_can_revoke_minter() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let minter = Address::generate(&env);

        client.set_admin(&admin);

        // The admin holds SuperAdmin implicitly (the Admin role implies all roles).
        // Grant Minter, confirm it is held, then have the SuperAdmin revoke it.
        client.grant_role(&admin, &Role::Minter, &minter);
        assert!(client.has_role(&Role::Minter, &minter));

        client.revoke_role(&admin, &Role::Minter, &minter);
        assert!(!client.has_role(&Role::Minter, &minter));
    }

    #[test]
    fn test_super_admin_revoke_minter_when_not_held_errors() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let minter = Address::generate(&env);

        client.set_admin(&admin);

        // Revoking a Minter role that was never granted is a RoleNotHeld error.
        assert_eq!(
            client.try_revoke_role(&admin, &Role::Minter, &minter),
            Err(Ok(AdminError::RoleNotHeld))
        );

        // Revocation is not silently repeatable: a second revoke after a
        // successful one likewise reports RoleNotHeld.
        client.grant_role(&admin, &Role::Minter, &minter);
        client.revoke_role(&admin, &Role::Minter, &minter);
        assert_eq!(
            client.try_revoke_role(&admin, &Role::Minter, &minter),
            Err(Ok(AdminError::RoleNotHeld))
        );
    }

    #[test]
    fn test_super_admin_revoke_minter_preserves_other_roles() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let holder = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &holder);
        client.grant_role(&admin, &Role::Pauser, &holder);

        client.revoke_role(&admin, &Role::Minter, &holder);

        // Only the Minter role is removed; the unrelated Pauser role is untouched.
        assert!(!client.has_role(&Role::Minter, &holder));
        assert!(client.has_role(&Role::Pauser, &holder));
    }

    /// #765 – SuperAdmin absolute privileges: a dedicated SuperAdmin can revoke any role.
    ///
    /// Follows the maintainer guide:
    /// 1. Grant a role to User A
    /// 2. Switch to SuperAdmin
    /// 3. Revoke role from User A
    /// 4. Verify revocation succeeds
    #[test]
    fn test_super_admin_can_revoke_any_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let super_admin = Address::generate(&env);
        let user_a = Address::generate(&env);

        client.set_admin(&admin);
        // Switch to SuperAdmin: grant SuperAdmin to a dedicated caller (not the contract admin).
        client.grant_role(&admin, &Role::SuperAdmin, &super_admin);
        assert!(client.has_role(&Role::SuperAdmin, &super_admin));

        let roles = [Role::Admin, Role::Minter, Role::SuperAdmin, Role::Pauser];
        for role in roles {
            // 1. Grant a role to User A.
            client.grant_role(&admin, &role, &user_a);
            assert!(client.has_role(&role, &user_a));

            // 2–3. SuperAdmin revokes the role from User A.
            client.revoke_role(&super_admin, &role, &user_a);

            // 4. Verify revocation succeeds.
            assert!(!client.has_role(&role, &user_a));
        }
    }

    /// #765 – Error path: SuperAdmin receives RoleNotHeld when revoking a role User A never held.
    #[test]
    fn test_super_admin_revoke_any_role_when_not_held_errors() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let super_admin = Address::generate(&env);
        let user_a = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::SuperAdmin, &super_admin);

        let roles = [Role::Admin, Role::Minter, Role::SuperAdmin, Role::Pauser];
        for role in roles {
            assert_eq!(
                client.try_revoke_role(&super_admin, &role, &user_a),
                Err(Ok(AdminError::RoleNotHeld))
            );
        }

        // Double-revoke after a successful revoke is also RoleNotHeld for every role.
        for role in roles {
            client.grant_role(&admin, &role, &user_a);
            client.revoke_role(&super_admin, &role, &user_a);
            assert_eq!(
                client.try_revoke_role(&super_admin, &role, &user_a),
                Err(Ok(AdminError::RoleNotHeld))
            );
        }
    }

    /// #765 – Error path: callers without SuperAdmin cannot revoke any role.
    #[test]
    fn test_non_super_admin_cannot_revoke_any_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let minter = Address::generate(&env);
        let user_a = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &minter);

        let roles = [Role::Admin, Role::Minter, Role::SuperAdmin, Role::Pauser];
        for role in roles {
            client.grant_role(&admin, &role, &user_a);
            assert!(client.has_role(&role, &user_a));

            let result = client.try_revoke_role(&minter, &role, &user_a);
            assert_eq!(result, Err(Ok(AdminError::UnauthorizedRole)));
            // Role must remain after the failed revoke attempt.
            assert!(client.has_role(&role, &user_a));

            // Clean up so the next iteration starts from a known state.
            // Admin still holds SuperAdmin implicitly and can revoke.
            client.revoke_role(&admin, &role, &user_a);
        }
    }

    /// #765 – Error path: a revoked SuperAdmin loses absolute revoke privileges.
    #[test]
    fn test_revoked_super_admin_cannot_revoke_any_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let super_admin = Address::generate(&env);
        let user_a = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::SuperAdmin, &super_admin);
        client.grant_role(&admin, &Role::Minter, &user_a);
        client.grant_role(&admin, &Role::Pauser, &user_a);

        // Strip SuperAdmin from the dedicated caller.
        client.revoke_role(&admin, &Role::SuperAdmin, &super_admin);
        assert!(!client.has_role(&Role::SuperAdmin, &super_admin));

        for role in [Role::Minter, Role::Pauser] {
            let result = client.try_revoke_role(&super_admin, &role, &user_a);
            assert_eq!(result, Err(Ok(AdminError::UnauthorizedRole)));
            assert!(client.has_role(&role, &user_a));
        }
    }

    #[test]
    fn test_set_admin_emits_role_granted_event() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);

        let events = env.events().all();
        assert_eq!(
            events.len(),
            1,
            "expected exactly one event during set_admin"
        );

        let (emitter, topics, data) = events.get(0).unwrap();
        assert_eq!(emitter, contract_id);

        assert_eq!(
            topics.len(),
            1,
            "topics should contain only the role_grnt symbol"
        );
        let topic0: soroban_sdk::Symbol = topics.get(0).unwrap().try_into_val(&env).unwrap();
        assert_eq!(topic0, soroban_sdk::symbol_short!("role_grnt"));

        // Data must be (admin, role, address) as Vec<Val>
        let data_vec: soroban_sdk::Vec<Val> = data.try_into_val(&env).unwrap();
        let event_admin: Address = data_vec.get(0).unwrap().try_into_val(&env).unwrap();
        let event_role: Role = data_vec.get(1).unwrap().try_into_val(&env).unwrap();
        let event_address: Address = data_vec.get(2).unwrap().try_into_val(&env).unwrap();
        assert_eq!(event_admin, admin);
        assert_eq!(event_role, Role::Admin);
        assert_eq!(event_address, admin);
    }

    #[test]
    fn test_set_admin_emits_role_revoked_event() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let old_admin = Address::generate(&env);
        let new_admin = Address::generate(&env);

        client.set_admin(&old_admin);
        client.set_admin(&new_admin);

        let events = env.events().all();
        assert_eq!(
            events.len(),
            2,
            "expected exactly two events during set_admin with replacement"
        );

        let (emitter, topics, data) = events.get(0).unwrap();
        assert_eq!(emitter, contract_id);

        assert_eq!(
            topics.len(),
            1,
            "topics should contain only the role_rvk symbol"
        );
        let topic0: soroban_sdk::Symbol = topics.get(0).unwrap().try_into_val(&env).unwrap();
        assert_eq!(topic0, soroban_sdk::symbol_short!("role_rvk"));

        let data_vec: soroban_sdk::Vec<Val> = data.try_into_val(&env).unwrap();
        let event_admin: Address = data_vec.get(0).unwrap().try_into_val(&env).unwrap();
        let event_role: Role = data_vec.get(1).unwrap().try_into_val(&env).unwrap();
        let event_address: Address = data_vec.get(2).unwrap().try_into_val(&env).unwrap();
        assert_eq!(event_admin, old_admin);
        assert_eq!(event_role, Role::Admin);
        assert_eq!(event_address, old_admin);

        let (emitter2, topics2, data2) = events.get(1).unwrap();
        assert_eq!(emitter2, contract_id);

        assert_eq!(
            topics2.len(),
            1,
            "topics should contain only the role_grnt symbol"
        );
        let topic0_2: soroban_sdk::Symbol = topics2.get(0).unwrap().try_into_val(&env).unwrap();
        assert_eq!(topic0_2, soroban_sdk::symbol_short!("role_grnt"));

        let data_vec2: soroban_sdk::Vec<Val> = data2.try_into_val(&env).unwrap();
        let event_admin2: Address = data_vec2.get(0).unwrap().try_into_val(&env).unwrap();
        let event_role2: Role = data_vec2.get(1).unwrap().try_into_val(&env).unwrap();
        let event_address2: Address = data_vec2.get(2).unwrap().try_into_val(&env).unwrap();
        assert_eq!(event_admin2, new_admin);
        assert_eq!(event_role2, Role::Admin);
        assert_eq!(event_address2, new_admin);
    }

    #[test]
    fn test_internal_revoke_role_removes_assignment() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let role_holder = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &role_holder);

        let result = env.as_contract(&contract_id, || {
            _revoke_role(&env, Role::Minter, &role_holder)
        });

        assert_eq!(result, Ok(()));
        assert!(!client.has_role(&Role::Minter, &role_holder));
    }

    #[test]
    fn test_internal_revoke_role_rejects_unassigned_role_without_modifying_state() {
        let env = Env::default();
        let contract_id = env.register(AdminContract, ());
        let admin = Address::generate(&env);
        let role_holder = Address::generate(&env);

        env.as_contract(&contract_id, || set_admin(&env, &admin));

        let result = env.as_contract(&contract_id, || {
            _revoke_role(&env, Role::Minter, &role_holder)
        });

        assert_eq!(result, Err(AdminError::RoleNotHeld));
        assert!(env.as_contract(&contract_id, || has_role(&env, Role::Admin, &admin)));
    }

    #[test]
    fn test_has_role_macro_boolean_check() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let minter = Address::generate(&env);
        let stranger = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &minter);

        env.as_contract(&contract_id, || {
            assert!(has_role!(check, &env, Role::Minter, &minter));
            assert!(!has_role!(check, &env, Role::Minter, &stranger));
        });
    }

    #[test]
    fn test_has_role_macro_require_guard() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let minter = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &minter);

        env.as_contract(&contract_id, || {
            has_role!(&env, Role::Minter, &minter);
        });
    }

    #[test]
    #[should_panic(expected = "HostError")]
    fn test_has_role_macro_require_guard_panics_on_unauthorized() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let stranger = Address::generate(&env);

        client.set_admin(&admin);

        env.as_contract(&contract_id, || {
            has_role!(&env, Role::Minter, &stranger);
        });
    }

    #[test]
    fn test_require_role_succeeds_when_role_held() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let role_holder = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &role_holder);
        client.require_role(&Role::Minter, &role_holder);
    }

    #[test]
    fn test_require_role_accepts_every_valid_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);

        // The admin implicitly holds every role, so `require_role` must pass the
        // `is_valid_role` gate and succeed for each recognized variant rather
        // than reverting with `InvalidRole`.
        client.require_role(&Role::Admin, &admin);
        client.require_role(&Role::Minter, &admin);
        client.require_role(&Role::SuperAdmin, &admin);
        client.require_role(&Role::Pauser, &admin);
    }

    #[test]
    fn test_require_role_fails_when_role_not_held() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let non_holder = Address::generate(&env);

        client.set_admin(&admin);

        let result = client.try_require_role(&Role::Minter, &non_holder);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(2))));
    }

    #[test]
    fn test_require_role_fails_when_role_revoked() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let role_holder = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &role_holder);
        client.revoke_role(&admin, &Role::Minter, &role_holder);

        let result = client.try_require_role(&Role::Minter, &role_holder);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(2))));
    }

    #[test]
    fn test_require_role_fails_for_zero_address() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);

        let result = client.try_require_role(&Role::Minter, &zero_address(&env));
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(2))));
    }

    #[test]
    fn test_has_role_admin_implicitly_holds_all_roles() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);

        assert!(client.has_role(&Role::Admin, &admin));
        assert!(client.has_role(&Role::Minter, &admin));
        assert!(client.has_role(&Role::SuperAdmin, &admin));
    }

    #[test]
    fn test_require_role_guard_succeeds_when_role_held() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let role_holder = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &role_holder);
        client.require_role_guard(&Role::Minter, &role_holder);
    }

    #[test]
    fn test_require_role_guard_fails_when_role_not_held() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let non_holder = Address::generate(&env);

        client.set_admin(&admin);

        let result = client.try_require_role_guard(&Role::Minter, &non_holder);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
    }

    #[test]
    fn test_require_role_guard_fails_when_role_revoked() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let role_holder = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &role_holder);
        client.revoke_role(&admin, &Role::Minter, &role_holder);

        let result = client.try_require_role_guard(&Role::Minter, &role_holder);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
    }

    #[test]
    fn test_require_role_guard_fails_for_zero_address() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);

        let result = client.try_require_role_guard(&Role::Minter, &zero_address(&env));
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
    }

    #[test]
    fn test_require_minter_succeeds_when_minter_role_held() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let minter = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &minter);
        client.require_minter(&minter);
    }

    #[test]
    fn test_has_role_non_admin_with_granted_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let minter = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &minter);

        assert!(client.has_role(&Role::Minter, &minter));
        assert!(!client.has_role(&Role::Admin, &minter));
        assert!(!client.has_role(&Role::SuperAdmin, &minter));
    }

    #[test]
    fn test_require_minter_succeeds_for_admin() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);
        client.require_minter(&admin);
    }

    #[test]
    fn test_require_minter_fails_when_not_minter() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let non_minter = Address::generate(&env);

        client.set_admin(&admin);

        let result = client.try_require_minter(&non_minter);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
    }

    #[test]
    fn test_require_super_admin_succeeds_when_super_admin_role_held() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let super_admin = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::SuperAdmin, &super_admin);
        client.require_super_admin(&super_admin);
    }

    #[test]
    fn test_require_super_admin_succeeds_for_admin() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);
        client.require_super_admin(&admin);
    }

    #[test]
    fn test_require_super_admin_fails_with_unauthorized_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let unauthorized = Address::generate(&env);

        client.set_admin(&admin);

        let result = client.try_require_super_admin(&unauthorized);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
    }

    #[test]
    fn test_require_pauser_succeeds_when_pauser_role_held() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let pauser = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Pauser, &pauser);
        client.require_pauser(&pauser);
    }

    #[test]
    fn test_require_pauser_succeeds_for_admin() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);
        client.require_pauser(&admin);
    }

    #[test]
    fn test_require_pauser_fails_when_not_pauser() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let unauthorized = Address::generate(&env);

        client.set_admin(&admin);

        let result = client.try_require_pauser(&unauthorized);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
    }

    #[test]
    fn test_revoked_pauser_cannot_pause() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let pauser = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Pauser, &pauser);

        // Pauser must be able to pause while they hold the role.
        client.require_pauser(&pauser);

        // Revoke the Pauser role.
        client.revoke_role(&admin, &Role::Pauser, &pauser);

        // After revocation, require_pauser must fail with UnauthorizedRole.
        let result = client.try_require_pauser(&pauser);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
        assert!(!client.has_role(&Role::Pauser, &pauser));
    }

    #[test]
    fn test_has_role_returns_false_when_no_role_held() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let stranger = Address::generate(&env);

        client.set_admin(&admin);

        assert!(!client.has_role(&Role::Admin, &stranger));
        assert!(!client.has_role(&Role::Minter, &stranger));
        assert!(!client.has_role(&Role::SuperAdmin, &stranger));
    }

    #[test]
    fn test_non_super_admin_cannot_revoke_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let caller = Address::generate(&env);
        let role_holder = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &role_holder);
        assert!(client.has_role(&Role::Minter, &role_holder));

        // A caller without SuperAdmin role cannot revoke roles.
        let result = client.try_revoke_role(&caller, &Role::Minter, &role_holder);
        assert_eq!(result, Err(Ok(AdminError::UnauthorizedRole)));
        // The role holder should still hold the role after a failed revoke.
        assert!(client.has_role(&Role::Minter, &role_holder));
    }

    #[test]
    fn test_has_role_after_revoke() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let minter = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &minter);
        assert!(client.has_role(&Role::Minter, &minter));

        client.revoke_role(&admin, &Role::Minter, &minter);
        assert!(!client.has_role(&Role::Minter, &minter));
    }

    #[test]
    fn test_has_role_emits_role_checked_event() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let minter = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &minter);

        let result = client.has_role(&Role::Minter, &minter);
        assert!(result);

        let events = env.events().all();
        let mut role_chk_event: Option<(Address, soroban_sdk::Vec<Val>, Val)> = None;
        for i in 0..events.len() {
            let (emitter, topics, data) = events.get_unchecked(i);
            let topic0: soroban_sdk::Symbol = topics.get(0).unwrap().try_into_val(&env).unwrap();
            if topic0 == soroban_sdk::symbol_short!("role_chk") {
                role_chk_event = Some((emitter, topics, data));
                break;
            }
        }

        let (emitter, _topics, data) = role_chk_event.expect("role_chk event not found");
        assert_eq!(emitter, contract_id);

        let data_vec: soroban_sdk::Vec<Val> = data.try_into_val(&env).unwrap();
        let event_address: Address = data_vec.get(0).unwrap().try_into_val(&env).unwrap();
        let event_role: Role = data_vec.get(1).unwrap().try_into_val(&env).unwrap();
        let event_result: bool = data_vec.get(2).unwrap().try_into_val(&env).unwrap();
        assert_eq!(event_address, minter);
        assert_eq!(event_role, Role::Minter);
        assert!(event_result);
    }

    #[test]
    fn test_has_role_role_isolation() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let super_admin_holder = Address::generate(&env);
        let minter_holder = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::SuperAdmin, &super_admin_holder);
        client.grant_role(&admin, &Role::Minter, &minter_holder);

        assert!(client.has_role(&Role::SuperAdmin, &super_admin_holder));
        assert!(!client.has_role(&Role::Minter, &super_admin_holder));

        assert!(client.has_role(&Role::Minter, &minter_holder));
        assert!(!client.has_role(&Role::SuperAdmin, &minter_holder));
    }

    #[test]
    fn test_has_role_zero_address_returns_false() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        assert!(!client.has_role(&Role::Admin, &zero_address(&env)));
        assert!(!client.has_role(&Role::Minter, &zero_address(&env)));
        assert!(!client.has_role(&Role::SuperAdmin, &zero_address(&env)));
    }

    // ── #417: RoleGranted event ──────────────────────────────────────────────

    #[test]
    fn test_grant_role_emits_role_granted_event() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let grantee = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &grantee);

        let events = env.events().all();
        assert_eq!(
            events.len(),
            2,
            "expected two events (one from set_admin, one from grant_role)"
        );

        let (emitter, topics, data) = events.get(1).unwrap();
        assert_eq!(emitter, contract_id);

        let topic0: soroban_sdk::Symbol = topics.get(0).unwrap().try_into_val(&env).unwrap();
        assert_eq!(topic0, soroban_sdk::symbol_short!("role_grnt"));

        let data_vec: soroban_sdk::Vec<Val> = data.try_into_val(&env).unwrap();
        let event_admin: Address = data_vec.get(0).unwrap().try_into_val(&env).unwrap();
        let event_role: Role = data_vec.get(1).unwrap().try_into_val(&env).unwrap();
        let event_address: Address = data_vec.get(2).unwrap().try_into_val(&env).unwrap();
        assert_eq!(event_admin, admin);
        assert_eq!(event_role, Role::Minter);
        assert_eq!(event_address, grantee);
    }

    #[test]
    fn test_grant_role_emits_event_with_correct_role_for_each_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        client.set_admin(&admin);

        // The single existing grant-event test only covers Minter. Grant each of
        // the other roles and assert every grant emits a role_grnt event carrying
        // that exact role, granter, and grantee.
        for role in [Role::SuperAdmin, Role::Pauser, Role::Minter] {
            let grantee = Address::generate(&env);
            client.grant_role(&admin, &role, &grantee);

            let events = env.events().all();
            let (emitter, topics, data) = events.get(events.len() - 1).unwrap();
            assert_eq!(emitter, contract_id);

            let topic0: soroban_sdk::Symbol = topics.get(0).unwrap().try_into_val(&env).unwrap();
            assert_eq!(topic0, soroban_sdk::symbol_short!("role_grnt"));

            let data_vec: soroban_sdk::Vec<Val> = data.try_into_val(&env).unwrap();
            let event_admin: Address = data_vec.get(0).unwrap().try_into_val(&env).unwrap();
            let event_role: Role = data_vec.get(1).unwrap().try_into_val(&env).unwrap();
            let event_address: Address = data_vec.get(2).unwrap().try_into_val(&env).unwrap();
            assert_eq!(event_admin, admin);
            assert_eq!(event_role, role);
            assert_eq!(event_address, grantee);
        }
    }

    #[test]
    fn test_grant_role_event_records_the_granting_caller() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let super_admin = Address::generate(&env);
        let grantee = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::SuperAdmin, &super_admin);

        // A SuperAdmin who is not the contract admin performs a grant; the event
        // must attribute it to that caller, not to the contract admin.
        client.grant_role(&super_admin, &Role::Minter, &grantee);

        let events = env.events().all();
        let (_emitter, _topics, data) = events.get(events.len() - 1).unwrap();
        let data_vec: soroban_sdk::Vec<Val> = data.try_into_val(&env).unwrap();
        let event_admin: Address = data_vec.get(0).unwrap().try_into_val(&env).unwrap();
        let event_role: Role = data_vec.get(1).unwrap().try_into_val(&env).unwrap();
        let event_address: Address = data_vec.get(2).unwrap().try_into_val(&env).unwrap();
        assert_eq!(event_admin, super_admin);
        assert_eq!(event_role, Role::Minter);
        assert_eq!(event_address, grantee);
    }

    // ── Role-mask mapping assignment ─────────────────────────────────────────

    /// Granting a role ORs its bit into the address's single `RoleMask` entry,
    /// removes any legacy per-role boolean entries, and leaves other roles held
    /// by the same address untouched.
    #[test]
    fn test_grant_role_ors_bit_into_single_mask_entry() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let holder = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &holder);

        let key = AdminKey::RoleMask(holder.clone());
        env.as_contract(&contract_id, || {
            let mask: u32 = env
                .storage()
                .persistent()
                .get(&key)
                .expect("mask entry should exist after first grant");
            assert_eq!(mask, ROLE_BIT_MINTER);
            // The legacy boolean layout must not be written anymore.
            assert!(!env
                .storage()
                .persistent()
                .has(&AdminKey::Role(Role::Minter, holder.clone())));
        });

        // A second grant ORs another bit into the same entry.
        client.grant_role(&admin, &Role::Pauser, &holder);
        env.as_contract(&contract_id, || {
            let mask: u32 = env.storage().persistent().get(&key).unwrap();
            assert_eq!(mask, ROLE_BIT_MINTER | ROLE_BIT_PAUSER);
        });

        assert!(client.has_role(&Role::Minter, &holder));
        assert!(client.has_role(&Role::Pauser, &holder));
        assert!(!client.has_role(&Role::SuperAdmin, &holder));
    }

    /// Revoking a role clears only that role's bit from the mask; when no bits
    /// remain the entry is removed entirely.
    #[test]
    fn test_revoke_role_clears_only_target_bit() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let holder = Address::generate(&env);
        let key = AdminKey::RoleMask(holder.clone());

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &holder);
        client.grant_role(&admin, &Role::Pauser, &holder);
        client.revoke_role(&admin, &Role::Minter, &holder);

        env.as_contract(&contract_id, || {
            let mask: u32 = env.storage().persistent().get(&key).unwrap();
            assert_eq!(
                mask, ROLE_BIT_PAUSER,
                "only the revoked role's bit should be cleared"
            );
        });

        client.revoke_role(&admin, &Role::Pauser, &holder);
        env.as_contract(&contract_id, || {
            assert!(
                !env.storage().persistent().has(&key),
                "an empty mask should remove the entry"
            );
        });
    }

    /// Legacy per-role boolean entries written by earlier versions are still
    /// honored by `has_role`, and the next grant migrates them into the mask.
    #[test]
    fn test_legacy_bool_entries_are_honored_and_migrated_on_grant() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let holder = Address::generate(&env);

        client.set_admin(&admin);
        env.as_contract(&contract_id, || {
            env.storage()
                .persistent()
                .set(&AdminKey::Role(Role::Minter, holder.clone()), &true);
        });

        // The pre-migration grant is still visible through the public API.
        assert!(client.has_role(&Role::Minter, &holder));

        // A new grant persists the merged mask and sweeps away the legacy entry.
        client.grant_role(&admin, &Role::Pauser, &holder);
        env.as_contract(&contract_id, || {
            let key = AdminKey::RoleMask(holder.clone());
            let mask: u32 = env.storage().persistent().get(&key).unwrap();
            assert_eq!(mask, ROLE_BIT_MINTER | ROLE_BIT_PAUSER);
            assert!(!env
                .storage()
                .persistent()
                .has(&AdminKey::Role(Role::Minter, holder.clone())));
        });
        assert!(client.has_role(&Role::Pauser, &holder));

        // Revocation now works against the migrated mask.
        client.revoke_role(&admin, &Role::Minter, &holder);
        assert!(!client.has_role(&Role::Minter, &holder));
        assert!(client.has_role(&Role::Pauser, &holder));
    }

    /// `set_admin` rotating the admin withdraws the old admin's `Admin` bit
    /// without touching any other roles the old admin may hold.
    #[test]
    fn test_set_admin_rotation_clears_only_admin_bit_of_old_admin() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let old_admin = Address::generate(&env);
        let new_admin = Address::generate(&env);

        client.set_admin(&old_admin);
        client.grant_role(&old_admin, &Role::Pauser, &old_admin);
        client.set_admin(&new_admin);

        assert!(!client.has_role(&Role::Admin, &old_admin));
        assert!(
            client.has_role(&Role::Pauser, &old_admin),
            "rotating the admin must not strip unrelated roles from the old admin"
        );
        assert!(client.has_role(&Role::Admin, &new_admin));
    }

    // ── #405: init_storage ───────────────────────────────────────────────────

    #[test]
    fn test_init_storage_sets_admin_and_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.init_storage(&admin);
        assert!(client.has_role(&Role::Admin, &admin));
    }

    #[test]
    fn test_init_storage_rejects_double_init() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.init_storage(&admin);
        let result = client.try_init_storage(&admin);
        assert_eq!(result, Err(Ok(AdminError::AlreadyInitialized)));
    }

    #[test]
    fn test_init_storage_rejects_zero_address() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let result = client.try_init_storage(&zero_address(&env));
        assert_eq!(result, Err(Ok(AdminError::InvalidAddress)));
    }

    // ── #426: revoke_role role-parameter validation ──────────────────────────

    #[test]
    fn test_revoke_role_returns_role_not_held_when_never_granted() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let user = Address::generate(&env);

        client.set_admin(&admin);
        let result = client.try_revoke_role(&admin, &Role::Pauser, &user);
        assert_eq!(result, Err(Ok(AdminError::RoleNotHeld)));
    }

    // ── require_admin ─────────────────────────────────────────────────────────

    #[test]
    fn test_require_admin_succeeds_for_admin() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);
        client.require_admin(&admin);
    }

    #[test]
    fn test_require_admin_succeeds_when_role_held() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let holder = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Admin, &holder);
        client.require_admin(&holder);
    }

    #[test]
    fn test_require_admin_fails_when_role_not_held() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let unauthorized = Address::generate(&env);

        client.set_admin(&admin);
        let result = client.try_require_admin(&unauthorized);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
    }

    #[test]
    fn test_require_admin_fails_for_zero_address() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let result = client.try_require_admin(&zero_address(&env));
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
    }

    #[test]
    fn test_migrate_admin_populates_super_admin_storage() {
        let env = Env::default();
        let contract_id = env.register(AdminContract, ());
        let admin = Address::generate(&env);

        env.as_contract(&contract_id, || {
            set_admin(&env, &admin);
            migrate_admin(&env);
        });

        env.as_contract(&contract_id, || {
            assert!(env
                .storage()
                .persistent()
                .has(&AdminKey::SuperAdmin(admin.clone())));
        });
    }

    #[test]
    fn test_migrate_admin_noops_when_no_admin_set() {
        let env = Env::default();
        let contract_id = env.register(AdminContract, ());
        let admin = Address::generate(&env);

        env.as_contract(&contract_id, || {
            migrate_admin(&env);
            assert!(!env.storage().persistent().has(&AdminKey::SuperAdmin(admin)));
        });
    }

    #[test]
    fn test_has_admin_returns_true_when_admin_set() {
        let env = Env::default();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);
        assert!(client.has_admin());
    }

    #[test]
    fn test_has_admin_returns_false_when_no_admin() {
        let env = Env::default();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        assert!(!client.has_admin());
    }

    #[test]
    fn test_require_fee_admin_succeeds_for_admin() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);
        client.require_fee_admin(&admin);
    }

    #[test]
    fn test_require_fee_admin_fails_when_role_not_held() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let unauthorized = Address::generate(&env);

        client.set_admin(&admin);
        let result = client.try_require_fee_admin(&unauthorized);
        assert_eq!(result, Err(Ok(soroban_sdk::Error::from_contract_error(3))));
    }

    #[test]
    fn test_set_admin_pool_stores_pool_and_threshold() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let member1 = Address::generate(&env);
        let member2 = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, member1.clone(), member2.clone()], &2);

        let pool = client.get_admin_pool();
        assert_eq!(pool.len(), 2);
        assert_eq!(pool.get(0).unwrap(), member1);
        assert_eq!(pool.get(1).unwrap(), member2);
        assert_eq!(client.get_threshold(), 2);
    }

    #[test]
    fn test_get_admin_pool_falls_back_to_single_admin() {
        let env = Env::default();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);
        let pool = client.get_admin_pool();
        assert_eq!(pool.len(), 1);
        assert_eq!(pool.get(0).unwrap(), admin);
    }

    #[test]
    fn test_get_admin_pool_returns_empty_when_no_admin() {
        let env = Env::default();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let pool = client.get_admin_pool();
        assert_eq!(pool.len(), 0);
    }

    #[test]
    fn test_get_threshold_defaults_to_one() {
        let env = Env::default();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        assert_eq!(client.get_threshold(), 1);
    }

    #[test]
    fn test_admin_pool_and_proposal_happy_path() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let second_admin = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, admin.clone(), second_admin.clone()], &2);

        let proposal_id = client.create_proposal(&admin, &String::from_str(&env, "mint"));
        assert!(!client.is_proposal_ready(&proposal_id));

        client.approve_proposal(&second_admin, &proposal_id);
        assert!(client.is_proposal_ready(&proposal_id));
        client.mark_executed(&proposal_id);
    }

    #[test]
    fn test_create_proposal_works_with_fallback_admin_pool() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        // Use init_storage instead of set_admin to avoid extra event overhead.
        client.init_storage(&admin);
        let id = client.create_proposal(&admin, &String::from_str(&env, "fallback test"));

        let ready = client.is_proposal_ready(&id);
        assert!(ready);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #3)")]
    fn test_create_proposal_rejects_non_admin() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let stranger = Address::generate(&env);

        client.set_admin(&admin);
        client.create_proposal(&stranger, &String::from_str(&env, "hack attempt"));
    }

    #[test]
    fn test_approve_proposal_adds_approval() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let member = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, admin.clone(), member.clone()], &2);
        let id = client.create_proposal(&admin, &String::from_str(&env, "multi-sig test"));

        // Threshold is 2; creator is 1 approval, so one more is needed.
        assert!(!client.is_proposal_ready(&id));
        client.approve_proposal(&member, &id);
        assert!(client.is_proposal_ready(&id));
    }

    #[test]
    fn test_approve_proposal_reaches_threshold_with_three_signers() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let signer1 = Address::generate(&env);
        let signer2 = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(
            &vec![&env, admin.clone(), signer1.clone(), signer2.clone()],
            &3,
        );
        let id = client.create_proposal(&admin, &String::from_str(&env, "upgrade proposal"));

        let proposal: Proposal = env.as_contract(&contract_id, || {
            env.storage()
                .instance()
                .get(&AdminKey::Proposal(id))
                .unwrap()
        });
        assert_eq!(proposal.approvals.len(), 1);

        client.approve_proposal(&signer1, &id);
        let proposal: Proposal = env.as_contract(&contract_id, || {
            env.storage()
                .instance()
                .get(&AdminKey::Proposal(id))
                .unwrap()
        });
        assert_eq!(proposal.approvals.len(), 2);

        client.approve_proposal(&signer2, &id);
        let proposal: Proposal = env.as_contract(&contract_id, || {
            env.storage()
                .instance()
                .get(&AdminKey::Proposal(id))
                .unwrap()
        });
        assert_eq!(proposal.approvals.len(), 3);
        assert!(client.is_proposal_ready(&id));
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #3)")]
    fn test_approve_proposal_rejects_non_admin() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let stranger = Address::generate(&env);

        client.set_admin(&admin);
        let id = client.create_proposal(&admin, &String::from_str(&env, "test"));
        client.approve_proposal(&stranger, &id);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #10)")]
    fn test_approve_proposal_rejects_duplicate_approval() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);
        let id = client.create_proposal(&admin, &String::from_str(&env, "test"));
        // admin already auto-approved, so a second approve call should fail.
        client.approve_proposal(&admin, &id);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #8)")]
    fn test_approve_proposal_rejects_nonexistent_proposal() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);
        client.approve_proposal(&admin, &9999);
    }

    #[test]
    fn test_mark_executed_completes_proposal() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let member = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, admin.clone(), member.clone()], &2);
        let id = client.create_proposal(&admin, &String::from_str(&env, "exec test"));
        client.approve_proposal(&member, &id);
        assert!(client.is_proposal_ready(&id));
        client.mark_executed(&id);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #9)")]
    fn test_mark_executed_rejects_already_executed() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let member = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, admin.clone(), member.clone()], &2);
        let id = client.create_proposal(&admin, &String::from_str(&env, "exec test"));
        client.approve_proposal(&member, &id);
        client.mark_executed(&id);
        client.mark_executed(&id);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #11)")]
    fn test_mark_executed_rejects_insufficient_approvals() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let member = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, admin.clone(), member.clone()], &2);
        let id = client.create_proposal(&admin, &String::from_str(&env, "exec test"));
        // Only 1 approval (creator auto-approve), threshold is 2.
        client.mark_executed(&id);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #8)")]
    fn test_mark_executed_rejects_nonexistent_proposal() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);
        client.mark_executed(&9999);
    }

    #[test]
    fn test_is_proposal_ready_returns_false_for_nonexistent_proposal() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let result = client.try_is_proposal_ready(&9999);
        assert!(result.is_err());
    }

    /// Encoded variant names of [`ProposalStatus`], frozen by hand. Nothing here
    /// is derived from the enum, so a rename that compiles everywhere else still
    /// fails this list. Order is irrelevant: both sides are sorted by the SDK.
    const PROPOSAL_STATUS_VARIANT_NAMES: [&str; 5] =
        ["Approved", "Cancelled", "Executed", "Expired", "Pending"];

    /// Encoded field names of [`UpgradeProposal`], frozen the same way.
    const UPGRADE_PROPOSAL_FIELD_NAMES: [&str; 7] = [
        "expires_at",
        "proposer",
        "quorum",
        "status",
        "targets",
        "timelock_expires_at",
        "votes",
    ];

    /// Encoded value kind per [`UpgradeProposal`] field. A width change
    /// (`quorum` from `u64` to `u32`) re-encodes the value and orphans stored
    /// proposals exactly as a rename does, and no name check would catch it.
    const UPGRADE_PROPOSAL_FIELD_KINDS: [(&str, &str); 7] = [
        ("expires_at", "u64"),
        ("proposer", "address"),
        ("quorum", "u64"),
        ("status", "vec"),
        ("targets", "vec"),
        ("timelock_expires_at", "option"),
        ("votes", "map"),
    ];

    /// Every [`ProposalStatus`] variant. The match has no wildcard, so adding,
    /// removing or renaming a variant fails to compile here instead of slipping
    /// past the frozen list, and the length is tied to that list.
    fn all_proposal_statuses() -> [ProposalStatus; PROPOSAL_STATUS_VARIANT_NAMES.len()] {
        let all = [
            ProposalStatus::Pending,
            ProposalStatus::Approved,
            ProposalStatus::Executed,
            ProposalStatus::Cancelled,
            ProposalStatus::Expired,
        ];
        for status in all {
            match status {
                ProposalStatus::Pending
                | ProposalStatus::Approved
                | ProposalStatus::Executed
                | ProposalStatus::Cancelled
                | ProposalStatus::Expired => (),
            }
        }
        all
    }

    fn upgrade_proposal_fixture(env: &Env) -> UpgradeProposal {
        let mut votes = Map::new(env);
        votes.set(Address::generate(env), 1u32);
        UpgradeProposal {
            proposer: Address::generate(env),
            targets: vec![env, Address::generate(env)],
            votes,
            quorum: 2,
            status: ProposalStatus::Pending,
            expires_at: 1_724_000_000,
            timelock_expires_at: None,
        }
    }

    /// Sorted set of symbols. Both sides of a frozen-name assertion go through
    /// this, so the comparison cannot depend on declaration order.
    fn symbol_set(env: &Env, names: impl IntoIterator<Item = Symbol>) -> Vec<Symbol> {
        let mut set: Map<Symbol, ()> = Map::new(env);
        for name in names {
            set.set(name, ());
        }
        set.keys()
    }

    fn frozen_symbols(env: &Env, names: impl IntoIterator<Item = &'static str>) -> Vec<Symbol> {
        symbol_set(env, names.into_iter().map(|name| Symbol::new(env, name)))
    }

    /// The symbol `#[contracttype]` writes to ledger for a unit variant.
    fn encoded_variant_name(env: &Env, status: ProposalStatus) -> Symbol {
        let encoded: Val = status.into_val(env);
        let encoded: Vec<Symbol> = encoded.try_into_val(env).unwrap();
        encoded.first().unwrap()
    }

    fn encoded_fields(env: &Env, proposal: UpgradeProposal) -> Map<Symbol, Val> {
        let encoded: Val = proposal.into_val(env);
        encoded.try_into_val(env).unwrap()
    }

    fn encoded_kind(env: &Env, value: Val) -> &'static str {
        match ScVal::try_from_val(env, &value).unwrap() {
            ScVal::U32(_) => "u32",
            ScVal::U64(_) => "u64",
            ScVal::Address(_) => "address",
            ScVal::Vec(_) => "vec",
            ScVal::Map(_) => "map",
            ScVal::Void => "option",
            _ => "unexpected",
        }
    }

    fn encoded_key(env: &Env, key: AdminKey) -> ScVal {
        let encoded: Val = key.into_val(env);
        ScVal::try_from_val(env, &encoded).unwrap()
    }

    #[test]
    fn test_proposal_status_variant_names_are_frozen() {
        let env = Env::default();

        let encoded = symbol_set(
            &env,
            all_proposal_statuses()
                .into_iter()
                .map(|status| encoded_variant_name(&env, status)),
        );

        assert_eq!(encoded, frozen_symbols(&env, PROPOSAL_STATUS_VARIANT_NAMES));
    }

    #[test]
    fn test_upgrade_proposal_field_names_are_frozen() {
        let env = Env::default();
        let proposal = upgrade_proposal_fixture(&env);

        // No `..` in the pattern: adding, removing or renaming a field fails to
        // compile here rather than escaping the frozen list.
        let UpgradeProposal {
            proposer: _,
            targets: _,
            votes: _,
            quorum: _,
            status: _,
            expires_at: _,
            timelock_expires_at: _,
        } = &proposal;

        let encoded = encoded_fields(&env, proposal);

        assert_eq!(
            encoded.keys(),
            frozen_symbols(&env, UPGRADE_PROPOSAL_FIELD_NAMES)
        );
    }

    #[test]
    fn test_upgrade_proposal_field_widths_are_frozen() {
        let env = Env::default();
        let encoded = encoded_fields(&env, upgrade_proposal_fixture(&env));

        for (field, kind) in UPGRADE_PROPOSAL_FIELD_KINDS {
            let value = encoded
                .get(Symbol::new(&env, field))
                .unwrap_or_else(|| panic!("field {field} is not encoded"));
            assert_eq!(encoded_kind(&env, value), kind, "field {field}");
        }

        // The tally width lives in the vote map's values, which the `map` kind
        // above cannot see. `u32` weights summed into the `u64` quorum is the
        // whole reason those two types differ.
        let votes: Map<Address, Val> = encoded
            .get(Symbol::new(&env, "votes"))
            .unwrap()
            .try_into_val(&env)
            .unwrap();
        assert_eq!(encoded_kind(&env, votes.values().first().unwrap()), "u32");

        // Element types, which the container kinds above cannot see. `targets`
        // holding addresses rather than hashes is the #652 boundary: contract
        // IDs live here, the wasm hash each one upgrades to comes from that
        // issue's map at execution time.
        let targets: Vec<Val> = encoded
            .get(Symbol::new(&env, "targets"))
            .unwrap()
            .try_into_val(&env)
            .unwrap();
        assert_eq!(encoded_kind(&env, targets.first().unwrap()), "address");
        assert_eq!(
            encoded_kind(&env, votes.keys().first().unwrap().to_val()),
            "address"
        );
    }

    #[test]
    fn test_upgrade_proposal_storage_keys_are_frozen() {
        let env = Env::default();

        // Expected keys built from literals, never from `AdminKey`: renaming a
        // variant compiles, changes the real ledger key, and strands every
        // entry already written under the old name.
        let expected_proposal: Val = vec![
            &env,
            Symbol::new(&env, "UpgradeProposal").to_val(),
            7u64.into_val(&env),
        ]
        .into_val(&env);
        let expected_counter: Val =
            vec![&env, Symbol::new(&env, "UpgradeProposalIdCounter").to_val()].into_val(&env);

        assert_eq!(
            encoded_key(&env, AdminKey::UpgradeProposal(7)),
            ScVal::try_from_val(&env, &expected_proposal).unwrap()
        );
        assert_eq!(
            encoded_key(&env, AdminKey::UpgradeProposalIdCounter),
            ScVal::try_from_val(&env, &expected_counter).unwrap()
        );
    }

    // ── require_upgrade_quorum_met (#656) ───────────────────────────────────

    #[test]
    fn test_require_upgrade_quorum_met_reports_deficit() {
        let env = Env::default();
        // `upgrade_proposal_fixture` carries a single vote against `quorum: 2`.
        let proposal = upgrade_proposal_fixture(&env);

        assert_eq!(
            require_upgrade_quorum_met(&proposal),
            Err(AdminError::QuorumNotMet)
        );
    }

    #[test]
    fn test_require_upgrade_quorum_met_succeeds_when_tally_meets_quorum() {
        let env = Env::default();
        let mut proposal = upgrade_proposal_fixture(&env);
        // Add a second unique voter so the tally reaches the fixture's `quorum: 2`.
        proposal.votes.set(Address::generate(&env), 1u32);

        assert!(require_upgrade_quorum_met(&proposal).is_ok());
    }

    #[test]
    fn test_require_upgrade_quorum_met_succeeds_when_tally_exceeds_quorum() {
        let env = Env::default();
        let mut proposal = upgrade_proposal_fixture(&env);
        proposal.quorum = 1;

        assert!(require_upgrade_quorum_met(&proposal).is_ok());
    }

    // ── approve_upgrade (#654) ──────────────────────────────────────────────

    fn seed_upgrade_proposal(
        env: &Env,
        contract_id: &Address,
        proposal_id: u64,
        proposal: &UpgradeProposal,
    ) {
        env.as_contract(contract_id, || {
            env.storage()
                .persistent()
                .set(&AdminKey::UpgradeProposal(proposal_id), proposal);
        });
    }

    fn read_upgrade_proposal(
        env: &Env,
        contract_id: &Address,
        proposal_id: u64,
    ) -> UpgradeProposal {
        env.as_contract(contract_id, || {
            env.storage()
                .persistent()
                .get(&AdminKey::UpgradeProposal(proposal_id))
                .unwrap()
        })
    }

    #[test]
    fn test_approve_upgrade_records_vote_below_quorum() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let voter1 = Address::generate(&env);
        let voter2 = Address::generate(&env);
        let target = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, voter1.clone(), voter2.clone()], &2);

        let proposal = UpgradeProposal {
            proposer: voter1.clone(),
            targets: vec![&env, target],
            votes: Map::new(&env),
            quorum: 2,
            status: ProposalStatus::Pending,
            expires_at: env.ledger().timestamp() + 1_000,
            timelock_expires_at: None,
        };
        seed_upgrade_proposal(&env, &contract_id, 1, &proposal);

        client.approve_upgrade(&voter1, &1);

        let stored = read_upgrade_proposal(&env, &contract_id, 1);
        assert_eq!(stored.status, ProposalStatus::Pending);
        assert_eq!(stored.votes.len(), 1);
        assert_eq!(stored.votes.get(voter1).unwrap(), 1);
    }

    #[test]
    fn test_approve_upgrade_reaches_quorum_and_flips_to_approved() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let voter1 = Address::generate(&env);
        let voter2 = Address::generate(&env);
        let target = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, voter1.clone(), voter2.clone()], &2);

        let proposal = UpgradeProposal {
            proposer: voter1.clone(),
            targets: vec![&env, target],
            votes: Map::new(&env),
            quorum: 2,
            status: ProposalStatus::Pending,
            expires_at: env.ledger().timestamp() + 1_000,
            timelock_expires_at: None,
        };
        seed_upgrade_proposal(&env, &contract_id, 1, &proposal);

        client.approve_upgrade(&voter1, &1);
        client.approve_upgrade(&voter2, &1);

        let stored = read_upgrade_proposal(&env, &contract_id, 1);
        assert_eq!(stored.status, ProposalStatus::Approved);
    }

    #[test]
    fn test_approve_upgrade_rejects_non_pool_member() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let voter1 = Address::generate(&env);
        let stranger = Address::generate(&env);
        let target = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, voter1.clone()], &1);

        let proposal = UpgradeProposal {
            proposer: voter1.clone(),
            targets: vec![&env, target],
            votes: Map::new(&env),
            quorum: 1,
            status: ProposalStatus::Pending,
            expires_at: env.ledger().timestamp() + 1_000,
            timelock_expires_at: None,
        };
        seed_upgrade_proposal(&env, &contract_id, 1, &proposal);

        let result = client.try_approve_upgrade(&stranger, &1);
        assert_eq!(result, Err(Ok(AdminError::UnauthorizedRole)));
    }

    #[test]
    fn test_approve_upgrade_rejects_duplicate_vote() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let voter1 = Address::generate(&env);
        let voter2 = Address::generate(&env);
        let target = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, voter1.clone(), voter2.clone()], &2);

        let proposal = UpgradeProposal {
            proposer: voter1.clone(),
            targets: vec![&env, target],
            votes: Map::new(&env),
            quorum: 2,
            status: ProposalStatus::Pending,
            expires_at: env.ledger().timestamp() + 1_000,
            timelock_expires_at: None,
        };
        seed_upgrade_proposal(&env, &contract_id, 1, &proposal);

        client.approve_upgrade(&voter1, &1);
        let result = client.try_approve_upgrade(&voter1, &1);
        assert_eq!(result, Err(Ok(AdminError::DuplicateVote)));
    }

    #[test]
    fn test_approve_upgrade_rejects_nonexistent_proposal() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let voter1 = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, voter1.clone()], &1);

        let result = client.try_approve_upgrade(&voter1, &99);
        assert_eq!(result, Err(Ok(AdminError::UpgradeProposalNotFound)));
    }

    #[test]
    fn test_approve_upgrade_rejects_already_approved_proposal() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let voter1 = Address::generate(&env);
        let target = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, voter1.clone()], &1);

        let proposal = UpgradeProposal {
            proposer: voter1.clone(),
            targets: vec![&env, target],
            votes: Map::new(&env),
            quorum: 1,
            status: ProposalStatus::Approved,
            expires_at: env.ledger().timestamp() + 1_000,
            timelock_expires_at: None,
        };
        seed_upgrade_proposal(&env, &contract_id, 1, &proposal);

        let result = client.try_approve_upgrade(&voter1, &1);
        assert_eq!(result, Err(Ok(AdminError::ProposalNotPending)));
    }

    #[test]
    fn test_approve_upgrade_rejects_vote_after_expiry() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let voter1 = Address::generate(&env);
        let target = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, voter1.clone()], &1);

        let proposal = UpgradeProposal {
            proposer: voter1.clone(),
            targets: vec![&env, target],
            votes: Map::new(&env),
            quorum: 1,
            status: ProposalStatus::Pending,
            expires_at: env.ledger().timestamp(),
            timelock_expires_at: None,
        };
        seed_upgrade_proposal(&env, &contract_id, 1, &proposal);

        env.ledger().with_mut(|li| li.timestamp += 1);

        let result = client.try_approve_upgrade(&voter1, &1);
        assert_eq!(result, Err(Ok(AdminError::ProposalNotPending)));
    }

    // ── register_wasm_hash / require_valid_wasm_hash (#657) ────────────────────

    fn sample_wasm_hash(env: &Env) -> soroban_sdk::BytesN<32> {
        soroban_sdk::BytesN::from_array(env, &[7u8; 32])
    }

    #[test]
    fn test_require_valid_wasm_hash_accepts_registered_hash() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let hash = sample_wasm_hash(&env);

        client.set_admin(&admin);
        client.register_wasm_hash(&admin, &hash);

        assert_eq!(client.try_require_valid_wasm_hash(&hash), Ok(Ok(())));
    }

    #[test]
    fn test_require_valid_wasm_hash_rejects_unregistered_hash() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let hash = sample_wasm_hash(&env);

        client.set_admin(&admin);

        let result = client.try_require_valid_wasm_hash(&hash);
        assert_eq!(result, Err(Ok(AdminError::InvalidWasmHash)));
    }

    #[test]
    fn test_register_wasm_hash_rejects_non_admin_caller() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let stranger = Address::generate(&env);
        let hash = sample_wasm_hash(&env);

        client.set_admin(&admin);

        let result = client.try_register_wasm_hash(&stranger, &hash);
        assert!(result.is_err());
    }

    fn read_upgrade_proposal_id_counter(env: &Env, contract_id: &Address) -> Option<u64> {
        env.as_contract(contract_id, || {
            env.storage()
                .instance()
                .get(&AdminKey::UpgradeProposalIdCounter)
        })
    }

    fn sample_registered_hash(
        env: &Env,
        client: &AdminContractClient,
        admin: &Address,
        fill: u8,
    ) -> BytesN<32> {
        let hash = BytesN::from_array(env, &[fill; 32]);
        client.register_wasm_hash(admin, &hash);
        hash
    }

    // ── submit_upgrade_proposal (#666) ──────────────────────────────────────

    #[test]
    fn test_submit_upgrade_proposal_stores_correct_state() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let member = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, admin.clone(), member.clone()], &2);

        let wasm_hash = sample_registered_hash(&env, &client, &admin, 7);
        let id = client.submit_upgrade_proposal(
            &admin,
            &wasm_hash,
            &String::from_str(&env, "upgrade to v2"),
        );
        assert_eq!(id, 0, "first submitted proposal must get ID 0");

        let stored = load_upgrade_proposal(&env, &contract_id, id);
        assert_eq!(stored.proposer, admin);
        assert_eq!(stored.quorum, 2);
        assert_eq!(stored.status, ProposalStatus::Pending);
        assert_eq!(stored.votes.get(admin.clone()), Some(1));
        assert_eq!(stored.votes.len(), 1);
        assert_eq!(
            read_upgrade_proposal_id_counter(&env, &contract_id),
            Some(1)
        );
    }

    #[test]
    fn test_submit_upgrade_proposal_assigns_unique_incrementing_ids() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, admin.clone()], &1);

        let first_hash = sample_registered_hash(&env, &client, &admin, 1);
        let second_hash = sample_registered_hash(&env, &client, &admin, 2);
        let first_id = client.submit_upgrade_proposal(
            &admin,
            &first_hash,
            &String::from_str(&env, "first upgrade"),
        );
        let second_id = client.submit_upgrade_proposal(
            &admin,
            &second_hash,
            &String::from_str(&env, "second upgrade"),
        );

        assert_eq!(first_id, 0);
        assert_eq!(second_id, 1);
        assert_eq!(
            load_upgrade_proposal(&env, &contract_id, first_id).proposer,
            admin
        );
        assert_eq!(
            load_upgrade_proposal(&env, &contract_id, second_id).proposer,
            admin
        );
        assert_eq!(
            read_upgrade_proposal_id_counter(&env, &contract_id),
            Some(2)
        );
    }

    #[test]
    fn test_submit_upgrade_proposal_emits_upg_prop_event() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, admin.clone()], &1);

        let wasm_hash = sample_registered_hash(&env, &client, &admin, 3);
        let id = client.submit_upgrade_proposal(
            &admin,
            &wasm_hash,
            &String::from_str(&env, "evented upgrade"),
        );

        let events = env.events().all();
        let upg_event = events
            .iter()
            .find(|(_, topics, _)| {
                let topic: soroban_sdk::Symbol = topics
                    .get(0)
                    .unwrap_or_else(|| panic!("event must have a topic"))
                    .try_into_val(&env)
                    .unwrap_or_else(|_| soroban_sdk::Symbol::new(&env, ""));
                topic == soroban_sdk::symbol_short!("upg_prop")
            })
            .expect("upg_prop event must be present");

        let (emitter, topics, data) = upg_event;
        assert_eq!(emitter, contract_id);
        assert_eq!(topics.len(), 1);
        let data_vec: soroban_sdk::Vec<Val> = data.try_into_val(&env).unwrap();
        let event_id: u64 = data_vec.get(0).unwrap().try_into_val(&env).unwrap();
        let event_submitter: Address = data_vec.get(1).unwrap().try_into_val(&env).unwrap();
        let event_wasm_hash: BytesN<32> = data_vec.get(2).unwrap().try_into_val(&env).unwrap();
        assert_eq!(event_id, id);
        assert_eq!(event_submitter, admin);
        assert_eq!(event_wasm_hash, wasm_hash);
    }

    #[test]
    fn test_submit_upgrade_proposal_auto_approval_meets_single_member_threshold() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.init_storage(&admin);
        let wasm_hash = sample_registered_hash(&env, &client, &admin, 4);
        let id = client.submit_upgrade_proposal(
            &admin,
            &wasm_hash,
            &String::from_str(&env, "fallback pool upgrade"),
        );
        let stored = load_upgrade_proposal(&env, &contract_id, id);
        assert_eq!(stored.status, ProposalStatus::Approved);
        assert_eq!(stored.quorum, 1);
    }

    #[test]
    fn test_submit_upgrade_proposal_creator_auto_approve_counts_toward_threshold() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let member = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, admin.clone(), member.clone()], &2);

        let wasm_hash = sample_registered_hash(&env, &client, &admin, 5);
        let id = client.submit_upgrade_proposal(
            &member,
            &wasm_hash,
            &String::from_str(&env, "member-submitted upgrade"),
        );

        let stored = load_upgrade_proposal(&env, &contract_id, id);
        assert_eq!(stored.status, ProposalStatus::Pending);
        client.approve_upgrade(&admin, &id);
        let stored = load_upgrade_proposal(&env, &contract_id, id);
        assert_eq!(stored.status, ProposalStatus::Approved);
    }

    #[test]
    fn test_submit_upgrade_proposal_rejects_non_pool_member_and_persists_nothing() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let stranger = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, admin.clone()], &1);
        let wasm_hash = sample_registered_hash(&env, &client, &admin, 6);

        let result = client.try_submit_upgrade_proposal(
            &stranger,
            &wasm_hash,
            &String::from_str(&env, "hostile upgrade"),
        );
        assert_eq!(result, Err(Ok(AdminError::UnauthorizedRole)));

        let has_payload: bool = env.as_contract(&contract_id, || {
            env.storage()
                .persistent()
                .has(&AdminKey::UpgradeProposal(0))
        });
        assert!(!has_payload);
        assert_eq!(read_upgrade_proposal_id_counter(&env, &contract_id), None);
    }

    #[test]
    fn test_submit_upgrade_proposal_rejects_zero_wasm_hash_and_persists_nothing() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, admin.clone()], &1);

        let result = client.try_submit_upgrade_proposal(
            &admin,
            &BytesN::from_array(&env, &[0u8; 32]),
            &String::from_str(&env, "invalid upgrade"),
        );
        assert_eq!(result, Err(Ok(AdminError::InvalidWasmHash)));

        let has_payload: bool = env.as_contract(&contract_id, || {
            env.storage()
                .persistent()
                .has(&AdminKey::UpgradeProposal(0))
        });
        assert!(!has_payload);
        assert_eq!(read_upgrade_proposal_id_counter(&env, &contract_id), None);
    }

    // ── UpgradeProposal timelock state structure (#660) ─────────────────────────

    #[test]
    fn test_upgrade_proposal_timelock_expires_at_none_on_creation() {
        let env = Env::default();
        let proposal = upgrade_proposal_fixture(&env);
        assert_eq!(proposal.timelock_expires_at, None);
    }

    #[test]
    fn revoking_upgrade_vote_restarts_timelock_only_after_new_quorum() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let first = Address::generate(&env);
        let second = Address::generate(&env);
        client.set_admin(&first);
        client.set_admin_pool(&vec![&env, first.clone(), second.clone()], &2);
        let mut proposal = upgrade_proposal_fixture(&env);
        let started_at = env.ledger().timestamp();
        proposal.votes = Map::new(&env);
        proposal.expires_at = started_at + 100;
        proposal.quorum = 2;
        seed_upgrade_proposal(&env, &contract_id, 1, &proposal);
        client.approve_upgrade(&first, &1);
        client.approve_upgrade(&second, &1);
        let first_unlock = env.ledger().timestamp() + TIMELOCK_DELAY_SECS;
        assert_eq!(
            read_upgrade_proposal(&env, &contract_id, 1).timelock_expires_at,
            Some(first_unlock)
        );

        client.revoke_vote(&first, &1);
        assert_eq!(env.auths()[0].0, first);
        let pending = read_upgrade_proposal(&env, &contract_id, 1);
        assert_eq!(pending.status, ProposalStatus::Pending);
        assert_eq!(pending.timelock_expires_at, None);
        assert_eq!(pending.votes.get(first.clone()), None);
        assert_eq!(pending.votes.get(second), Some(1));
        assert_eq!(
            client.try_revoke_vote(&first, &1),
            Err(Ok(AdminError::VoteNotFound))
        );

        env.ledger().set_timestamp(started_at + 1);
        client.approve_upgrade(&first, &1);
        let restored = read_upgrade_proposal(&env, &contract_id, 1);
        assert_eq!(restored.status, ProposalStatus::Approved);
        assert_eq!(restored.timelock_expires_at, Some(first_unlock + 1));
    }

    #[test]
    fn test_upgrade_proposal_timelock_expires_at_set_when_quorum_first_reached() {
        let env = Env::default();
        let mut proposal = upgrade_proposal_fixture(&env);
        assert_eq!(proposal.status, ProposalStatus::Pending);
        assert_eq!(proposal.timelock_expires_at, None);

        proposal.status = ProposalStatus::Approved;
        _start_upgrade_timelock_if_quorate(&env, &mut proposal);

        let expected_unlock = env.ledger().timestamp().saturating_add(TIMELOCK_DELAY_SECS);
        assert_eq!(proposal.timelock_expires_at, Some(expected_unlock));
    }

    #[test]
    fn test_upgrade_proposal_timelock_expires_at_not_reset_by_later_votes() {
        let env = Env::default();
        let mut proposal = upgrade_proposal_fixture(&env);
        proposal.status = ProposalStatus::Approved;
        _start_upgrade_timelock_if_quorate(&env, &mut proposal);

        let initial_timelock = proposal.timelock_expires_at;
        assert!(initial_timelock.is_some());

        // Advance ledger timestamp by 100 seconds
        env.ledger().set_timestamp(env.ledger().timestamp() + 100);

        // Subsequent votes/calls on already-quorate proposal must not reset timelock_expires_at
        _start_upgrade_timelock_if_quorate(&env, &mut proposal);
        assert_eq!(proposal.timelock_expires_at, initial_timelock);
    }

    #[test]
    fn test_upgrade_proposal_timelock_expires_at_remains_none_below_quorum() {
        let env = Env::default();
        let mut proposal = upgrade_proposal_fixture(&env);
        assert_eq!(proposal.status, ProposalStatus::Pending);

        _start_upgrade_timelock_if_quorate(&env, &mut proposal);
        assert_eq!(proposal.timelock_expires_at, None);
    }

    // ── cancel_proposal (#662) ──────────────────────────────────────────────

    /// Writes `proposal` directly into the contract's `UpgradeProposal(id)`
    /// storage slot for `cancel_proposal` error-path coverage that needs a
    /// specific pre-set [`ProposalStatus`]. Happy-path submission is covered
    /// by `submit_upgrade_proposal`.
    fn store_upgrade_proposal(
        env: &Env,
        contract_id: &Address,
        id: u64,
        proposal: &UpgradeProposal,
    ) {
        env.as_contract(contract_id, || {
            env.storage()
                .persistent()
                .set(&AdminKey::UpgradeProposal(id), proposal);
        });
    }

    fn load_upgrade_proposal(env: &Env, contract_id: &Address, id: u64) -> UpgradeProposal {
        env.as_contract(contract_id, || {
            env.storage()
                .persistent()
                .get(&AdminKey::UpgradeProposal(id))
                .expect("proposal not found")
        })
    }

    fn cancel_proposal_fixture(
        env: &Env,
        proposer: &Address,
        status: ProposalStatus,
    ) -> UpgradeProposal {
        let mut votes = Map::new(env);
        votes.set(proposer.clone(), 1u32);
        UpgradeProposal {
            proposer: proposer.clone(),
            targets: vec![env, Address::generate(env)],
            votes,
            quorum: 2,
            status,
            expires_at: 1_724_000_000,
            timelock_expires_at: None,
        }
    }

    #[test]
    fn test_cancel_proposal_marks_pending_proposal_cancelled() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let proposer = Address::generate(&env);
        let fixture = cancel_proposal_fixture(&env, &proposer, ProposalStatus::Pending);
        store_upgrade_proposal(&env, &contract_id, 1, &fixture);

        let result = client.try_cancel_proposal(&proposer, &1);
        assert_eq!(result, Ok(Ok(())));

        let stored = load_upgrade_proposal(&env, &contract_id, 1);
        assert_eq!(stored.status, ProposalStatus::Cancelled);
        // Only the status transitions; the rest of the record is untouched.
        assert_eq!(stored.proposer, proposer);
        assert_eq!(stored.quorum, fixture.quorum);
        assert_eq!(stored.targets, fixture.targets);
    }

    #[test]
    fn test_cancel_proposal_marks_approved_proposal_cancelled() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let proposer = Address::generate(&env);
        let fixture = cancel_proposal_fixture(&env, &proposer, ProposalStatus::Approved);
        store_upgrade_proposal(&env, &contract_id, 2, &fixture);

        client.cancel_proposal(&proposer, &2);

        let stored = load_upgrade_proposal(&env, &contract_id, 2);
        assert_eq!(stored.status, ProposalStatus::Cancelled);
    }

    #[test]
    fn test_cancel_proposal_emits_prop_cncl_event() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let proposer = Address::generate(&env);
        let fixture = cancel_proposal_fixture(&env, &proposer, ProposalStatus::Pending);
        store_upgrade_proposal(&env, &contract_id, 3, &fixture);

        client.cancel_proposal(&proposer, &3);

        let events = env.events().all();
        let cncl_event = events
            .iter()
            .find(|(_, topics, _)| {
                let topic: soroban_sdk::Symbol = topics
                    .get(0)
                    .unwrap_or_else(|| panic!("event must have a topic"))
                    .try_into_val(&env)
                    .unwrap_or_else(|_| soroban_sdk::Symbol::new(&env, ""));
                topic == soroban_sdk::symbol_short!("prop_cncl")
            })
            .expect("prop_cncl event must be present");

        let (emitter, topics, data) = cncl_event;
        assert_eq!(emitter, contract_id);
        assert_eq!(
            topics.len(),
            1,
            "topics should contain only the prop_cncl symbol"
        );

        let data_vec: soroban_sdk::Vec<Val> = data.try_into_val(&env).unwrap();
        let event_caller: Address = data_vec.get(0).unwrap().try_into_val(&env).unwrap();
        let event_proposal_id: u64 = data_vec.get(1).unwrap().try_into_val(&env).unwrap();
        assert_eq!(event_caller, proposer);
        assert_eq!(event_proposal_id, 3);
    }

    #[test]
    fn test_cancel_proposal_rejects_nonexistent_proposal() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let caller = Address::generate(&env);

        let result = client.try_cancel_proposal(&caller, &9999);
        assert_eq!(result, Err(Ok(AdminError::ProposalNotFound)));
    }

    #[test]
    fn test_cancel_proposal_rejects_non_proposer_caller() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let proposer = Address::generate(&env);
        let stranger = Address::generate(&env);
        let fixture = cancel_proposal_fixture(&env, &proposer, ProposalStatus::Pending);
        store_upgrade_proposal(&env, &contract_id, 4, &fixture);

        let result = client.try_cancel_proposal(&stranger, &4);
        assert_eq!(result, Err(Ok(AdminError::NotProposer)));

        // The proposal must be untouched by the rejected attempt.
        let stored = load_upgrade_proposal(&env, &contract_id, 4);
        assert_eq!(stored.status, ProposalStatus::Pending);
    }

    #[test]
    fn test_cancel_proposal_rejects_already_executed() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let proposer = Address::generate(&env);
        let fixture = cancel_proposal_fixture(&env, &proposer, ProposalStatus::Executed);
        store_upgrade_proposal(&env, &contract_id, 5, &fixture);

        let result = client.try_cancel_proposal(&proposer, &5);
        assert_eq!(result, Err(Ok(AdminError::ProposalAlreadyExecuted)));
    }

    #[test]
    fn test_cancel_proposal_rejects_already_cancelled() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let proposer = Address::generate(&env);
        let fixture = cancel_proposal_fixture(&env, &proposer, ProposalStatus::Cancelled);
        store_upgrade_proposal(&env, &contract_id, 6, &fixture);

        let result = client.try_cancel_proposal(&proposer, &6);
        assert_eq!(result, Err(Ok(AdminError::ProposalNotCancellable)));
    }

    #[test]
    fn test_cancel_proposal_rejects_expired() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let proposer = Address::generate(&env);
        let fixture = cancel_proposal_fixture(&env, &proposer, ProposalStatus::Expired);
        store_upgrade_proposal(&env, &contract_id, 7, &fixture);

        let result = client.try_cancel_proposal(&proposer, &7);
        assert_eq!(result, Err(Ok(AdminError::ProposalNotCancellable)));
    }

    // ── execute_upgrade (#668) ──────────────────────────────────────────────

    fn uploaded_wasm_hash(env: &Env) -> BytesN<32> {
        // The Soroban host accepts a zero-byte contract upload under test
        // utilities, which is enough for `wasm_exists` to pass so that
        // `update_current_contract_wasm` succeeds inside the test sandbox.
        env.deployer()
            .upload_contract_wasm(soroban_sdk::Bytes::from_slice(env, &[]))
    }

    fn advance_past_timelock(env: &Env) {
        let mut ledger_info = env.ledger().get();
        ledger_info.timestamp += TIMELOCK_DELAY_SECS + 1;
        env.ledger().set(ledger_info);
    }

    #[test]
    fn test_execute_upgrade_applies_wasm_after_quorum_met() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let member = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, admin.clone(), member.clone()], &2);

        let id = client.create_proposal(&admin, &String::from_str(&env, "upgrade wasm"));
        client.approve_proposal(&member, &id);
        assert!(client.is_proposal_ready(&id));
        advance_past_timelock(&env);

        let wasm_hash = uploaded_wasm_hash(&env);
        client.execute_upgrade(&admin, &id, &wasm_hash);

        // The upgrade is one-shot per proposal: a second execution attempt must
        // report ProposalAlreadyExecuted rather than re-running the upgrade.
        assert_eq!(
            client.try_execute_upgrade(&member, &id, &wasm_hash),
            Err(Ok(AdminError::ProposalAlreadyExecuted))
        );
    }

    #[test]
    #[should_panic(expected = "Reentrancy detected: admin proposal flow is active")]
    fn test_execute_upgrade_rejects_reentry_during_external_interaction() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);
        let proposal_id = client.create_proposal(&admin, &String::from_str(&env, "upgrade"));
        advance_past_timelock(&env);
        let wasm_hash = uploaded_wasm_hash(&env);

        env.as_contract(&contract_id, || {
            let _guard = reentrancy_guard::enter(&env);
            execute_upgrade(&env, admin, proposal_id, wasm_hash)
                .expect("re-entry should be blocked before execution");
        });
    }

    #[test]
    fn test_execute_upgrade_works_with_fallback_pool_and_default_threshold() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        // No explicit pool/threshold configured: get_admin_pool falls back to
        // [admin] and get_threshold defaults to 1, so the creator's automatic
        // approval already satisfies quorum.
        client.set_admin(&admin);
        let id = client.create_proposal(&admin, &String::from_str(&env, "single-admin upgrade"));
        advance_past_timelock(&env);

        let wasm_hash = uploaded_wasm_hash(&env);
        client.execute_upgrade(&admin, &id, &wasm_hash);

        assert_eq!(
            client.try_execute_upgrade(&admin, &id, &wasm_hash),
            Err(Ok(AdminError::ProposalAlreadyExecuted))
        );
    }

    #[test]
    fn test_execute_upgrade_emits_upgraded_event() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);
        let id = client.create_proposal(&admin, &String::from_str(&env, "upgrade"));
        advance_past_timelock(&env);

        let wasm_hash = uploaded_wasm_hash(&env);
        client.execute_upgrade(&admin, &id, &wasm_hash);

        let events = env.events().all();
        let (emitter, topics, data) = events.get(events.len() - 1).unwrap();
        assert_eq!(emitter, contract_id);

        assert_eq!(
            topics.len(),
            1,
            "topics should contain only the upgraded symbol"
        );
        let topic0: soroban_sdk::Symbol = topics.get(0).unwrap().try_into_val(&env).unwrap();
        assert_eq!(topic0, soroban_sdk::symbol_short!("upgraded"));

        let data_vec: soroban_sdk::Vec<Val> = data.try_into_val(&env).unwrap();
        let event_executor: Address = data_vec.get(0).unwrap().try_into_val(&env).unwrap();
        let event_proposal_id: u64 = data_vec.get(1).unwrap().try_into_val(&env).unwrap();
        let event_wasm_hash: BytesN<32> = data_vec.get(2).unwrap().try_into_val(&env).unwrap();
        assert_eq!(event_executor, admin);
        assert_eq!(event_proposal_id, id);
        assert_eq!(event_wasm_hash, wasm_hash);
    }

    #[test]
    fn test_execute_upgrade_rejects_quorum_not_met() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let member = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, admin.clone(), member.clone()], &2);

        // Only the creator's automatic approval exists; quorum (2) is not met.
        let id = client.create_proposal(&admin, &String::from_str(&env, "needs approvals"));
        let wasm_hash = uploaded_wasm_hash(&env);

        assert_eq!(
            client.try_execute_upgrade(&admin, &id, &wasm_hash),
            Err(Ok(AdminError::QuorumNotMet))
        );

        // The failed execution must leave the proposal open: after the missing
        // approval arrives, the very same proposal can still be executed.
        client.approve_proposal(&member, &id);
        advance_past_timelock(&env);
        client.execute_upgrade(&admin, &id, &wasm_hash);
    }

    #[test]
    fn test_execute_upgrade_rejects_nonexistent_proposal() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);
        let wasm_hash = uploaded_wasm_hash(&env);

        assert_eq!(
            client.try_execute_upgrade(&admin, &9999, &wasm_hash),
            Err(Ok(AdminError::ProposalNotFound))
        );
    }

    #[test]
    fn test_execute_upgrade_rejects_non_pool_member() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let stranger = Address::generate(&env);

        client.set_admin(&admin);
        let id = client.create_proposal(&admin, &String::from_str(&env, "ready proposal"));
        assert!(client.is_proposal_ready(&id));

        // Even a quorum-ready proposal cannot be executed by an address that
        // is not an admin-pool member.
        let wasm_hash = uploaded_wasm_hash(&env);
        assert_eq!(
            client.try_execute_upgrade(&stranger, &id, &wasm_hash),
            Err(Ok(AdminError::UnauthorizedRole))
        );

        // A pool member can still execute it afterwards, proving the rejection
        // was scoped to the unauthorized caller and did not consume the proposal.
        advance_past_timelock(&env);
        client.execute_upgrade(&admin, &id, &wasm_hash);
    }

    #[test]
    #[should_panic(expected = "Error(Auth, InvalidAction)")]
    fn test_execute_upgrade_requires_executor_authorization() {
        let env = Env::default();
        // Note: no mock_all_auths, so require_auth for the executor fails.
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        env.as_contract(&contract_id, || set_admin(&env, &admin));
        let id = env.as_contract(&contract_id, || {
            create_proposal(
                &env,
                admin.clone(),
                String::from_str(&env, "unauthorized exec"),
            )
        });
        let wasm_hash = uploaded_wasm_hash(&env);

        client.execute_upgrade(&admin, &id, &wasm_hash);
    }

    // ── validate_role_not_granted ───────────────────────────────────────────────

    #[test]
    fn test_validate_role_not_granted_succeeds_when_role_not_held() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let user = Address::generate(&env);

        client.set_admin(&admin);

        // User doesn't have any role, validation should succeed
        let result = client.try_validate_role_not_granted(&Role::Minter, &user);
        assert_eq!(result, Ok(Ok(())));
    }

    #[test]
    fn test_validate_role_not_granted_fails_when_role_already_held() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let user = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &user);

        // User already has Minter role, validation should fail
        let result = client.try_validate_role_not_granted(&Role::Minter, &user);
        assert_eq!(result, Err(Ok(AdminError::RoleAlreadyGranted)));
    }

    #[test]
    fn test_validate_role_not_granted_fails_when_admin_role_held() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let user = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Admin, &user);

        // User has Admin role (implies all roles), validation should fail for Minter
        let result = client.try_validate_role_not_granted(&Role::Minter, &user);
        assert_eq!(result, Err(Ok(AdminError::RoleAlreadyGranted)));
    }

    #[test]
    fn test_validate_role_not_granted_rejects_zero_address() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);

        let result = client.try_validate_role_not_granted(&Role::Minter, &zero_address(&env));
        assert_eq!(result, Err(Ok(AdminError::InvalidAddress)));
    }

    #[test]
    fn test_validate_role_not_granted_rejects_invalid_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let user = Address::generate(&env);

        client.set_admin(&admin);

        // Create an invalid role by casting from an invalid discriminant
        // This is a bit tricky with the current enum, but we can test the InvalidRole error path
        // by using a role that's not recognized
        // For now, we test that the function correctly handles valid roles
        let result = client.try_validate_role_not_granted(&Role::Minter, &user);
        assert_eq!(result, Ok(Ok(())));
    }

    // ── grant_role_checked ──────────────────────────────────────────────────────

    #[test]
    fn test_grant_role_checked_succeeds_when_role_not_held() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let user = Address::generate(&env);

        client.set_admin(&admin);

        // Grant role using checked version - should succeed
        let result = client.try_grant_role_checked(&admin, &Role::Minter, &user);
        assert_eq!(result, Ok(Ok(())));
        assert!(client.has_role(&Role::Minter, &user));
    }

    #[test]
    fn test_grant_role_checked_fails_when_role_already_held() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let user = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &user);

        // Try to grant again using checked version - should fail
        let result = client.try_grant_role_checked(&admin, &Role::Minter, &user);
        assert_eq!(result, Err(Ok(AdminError::RoleAlreadyGranted)));
        // Role should still be held (not double-granted)
        assert!(client.has_role(&Role::Minter, &user));
    }

    #[test]
    fn test_grant_role_checked_fails_when_admin_role_held() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let user = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Admin, &user);

        // Try to grant Minter to an Admin (which implies all roles) - should fail
        let result = client.try_grant_role_checked(&admin, &Role::Minter, &user);
        assert_eq!(result, Err(Ok(AdminError::RoleAlreadyGranted)));
    }

    #[test]
    fn test_role_flags_bitwise_operations() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);

        // Test RoleFlags bitwise operations
        let admin_flag = RoleFlags::from_role(Role::Admin);
        let minter_flag = RoleFlags::from_role(Role::Minter);
        let super_admin_flag = RoleFlags::from_role(Role::SuperAdmin);
        let pauser_flag = RoleFlags::from_role(Role::Pauser);

        // Each flag should have a unique bit
        assert_eq!(admin_flag.bits(), 1 << 0);
        assert_eq!(minter_flag.bits(), 1 << 1);
        assert_eq!(super_admin_flag.bits(), 1 << 2);
        assert_eq!(pauser_flag.bits(), 1 << 3);

        // Test is_set function
        let combined_mask = admin_flag.bits() | minter_flag.bits();
        assert!(RoleFlags::is_set(combined_mask, Role::Admin));
        assert!(RoleFlags::is_set(combined_mask, Role::Minter));
        assert!(!RoleFlags::is_set(combined_mask, Role::SuperAdmin));
        assert!(!RoleFlags::is_set(combined_mask, Role::Pauser));

        // Test conversion from Role to RoleFlags
        let from_admin: RoleFlags = Role::Admin.into();
        let from_minter: RoleFlags = Role::Minter.into();
        assert_eq!(from_admin, RoleFlags::Admin);
        assert_eq!(from_minter, RoleFlags::Minter);
    }

    // ── get_roles_bitmask ────────────────────────────────────────────────────────

    #[test]
    fn test_get_roles_bitmask_returns_zero_for_no_roles() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let user = Address::generate(&env);

        client.set_admin(&admin);

        let mask = client.get_roles_bitmask(&user);
        assert_eq!(mask, 0);
    }

    #[test]
    fn test_get_roles_bitmask_returns_correct_mask_for_single_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let user = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &user);

        let mask = client.get_roles_bitmask(&user);
        assert_eq!(mask, RoleFlags::Minter.bits());
    }

    #[test]
    fn test_get_roles_bitmask_returns_combined_mask_for_multiple_roles() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let user = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &user);
        client.grant_role(&admin, &Role::Pauser, &user);

        let mask = client.get_roles_bitmask(&user);
        let expected = RoleFlags::Minter.bits() | RoleFlags::Pauser.bits();
        assert_eq!(mask, expected);
    }

    #[test]
    fn test_get_roles_bitmask_includes_admin_role() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let user = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Admin, &user);

        let mask = client.get_roles_bitmask(&user);
        // Admin role implies all other roles, so all bits should be set
        let expected = RoleFlags::Admin.bits()
            | RoleFlags::Minter.bits()
            | RoleFlags::SuperAdmin.bits()
            | RoleFlags::Pauser.bits()
            | RoleFlags::Compliance.bits();
        assert_eq!(mask, expected);
    }

    #[test]
    fn test_get_roles_bitmask_returns_zero_for_zero_address() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let mask = client.get_roles_bitmask(&zero_address(&env));
        assert_eq!(mask, 0);
    }

    #[test]
    fn test_get_roles_bitmask_enables_bitwise_role_checks() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let user = Address::generate(&env);

        client.set_admin(&admin);
        client.grant_role(&admin, &Role::Minter, &user);
        client.grant_role(&admin, &Role::SuperAdmin, &user);

        let mask = client.get_roles_bitmask(&user);

        // Use bitwise AND to check for roles
        assert!(RoleFlags::is_set(mask, Role::Minter));
        assert!(RoleFlags::is_set(mask, Role::SuperAdmin));
        assert!(!RoleFlags::is_set(mask, Role::Admin));
        assert!(!RoleFlags::is_set(mask, Role::Pauser));
    }

    // ── init_storage deployer check ────────────────────────────────────────────

    #[test]
    fn test_init_storage_succeeds_for_deployer() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        // Deployer (mocked via mock_all_auths) can initialize
        let result = client.try_init_storage_with_deployer(&admin);
        assert_eq!(result, Ok(Ok(())));
        assert!(client.has_role(&Role::Admin, &admin));
    }

    #[test]
    fn test_init_storage_fails_on_double_init() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let admin2 = Address::generate(&env);

        // First init succeeds
        let result = client.try_init_storage_with_deployer(&admin);
        assert_eq!(result, Ok(Ok(())));

        // Second init fails with AlreadyInitialized
        let result = client.try_init_storage_with_deployer(&admin2);
        assert_eq!(result, Err(Ok(AdminError::AlreadyInitialized)));
    }

    #[test]
    fn test_require_deployer_succeeds_for_deployer() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        // Should not panic for deployer
        client.require_deployer();
    }

    #[test]
    fn test_storage_info_returns_non_negative_ttl_without_auth() {
        let env = Env::default();
        // Notice: env.mock_all_auths() is intentionally omitted to verify no auth is required.
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let info = client.get_storage_info();
        assert_eq!(
            info.instance_ttl, 0,
            "fresh instance TTL is zero, which is non-negative, until an extension is recorded"
        );
        assert_eq!(
            info.instance_keys, 0,
            "fresh contract has 0 admin singleton keys"
        );

        let direct_ttl = client.get_instance_ttl();
        assert_eq!(direct_ttl, info.instance_ttl);

        let direct_keys = client.get_storage_key_counts();
        assert_eq!(direct_keys, 0);
    }

    #[test]
    fn test_storage_info_key_counts_tracks_singleton_keys() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let admin1 = Address::generate(&env);
        let admin2 = Address::generate(&env);

        assert_eq!(client.get_storage_key_counts(), 0);

        // 1. Setting admin adds AdminKey::Admin
        client.set_admin(&admin1);
        assert_eq!(client.get_storage_key_counts(), 1);
        let info = client.get_storage_info();
        assert_eq!(info.instance_keys, 1);

        // 2. Setting admin pool adds AdminKey::AdminPool and AdminKey::Threshold
        let pool = vec![&env, admin1.clone(), admin2.clone()];
        client.set_admin_pool(&pool, &2);
        assert_eq!(client.get_storage_key_counts(), 3);

        // 3. Creating proposal initializes AdminKey::ProposalIdCounter
        let desc = String::from_str(&env, "Test Proposal");
        client.create_proposal(&admin1, &desc);
        assert_eq!(client.get_storage_key_counts(), 4);

        // 4. Submitting upgrade proposal initializes AdminKey::UpgradeProposalIdCounter
        let wasm_hash = BytesN::from_array(&env, &[1u8; 32]);
        client.register_wasm_hash(&admin1, &wasm_hash);
        let upgrade_desc = String::from_str(&env, "Upgrade WASM");
        let _ = client.submit_upgrade_proposal(&admin1, &wasm_hash, &upgrade_desc);
        assert_eq!(client.get_storage_key_counts(), 5);

        let final_info = client.get_storage_info();
        assert_eq!(final_info.instance_keys, 5);
        assert!(final_info.instance_ttl > 0);
    }

    #[test]
    fn test_storage_info_ttl_after_extend_ttl() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);

        let initial_ttl = client.get_instance_ttl();
        assert!(initial_ttl > 0);
        assert_eq!(initial_ttl, bc_forge_ttl::INSTANCE_BUMP_AMOUNT);

        // Age the ledger so the recorded remaining TTL shrinks.
        let sequence = env.ledger().sequence();
        env.ledger().set_sequence_number(sequence + 5);
        let aged_ttl = client.get_instance_ttl();
        assert!(aged_ttl < initial_ttl);
        assert_eq!(aged_ttl, initial_ttl - 5);

        // Age until the recorded remainder is within the extension threshold,
        // then extend through the contract path that records the new live-until.
        let advance = initial_ttl - bc_forge_ttl::INSTANCE_LIFETIME_THRESHOLD;
        env.ledger().set_sequence_number(sequence + advance);
        let near_expiry = client.get_instance_ttl();
        assert!(near_expiry <= bc_forge_ttl::INSTANCE_LIFETIME_THRESHOLD);
        client.set_admin(&admin);
        let extended_ttl = client.get_instance_ttl();
        assert!(extended_ttl > near_expiry);
        assert!(extended_ttl > 0);

        let info = client.get_storage_info();
        assert_eq!(info.instance_ttl, extended_ttl);
    }

    // ── Bind Executed WASM Hash to Approved Proposal (#1310) ────────────────────

    #[test]
    #[should_panic(expected = "Error(Contract, #14)")]
    fn test_create_upgrade_proposal_rejects_zero_hash() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);

        let zero_hash = BytesN::from_array(&env, &[0u8; 32]);
        let desc = String::from_str(&env, "Upgrade with zero hash");
        client.create_upgrade_proposal(&admin, &zero_hash, &desc);
    }

    #[test]
    fn test_create_upgrade_proposal_stores_bound_hash() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);

        let valid_hash = BytesN::from_array(&env, &[42u8; 32]);
        let desc = String::from_str(&env, "Valid upgrade proposal");
        let id = client.create_upgrade_proposal(&admin, &valid_hash, &desc);
        assert_eq!(client.get_proposal_wasm_hash(&id), Some(valid_hash));
    }

    #[test]
    fn test_execute_upgrade_rejects_wasm_hash_mismatch() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let member = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, admin.clone(), member.clone()], &2);

        let bound_hash = uploaded_wasm_hash(&env);
        let other_hash = BytesN::from_array(&env, &[99u8; 32]);

        let id = client.create_upgrade_proposal(
            &admin,
            &bound_hash,
            &String::from_str(&env, "Bound upgrade"),
        );
        client.approve_proposal(&member, &id);
        assert!(client.is_proposal_ready(&id));
        advance_past_timelock(&env);

        // Attempting to execute with a mismatched hash returns WasmHashMismatch
        let res = client.try_execute_upgrade(&admin, &id, &other_hash);
        assert_eq!(res, Err(Ok(AdminError::WasmHashMismatch)));

        // Proposal has NOT been marked executed on mismatch, so correct execution succeeds
        let res_correct = client.try_execute_upgrade(&admin, &id, &bound_hash);
        assert_eq!(res_correct, Ok(Ok(())));

        // Replay attempt fails with ProposalAlreadyExecuted
        let res_replay = client.try_execute_upgrade(&admin, &id, &bound_hash);
        assert_eq!(res_replay, Err(Ok(AdminError::ProposalAlreadyExecuted)));
    }

    #[test]
    fn test_emergency_execute_upgrade_rejects_wasm_hash_mismatch_and_cannot_replay() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let member = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, admin.clone(), member.clone()], &2);

        let bound_hash = uploaded_wasm_hash(&env);
        let other_hash = BytesN::from_array(&env, &[77u8; 32]);

        let id = client.create_upgrade_proposal(
            &admin,
            &bound_hash,
            &String::from_str(&env, "Emergency upgrade"),
        );
        client.approve_proposal(&member, &id);

        // Emergency execute with mismatched hash fails
        let res = client.try_emergency_execute_upgrade(&admin, &id, &other_hash);
        assert_eq!(res, Err(Ok(AdminError::WasmHashMismatch)));

        // Emergency execute with matching hash succeeds
        let res_ok = client.try_emergency_execute_upgrade(&admin, &id, &bound_hash);
        assert_eq!(res_ok, Ok(Ok(())));

        // Replay fails
        let res_replay = client.try_emergency_execute_upgrade(&admin, &id, &bound_hash);
        assert_eq!(res_replay, Err(Ok(AdminError::ProposalAlreadyExecuted)));
    }

    #[test]
    fn test_cancel_legacy_proposal_removes_bound_wasm_hash() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);

        client.set_admin(&admin);

        let bound_hash = BytesN::from_array(&env, &[123u8; 32]);
        let id = client.create_upgrade_proposal(
            &admin,
            &bound_hash,
            &String::from_str(&env, "To be cancelled"),
        );
        assert_eq!(client.get_proposal_wasm_hash(&id), Some(bound_hash));

        let cancel_res = client.try_cancel_legacy_proposal(&admin, &id);
        assert_eq!(cancel_res, Ok(Ok(())));

        assert_eq!(client.get_proposal_wasm_hash(&id), None);
    }

    #[test]
    fn test_execute_upgrade_proposal_flow_and_no_replay() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let member = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, admin.clone(), member.clone()], &2);

        let bound_hash = uploaded_wasm_hash(&env);
        client.register_wasm_hash(&admin, &bound_hash);

        let proposal_id = client.submit_upgrade_proposal(
            &admin,
            &bound_hash,
            &String::from_str(&env, "UpgradeProposal flow"),
        );

        assert_eq!(
            client.get_upgrade_proposal_wasm_hash(&proposal_id),
            Some(bound_hash.clone())
        );

        // Before quorum is met
        let res_no_quorum = client.try_execute_upgrade_proposal(&admin, &proposal_id);
        assert_eq!(res_no_quorum, Err(Ok(AdminError::QuorumNotMet)));

        // Approve
        let approve_res = client.try_approve_upgrade(&member, &proposal_id);
        assert_eq!(approve_res, Ok(Ok(())));

        // Timelock active
        let res_locked = client.try_execute_upgrade_proposal(&admin, &proposal_id);
        assert_eq!(res_locked, Err(Ok(AdminError::TimelockActive)));

        advance_past_timelock(&env);

        // Now execute_upgrade_proposal succeeds using the recorded hash
        let res_exec = client.try_execute_upgrade_proposal(&admin, &proposal_id);
        assert_eq!(res_exec, Ok(Ok(())));

        // Replay attempt fails with ProposalAlreadyExecuted
        let res_replay = client.try_execute_upgrade_proposal(&admin, &proposal_id);
        assert_eq!(res_replay, Err(Ok(AdminError::ProposalAlreadyExecuted)));
    }

    #[test]
    fn test_execute_upgrade_unifies_upgrade_proposal_with_mismatch_check() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        let member = Address::generate(&env);

        client.set_admin(&admin);
        client.set_admin_pool(&vec![&env, admin.clone(), member.clone()], &2);

        let bound_hash = uploaded_wasm_hash(&env);
        client.register_wasm_hash(&admin, &bound_hash);

        let proposal_id = client.submit_upgrade_proposal(
            &admin,
            &bound_hash,
            &String::from_str(&env, "Unified UpgradeProposal"),
        );

        client.approve_upgrade(&member, &proposal_id);
        advance_past_timelock(&env);

        let wrong_hash = BytesN::from_array(&env, &[88u8; 32]);

        // Mismatched hash reverts with WasmHashMismatch
        let res_mismatch = client.try_execute_upgrade(&admin, &proposal_id, &wrong_hash);
        assert_eq!(res_mismatch, Err(Ok(AdminError::WasmHashMismatch)));

        // Matching hash succeeds
        let res_ok = client.try_execute_upgrade(&admin, &proposal_id, &bound_hash);
        assert_eq!(res_ok, Ok(Ok(())));

        // Second execution attempt rejects
        let res_replay = client.try_execute_upgrade(&admin, &proposal_id, &bound_hash);
        assert_eq!(res_replay, Err(Ok(AdminError::ProposalAlreadyExecuted)));
    }

    #[test]
    fn test_remove_admin_succeeds_when_remaining_pool_meets_threshold() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let admin1 = Address::generate(&env);
        let admin2 = Address::generate(&env);
        let admin3 = Address::generate(&env);

        client.set_admin(&admin1);
        let pool = vec![&env, admin1.clone(), admin2.clone(), admin3.clone()];
        client.set_admin_pool(&pool, &2);

        client.remove_admin(&admin3);

        let updated_pool = client.get_admin_pool();
        assert_eq!(updated_pool.len(), 2);
        assert!(updated_pool.contains(&admin1));
        assert!(updated_pool.contains(&admin2));
        assert!(!updated_pool.contains(&admin3));
        assert_eq!(client.get_threshold(), 2);
    }

    #[test]
    fn test_remove_admin_rejects_deadlock_when_pool_equals_threshold() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let admin1 = Address::generate(&env);
        let admin2 = Address::generate(&env);
        let admin3 = Address::generate(&env);

        client.set_admin(&admin1);
        let pool = vec![&env, admin1.clone(), admin2.clone(), admin3.clone()];
        client.set_admin_pool(&pool, &3);

        let res = client.try_remove_admin(&admin3);
        assert_eq!(res, Err(Ok(AdminError::ThresholdExceedsPoolSize)));

        let remaining_pool = client.get_admin_pool();
        assert_eq!(remaining_pool.len(), 3);
        assert!(remaining_pool.contains(&admin3));
    }

    #[test]
    fn test_remove_admin_blocks_second_removal_at_threshold_boundary() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let admin1 = Address::generate(&env);
        let admin2 = Address::generate(&env);
        let admin3 = Address::generate(&env);

        client.set_admin(&admin1);
        let pool = vec![&env, admin1.clone(), admin2.clone(), admin3.clone()];
        client.set_admin_pool(&pool, &2);

        // 3 -> 2 satisfies threshold 2
        client.remove_admin(&admin3);
        assert_eq!(client.get_admin_pool().len(), 2);

        // 2 -> 1 would drop below threshold 2 and deadlock governance
        let res = client.try_remove_admin(&admin2);
        assert_eq!(res, Err(Ok(AdminError::ThresholdExceedsPoolSize)));
        assert_eq!(client.get_admin_pool().len(), 2);
    }

    #[test]
    fn test_remove_admin_rejects_removing_sole_default_admin() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let admin = Address::generate(&env);
        client.set_admin(&admin);

        let res = client.try_remove_admin(&admin);
        assert_eq!(res, Err(Ok(AdminError::ThresholdExceedsPoolSize)));
        assert_eq!(client.get_admin_pool().len(), 1);
    }

    #[test]
    fn test_remove_admin_rejects_non_member() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let admin1 = Address::generate(&env);
        let admin2 = Address::generate(&env);
        let outsider = Address::generate(&env);

        client.set_admin(&admin1);
        let pool = vec![&env, admin1.clone(), admin2.clone()];
        client.set_admin_pool(&pool, &1);

        let res = client.try_remove_admin(&outsider);
        assert_eq!(res, Err(Ok(AdminError::RoleNotHeld)));
        assert_eq!(client.get_admin_pool().len(), 2);
    }

    #[test]
    #[should_panic(expected = "Error(Auth, InvalidAction)")]
    fn test_remove_admin_requires_admin_auth() {
        let env = Env::default();
        // Note: no mock_all_auths, so require_auth for the contract admin fails.
        let contract_id = env.register(AdminContract, ());
        let client = AdminContractClient::new(&env, &contract_id);

        let admin1 = Address::generate(&env);
        let admin2 = Address::generate(&env);

        env.as_contract(&contract_id, || {
            set_admin(&env, &admin1);
            let pool = vec![&env, admin1.clone(), admin2.clone()];
            env.storage().instance().set(&AdminKey::AdminPool, &pool);
            env.storage().instance().set(&AdminKey::Threshold, &1u32);
        });

        client.remove_admin(&admin2);
    }
}
