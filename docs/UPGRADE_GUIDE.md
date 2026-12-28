# Upgrade Guide

This guide covers how to perform network upgrades for bc-forge Soroban smart
contracts. There are two upgrade paths depending on your governance model.

For an operational emergency checklist and step-by-step multisig ceremony runbook, see the [Upgrade Playbook](/UPGRADE_PLAYBOOK).

## Prerequisites

| Tool | Version | Purpose |
| --- | --- | --- |
| Rust | stable | Build WASM artifacts |
| `wasm32-unknown-unknown` target | — | Compile to WASM |
| `soroban` CLI | latest | Deploy and invoke contracts |
| `@bc-forge/sdk` | latest | TypeScript upgrade helper |

Install the WASM target if you haven't already:

```bash
rustup target add wasm32-unknown-unknown
```

### Required roles

- **Direct upgrade:** `SuperAdmin` (the configured `Admin` implicitly satisfies
  every role).
- **Governance upgrade:** Admin-pool membership with quorum approval.

## Build the new WASM

```bash
cargo build --target wasm32-unknown-unknown --release -p bc-forge-token
```

The optimized artifact is written to
`target/wasm32-unknown-unknown/release/bc_forge_token.wasm`. Copy or hash it
for the upgrade transaction.

To build all workspace contracts at once:

```bash
cargo build --target wasm32-unknown-unknown --release
```

Artifacts are placed under `target/wasm32-unknown-unknown/release/`:

| Contract | WASM file |
| --- | --- |
| Token | `bc_forge_token.wasm` |
| Admin | `bc_forge_admin.wasm` |
| Lifecycle | `bc_forge_lifecycle.wasm` |
| Wrapper | `bc_forge_wrapper.wasm` |
| Vesting | `bc_forge_vesting.wasm` |
| Rate-limit | `bc_forge_rate_limit.wasm` |
| Split | `bc_forge_split.wasm` |

## Path 1 — Direct SuperAdmin upgrade

Use this path when a single `SuperAdmin` key is authorized to perform the
upgrade. This is the simplest approach for testnet or single-owner deployments.

### Via CLI

```bash
# Upload the new WASM and get its hash
stellar contract install \
  --wasm target/wasm32-unknown-unknown/release/bc_forge_token.wasm \
  --source $SUPER_ADMIN_SECRET \
  --network testnet
```

The command prints a 32-byte hash. Use it to invoke the `upgrade` entrypoint:

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --source $SUPER_ADMIN_SECRET \
  --network testnet \
  -- \
  upgrade \
  --upgrader <SUPER_ADMIN_PUBLIC_KEY> \
  --new_wasm_hash <WASM_HASH>
```

### Via SDK

```typescript
import { bcForgeClient } from '@bc-forge/sdk';
import { Keypair } from '@stellar/stellar-sdk';

const client = new bcForgeClient({
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
  contractId: '<CONTRACT_ID>',
});

const adminKeypair = Keypair.fromSecret(process.env.SUPER_ADMIN_SECRET!);

// The WASM hash from `stellar contract install`
const newWasmHash = '<32_BYTE_HEX_HASH>';

const result = await client.upgrade(newWasmHash, adminKeypair);
console.log('Upgrade TX:', result.hash);
```

### Via deployment script

The wrapper deployment script in `deployments/` handles build, deploy, and
verify in one step:

```bash
# Bash
./deployments/deploy-wrapper-testnet.sh <ADMIN_SECRET_KEY>

# PowerShell
./deployments/deploy-wrapper-testnet.ps1 -AdminSeed "<ADMIN_SECRET_KEY>"
```

## Path 2 — Multi-sig governance upgrade

Use this path when the contract is governed by an admin pool with a quorum
threshold. This path enforces a 24-hour timelock between quorum and execution.

### Workflow

```mermaid
sequenceDiagram
    participant A as Admin pool member
    participant B as Admin pool member
    participant C as Admin pool member
    participant Contract as bc-forge contract

    A->>Contract: create_proposal("Upgrade to v2.1.0")
    Note right of Contract: proposal_id = 0
    A->>Contract: approve_proposal(A, 0)
    B->>Contract: approve_proposal(B, 0)
    Note right of Contract: quorum reached
    Note right of Contract: 24h timelock starts
    Note right of Contract: …24 hours pass…
    C->>Contract: execute_upgrade(C, 0, wasm_hash)
    Note right of Contract: WASM updated
```

### Step 1 — Configure the admin pool

If not already configured, set up the multi-sig pool:

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --source $ADMIN_SECRET \
  --network testnet \
  -- \
  set_admin_pool \
  --pool '["GABC...","GDEF...","GHIJ..."]' \
  --threshold 2
```

