# SDK Contract Errors Reference

This document maps contract panic and simulation error codes emitted by `contracts/token` and `contracts/admin` to typed SDK error classes in `@bc-forge/sdk`.

## Core & Transport Errors (`sdk/src/errors.ts`)

| SDK Error Class | Description / Meaning |
|---|---|
| `bcForgeError` | Base class for all SDK errors. |
| `ContractError` | Base class for mapped contract panic/simulation errors (includes numeric code, contract module, and docs URL). |
| `SimulationError` | Thrown when Soroban transaction simulation fails before submission. |
| `TransactionSubmissionError` | Thrown when a transaction is submitted but the RPC/network submission step fails. |
| `TransactionTimeoutError` | Thrown when a submitted transaction is not confirmed within the configured timeout. |
| `RPCError` | Thrown for Soroban/RPC transport or response errors. |
| `SignerRequiredError` | Thrown when an operation requires a wallet/signer but none is configured. |

## Token Contract Errors (`contracts/token`)

| Error Code String | Numeric Code | SDK Error Class | Description / Meaning |
|---|---|---|---|
| `TOKEN_ALREADY_INITIALIZED` | 1 | `TokenAlreadyInitializedError` | Contract has already been initialized; cannot re-initialize. |
| `TOKEN_NOT_INITIALIZED` | 2 | `TokenNotInitializedError` | Contract has not been initialized yet. |
| `TOKEN_INVALID_AMOUNT` | 3 | `TokenInvalidAmountError` | The amount provided is invalid (e.g., negative or zero). |
| `TOKEN_INSUFFICIENT_BALANCE` | 4 | `TokenInsufficientBalanceError` | The caller's balance is insufficient for the requested operation. |
| `TOKEN_INSUFFICIENT_ALLOWANCE` | 5 | `TokenInsufficientAllowanceError` | The spender's allowance is insufficient for the requested operation. |
| `TOKEN_CONTRACT_PAUSED` | 6 | `TokenContractPausedError` | The contract is currently paused and operations are rejected. |
| `TOKEN_FEE_NOT_CONFIGURED` | 7 | `TokenFeeNotConfiguredError` | Fee configuration has not been set. |
| `TOKEN_INSUFFICIENT_FEE_BALANCE` | 8 | `TokenInsufficientFeeBalanceError` | Treasury balance is insufficient to cover the fee. |
| `TOKEN_FEE_EXEMPTION_NOT_FOUND` | 9 | `TokenFeeExemptionNotFoundError` | No fee exemption found for the specified address. |
| `TOKEN_MAX_SUPPLY_EXCEEDED` | 10 | `TokenMaxSupplyExceededError` | Minting would exceed the configured maximum supply. |
| `TOKEN_ALREADY_PAUSED` | 11 | `TokenAlreadyPausedError` | Contract is already paused. |
| `TOKEN_NOT_PAUSED` | 12 | `TokenNotPausedError` | Contract is not currently paused. |
| `TOKEN_BATCH_TOO_LARGE` | 13 | `TokenBatchTooLargeError` | Batch operations list exceeds maximum allowed cap (8). |
| `TOKEN_BATCH_EMPTY` | 14 | `TokenBatchEmptyError` | Batch operations list is empty. |
| `TOKEN_PAYLOAD_EXPIRED` | 15 | `TokenPayloadExpiredError` | Batch payload execution max ledger sequence has expired. |
| `TOKEN_PAYLOAD_REPLAYED` | 16 | `TokenPayloadReplayedError` | Batch payload nonce has already been used or is invalid. |
| `TOKEN_UNKNOWN_TOKEN` | 17 | `TokenUnknownTokenError` | `rescue_tokens` was called on this contract's own token ID. |
| `TOKEN_ACCOUNT_FROZEN` | 24 | `TokenAccountFrozenError` | The sender or recipient account is frozen. |
| `TOKEN_CANNOT_FREEZE_RESERVE` | 30 | `TokenCannotFreezeReserveError` | The token contract address itself cannot be frozen. |
| `TOKEN_METADATA_IMMUTABLE` | 32 | `TokenMetadataImmutableError` | Token name and symbol have been permanently locked and cannot be updated. |

