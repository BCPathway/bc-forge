// SPDX-License-Identifier: MIT
/**
 * @bc-forge/sdk — TypeScript SDK for bc-forge Token Contracts
 *
 * Re-exports the main client, utility types, and custom error classes.
 *
 * Supports read-only mode without a wallet or keypair (queries, balance checks, event polling)
 * as well as write operations using a Keypair or connected WalletAdapter.
 *
 * @example Read-only mode:
 * ```typescript
 * import { bcForgeClient } from '@bc-forge/sdk';
 *
 * const client = new bcForgeClient({
 *   rpcUrl: 'https://soroban-testnet.stellar.org',
 *   networkPassphrase: 'Test SDF Network ; September 2015',
 *   contractId: 'CABC...XYZ',
 * });
 *
 * const balance = await client.getBalance('GABC...DEF');
 * console.log('Balance:', balance);
 * ```
 */

export { bcForgeClient, Role } from './client';
export type {
  BatchMintRecipient,
  FeeConfig,
  FeeExemption,
  bcForgeClientConfig,
  RbacInitResult,
  RoleHierarchy,
  TransactionResult,
} from './client';
/**
 * Result of {@link bcForgeClient.dryRun}: the estimated resource fee (stroops),
 * the ledger footprint, and the contract events a call would emit. No transaction
 * is submitted.
 */
export type { DryRunResult, DryRunFootprint } from './client';
export {
  buildInvokeTransaction,
  submitTransaction,
  scValToNative,
  TransactionQueue,
} from './utils';
export {
  bcForgeEventType,
  decodeEvent,
  decodeDiagnosticEvent,
  subscribeEvents,
  onMint,
  onTransfer,
  onVaultDeposit,
} from './events';
export type {
  bcForgeEvent,
  SubscriptionOptions,
  EventListenerOptions,
  MintListenerOptions,
} from './events';
export * from './errors';
export * from './mockClient';

export type { WalletAdapter } from './walletAdapter';
export { FreighterAdapter } from './adapters/freighterAdapter';
export { AlbedoAdapter } from './adapters/albedoAdapter';
export { WalletConnectAdapter } from './adapters/walletConnectAdapter';
export { LobstrAdapter } from './adapters/lobstrAdapter';
export { XBullAdapter } from './adapters/xbullAdapter';
export { PrivateKeyAdapter } from './adapters/privateKeyAdapter';
export type { PrivateKeyAdapterOptions } from './adapters/privateKeyAdapter';
export {
  PasskeyWalletAdapter,
  normalizeWebAuthnSignature,
  buildSep0043SignatureScVal,
} from './adapters/passkeyAdapter';
export type {
  PasskeyWalletAdapterOptions,
  Sep0043WebAuthnSignature,
  WebAuthnCredential,
  WebAuthnCredentialsContainer,
  WebAuthnAuthenticatorAssertionResponse,
  WebAuthnPublicKeyCredentialRequestOptions,
} from './adapters/passkeyAdapter';

// ─── Vault and Wrapper Clients (#744) ────────────────────────────────────────
export { VaultClient } from './vaultClient';
export type { VaultClientConfig } from './vaultClient';
export { WrapperClient } from './wrapperClient';
export type { WrapperClientConfig } from './wrapperClient';

// ─── Vesting and Split Clients (#1356, #1357) ────────────────────────────────
export { VestingClient } from './vestingClient';
export type {
  Signer,
  VestingClientConfig,
  VestingSchedule,
  Milestone,
  CreateVestingParams,
} from './vestingClient';
export { SplitClient, InvoiceStatus } from './splitClient';
export type { SplitClientConfig, Recipient, Invoice, FailedPayout } from './splitClient';

// ─── APY helpers (#745) ──────────────────────────────────────────────────────
export {
  calculateApy,
  aprToApy,
  apyToApr,
  compoundingPeriodsPerYear,
  timeWeightedYield,
} from './apy';
export type { ApyOptions, ApyResult, ApySnapshot, CompoundingFrequency, YieldWindow } from './apy';

// Indexer REST client (#1654)
export { IndexerClient, IndexerApiError } from './indexerClient';
export type {
  IndexerClientConfig,
  IndexerTokenProvider,
  IndexerRequestOptions,
  IndexerPage,
  IndexerPaginationParams,
  IndexerLedgerRangeParams,
  IndexerTimeRangeParams,
  IndexerEventQuery,
  IndexerHoldersQuery,
  IndexerSupplyHistoryQuery,
  IndexerMintRow,
  IndexerTransferRow,
  IndexerBurnRow,
  IndexerHolderRow,
  IndexerSupplyPointRow,
  IndexerStats,
  IndexerHealthStatus,
} from './indexerClient';

// ─── Generated Contract Bindings (#926) ──────────────────────────────────────
// Auto-generated TypeScript bindings from `stellar contract bindings typescript`.
// Re-run with: npm run generate:bindings
export * as generatedToken from './generated/src';
export { Client as BcForgeTokenClient } from './generated/src';
export type {
  Recipient as GeneratedRecipient,
  FeeConfig as GeneratedFeeConfig,
  FeeExemption as GeneratedFeeExemption,
  LockupState as GeneratedLockupState,
} from './generated/src';
export { TokenError } from './generated/src';
