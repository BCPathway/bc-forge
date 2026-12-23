# Architecture specification

This document describes the current bc-forge contract workspace. It is a
maintainer-facing map of module boundaries, state ownership, and runtime call
flows; public ABI details remain documented by each crate's Rust API.

## System context

```mermaid
flowchart LR
    Client[SDK or dApp] --> Token[BcForgeToken]
    Client --> Wrapper[WrapperContract]
    Wrapper --> Underlying[External SEP-41 token]

    Token --> Admin[admin]
    Token --> Lifecycle[lifecycle]
    Token --> RateLimit[rate-limit]
    Token --> TTL[ttl]
    Wrapper --> Admin
    Wrapper --> Lifecycle
    Vesting[vesting] --> Admin
    Vesting --> Token
```

`BcForgeToken` and `WrapperContract` are deployable contracts. The admin,
lifecycle, rate-limit, and TTL crates are reusable policy modules linked into
deployable contracts. The vesting contract escrows tokens and releases them
according to schedules. The wrapper locks an external SEP-41 asset and mints a
matching wrapped balance.

## Workspace components

| Crate | Responsibility | Primary state |
| --- | --- | --- |
| `contracts/token` | SEP-41 balances, allowances, supply, minting, fees, and upgrades | supply, balances, allowances, metadata, fee configuration |
| `contracts/admin` | roles and multi-signature governance | admin, role assignments, admin pool, proposals |
| `contracts/lifecycle` | emergency pause state and guards | paused flag |
| `contracts/rate-limit` | transfer and mint limits | per-address rate windows |
| `contracts/ttl` | shared ledger-entry lifetime policy | constants and TTL helpers |
| `contracts/vesting` | time-based token release | vesting schedules and claimed amounts |
| `contracts/wrapper` | SEP-41 wrapping and unwrapping | underlying asset, wrapped balances, supply, allowances |
| `e2e` | cross-crate contract tests | test-only fixtures |

The root Cargo workspace includes every directory under `contracts/*` and uses
the contract crates as its default members.

## Token call path

```mermaid
sequenceDiagram
    actor User
    participant Token as BcForgeToken
    participant Policy as Admin / Lifecycle / Rate limit
    participant Storage as Soroban storage

    User->>Token: state-changing entrypoint
    Token->>Policy: initialization, pause, role, and rate checks
    Policy->>User: require_auth when authorization is required
    Token->>Storage: read current state
    Token->>Storage: write validated state
    Token->>Storage: extend relevant TTL
    Token-->>User: result and contract event
```

Checks occur before balance or supply mutation. Operations that move a user's
funds require that user's authorization. Privileged operations additionally
pass through the appropriate role guard. Public token calls refresh instance
TTL, while address-scoped records refresh their persistent TTL when used.

## Storage model

```mermaid
flowchart TD
    Instance[Instance storage]
    Persistent[Persistent storage]

    Instance --> I1[metadata and total supply]
    Instance --> I2[admin, pause, fees, limits]
    Instance --> I3[governance pool and proposals]
    Persistent --> P1[balances and allowances]
    Persistent --> P2[role assignments]
    Persistent --> P3[vesting schedules]
    Persistent --> P4[per-address rate windows]
```

- **Instance storage** owns contract-wide configuration and aggregates.
- **Persistent storage** owns independently expiring address- or schedule-scoped
  records.
- Storage keys are contract types. Existing enum variants must not be reordered
  because their encoded discriminants are part of the upgrade-compatible state
  layout.
- New state-changing paths must apply the shared TTL policy to every record they
  create or update.

## Wrapper invariants

For a wrapper with equal decimal precision, wrapped supply must equal the amount
of underlying tokens held by the wrapper. When precisions differ, wrap and
unwrap scale amounts deterministically. Both flows:

1. reject invalid amounts;
2. check pause and initialization state;
3. acquire the instance-storage reentrancy lock;
4. perform the underlying token transfer;
5. update wrapped supply and account balance; and
6. release the lock.

The wrapper implements SEP-41, so clients can treat the wrapped asset like any
other Stellar token after wrapping.

## RBAC integration summary

The shared admin crate defines role semantics. Each deployable contract uses its
own Soroban storage, so assigning a role on the token does not assign that role
on the wrapper. An active `Admin` role satisfies all role checks; assign narrower
roles to operators who only need to mint (`Minter`), pause (`Pauser`), or perform
token compliance operations (`Compliance`). Upgrade paths that require
`SuperAdmin` still enforce their separate proposal, quorum, and timelock rules.

On the token, use `has_role` to check effective privileges and `grant_role` or
`revoke_role` to manage assignments. A role query is not proof of authorization:
privileged operations that use role guards also require the acting address to
authorize the invocation. Granting the same active direct assignment again
returns `RoleAlreadyGranted` (22). The zero address cannot hold a role.

Role assignments use a persistent per-address bitmask, with separate records for
time-limited assignments and a read fallback for legacy records. Preserve the
role variants, storage keys, and numeric errors when upgrading contracts. See the
[admin API reference](../contracts/admin/src/lib.rs) for NatSpec details and the
[upgrade guide](UPGRADE_GUIDE.md) for migration and governance.

## Other security boundaries

- Token and wrapper external-call paths use reentrancy locks.
- Arithmetic and input checks must complete before state mutation or external
  transfer wherever the flow permits.

## Compatibility rules

Changes are upgrade-compatible only when they preserve:

- existing contract function names and parameter encodings;
- numeric contract error values;
- storage-key discriminants and stored value types;
- SEP-41 behavior for token and wrapper entrypoints; and
- event topic/data shapes consumed by indexers.

Any intentional compatibility break requires a migration plan and an explicit
release note.