## Admin Contract Errors (`contracts/admin`)

| Error Code String | Numeric Code | SDK Error Class | Description / Meaning |
|---|---|---|---|
| `ADMIN_ROLE_NOT_GRANTED` | 1 | `AdminRoleNotGrantedError` | Legacy role error discriminant (kept for ABI stability). |
| `ADMIN_ROLE_NOT_HELD` | 2 | `AdminRoleNotHeldError` | An address does not hold the required role. |
| `ADMIN_UNAUTHORIZED_ROLE` | 3 | `AdminUnauthorizedRoleError` | `require_role_guard` failed: caller is not authorized for this role. |
| `ADMIN_INVALID_ADDRESS` | 4 | `AdminInvalidAddressError` | An operation was attempted with the canonical zero address. |
| `ADMIN_INVALID_ROLE` | 5 | `AdminInvalidRoleError` | A role discriminant not recognized by this contract was supplied. |
| `ADMIN_ALREADY_INITIALIZED` | 6 | `AdminAlreadyInitializedError` | Contract has already been initialized; calling `init_storage` again is not allowed. |
| `ADMIN_INVALID_THRESHOLD` | 7 | `AdminInvalidThresholdError` | The approval threshold is zero or exceeds admin-pool size. |
| `ADMIN_PROPOSAL_NOT_FOUND` | 8 | `AdminProposalNotFoundError` | The requested governance proposal does not exist. |
| `ADMIN_PROPOSAL_ALREADY_EXECUTED` | 9 | `AdminProposalAlreadyExecutedError` | The requested governance proposal has already been executed. |
| `ADMIN_PROPOSAL_ALREADY_APPROVED` | 10 | `AdminProposalAlreadyApprovedError` | Admin has already approved the requested governance proposal. |
| `ADMIN_THRESHOLD_NOT_MET` | 11 | `AdminThresholdNotMetError` | Governance proposal has not reached its approval threshold. |
| `ADMIN_QUORUM_NOT_MET` | 12 | `AdminQuorumNotMetError` | Proposal has not gathered enough approvals to meet quorum. |
| `ADMIN_TIMELOCK_ACTIVE` | 13 | `AdminTimelockActiveError` | Mandatory timelock delay has not elapsed yet. |
| `ADMIN_INVALID_WASM_HASH` | 14 | `AdminInvalidWasmHashError` | Supplied WASM hash is not registered as installed on ledger. |
| `ADMIN_NOT_PROPOSER` | 15 | `AdminNotProposerError` | `cancel_proposal` called by address other than submitter. |
| `ADMIN_PROPOSAL_NOT_CANCELLABLE` | 16 | `AdminProposalNotCancellableError` | `cancel_proposal` called on terminal proposal status. |
| `ADMIN_UPGRADE_PROPOSAL_NOT_FOUND` | 17 | `AdminUpgradeProposalNotFoundError` | WASM upgrade proposal with ID does not exist. |
| `ADMIN_PROPOSAL_NOT_PENDING` | 18 | `AdminProposalNotPendingError` | Proposal is not in pending status accepting votes. |
| `ADMIN_DUPLICATE_VOTE` | 19 | `AdminDuplicateVoteError` | Caller already cast a vote on upgrade proposal. |
| `ADMIN_UNAUTHORIZED` | 20 | `AdminUnauthorizedError` | General authorization failure. |
| `ADMIN_BATCH_LENGTH_MISMATCH` | 21 | `AdminBatchLengthMismatchError` | `execute_upgrade_batch` called with unequal vector lengths. |
| `ADMIN_ROLE_ALREADY_GRANTED` | 22 | `AdminRoleAlreadyGrantedError` | Target address already holds the role being granted. |
| `ADMIN_PROPOSAL_EXPIRED` | 23 | `AdminProposalExpiredError` | Governance proposal expiry ledger has passed. |
| `ADMIN_PROPOSAL_CANCELLED` | 24 | `AdminProposalCancelledError` | Proposal was withdrawn by creator via `cancel_legacy_proposal`. |