Or via SDK:

```typescript
await client.setAdminPool(
  ['GABC...', 'GDEF...', 'GHIJ...'],
  2,  // quorum threshold
  adminKeypair,
);
```

### Step 2 — Create the upgrade proposal

Any pool member can create a proposal. To securely bind the executable bytecode hash directly to the proposal state (#1310), use `create_upgrade_proposal`:

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --source $POOL_MEMBER_SECRET \
  --network testnet \
  -- \
  create_upgrade_proposal \
  --creator <POOL_MEMBER_PUBLIC_KEY> \
  --wasm_hash "$WASM_HASH" \
  --description "Upgrade to v2.1.0 — fix transfer overflow"
```

The command returns a proposal ID (e.g., `0`) and binds the approved WASM hash on-chain so arbitrary bytecode cannot be substituted once quorum is reached.

Legacy text-only proposals can also be created via `create_proposal`:

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --source $POOL_MEMBER_SECRET \
  --network testnet \
  -- \
  create_proposal \
  --creator <POOL_MEMBER_PUBLIC_KEY> \
  --description "Upgrade to v2.1.0 — fix transfer overflow"
```

The command returns a proposal ID (e.g., `0`).

### Step 3 — Collect approvals

Each additional pool member approves the proposal:

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --source $POOL_MEMBER_2_SECRET \
  --network testnet \
  -- \
  approve_proposal \
  --admin <POOL_MEMBER_2_PUBLIC_KEY> \
  --proposal_id 0
```

Or via SDK:

```typescript
await client.approveProposal(poolMember2PublicKey, 0n, poolMember2Keypair);
```

A signer can withdraw their own approval from a live legacy proposal with
`revoke_vote(voter, proposal_id)`. For a weighted upgrade proposal, use
`revoke_upgrade_vote(voter, proposal_id)` instead; the two proposal types
have separate ID namespaces. If quorum remains, the original timelock stays
in place. If quorum is lost, the timelock is cleared and starts again when
the proposal reaches quorum with new approvals while voting is still open.

### Step 4 — Wait for the timelock

Once quorum is reached, a mandatory 24-hour timelock begins. Check the
unlock time:

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  -- \
  get_proposal_unlock_time \
  --proposal_id 0
```

Returns a unix timestamp (seconds). Execution is permitted when
`current_timestamp >= unlock_time`.

### Step 5 — Execute the upgrade

After the timelock expires, any pool member can execute:

```bash
# Install new WASM
WASM_HASH=$(stellar contract install \
  --wasm target/wasm32-unknown-unknown/release/bc_forge_token.wasm \
  --source $ADMIN_SECRET \
  --network testnet)

# Execute the upgrade
stellar contract invoke \
  --id <CONTRACT_ID> \
  --source $POOL_MEMBER_SECRET \
  --network testnet \
  -- \
  execute_upgrade \
  --executor <POOL_MEMBER_PUBLIC_KEY> \
  --proposal_id 0 \
  --wasm_hash "$WASM_HASH"
```

> **Security Note (#1310):** If a WASM hash was bound to the proposal, `execute_upgrade` and `emergency_execute_upgrade` assert that `--wasm_hash` matches the bound hash on-chain; any mismatch will revert with `AdminError::WasmHashMismatch`.
> Proposals created via `submit_upgrade_proposal` can also be executed with `execute_upgrade_proposal`, which applies the upgrade using the bound hash automatically:
> ```bash
> stellar contract invoke \
>   --id <CONTRACT_ID> \
>   --source $POOL_MEMBER_SECRET \
>   --network testnet \
>   -- \
>   execute_upgrade_proposal \
>   --executor <POOL_MEMBER_PUBLIC_KEY> \
>   --proposal_id 0
> ```

Or via SDK:

```typescript
const result = await client.executeProposal(0n, poolMemberKeypair);
console.log('Upgrade TX:', result.hash);
```

## Migrating legacy contracts

If you have an existing contract that was deployed before the `SuperAdmin`
role was introduced, use `migrate_admin` to enable `SuperAdmin`-based guards
without resetting state.

### Option 1: CLI

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  -- \
  migrate_admin
```

### Option 2: TypeScript SDK

```typescript
import { bcForgeClient } from '@bc-forge/sdk';
import { Keypair } from '@stellar/stellar-sdk';

const client = new bcForgeClient({
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
  contractId: '<CONTRACT_ID>',
});

const adminKeypair = Keypair.fromSecret(process.env.ADMIN_SECRET!);
const result = await client.migrateAdmin(adminKeypair);
console.log('Migration TX:', result.hash);
```

### Option 3: Standalone migration script

A standalone migration script is available at `migrations/rbac-migration.ts`.
It provides a complete migration workflow with verification:

```bash
# Dry-run (simulate without submitting)
npx ts-node migrations/rbac-migration.ts \
  --rpc-url https://soroban-testnet.stellar.org \
  --network-passphrase "Test SDF Network ; September 2015" \
  --contract-id <CONTRACT_ID> \
  --admin-secret <ADMIN_SECRET> \
  --dry-run

# Execute migration
npx ts-node migrations/rbac-migration.ts \
  --rpc-url https://soroban-testnet.stellar.org \
  --network-passphrase "Test SDF Network ; September 2015" \
  --contract-id <CONTRACT_ID> \
  --admin-secret <ADMIN_SECRET>
```

The script performs the following steps:
1. Verifies the contract has an admin set
2. Checks if migration is already complete (idempotent)
3. Executes the migration transaction
4. Verifies the admin now has the SuperAdmin role

### Storage migration process

This is a one-shot, idempotent operation:
- Reads the current admin from instance storage (`AdminKey::Admin`).
- Creates a persistent `SuperAdmin(admin)` entry.
- Safe to call multiple times (no-op on subsequent calls).

### Token allowance storage (#913)

Older token WASM stored spending allowances as two persistent keys per
`(owner, spender)` pair:

| Key | Type | Meaning |
| --- | --- | --- |
| `Allowance(owner, spender)` | `i128` | Remaining allowance amount |
| `AllowanceExp(owner, spender)` | `u32` | Ledger sequence after which the allowance expires (`0` = no expiry) |

Upgraded token WASM uses a single struct value under `Allowance(owner, spender)`:

| Field | Type | Meaning |
| --- | --- | --- |
| `amount` | `i128` | Remaining allowance amount |
| `expiration_ledger` | `u32` | Expiration ledger (`0` = no expiry) |

**Migration behavior:** the first read or spend that touches a legacy pair copies
the amount and expiration into `AllowanceData`, writes it back under
`Allowance(owner, spender)`, and **removes** `AllowanceExp(owner, spender)`.
New `approve` calls write only the struct and never recreate the legacy key.

No separate migration transaction is required for allowances; upgrading the
contract WASM is sufficient. Integrators should treat `AllowanceExp` as
deprecated and must not write it after upgrade.

Use this **before** upgrading to a WASM version that requires `SuperAdmin`
guards (e.g., if the new code calls `require_super_admin` in `upgrade`).

## Post-upgrade verification

After every upgrade, verify the contract is functioning correctly.

### 1. Check the contract version

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  -- \
  version
```

### 2. Verify role assignments persist

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  -- \
  has_role \
  --role Admin \
  --address <ADMIN_PUBLIC_KEY>
```

### 3. Test a basic operation

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --source $MINTER_SECRET \
  --network testnet \
  -- \
  mint \
  --minter <MINTER_PUBLIC_KEY> \
  --to <TEST_RECIPIENT> \
  --amount 100
```

### 4. Confirm storage integrity

Role assignments, balances, fee config, and governance state are stored in
`persistent()` or `instance()` storage and survive WASM upgrades automatically.
No migration is needed for storage — only the contract code is replaced.

## Compatibility rules

Changes are upgrade-compatible only when they preserve:

- existing contract function names and parameter encodings;
- numeric contract error values (`TokenError`, `AdminError` discriminants);
- storage-key discriminants and stored value types (`AdminKey`, `DataKey`);
- SEP-41 behavior for token and wrapper entrypoints; and
- event topic/data shapes consumed by indexers.

Any intentional compatibility break requires a migration plan and an explicit
release note.

## Error reference

| Code | Variant | Meaning |
| --- | --- | --- |
| 3 | `UnauthorizedRole` | Executor is not an admin-pool member |
| 7 | `ProposalNotFound` | No proposal exists under the given ID |
| 8 | `QuorumNotMet` | Approval threshold not yet reached |
| 9 | `ProposalAlreadyExecuted` | Proposal was already executed |
| 10 | `TimelockActive` | 24-hour timelock has not yet expired |

## Timelock details

- **Delay:** 86,400 seconds (24 hours).
- **Start:** Snapshotted when quorum is first reached.
- **Boundary:** Inclusive — execution succeeds when
  `timestamp >= timelock_expires_at`.
- **Reset:** The unlock time is never reset once set.
- **Storage:** Stored under `AdminKey::ProposalTimelock(proposal_id)` in
  instance storage.

## Delayed privileged actions (#914)

Fee-config changes and ownership transfers on the token contract run through
the same review-window discipline as WASM upgrades, but with single-admin
bookkeeping instead of the pool quorum:

1. **Propose** — an admin calls `propose_privilege_action` with
   `SetFeeConfig` or `TransferOwnership(new_admin)`. The proposal records
   `executable_at = now + 86,400`.
2. **Review window** — during the 24-hour delay any admin can
   `cancel_privilege_action` (the emergency brake against a compromised
   key). UIs surface the pending state via `get_privilege_proposal`.
3. **Execute** — after the delay, the matching effect function
   (`set_fee_config` / `transfer_ownership`) consumes the proposal and
   applies the change. Executing without a live, elapsed proposal fails:
   - `TokenError::TimelockNotElapsed` (18) — the proposal is still inside
     the delay;
   - `TokenError::PrivilegeProposalNotFound` (19) — nothing was proposed,
     or the proposal was already consumed or cancelled.

Resubmitting a consumed or cancelled action starts a fresh 24-hour clock.

## Role renounce (#915)

Role holders can drop their own role with `renounce_role(caller, role)` —
no SuperAdmin counter-signature needed, which is the point: a holder can
give up their own privilege. Renouncing is rejected with
`RoleNotHeldForRenounce` for a role the caller does not directly hold (a
role held only implicitly via the Admin bit has no separate storage to
clear), and the last SuperAdmin can never renounce (`LastSuperAdmin`) —
recovery must not depend on a chain with nobody able to grant roles. The
one-call `get_role_hierarchy` view reports an address's full role set.

## Proposal listing (#917)

`list_legacy_proposals(start_after)` and `list_upgrade_proposals(start_after)`
return the pending and approved-not-executed proposal IDs for both proposal
flows, oldest first. Ledger keys are not enumerable, so the on-chain scan is
capped at 50 slots per call: when `next_cursor` is present, pass it back as
`start_after` for the next page. `get_threshold` and `get_admin_pool` expose
the configured quorum for UIs.

## Rolling back a bad upgrade

The CLI maintains a local upgrade history file so that a bad upgrade can be
rolled back in one step.

### How history is recorded

Every time `bc-forge upgrade` submits a **confirmed** on-chain upgrade (not
a dry-run or estimate), the CLI appends an entry to:

```
~/.bc-forge/upgrade-history.json
```

Each entry stores the **previous** and **new** WASM hashes along with the
transaction hash and a timestamp. No secrets are ever written.

You can override the history file location by setting the
`BC_FORGE_UPGRADE_HISTORY` environment variable.

### Proposing a rollback with `--to-last-good`

```bash
bc-forge upgrade \
  --contract-id <CONTRACT_ID> \
  --source $ADMIN_SECRET \
  --rpc-url https://soroban-testnet.stellar.org \
  --network-passphrase "Test SDF Network ; September 2015" \
  --to-last-good
```

This reads the previous WASM hash from the local history file and starts the
same multisig propose/approve/execute flow as a normal upgrade — the only
difference is that the WASM hash is read from history instead of compiled from
source.

The command fails with a clear error message when:

- No history exists for the given contract ID.
- The history file is missing or unreadable.

### Dry-run a rollback

```bash
bc-forge upgrade \
  --contract-id <CONTRACT_ID> \
  --source $ADMIN_SECRET \
  --rpc-url https://soroban-testnet.stellar.org \
  --network-passphrase "Test SDF Network ; September 2015" \
  --to-last-good \
  --dry-run
```

### Verifying the stored history

Inspect the history file directly:

```bash
cat ~/.bc-forge/upgrade-history.json
```

The file is human-readable JSON. Example:

```json
{
  "CABC…XYZ": [
    {
      "previousHash": "aabb…",
      "newHash": "ccdd…",
      "txHash": "eeef…",
      "recordedAt": "2026-09-25T10:00:00.000Z"
    }
  ]
}
```

> **Note:** The `--to-last-good` flag proposes the `previousHash` from the
> **most recent** entry. Keep the history file safe between deployments.

## Source of truth

- Upgrade entrypoints:
  [`contracts/token/src/lib.rs`](../contracts/token/src/lib.rs)
- Governance and timelock:
  [`contracts/admin/src/lib.rs`](../contracts/admin/src/lib.rs)
- Deployment scripts:
  [`deployments/deploy-wrapper-testnet.sh`](../deployments/deploy-wrapper-testnet.sh)
- SDK upgrade method:
  [`sdk/src/client.ts`](../sdk/src/client.ts)
- Upgrade history utility:
  [`cli/src/utils/upgrade-history.ts`](../cli/src/utils/upgrade-history.ts)
