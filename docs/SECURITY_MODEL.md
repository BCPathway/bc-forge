# Protocol security model

BC Forge contracts protect token balances and allowances, vault and vesting
positions, payment obligations, and the authority to change contract code.
This model describes controls in the repository, not an independent audit or
a guarantee about every deployed contract. Verify the deployed WASM and
configuration before relying on any control.

## Trust boundaries

| Boundary | Assumptions and security objectives |
| --- | --- |
| Stellar and Soroban | Consensus, ledger ordering, authorization, and transaction rollback behave as specified. Network or consensus failures are outside the contracts' control. |
| Transaction caller | Addresses, amounts, and supplied transaction data are untrusted. The contract, not the SDK, must check authorization and invariants. |
| External contract | Token and callback contracts can fail or behave unexpectedly. An integration must review the specific implementations and cross-contract call paths it uses. |
| Administrative keys | A valid signature proves control of a key, not operator intent. Limit roles, separate signer custody, and monitor privileged activity. |
| SDK, CLI, and indexer | RPC data and indexed events are useful for simulation and monitoring, but they do not grant authorization or replace on-chain state. |

## Same-ledger activity and flash loans

Temporary liquidity and transaction composition can make an instantaneous
balance or price an unreliable input to a security decision. The standalone
`bc-forge-flash-loan-guard` requires the user's authorization, records their
deposit ledger, and rejects withdrawal at or before that ledger. A successful
later withdrawal clears the marker. Its unit tests cover same-ledger rejection
and later-ledger success.

This protection applies only to workflows that invoke the guard for the same
position on both paths. It does not validate valuations or make unrelated
entry points resistant to temporary liquidity. Integrators should review
accounting invariants, the freshness and provenance of any pricing inputs, and
the behavior when a dependency fails.

## Reentrancy and external calls

The token's named reentrancy guards reject a recursive invocation of the same
guarded path. Tests exercise calls that encounter an already-entered guard.
These guards are scoped: they do not prove that a different method sharing the
same state is safe. For every external call, review the state visible to a
callback, perform authorization and checks before transferring value, and
ensure failure does not leave accounting partially updated.

## Storage expiry

Contract code and instances, and individual persistent entries, have
ledger-based lifetimes. The shared `bc-forge-ttl` helpers extend the instance
and code together and refresh relevant persistent keys when the remaining
lifetime falls below the configured threshold. Persistent storage is used for
durable state such as token balances and same-ledger guard markers. Temporary
storage is not suitable for durable value or authorization.

Idle entries do not renew themselves. Operators should monitor ledger
lifetimes and include the network's restoration procedure for archived code,
instances, or persistent entries in their runbooks. The token and wrapper
storage information is useful for monitoring; the shared helper's recorded
instance TTL is not an authoritative live-ledger query. A TTL refresh is also
distinct from extending an application-level expiry, such as a token allowance.

## Administrative governance and upgrades

Ordinary upgrade execution requires an authorized pool member, sufficient
approvals, and a 24-hour review window starting at quorum. The current upgrade
proposal type binds the WASM hash, snapshots the approval threshold at
submission, and tallies distinct authorized votes. Legacy approvals do not
necessarily bind an artifact; operators should verify that the proposal
explicitly commits to the reviewed WASM hash. Ordinary execution before quorum
or the recorded unlock time is rejected, and later votes do not restart the
timer. Execution is one-shot. The admin integration tests cover missing quorum,
the active timelock, and the authorized upgrade path.

The unanimous fast-track path is an explicit exception to the standard review
window. It requires unanimous approval and does not wait for the timelock.
Operational pause and other role-authorized actions have separate controls;
do not assume that every privileged operation goes through upgrade governance.
See the [access-control guide](./ACCESS_CONTROL.md) and
[upgrade guide](./UPGRADE_GUIDE.md) for role and execution details.

## Review and response

Use the [audit readiness guide](./AUDIT_READINESS.md) for contract entry points
and test commands, and the [traceability matrix](./TRACEABILITY.md) for
implementation and test evidence. Review dependency and deployment changes as
part of each release. Report suspected security issues privately through the
process in the [bug bounty guide](./BUG_BOUNTY.md).
