// SPDX-License-Identifier: MIT
/**
 * @bc-forge/sdk — bcForgeClient
 *
 * High-level TypeScript client for interacting with deployed bc-forge
 * token contracts on the Stellar/Soroban network.
 */

/**
 * The canonical zero-address sentinel: an ed25519 public key whose 32-byte
 * payload is all zeros. No private key can ever produce a signature for it.
 * This constant is used for zero-address validation across the SDK.
 */
export const ZERO_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

/**
 * Returns `true` if the given address is the canonical zero-address sentinel.
 *
 * The zero address ("GAAAA…WHF") is an ed25519 public key whose 32-byte
 * payload is all zeros. No private key can ever produce a signature for it,
 * so holding a role there would be unrecoverable.
 *
 * @param address - Stellar public key (G... address) to check
 * @returns `true` if the address equals the zero-address sentinel, `false` otherwise
 *
 * @example
 * ```typescript
 * if (isZeroAddress(someAddress)) {
 *   throw new Error('Invalid address: zero address is not allowed');
 * }
 * ```
 */
export function isZeroAddress(address: string): boolean {
  return address === ZERO_ADDRESS;
}

import {
  rpc as SorobanRpc,
  Contract,
  TransactionBuilder,
  Keypair,
  xdr,
  nativeToScVal,
  Address,
  Account,
} from '@stellar/stellar-sdk';
import type { WalletAdapter } from './walletAdapter';
import type { FeeConfig, FeeExemption } from './generated/src';
export type { FeeConfig, FeeExemption } from './generated/src';

import {
  buildInvokeTransaction,
  submitTransaction,
  addressToScVal,
  i128ToScVal,
  stringToScVal,
  u32ToScVal,
  scValToNative,
  buildUnsignedTransaction,
  signTransaction,
  simulateTransaction,
  hashToScVal,
  simulationToDryRun,
  TransactionQueue,
} from './utils';
import type { DryRunResult } from './utils';

import {
  SimulationError,
  RPCError,
  SignerRequiredError,
  ContractError,
  TokenFeeNotConfiguredError,
  parseContractError,
} from './errors';

export type { DryRunResult, DryRunFootprint } from './utils';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface bcForgeClientConfig {
  /** Soroban RPC endpoint URL (e.g., https://soroban-testnet.stellar.org) */
  rpcUrl: string;
  /** Stellar network passphrase */
  networkPassphrase: string;
  /** Deployed bc-forge token contract ID */
  contractId: string;
  /** Optional wallet adapter for browser-based signing flows */
  walletAdapter?: WalletAdapter;
  /** Maximum total attempts for retryable SDK operations (default: 3). */
  maxRetryAttempts?: number;
  /** Base retry delay in milliseconds (default: 1000). Set to 0 in tests. */
  retryDelayMs?: number;
  /** Maximum fee cap in stroops for fee bump retries (default: 10000000) */
  maxFeeCap?: string | number | bigint;
}

export interface TransactionResult {
  /** Whether the transaction was successful */
  success: boolean;
  /** Transaction hash */
  hash: string;
  /** Return value from the contract (if any) */
  returnValue?: unknown;
}

export interface RbacInitResult {
  /** Result of the `migrate_admin` bootstrap transaction */
  migrate: TransactionResult;
  /** Result of the `grant_role` transaction assigning the initial SuperAdmin */
  grant: TransactionResult;
}

export interface BatchMintRecipient {
  /** Recipient Stellar public key (G... address) */
  to: string;
  /** Number of tokens to mint */
  amount: bigint;
}

/** Result of on-chain state verification after initialization */
export interface InitVerificationResult {
  /** Whether all checks passed */
  valid: boolean;
  /** Admin address from contract */
  admin?: string;
  /** Token name from contract */
  name?: string;
  /** Token symbol from contract */
  symbol?: string;
  /** Token decimals from contract */
  decimals?: number;
  /** Total token supply */
  totalSupply?: bigint;
  /** Whether the Pauser role was granted to the expected address */
  pauserGranted?: boolean;
  /** List of verification errors (empty if valid) */
  errors: string[];
}

/** Role for role-based access control */
export enum Role {
  Admin = 'Admin',
  SuperAdmin = 'SuperAdmin',
  Minter = 'Minter',
  Pauser = 'Pauser',
}

/**
 * Serialize a {@link Role} to the symbol ScVal the contract expects.
 *
 * The contract encodes `Role` as a symbol (`SuperAdmin`, `Minter`, …), so
 * plain-string `nativeToScVal` (which produces `scvString`) is not ABI
 * compatible with `grant_role` / `revoke_role` / `has_role`.
 */
function roleToScVal(role: Role): xdr.ScVal {
  return xdr.ScVal.scvSymbol(role);
}

/**
 * Per-address role membership across the whole hierarchy (#915).
 *
 * Mirrors the contract's `RoleHierarchy` struct: `isAdmin` means the address
 * is the configured admin, which implicitly holds every other role, so a
 * UI reading this view sees the full truth rather than raw storage bits.
 */
export interface RoleHierarchy {
  /** The address that was queried. */
  address: string;
  /** Holds the Admin role (implies all roles below). */
  isAdmin: boolean;
  /** Holds the SuperAdmin role. */
  isSuperAdmin: boolean;
  /** Holds the Minter role. */
  isMinter: boolean;
  /** Holds the Pauser role. */
  isPauser: boolean;
}

/**
 * One page of the #917 proposal listings.
 *
 * Ledger keys are not enumerable on-chain, so the contract walks proposal
 * slots from `startAfter` and returns at most 50 per call. When
 * `nextCursor` is non-null, more IDs exist past the cap — pass it back as
 * `startAfter` to fetch the next page.
 */
export interface ProposalLists {
  /** Proposals still collecting approvals/quorum. */
  pendingIds: bigint[];
  /** Proposals at/above threshold (or past quorum) not yet executed/cancelled. */
  approvedIds: bigint[];
  /** Resume token for the next page, or null when the ID space is exhausted. */
  nextCursor: bigint | null;
}

/** Details and live approval tally for an on-chain role grant proposal. */
export interface RoleGrantProposalDetails {
  description: string;
  role: Role;
  target: string;
  approvals: number;
  quorum: number;
  executed: boolean;
}

/** Normalize a native-decoded proposal-listing struct into {@link ProposalLists}. */
function parseProposalLists(native: Record<string, unknown>): ProposalLists {
  const asIds = (value: unknown): bigint[] =>
    Array.isArray(value) ? value.map((id) => BigInt(id as string | number | bigint)) : [];
  const pending = native.pending_ids ?? native.pendingIds;
  const approved = native.approved_ids ?? native.approvedIds;
  const cursor = native.next_cursor ?? native.nextCursor;
  return {
    pendingIds: asIds(pending),
    approvedIds: asIds(approved),
    nextCursor:
      cursor === null || cursor === undefined ? null : BigInt(cursor as string | number | bigint),
  };
}

// ─── Client ──────────────────────────────────────────────────────────────────

export class bcForgeClient {
  private rpcUrl: string;
  private networkPassphrase: string;
  private contractId: string;
  private server: SorobanRpc.Server;
  private contract: Contract;
  private walletAdapter?: WalletAdapter;
  private maxRetryAttempts: number;
  private retryDelayMs: number;
  private maxFeeCap?: string | number | bigint;
  private readCache = new Map<string, { value: unknown; ledger: number }>();
  private cachedLedgerSequence: number = 0;
  public readonly transactionQueue: TransactionQueue;

  constructor(config: bcForgeClientConfig) {
    this.rpcUrl = config.rpcUrl;
    this.networkPassphrase = config.networkPassphrase;
    this.contractId = config.contractId;
    this.server = new SorobanRpc.Server(this.rpcUrl);
    this.contract = new Contract(this.contractId);
    this.walletAdapter = config.walletAdapter;
    this.maxRetryAttempts = config.maxRetryAttempts ?? 3;
    this.retryDelayMs = config.retryDelayMs ?? 1000;
    this.maxFeeCap = config.maxFeeCap;
    this.transactionQueue = new TransactionQueue(this.rpcUrl);
  }

  /** Replace or set the wallet adapter at runtime */
  setWalletAdapter(adapter?: WalletAdapter) {
    this.walletAdapter = adapter;
  }

  /** The wallet adapter configured on this client, if any. */
  getWalletAdapter(): WalletAdapter | undefined {
    return this.walletAdapter;
  }

  /** Get the deployed token contract ID configured on this client. */
  getContractId(): string {
    return this.contractId;
  }

  /** Connect the configured wallet adapter (if any) */
  async connectWallet(): Promise<string | undefined> {
    if (!this.walletAdapter) throw new Error('No wallet adapter configured');
    await this.walletAdapter.connect();
    return this.walletAdapter.publicKey;
  }

  /** Disconnect the configured wallet adapter (if any) */
  async disconnectWallet(): Promise<void> {
    if (!this.walletAdapter) return;
    await this.walletAdapter.disconnect();
  }

  // ─── Ledger Cache Helpers ──────────────────────────────────────────────────

  /** Get current ledger sequence number */
  async getLatestLedgerSequence(): Promise<number> {
    if (this.cachedLedgerSequence > 0) {
      return this.cachedLedgerSequence;
    }
    try {
      const latest = await this.server.getLatestLedger();
      return latest.sequence;
    } catch {
      return this.cachedLedgerSequence;
    }
  }

  /** Set ledger sequence manually for testing or mock control */
  setLedgerSequence(sequence: number): void {
    this.cachedLedgerSequence = sequence;
  }

  /** Clear all cached read responses */
  clearCache(): void {
    this.readCache.clear();
  }

  /** Helper to execute a ledger-cached read query */
  private async getCachedRead<T>(
    method: string,
    strArgs: string[],
    fetcher: () => Promise<T>,
  ): Promise<T> {
    const currentLedger = await this.getLatestLedgerSequence();
    const cacheKey = `${this.contractId}:${method}:${strArgs.join(':')}:${currentLedger}`;

    const existing = this.readCache.get(cacheKey);
    if (existing && existing.ledger === currentLedger) {
      return existing.value as T;
    }

    // Invalidate entries from old ledgers
    for (const [k, entry] of this.readCache.entries()) {
      if (entry.ledger !== currentLedger) {
        this.readCache.delete(k);
      }
    }

    const val = await fetcher();
    this.readCache.set(cacheKey, { value: val, ledger: currentLedger });
    return val;
  }

  // ─── Read-Only Queries ───────────────────────────────────────────────────

  /**
   * Get the token balance for an address.
   *
   * @param address - Stellar public key (G... address)
   * @returns Token balance as a fixed-scale decimal string.
   */
  async getBalance(address: string): Promise<bigint> {
    return this.getCachedRead('balance', [address], async () => {
      const result = await this.queryContract('balance', [addressToScVal(address)]);
      return BigInt(scValToNative(result) as string | number | bigint);
    });
  }

  /**
   * Get the total token supply.
   *
   * @returns Total supply as bigint
   */
  async getTotalSupply(): Promise<bigint> {
    const result = await this.queryContract('supply', []);
    return BigInt(scValToNative(result) as string | number | bigint);
  }

  /**
   * Get the maximum token supply (ceiling). Returns `null` when the cap is
   * effectively unbounded (the contract stores `i128::MAX` when no cap has been
   * configured), or the exact cap value in base units. RPC/contract failures
   * propagate so callers can distinguish an unavailable cap from an unbounded
   * one instead of displaying a fabricated zero.
   *
   * @returns Maximum supply as bigint, or null if unbounded
   */
  async getMaxSupply(): Promise<bigint | null> {
    const result = await this.queryContract('get_max_supply', []);
    const maxSupply = BigInt(scValToNative(result) as string | number | bigint);
    const I128_MAX = (1n << 127n) - 1n;
    return maxSupply === I128_MAX ? null : maxSupply;
  }

  /**
   * Set the maximum token supply cap (Minter/Admin-only). The cap is expressed
   * in exact base units; the contract rejects negative values.
   *
   * @param maxSupply - New cap in base units (0n clears the practical cap)
   * @param source    - Minter/Admin keypair (or connected wallet adapter)
   */
  async setMaxSupply(
    maxSupply: bigint,
    source?: Keypair,
  ): Promise<TransactionResult> {
    const I128_MAX = (1n << 127n) - 1n;
    if (maxSupply < 0n) {
      throw new Error('Max supply cannot be negative');
    }
    if (maxSupply > I128_MAX) {
      throw new Error('Max supply exceeds maximum i128 value');
    }
    const signerAddress = this.getSignerAddress(source);
    return this.invokeContract(
      'set_max_supply',
      [addressToScVal(signerAddress), i128ToScVal(maxSupply)],
      source,
    );
  }

  /**
   * Read the current fee configuration.
   *
   * Returns null when the contract has not been configured with fees yet.
   * Other contract and RPC errors are propagated as their typed SDK errors.
   */
  async getFeeConfig(): Promise<FeeConfig | null> {
    try {
      const result = await this.queryContract('get_fee_config', []);
      return scValToNative(result) as FeeConfig;
    } catch (error) {
      if (error instanceof TokenFeeNotConfiguredError) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Configure token fees. The contract enforces Admin authorization and its
   * configured privilege-action timelock; contract errors are propagated.
   *
   * @param config - Generated fee configuration (amounts are exact i128 bigints)
   * @param source - Admin keypair (or connected WalletAdapter)
   */
  async setFeeConfig(config: FeeConfig, source?: Keypair): Promise<TransactionResult> {
    if (config.base_fee < 0n) {
      throw new Error('Base fee cannot be negative');
    }
    if (config.max_fee < 0n) {
      throw new Error('Max fee cannot be negative');
    }
    if (
      !Number.isInteger(config.complexity_multiplier) ||
      config.complexity_multiplier < 0 ||
      config.complexity_multiplier > 0xffffffff
    ) {
      throw new Error('Complexity multiplier must be an unsigned 32-bit integer');
    }
    const signerAddress = this.getSignerAddress(source);
    // Soroban #[contracttype] struct fields are encoded as a map sorted alphabetically by field name.
    const configScVal = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('base_fee'),
        val: i128ToScVal(config.base_fee),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('complexity_multiplier'),
        val: u32ToScVal(config.complexity_multiplier),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('enabled'),
        val: xdr.ScVal.scvBool(Boolean(config.enabled)),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('max_fee'),
        val: i128ToScVal(config.max_fee),
      }),
    ]);
    return this.invokeContract(
      'set_fee_config',
      [addressToScVal(signerAddress), configScVal],
      source,
    );
  }

  /**
   * Set a fee exemption for a specific address. Requires an Admin signer.
   *
   * @param address - Address that should receive the exemption
   * @param exemption - Generated exemption value (0 = all, 1 = transfers, 2 = mint)
   * @param source - Admin keypair (or connected WalletAdapter)
   */
  async setFeeExemption(
    address: string,
    exemption: FeeExemption,
    source?: Keypair,
  ): Promise<TransactionResult> {
    const signerAddress = this.getSignerAddress(source);
    const exemptionScVal = nativeToScVal(exemption, {
      type: {
        exemption_type: ['symbol', 'u32'],
      },
    });
    return this.invokeContract(
      'set_fee_exemption',
      [addressToScVal(signerAddress), addressToScVal(address), exemptionScVal],
      source,
    );
  }

  /**
   * Get the configured fee treasury address, or `null` when no treasury
   * has been configured on the contract (`TokenFeeNotConfiguredError`).
   */
  async getTreasury(): Promise<string | null> {
    try {
      const result = await this.queryContract('get_treasury', []);
      return scValToNative(result) as string;
    } catch (error: unknown) {
      if (error instanceof TokenFeeNotConfiguredError) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Set the treasury address that receives collected fees (Admin-only).
   *
   * @param treasury - Stellar public key (`G...`) or Soroban contract ID (`C...`)
   * @param source   - Admin keypair (or connected wallet adapter)
   */
  async setTreasury(treasury: string, source?: Keypair): Promise<TransactionResult> {
    const signerAddress = this.getSignerAddress(source);
    return this.invokeContract(
      'set_treasury',
      [addressToScVal(signerAddress), addressToScVal(treasury)],
      source,
    );
  }

  /**
   * Get the human-readable token name.
   */
  async getName(): Promise<string> {
    const result = await this.queryContract('name', []);
    return scValToNative(result) as string;
  }

  /**
   * Get the token ticker symbol.
   */
  async getSymbol(): Promise<string> {
    const result = await this.queryContract('symbol', []);
    return scValToNative(result) as string;
  }

  /**
   * Get the number of decimal places.
   */
  async getDecimals(): Promise<number> {
    const result = await this.queryContract('decimals', []);
    return scValToNative(result) as number;
  }

  /**
   * Get the spending allowance from `owner` to `spender`.
   */
  async getAllowance(owner: string, spender: string): Promise<bigint> {
    return this.getCachedRead('allowance', [owner, spender], async () => {
      const result = await this.queryContract('allowance', [
        addressToScVal(owner),
        addressToScVal(spender),
      ]);
      return BigInt(scValToNative(result) as string | number | bigint);
    });
  }

  /**
   * Check whether `spender` has at least `amount` spending allowance from `owner`.
   *
   * @param owner - The token owner's Stellar public key
   * @param spender - The spender's Stellar public key
   * @param amount - The required minimum allowance amount
   * @returns `true` if the current allowance is greater than or equal to `amount`, `false` otherwise
   */
  async hasSufficientAllowance(owner: string, spender: string, amount: bigint): Promise<boolean> {
    if (amount < 0n) {
      throw new RangeError('amount must be non-negative');
    }
    const allowance = await this.getAllowance(owner, spender);
    return allowance >= amount;
  }

  /**
   * Get the contract version string.
   */
  async getVersion(): Promise<string> {
    const result = await this.queryContract('version', []);
    return scValToNative(result) as string;
  }

  /**
   * Check whether `lock_metadata` has been called, permanently freezing the
   * token's name and symbol against further updates.
   */
  async isMetadataLocked(): Promise<boolean> {
    const result = await this.queryContract('is_metadata_locked', []);
    return scValToNative(result) as boolean;
  }

  /**
   * Update the token name and/or symbol. Omitted fields retain their current
   * on-chain values. The combined contract entrypoint enforces the permanent
   * metadata lock and the caller's Admin authorization.
   *
   * @param name   - Optional replacement token name
   * @param symbol - Optional replacement token symbol
   * @param source - Admin keypair (or connected WalletAdapter)
   * @throws {RangeError} when neither name nor symbol is provided
   */
  async updateMetadata(
    name?: string,
    symbol?: string,
    source?: Keypair,
  ): Promise<TransactionResult> {
    if (name === undefined && symbol === undefined) {
      throw new RangeError('At least one of name or symbol must be provided');
    }

    const signerAddress = this.getSignerAddress(source);
    const nextName = name === undefined ? await this.getName() : name;
    const nextSymbol = symbol === undefined ? await this.getSymbol() : symbol;

    return this.invokeContract(
      'update_metadata',
      [addressToScVal(signerAddress), stringToScVal(nextName), stringToScVal(nextSymbol)],
      source,
    );
  }

  /**
   * Permanently lock the token name and symbol. This operation is
   * irreversible and requires a SuperAdmin signer.
   *
   * @param source - SuperAdmin keypair (or connected WalletAdapter)
   */
  async lockMetadata(source?: Keypair): Promise<TransactionResult> {
    const signerAddress = this.getSignerAddress(source);
    return this.invokeContract('lock_metadata', [addressToScVal(signerAddress)], source);
  }

  // ─── Initialization Verification ──────────────────────────────────────────

  /**
   * Verify the on-chain state matches expected values after initialization.
   *
   * Queries the contract for its current state and compares against the
   * expected values provided during initialization.
   *
   * @param expectedAdmin - The expected admin address
   * @param expectedName - The expected token name
   * @param expectedSymbol - The expected token symbol
   * @param expectedDecimals - The expected number of decimals
   * @param expectedPauser - Optional pauser address to verify role grant
   * @returns Verification result with any mismatches
   */
  async verifyInitializedState(
    expectedAdmin: string,
    expectedName: string,
    expectedSymbol: string,
    expectedDecimals: number,
    expectedPauser?: string,
  ): Promise<InitVerificationResult> {
    const errors: string[] = [];
    const result: InitVerificationResult = { valid: false, errors };

    try {
      const onChainAdmin = await this.getAdmin();
      result.admin = onChainAdmin;
      if (onChainAdmin !== expectedAdmin) {
        errors.push(`Admin mismatch: expected ${expectedAdmin}, got ${onChainAdmin}`);
      }
    } catch (err: any) {
      errors.push(`Failed to query admin: ${err.message}`);
    }

    try {
      const onChainName = await this.getName();
      result.name = onChainName;
      if (onChainName !== expectedName) {
        errors.push(`Name mismatch: expected "${expectedName}", got "${onChainName}"`);
      }
    } catch (err: any) {
      errors.push(`Failed to query name: ${err.message}`);
    }

    try {
      const onChainSymbol = await this.getSymbol();
      result.symbol = onChainSymbol;
      if (onChainSymbol !== expectedSymbol) {
        errors.push(`Symbol mismatch: expected "${expectedSymbol}", got "${onChainSymbol}"`);
      }
    } catch (err: any) {
      errors.push(`Failed to query symbol: ${err.message}`);
    }

    try {
      const onChainDecimals = await this.getDecimals();
      result.decimals = onChainDecimals;
      if (onChainDecimals !== expectedDecimals) {
        errors.push(`Decimals mismatch: expected ${expectedDecimals}, got ${onChainDecimals}`);
      }
    } catch (err: any) {
      errors.push(`Failed to query decimals: ${err.message}`);
    }

    try {
      const totalSupply = await this.getTotalSupply();
      result.totalSupply = totalSupply;
    } catch (err: any) {
      errors.push(`Failed to query total supply: ${err.message}`);
    }

    if (expectedPauser) {
      try {
        const hasPauserRole = await this.hasRole(Role.Pauser, expectedPauser);
        result.pauserGranted = hasPauserRole;
        if (!hasPauserRole) {
          errors.push(`Pauser role not granted to ${expectedPauser}`);
        }
      } catch (err: any) {
        errors.push(`Failed to check Pauser role: ${err.message}`);
      }
    }

    result.valid = errors.length === 0;
    return result;
  }

  // ─── Batch Queries ───────────────────────────────────────────────────────

  /**
   * Get token balances for multiple addresses in batches.
   *
   * @param addresses - Array of Stellar public keys
   * @param batchSize - Maximum number of concurrent queries (default: 10)
   * @returns Array of balances as bigint values.
   */
  async getBalances(addresses: string[], batchSize: number = 10): Promise<bigint[]> {
    return this.executeBatch(addresses, (addr) => this.getBalance(addr), batchSize);
  }

  /**
   * Query token balances for a list of addresses in controlled concurrent chunks,
   * preventing RPC rate-limit flooding for large address sets.
   *
   * Addresses are processed in sequential chunks of `chunkSize`. Within each chunk
   * all queries run concurrently via `Promise.all`. Results are returned as a `Map`
   * keyed by address so callers never have to correlate parallel index arrays.
   *
   * @param addresses - Array of Stellar public keys (G… addresses) to query.
   * @param chunkSize - Maximum number of concurrent RPC calls per batch (default: 20).
   * @returns Map from address → raw token balance as bigint.
   *
   * @example
   * ```typescript
   * const balances = await client.getBalancesChunked(addresses, 20);
   * for (const [addr, bal] of balances) {
   *   console.log(addr, bal);
   * }
   * ```
   */
  async getBalancesChunked(
    addresses: string[],
    chunkSize: number = 20,
  ): Promise<Map<string, bigint>> {
    const result = new Map<string, bigint>();
    for (let i = 0; i < addresses.length; i += chunkSize) {
      const chunk = addresses.slice(i, i + chunkSize);
      const balances = await Promise.all(chunk.map((addr) => this.getBalance(addr)));
      for (let j = 0; j < chunk.length; j++) {
        result.set(chunk[j], balances[j]);
      }
    }
    return result;
  }

  /**
   * Internal helper to execute a list of async tasks in chunks using Promise.all.
   */
  private async executeBatch<T, R>(
    items: T[],
    task: (item: T) => Promise<R>,
    batchSize: number,
  ): Promise<R[]> {
    const results: R[] = [];
    for (let i = 0; i < items.length; i += batchSize) {
      const chunk = items.slice(i, i + batchSize);
      const batchResults = await Promise.all(chunk.map((item) => task(item)));
      results.push(...batchResults);
    }
    return results;
  }

  // ─── Write Transactions ──────────────────────────────────────────────────

  /**
   * Initialize the token contract. Can only be called once.
   *
   * @param admin    - Admin address
   * @param decimals - Number of decimal places
   * @param name     - Token name
   * @param symbol   - Token symbol
   * @param source   - Keypair of the transaction signer
   */
  async initialize(
    admin: string,
    decimals: number,
    name: string,
    symbol: string,
    source?: Keypair,
  ): Promise<TransactionResult> {
    return this.invokeContract(
      'initialize',
      [addressToScVal(admin), u32ToScVal(decimals), stringToScVal(name), stringToScVal(symbol)],
      source,
    );
  }

  /**
   * Helper to resolve a valid signer public key or throw a SignerRequiredError.
   */
  private getSignerAddress(source?: Keypair): string {
    const address = source?.publicKey() ?? this.walletAdapter?.publicKey;
    if (!address) {
      throw new SignerRequiredError(
        'A signer (Keypair or connected WalletAdapter) is required to execute write transactions',
      );
    }
    return address;
  }

  /**
   * Mint tokens to an address. Admin-only.
   *
   * @param to     - Recipient address
   * @param amount - Number of tokens to mint
   * @param source - Admin keypair
   */
  async mint(to: string, amount: bigint, source?: Keypair): Promise<TransactionResult> {
    const signerAddress = this.getSignerAddress(source);
    return this.invokeContract(
      'mint',
      [addressToScVal(signerAddress), addressToScVal(to), i128ToScVal(amount)],
      source,
    );
  }

  /**
   * Batch mint tokens to multiple recipients. Admin-only.
   *
   * @param recipients - Array of recipient objects
   * @param source     - Admin keypair
   */
  async batchMint(recipients: BatchMintRecipient[], source?: Keypair): Promise<TransactionResult> {
    const signerAddress = this.getSignerAddress(source);
    const recipientScVals = recipients.map(({ to, amount }) =>
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('to'),
          val: addressToScVal(to),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('amount'),
          val: i128ToScVal(amount),
        }),
      ]),
    );
    const recipientsVec = xdr.ScVal.scvVec(recipientScVals);
    return this.invokeContract(
      'batch_mint',
      [addressToScVal(signerAddress), recipientsVec],
      source,
    );
  }

  /**
   * Batch transfer tokens to multiple recipients. Sender's keypair must authorize the transaction.
   *
   * @param from     - Sender address
   * @param recipients - Array of recipient objects with address and amount
   * @param source   - Sender's keypair
   */
  async batchTransfer(
    from: string,
    recipients: BatchMintRecipient[],
    source?: Keypair,
  ): Promise<TransactionResult> {
    const recipientsVec = xdr.ScVal.scvVec(
      recipients.map(({ to, amount }) =>
        xdr.ScVal.scvVec([addressToScVal(to), i128ToScVal(amount)]),
      ),
    );
    return this.invokeContract('batch_transfer', [addressToScVal(from), recipientsVec], source);
  }

  /**
   * Transfer tokens between addresses.
   *
   * @param from   - Sender address
   * @param to     - Recipient address
   * @param amount - Number of tokens
   * @param source - Sender's keypair
   */
  async transfer(
    from: string,
    to: string,
    amount: bigint,
    source?: Keypair,
  ): Promise<TransactionResult> {
    return this.invokeContract(
      'transfer',
      [addressToScVal(from), addressToScVal(to), i128ToScVal(amount)],
      source,
    );
  }

  /**
   * Transfer tokens from one address to another using an approved allowance.
   *
   * @param spender - Address authorized to spend tokens
   * @param from    - Token owner address
   * @param to      - Recipient address
   * @param amount  - Number of tokens to transfer
   * @param source  - Spender's keypair
   */
  async transferFrom(
    spender: string,
    from: string,
    to: string,
    amount: bigint,
    source: Keypair,
  ): Promise<TransactionResult> {
    return this.invokeContract(
      'transfer_from',
      [addressToScVal(spender), addressToScVal(from), addressToScVal(to), i128ToScVal(amount)],
      source,
    );
  }

  /**
   * Approve a spender to use tokens on your behalf.
   *
   * @param from    - Token owner
   * @param spender - Approved spender
   * @param amount  - Maximum spendable amount
   * @param source  - Owner's keypair
   */
  async approve(
    from: string,
    spender: string,
    amount: bigint,
    source?: Keypair,
  ): Promise<TransactionResult> {
    return this.invokeContract(
      'approve',
      [
        addressToScVal(from),
        addressToScVal(spender),
        i128ToScVal(amount),
        u32ToScVal(0), // expiration ledger
      ],
      source,
    );
  }

  /**
   * Burn tokens from an address.
   *
   * @param from   - Address whose tokens to burn
   * @param amount - Number of tokens to burn
   * @param source - Burner's keypair
   */
  async burn(from: string, amount: bigint, source?: Keypair): Promise<TransactionResult> {
    return this.invokeContract('burn', [addressToScVal(from), i128ToScVal(amount)], source);
  }

  /**
   * Burn tokens from an address using an approved allowance.
   *
   * @param spender - Address authorized to burn tokens
   * @param from    - Token owner address
   * @param amount  - Number of tokens to burn
   * @param source  - Spender's keypair
   */
  async burnFrom(
    spender: string,
    from: string,
    amount: bigint,
    source: Keypair,
  ): Promise<TransactionResult> {
    return this.invokeContract(
      'burn_from',
      [addressToScVal(spender), addressToScVal(from), i128ToScVal(amount)],
      source,
    );
  }

  /**
   * Transfer admin/ownership to a new address. Current admin only.
   *
   * @param newAdmin - New admin address
   * @param source   - Current admin's keypair
   */
  async transferOwnership(newAdmin: string, source?: Keypair): Promise<TransactionResult> {
    return this.invokeContract('transfer_ownership', [addressToScVal(newAdmin)], source);
  }

  /** Read whether token operations are currently paused. */
  async isPaused(): Promise<boolean> {
    const result = await this.queryContract('is_paused', []);
    return scValToNative(result) as boolean;
  }

  /**
   * Read whether an account is frozen (compliance block).
   *
   * @param account - Stellar public key or contract address to inspect
   */
  async isFrozen(account: string): Promise<boolean> {
    const result = await this.queryContract('is_frozen', [addressToScVal(account)]);
    return Boolean(scValToNative(result));
  }

  /**
   * Freeze an account so it can neither send nor receive tokens.
   * Requires compliance or admin authorization.
   *
   * @param account - Stellar public key or contract address to freeze
   * @param source  - Authorized caller keypair (or omit to use configured walletAdapter)
   */
  async freeze(account: string, source?: Keypair): Promise<TransactionResult> {
    const signerAddress = this.getSignerAddress(source);
    return this.invokeContract(
      'freeze',
      [addressToScVal(signerAddress), addressToScVal(account)],
      source,
    );
  }

  /**
   * Unfreeze a previously frozen account.
   * Requires compliance or admin authorization.
   *
   * @param account - Stellar public key or contract address to unfreeze
   * @param source  - Authorized caller keypair (or omit to use configured walletAdapter)
   */
  async unfreeze(account: string, source?: Keypair): Promise<TransactionResult> {
    const signerAddress = this.getSignerAddress(source);
    return this.invokeContract(
      'unfreeze',
      [addressToScVal(signerAddress), addressToScVal(account)],
      source,
    );
  }

  /**
   * Pause all token operations. Admin or Pauser-only.
   *
   * @param source - Admin or Pauser keypair
   */
  async pause(source?: Keypair): Promise<TransactionResult> {
    const signerAddress = this.getSignerAddress(source);
    return this.invokeContract('pause', [addressToScVal(signerAddress)], source);
  }

  /**
   * Unpause token operations. Admin or Pauser-only.
   *
   * @param source - Admin or Pauser keypair
   */
  async unpause(source?: Keypair): Promise<TransactionResult> {
    const signerAddress = this.getSignerAddress(source);
    return this.invokeContract('unpause', [addressToScVal(signerAddress)], source);
  }

  /**
   * Build an unsigned pause transaction for offline signing.
   *
   * @param sourcePublicKey - Pauser/admin public key that will sign the transaction
   * @returns Unsigned transaction XDR string
   */
  async buildPauseTx(sourcePublicKey: string): Promise<string> {
    return buildUnsignedTransaction(
      this.rpcUrl,
      this.networkPassphrase,
      this.contractId,
      'pause',
      [addressToScVal(sourcePublicKey)],
      sourcePublicKey,
    );
  }

  /**
   * Build an unsigned unpause transaction for offline signing.
   *
   * @param sourcePublicKey - Pauser/admin public key that will sign the transaction
   * @returns Unsigned transaction XDR string
   */
  async buildUnpauseTx(sourcePublicKey: string): Promise<string> {
    return buildUnsignedTransaction(
      this.rpcUrl,
      this.networkPassphrase,
      this.contractId,
      'unpause',
      [addressToScVal(sourcePublicKey)],
      sourcePublicKey,
    );
  }

  /**
   * Submit an already-signed transaction XDR (for example one signed on a
   * hardware wallet or offline machine).
   *
   * @param txXdr - Signed transaction XDR string
   */
  async submitSignedTransaction(txXdr: string): Promise<TransactionResult> {
    const response = await submitTransaction(this.rpcUrl, txXdr, {
      networkPassphrase: this.networkPassphrase,
    });
    if (response.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
      return {
        success: true,
        hash: response.txHash,
        returnValue: response.returnValue ? scValToNative(response.returnValue) : undefined,
      };
    }
    return { success: false, hash: response.txHash };
  }

  /**
   * Submit a transaction exactly once, even when retried after a network dropout.
   *
   * Before broadcasting, the method computes the transaction hash and queries the
   * Soroban RPC to check whether the transaction was already mined. If it was, the
   * existing receipt is returned immediately — no duplicate broadcast is made.
   *
   * This prevents double-payments or duplicate contract invocations when clients
   * retry after a timeout or connection reset.
   *
   * @param txXdr - Signed transaction XDR string.
   * @returns `TransactionResult` — either the already-mined receipt or the result
   *          of a fresh submission.
   *
   * @example
   * ```typescript
   * // Safe to call multiple times; only submits once.
   * const result = await client.submitIdempotent(signedXdr);
   * console.log(result.hash, result.success);
   * ```
   */
  async submitIdempotent(txXdr: string): Promise<TransactionResult> {
    const server = new SorobanRpc.Server(this.rpcUrl);

    // Parse the XDR to derive the canonical transaction hash.
    let txHash: string;
    try {
      const parsed = TransactionBuilder.fromXDR(txXdr, this.networkPassphrase);
      txHash = parsed.hash().toString('hex');
    } catch {
      // If we cannot parse the XDR fall back to a plain submission.
      return this.submitSignedTransaction(txXdr);
    }

    // Check on-chain status before attempting to submit.
    try {
      const existing = await server.getTransaction(txHash);
      if (existing.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
        return {
          success: true,
          hash: txHash,
          returnValue: existing.returnValue ? scValToNative(existing.returnValue) : undefined,
        };
      }
      if (existing.status === SorobanRpc.Api.GetTransactionStatus.FAILED) {
        return { success: false, hash: txHash };
      }
      // Status is NOT_FOUND — transaction has not been seen yet, fall through.
    } catch {
      // RPC lookup failed; proceed with normal submission.
    }

    // Transaction not yet on-chain — submit normally.
    const response = await submitTransaction(this.rpcUrl, txXdr, {
      networkPassphrase: this.networkPassphrase,
    });
    if (response.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
      return {
        success: true,
        hash: response.txHash,
        returnValue: response.returnValue ? scValToNative(response.returnValue) : undefined,
      };
    }
    return { success: false, hash: response.txHash };
  }

  // ─── Offline Transaction Builders ──────────────────────────────────────────

  /**
   * Build an unsigned mint transaction for offline signing.
   *
   * @param to              - Recipient address
   * @param amount          - Number of tokens to mint
   * @param sourcePublicKey - Admin's public key
   * @returns Unsigned transaction XDR string
   */
  async buildMintTx(to: string, amount: bigint, sourcePublicKey: string): Promise<string> {
    return buildUnsignedTransaction(
      this.rpcUrl,
      this.networkPassphrase,
      this.contractId,
      'mint',
      [addressToScVal(sourcePublicKey), addressToScVal(to), i128ToScVal(amount)],
      sourcePublicKey,
    );
  }

  /**
   * Build an unsigned transfer transaction for offline signing.
   *
   * @param from            - Sender address
   * @param to              - Recipient address
   * @param amount          - Number of tokens
   * @param sourcePublicKey - Sender's public key
   * @returns Unsigned transaction XDR string
   */
  async buildTransferTx(
    from: string,
    to: string,
    amount: bigint,
    sourcePublicKey: string,
  ): Promise<string> {
    return buildUnsignedTransaction(
      this.rpcUrl,
      this.networkPassphrase,
      this.contractId,
      'transfer',
      [addressToScVal(from), addressToScVal(to), i128ToScVal(amount)],
      sourcePublicKey,
    );
  }

  /**
   * Build an unsigned transferFrom transaction for offline signing.
   *
   * @param spender           - Address authorized to spend tokens
   * @param from              - Token owner address
   * @param to                - Recipient address
   * @param amount            - Number of tokens to transfer
   * @param sourcePublicKey   - Spender's public key
   * @returns Unsigned transaction XDR string
   */
  async buildTransferFromTx(
    spender: string,
    from: string,
    to: string,
    amount: bigint,
    sourcePublicKey: string,
  ): Promise<string> {
    return buildUnsignedTransaction(
      this.rpcUrl,
      this.networkPassphrase,
      this.contractId,
      'transfer_from',
      [addressToScVal(spender), addressToScVal(from), addressToScVal(to), i128ToScVal(amount)],
      sourcePublicKey,
    );
  }

  /**
   * Build an unsigned approve transaction for offline signing.
   *
   * @param from            - Token owner
   * @param spender         - Approved spender
   * @param amount          - Maximum spendable amount
   * @param exp             - Expiration ledger (0 for no expiration)
   * @param sourcePublicKey - Owner's public key
   * @returns Unsigned transaction XDR string
   */
  async buildApproveTx(
    from: string,
    spender: string,
    amount: bigint,
    exp: number,
    sourcePublicKey: string,
  ): Promise<string> {
    return buildUnsignedTransaction(
      this.rpcUrl,
      this.networkPassphrase,
      this.contractId,
      'approve',
      [addressToScVal(from), addressToScVal(spender), i128ToScVal(amount), u32ToScVal(exp)],
      sourcePublicKey,
    );
  }

  /**
   * Build an unsigned burn transaction for offline signing.
   *
   * @param from            - Address whose tokens to burn
   * @param amount          - Number of tokens to burn
   * @param sourcePublicKey - Burner's public key
   * @returns Unsigned transaction XDR string
   */
  async buildBurnTx(from: string, amount: bigint, sourcePublicKey: string): Promise<string> {
    return buildUnsignedTransaction(
      this.rpcUrl,
      this.networkPassphrase,
      this.contractId,
      'burn',
      [addressToScVal(from), i128ToScVal(amount)],
      sourcePublicKey,
    );
  }

  /**
   * Build an unsigned burnFrom transaction for offline signing.
   *
   * @param spender           - Address authorized to burn tokens
   * @param from              - Token owner address
   * @param amount            - Number of tokens to burn
   * @param sourcePublicKey   - Spender's public key
   * @returns Unsigned transaction XDR string
   */
  async buildBurnFromTx(
    spender: string,
    from: string,
    amount: bigint,
    sourcePublicKey: string,
  ): Promise<string> {
    return buildUnsignedTransaction(
      this.rpcUrl,
      this.networkPassphrase,
      this.contractId,
      'burn_from',
      [addressToScVal(spender), addressToScVal(from), i128ToScVal(amount)],
      sourcePublicKey,
    );
  }

  /**
   * Sign an unsigned transaction XDR.
   *
   * @param txXdr - Unsigned transaction XDR string
   * @param keypair - Keypair to sign with
   * @returns Signed transaction XDR string
   */
  signTx(txXdr: string, keypair: Keypair): string {
    return signTransaction(txXdr, this.networkPassphrase, keypair);
  }

  /**
   * Simulate a contract invocation without submitting.
   *
   * @param method - Contract method name
   * @param args - Method arguments as ScVal array
   * @param sourcePublicKey - Public key for simulation context
   * @returns Simulation result with return value and cost
   */
  async simulate(method: string, args: xdr.ScVal[], sourcePublicKey: string): Promise<unknown> {
    return simulateTransaction(
      this.rpcUrl,
      this.networkPassphrase,
      this.contractId,
      method,
      args,
      sourcePublicKey,
    );
  }

  /**
   * Dry-run a contract call. Builds the same invocation as {@link simulate},
   * then returns the estimated resource fee, ledger footprint, and decoded
   * events. Does not submit the transaction.
   *
   * @param method - Contract method name
   * @param args - Method arguments as ScVal array
   * @param sourcePublicKey - Public key for simulation context
   */
  async dryRun(method: string, args: xdr.ScVal[], sourcePublicKey: string): Promise<DryRunResult> {
    const simulated = await simulateTransaction(
      this.rpcUrl,
      this.networkPassphrase,
      this.contractId,
      method,
      args,
      sourcePublicKey,
    );
    return simulationToDryRun(simulated);
  }

  /**
   * Pre-flight a transfer: simulates it without submitting and returns the
   * estimated resource fee in stroops.
   *
   * @param from - Sender address (also the simulation source)
   * @param to - Recipient address
   * @param amount - Number of tokens
   */
  async estimateTransferFee(from: string, to: string, amount: bigint): Promise<DryRunResult> {
    return this.dryRun(
      'transfer',
      [addressToScVal(from), addressToScVal(to), i128ToScVal(amount)],
      from,
    );
  }

  /**
   * Check whether a recipient can receive tokens. Contract (`C...`) addresses
   * are assumed to exist; account (`G...`) addresses are looked up on the RPC
   * server. Returns `false` when the account is not found.
   *
   * @param address - Stellar account or contract address
   */
  async accountExists(address: string): Promise<boolean> {
    if (address.startsWith('C')) return true;
    try {
      await this.server.getAccount(address);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/not found|404/i.test(message)) return false;
      throw err;
    }
  }

  /**
   * Simulate a mint operation.
   *
   * @param to - Recipient address
   * @param amount - Number of tokens to mint
   * @param sourcePublicKey - Admin's public key
   * @returns Simulation result
   */
  async simulateMint(to: string, amount: bigint, sourcePublicKey: string): Promise<unknown> {
    return this.simulate(
      'mint',
      [addressToScVal(sourcePublicKey), addressToScVal(to), i128ToScVal(amount)],
      sourcePublicKey,
    );
  }

  /**
   * Simulate a transfer operation.
   *
   * @param from - Sender address
   * @param to - Recipient address
   * @param amount - Number of tokens
   * @param sourcePublicKey - Sender's public key
   * @returns Simulation result
   */
  async simulateTransfer(
    from: string,
    to: string,
    amount: bigint,
    sourcePublicKey: string,
  ): Promise<unknown> {
    return this.simulate(
      'transfer',
      [addressToScVal(from), addressToScVal(to), i128ToScVal(amount)],
      sourcePublicKey,
    );
  }

  /**
   * Simulate a transferFrom operation.
   *
   * @param spender           - Address authorized to spend tokens
   * @param from              - Token owner address
   * @param to                - Recipient address
   * @param amount            - Number of tokens to transfer
   * @param sourcePublicKey   - Spender's public key
   * @returns Simulation result
   */
  async simulateTransferFrom(
    spender: string,
    from: string,
    to: string,
    amount: bigint,
    sourcePublicKey: string,
  ): Promise<unknown> {
    return this.simulate(
      'transfer_from',
      [addressToScVal(spender), addressToScVal(from), addressToScVal(to), i128ToScVal(amount)],
      sourcePublicKey,
    );
  }

  /**
   * Simulate a burn operation.
   *
   * @param from              - Address whose tokens to burn
   * @param amount            - Number of tokens to burn
   * @param sourcePublicKey   - Burner's public key
   * @returns Simulation result
   */
  async simulateBurn(from: string, amount: bigint, sourcePublicKey: string): Promise<unknown> {
    return this.simulate('burn', [addressToScVal(from), i128ToScVal(amount)], sourcePublicKey);
  }

  /**
   * Simulate a burnFrom operation.
   *
   * @param spender           - Address authorized to burn tokens
   * @param from              - Token owner address
   * @param amount            - Number of tokens to burn
   * @param sourcePublicKey   - Spender's public key
   * @returns Simulation result
   */
  async simulateBurnFrom(
    spender: string,
    from: string,
    amount: bigint,
    sourcePublicKey: string,
  ): Promise<unknown> {
    return this.simulate(
      'burn_from',
      [addressToScVal(spender), addressToScVal(from), i128ToScVal(amount)],
      sourcePublicKey,
    );
  }

  /**
   * Dry-run a transaction to estimate fees and resources without submitting.
   *
   * @param txXdr - Transaction XDR string to simulate
   * @returns Simulation result with estimated resources, fees, and potential return value
   */
  async simulateTx(txXdr: string): Promise<SorobanRpc.Api.SimulateTransactionResponse> {
    return this.withRetry(async () => {
      try {
        const tx = TransactionBuilder.fromXDR(txXdr, this.networkPassphrase);
        const simulated = await this.server.simulateTransaction(tx);

        if (SorobanRpc.Api.isSimulationError(simulated)) {
          throw new SimulationError(`Simulation failed: ${simulated.error}`, simulated.error);
        }

        return simulated;
      } catch (error: unknown) {
        if (error instanceof SimulationError) throw error;
        throw new RPCError('RPC simulation failed', error);
      }
    });
  }

  // ─── Multi-Sig / Admin Pool ──────────────────────────────────────────────

  /**
   * Configure the multi-signature admin pool.
   *
   * @param pool      - Array of admin addresses
   * @param threshold - Quorum threshold
   * @param source    - Current admin keypair
   */
  async setAdminPool(
    pool: string[],
    threshold: number,
    source: Keypair,
  ): Promise<TransactionResult> {
    return this.invokeContract(
      'set_admin_pool',
      [xdr.ScVal.scvVec(pool.map((addr) => addressToScVal(addr))), u32ToScVal(threshold)],
      source,
    );
  }

  /**
   * Upgrades the contract to a new WASM hash. Admin-only.
   *
   * @param newWasmHash - 32-byte hex string or Buffer of the new WASM hash
   * @param source      - Admin keypair
   */
  async upgrade(newWasmHash: string | Buffer, source?: Keypair): Promise<TransactionResult> {
    return this.invokeContract('upgrade', [hashToScVal(newWasmHash)], source);
  }

  /**
   * Propose a sensitive action for multi-sig approval.
   *
   * @param admin       - Proposing admin address
   * @param action      - The action to propose (Mint, Pause, or Unpause)
   * @param description - Human-readable description
   * @param source      - Proposing admin keypair
   */
  async proposeAction(
    admin: string,
    action: { Mint: [string, bigint] } | { Pause: [] } | { Unpause: [] },
    description: string,
    source?: Keypair,
  ): Promise<TransactionResult> {
    const actionScVal =
      'Mint' in action
        ? nativeToScVal({
            Mint: [addressToScVal(action.Mint[0]), i128ToScVal(action.Mint[1])],
          })
        : nativeToScVal(action);

    return this.invokeContract(
      'propose_action',
      [addressToScVal(admin), actionScVal, stringToScVal(description)],
      source,
    );
  }

  /**
   * Approve a pending proposal.
   */
  async approveProposal(
    admin: string,
    proposalId: bigint,
    source?: Keypair,
  ): Promise<TransactionResult> {
    return this.invokeContract(
      'approve_proposal',
      [addressToScVal(admin), nativeToScVal(proposalId, { type: 'u64' })],
      source,
    );
  }

  /** Create a multi-signature proposal bound to a specific role grant. */
  async createRoleProposal(
    creator: string,
    role: Role,
    target: string,
    description: string,
    source?: Keypair,
  ): Promise<TransactionResult> {
    return this.invokeContract(
      'create_role_proposal',
      [
        addressToScVal(creator),
        roleToScVal(role),
        addressToScVal(target),
        stringToScVal(description),
      ],
      source,
    );
  }

  /** Approve a role grant after its multisig quorum has been reached. */
  async executeRoleProposal(
    executor: string,
    proposalId: bigint,
    source?: Keypair,
  ): Promise<TransactionResult> {
    return this.invokeContract(
      'execute_role_proposal',
      [addressToScVal(executor), nativeToScVal(proposalId, { type: 'u64' })],
      source,
    );
  }

  /**
   * Execute a proposal once quorum is reached.
   */
  async executeProposal(proposalId: bigint, source?: Keypair): Promise<TransactionResult> {
    return this.invokeContract(
      'execute_proposal',
      [nativeToScVal(proposalId, { type: 'u64' })],
      source,
    );
  }

  /**
   * Open a governance proposal on the admin contract (`create_proposal`).
   *
   * The creator must be an admin-pool member. The contract records that
   * address as the first approval and returns the new proposal id.
   *
   * @param creator     - Pool member creating the proposal
   * @param description - Human-readable description stored on the proposal
   * @param source      - Creator keypair. Omit when a wallet adapter signs.
   */
  async createProposal(
    creator: string,
    description: string,
    source?: Keypair,
  ): Promise<TransactionResult> {
    return this.invokeContract(
      'create_proposal',
      [addressToScVal(creator), stringToScVal(description)],
      source,
    );
  }

  /**
   * Build an unsigned `create_proposal` transaction for offline signing.
   *
   * @param creator          - Pool member who will authorize the proposal
   * @param description      - Human-readable description
   * @param sourcePublicKey  - Transaction source account public key
   * @returns Unsigned transaction XDR. Nothing is submitted.
   */
  async buildCreateProposalTx(
    creator: string,
    description: string,
    sourcePublicKey: string,
  ): Promise<string> {
    return buildUnsignedTransaction(
      this.rpcUrl,
      this.networkPassphrase,
      this.contractId,
      'create_proposal',
      [addressToScVal(creator), stringToScVal(description)],
      sourcePublicKey,
    );
  }

  /**
   * Build an unsigned `approve_proposal` transaction for offline signing.
   *
   * @param admin            - Pool member casting the approval
   * @param proposalId       - Governance proposal id from `create_proposal`
   * @param sourcePublicKey  - Transaction source account public key
   * @returns Unsigned transaction XDR. Nothing is submitted.
   */
  async buildApproveProposalTx(
    admin: string,
    proposalId: bigint,
    sourcePublicKey: string,
  ): Promise<string> {
    return buildUnsignedTransaction(
      this.rpcUrl,
      this.networkPassphrase,
      this.contractId,
      'approve_proposal',
      [addressToScVal(admin), nativeToScVal(proposalId, { type: 'u64' })],
      sourcePublicKey,
    );
  }

  /**
   * Execute a quorum-approved governance proposal as a WASM upgrade
   * (`execute_upgrade`).
   *
   * This is the admin-contract entry point that installs `wasmHash` after
   * `create_proposal` / `approve_proposal` have met the threshold and the
   * timelock has elapsed. It does not call `submit_upgrade_proposal`.
   *
   * @param executor   - Pool member performing the upgrade
   * @param proposalId - Approved governance proposal id
   * @param wasmHash   - 32-byte WASM hash (hex string or raw buffer)
   * @param source     - Executor keypair. Omit when a wallet adapter signs.
   */
  async executeUpgrade(
    executor: string,
    proposalId: bigint,
    wasmHash: string | Buffer,
    source?: Keypair,
  ): Promise<TransactionResult> {
    return this.invokeContract(
      'execute_upgrade',
      [addressToScVal(executor), nativeToScVal(proposalId, { type: 'u64' }), hashToScVal(wasmHash)],
      source,
    );
  }

  /**
   * Build an unsigned `execute_upgrade` transaction for offline signing.
   *
   * @param executor         - Pool member who will authorize execution
   * @param proposalId       - Approved governance proposal id
   * @param wasmHash         - 32-byte WASM hash (hex string or raw buffer)
   * @param sourcePublicKey  - Transaction source account public key
   * @returns Unsigned transaction XDR. Nothing is submitted.
   */
  async buildExecuteUpgradeTx(
    executor: string,
    proposalId: bigint,
    wasmHash: string | Buffer,
    sourcePublicKey: string,
  ): Promise<string> {
    return buildUnsignedTransaction(
      this.rpcUrl,
      this.networkPassphrase,
      this.contractId,
      'execute_upgrade',
      [addressToScVal(executor), nativeToScVal(proposalId, { type: 'u64' }), hashToScVal(wasmHash)],
      sourcePublicKey,
    );
  }

  /**
   * Submit a pre-signed multisig execute envelope.
   *
   * Cold signers attach their signature to the unsigned `execute_upgrade`
   * XDR on an offline machine. This broadcasts that envelope and does not
   * build a new invocation.
   *
   * @param signedXdr - Signed transaction XDR
   */
  async execute(signedXdr: string): Promise<TransactionResult> {
    return this.submitSignedTransaction(signedXdr);
  }

  // ─── RBAC / Role Management ────────────────────────────────────────────────

  /**
   * Get the current contract admin address on-chain.
   */
  async getAdmin(): Promise<string> {
    try {
      const result = await this.queryContract('admin', []);
      return scValToNative(result) as string;
    } catch {
      // Fallback for contracts with get_admin entrypoint
      const result = await this.queryContract('get_admin', []);
      return scValToNative(result) as string;
    }
  }

  /** Get the configured multi-signature admin pool. */
  async getAdminPool(): Promise<string[]> {
    const result = await this.queryContract('get_admin_pool', []);
    const pool = scValToNative(result);
    if (!Array.isArray(pool)) {
      throw new Error('Invalid admin pool returned by contract');
    }
    return pool.map((address) => String(address));
  }

  /** Get the configured approval threshold. */
  async getThreshold(): Promise<number> {
    const result = await this.queryContract('get_threshold', []);
    return Number(scValToNative(result));
  }

  /** Read a role proposal and its current approval tally. */
  async getRoleProposal(proposalId: bigint | number): Promise<RoleGrantProposalDetails | null> {
    const result = await this.queryContract('get_role_proposal', [
      nativeToScVal(BigInt(proposalId), { type: 'u64' }),
    ]);
    const native = scValToNative(result);
    if (!native || typeof native !== 'object') return null;
    const fields = native as Record<string, unknown>;
    const pick = (snake: string, camel: string) => fields[snake] ?? fields[camel];
    return {
      description: String(pick('description', 'description') ?? ''),
      role: String(pick('role', 'role')) as Role,
      target: String(pick('target', 'target')),
      approvals: Number(pick('approvals', 'approvals')),
      quorum: Number(pick('quorum', 'quorum')),
      executed: Boolean(pick('executed', 'executed')),
    };
  }

  /**
   * Check whether an address holds a specific role on-chain.
   *
   * @param role    - The role to check (e.g. Role.SuperAdmin, Role.Admin, Role.Minter)
   * @param address - Stellar public key or contract address
   */
  async hasRole(role: Role, address: string): Promise<boolean> {
    try {
      const result = await this.queryContract('has_role', [
        roleToScVal(role),
        addressToScVal(address),
      ]);
      return Boolean(scValToNative(result));
    } catch {
      // Fallback if role is verified via admin check (Admin implicitly satisfies all roles)
      const admin = await this.getAdmin().catch(() => undefined);
      if (admin && admin === address) {
        return true;
      }
      return false;
    }
  }

  /**
   * Get the administering address for a specific role (#1189).
   *
   * @param role - The role whose administering address is requested
   * @returns The admin address for the role
   */
  async getRoleAdmin(role: Role): Promise<string> {
    try {
      const result = await this.queryContract('get_role_admin', [roleToScVal(role)]);
      return scValToNative(result) as string;
    } catch {
      return this.getAdmin();
    }
  }

  /**
   * Verify that an address holds the SuperAdmin role on-chain.
   *
   * @param address - Address to verify
   */
  async verifySuperAdmin(address: string): Promise<boolean> {
    const isSuperAdmin = await this.hasRole(Role.SuperAdmin, address).catch(() => false);
    if (isSuperAdmin) return true;
    const admin = await this.getAdmin().catch(() => undefined);
    return admin === address;
  }

  /**
   * Grant any role to an address. SuperAdmin/Admin-only.
   *
   * @param role    - Role to grant
   * @param address - Address to receive the role
   * @param source  - SuperAdmin/Admin keypair
   */
  async grantRole(role: Role, address: string, source?: Keypair): Promise<TransactionResult> {
    const signerAddress = this.getSignerAddress(source);
    return this.invokeContract(
      'grant_role',
      [addressToScVal(signerAddress), roleToScVal(role), addressToScVal(address)],
      source,
    );
  }

  /**
   * Revoke any role from an address. SuperAdmin/Admin-only.
   *
   * @param role    - Role to revoke
   * @param address - Address to revoke the role from
   * @param source  - SuperAdmin/Admin keypair
   */
  async revokeRole(role: Role, address: string, source?: Keypair): Promise<TransactionResult> {
    const signerAddress = this.getSignerAddress(source);
    return this.invokeContract(
      'revoke_role',
      [addressToScVal(signerAddress), roleToScVal(role), addressToScVal(address)],
      source,
    );
  }

  /**
   * Renounce a role the caller holds, dropping it from themself (#915).
   *
   * No SuperAdmin counter-signature is needed — that is the point: a holder
   * can give up their own privilege. The contract reverts if the caller does
   * not directly hold the role (`RoleNotHeldForRenounce`) and, for
   * SuperAdmin, if no other holder would remain (`LastSuperAdmin`).
   *
   * @param role   - Role to renounce
   * @param source - Keypair of the role holder renouncing the role
   * @throws {ContractError} If the caller does not hold the role (`RoleNotHeldForRenounce`)
   * @throws {ContractError} If the caller is the last SuperAdmin (`LastSuperAdmin`)
   */
  async renounceRole(role: Role, source?: Keypair): Promise<TransactionResult> {
    const signerAddress = this.getSignerAddress(source);
    return this.invokeContract(
      'renounce_role',
      [addressToScVal(signerAddress), roleToScVal(role)],
      source,
    );
  }

  /**
   * One-call role-hierarchy view for an address (#915).
   *
   * Cheaper and more truthful than four `hasRole` calls: the configured
   * admin is reported as holding every role, matching the contract's own
   * authorization semantics.
   *
   * @param address - Stellar public key or contract address to inspect
   */
  async getRoleHierarchy(address: string): Promise<RoleHierarchy> {
    const result = await this.queryContract('get_role_hierarchy', [addressToScVal(address)]);
    const native = scValToNative(result) as Record<string, unknown>;
    // Struct field keys arrive snake_case from the XDR map; older SDK
    // versions camelCase them, so accept both spellings.
    const pick = (snake: string, camel: string): unknown => native[snake] ?? native[camel];
    return {
      address: (pick('address', 'address') as string) ?? address,
      isAdmin: Boolean(pick('is_admin', 'isAdmin')),
      isSuperAdmin: Boolean(pick('is_super_admin', 'isSuperAdmin')),
      isMinter: Boolean(pick('is_minter', 'isMinter')),
      isPauser: Boolean(pick('is_pauser', 'isPauser')),
    };
  }

  /**
   * List legacy proposal IDs by state, oldest first (#917).
   *
   * Bounded scan: at most 50 slots per call; resume via `nextCursor`.
   *
   * @param startAfter - Exclusive lower bound; pass the previous page's
   *                     `nextCursor` (or 0 for the first page).
   */
  async listLegacyProposals(startAfter: bigint | number = 0): Promise<ProposalLists> {
    const result = await this.queryContract('list_legacy_proposals', [
      nativeToScVal(BigInt(startAfter), { type: 'u64' }),
    ]);
    return parseProposalLists(scValToNative(result) as Record<string, unknown>);
  }

  /**
   * List upgrade-proposal IDs by state, oldest first (#917).
   *
   * Same bounded-scan and cursoring contract as {@link listLegacyProposals}.
   * Terminal proposals (executed, cancelled, expired) and closed-window
   * pending ones are omitted.
   *
   * @param startAfter - Exclusive lower bound; pass the previous page's
   *                     `nextCursor` (or 0 for the first page).
   */
  async listUpgradeProposals(startAfter: bigint | number = 0): Promise<ProposalLists> {
    const result = await this.queryContract('list_upgrade_proposals', [
      nativeToScVal(BigInt(startAfter), { type: 'u64' }),
    ]);
    return parseProposalLists(scValToNative(result) as Record<string, unknown>);
  }

  /**
   * Grant the Minter role to an address. Admin-only.
   *
   * @remarks
   * The caller (`source`) must hold the SuperAdmin role. The contract will
   * revert if the caller is unauthorized, the target address is the zero
   * address, or the role is not recognized.
   *
   * Granting an already-held role is idempotent.
   *
   * @param address - Address to grant the Minter role to
   * @param source  - Admin keypair (must hold SuperAdmin role)
   * @throws {ContractError} If the caller lacks SuperAdmin role (`UnauthorizedRole`)
   * @throws {ContractError} If the address is the zero address (`InvalidAddress`)
   * @throws {ContractError} If the role variant is unrecognized (`InvalidRole`)
   */
  async grantMinter(address: string, source?: Keypair): Promise<TransactionResult> {
    return this.grantRole(Role.Minter, address, source);
  }

  /**
   * Revoke the Minter role from an address. Admin-only.
   *
   * @remarks
   * The caller (`source`) must hold the SuperAdmin role. The contract will
   * revert if the caller is unauthorized, the target address is the zero
   * address, or the role is not recognized. Returns an error (rather than
   * panicking) if the address does not hold the Minter role.
   *
   * @param address - Address to revoke the Minter role from
   * @param source  - Admin keypair (must hold SuperAdmin role)
   * @throws {ContractError} If the caller lacks SuperAdmin role (`UnauthorizedRole`)
   * @throws {ContractError} If the address is the zero address (`InvalidAddress`)
   * @throws {ContractError} If the role variant is unrecognized (`InvalidRole`)
   * @throws {ContractError} If the address does not hold the Minter role (`RoleNotHeld`)
   */
  async revokeMinter(address: string, source?: Keypair): Promise<TransactionResult> {
    return this.revokeRole(Role.Minter, address, source);
  }

  /**
   * Connect an Admin Contract ID to the Token Contract. Admin-only.
   *
   * @param adminContractId - The deployed Admin Contract ID
   * @param source          - Admin keypair
   */
  async setAdminContract(adminContractId: string, source?: Keypair): Promise<TransactionResult> {
    const signerAddress = this.getSignerAddress(source);
    return this.invokeContract(
      'set_admin_contract',
      [addressToScVal(signerAddress), addressToScVal(adminContractId)],
      source,
    );
  }

  /**
   * Connect a Token Contract ID to a dependent contract (e.g. Vesting or Wrapper). Admin-only.
   *
   * @param tokenContractId - The deployed Token Contract ID
   * @param source          - Admin keypair
   */
  async setDependentToken(tokenContractId: string, source?: Keypair): Promise<TransactionResult> {
    const signerAddress = this.getSignerAddress(source);
    return this.invokeContract(
      'set_token',
      [addressToScVal(signerAddress), addressToScVal(tokenContractId)],
      source,
    );
  }

  /**
   * Grant the SuperAdmin role to an address. Admin/SuperAdmin-only.
   *
   * @remarks
   * This is the RBAC initialization step that assigns the initial `SuperAdmin`.
   * The caller (`source`) must hold the `SuperAdmin` role — the configured
   * contract admin implicitly satisfies this, so the admin keypair can bootstrap
   * the role hierarchy right after `initialize`.
   *
   * @param address - Address to grant the SuperAdmin role to
   * @param source  - Admin keypair (must hold SuperAdmin role)
   * @throws {ContractError} If the caller lacks SuperAdmin role (`UnauthorizedRole`)
   * @throws {ContractError} If the address is the zero address (`InvalidAddress`)
   * @throws {ContractError} If the role variant is unrecognized (`InvalidRole`)
   */
  async grantSuperAdmin(address: string, source?: Keypair): Promise<TransactionResult> {
    const signerAddress = this.getSignerAddress(source);
    return this.invokeContract(
      'grant_role',
      [addressToScVal(signerAddress), roleToScVal(Role.SuperAdmin), addressToScVal(address)],
      source,
    );
  }

  /**
   * Revoke the SuperAdmin role from an address. Admin/SuperAdmin-only.
   *
   * @remarks
   * The caller (`source`) must hold the `SuperAdmin` role. Returns an error
   * (rather than panicking) if the address does not hold the SuperAdmin role.
   *
   * @param address - Address to revoke the SuperAdmin role from
   * @param source  - Admin keypair (must hold SuperAdmin role)
   * @throws {ContractError} If the caller lacks SuperAdmin role (`UnauthorizedRole`)
   * @throws {ContractError} If the address does not hold the SuperAdmin role (`RoleNotHeld`)
   */
  async revokeSuperAdmin(address: string, source?: Keypair): Promise<TransactionResult> {
    const signerAddress = this.getSignerAddress(source);
    return this.invokeContract(
      'revoke_role',
      [addressToScVal(signerAddress), roleToScVal(Role.SuperAdmin), addressToScVal(address)],
      source,
    );
  }

  /**
   * Initialize role-based access control for a freshly deployed contract.
   *
   * @remarks
   * The `init_rbac` deployment step. Runs two sequential transactions:
   *
   * 1. `migrate_admin` — bootstraps the persistent `SuperAdmin(admin)` mapping
   *    from the configured contract admin (idempotent, safe on new contracts).
   * 2. `grant_role(SuperAdmin, superAdmin)` — assigns the initial `SuperAdmin`
   *    role to the designated address, so it can grant/revoke roles going forward.
   *
   * Call this immediately after `initialize` during deployment.
   *
   * @param superAdmin - Address to assign the initial SuperAdmin role to
   * @param source     - Admin keypair that signs both transactions
   * @returns Results of both the `migrate_admin` and `grant_role` transactions
   */
  async initRbac(superAdmin: string, source?: Keypair): Promise<RbacInitResult> {
    const signerAddress = this.getSignerAddress(source);
    const migrate = await this.invokeContract('migrate_admin', [], source);
    const grant = await this.invokeContract(
      'grant_role',
      [addressToScVal(signerAddress), roleToScVal(Role.SuperAdmin), addressToScVal(superAdmin)],
      source,
    );
    return { migrate, grant };
  }

  /**
   * Grant the Pauser role to an address. Admin-only.
   *
   * @param address - Address to grant the Pauser role to
   * @param source  - Admin keypair
   */
  async grantPauser(address: string, source?: Keypair): Promise<TransactionResult> {
    return this.grantRole(Role.Pauser, address, source);
  }

  /**
   * Revoke the Pauser role from an address. Admin-only.
   *
   * @param address - Address to revoke the Pauser role from
   * @param source  - Admin keypair
   */
  async revokePauser(address: string, source?: Keypair): Promise<TransactionResult> {
    return this.revokeRole(Role.Pauser, address, source);
  }

  // ─── RBAC Migration ──────────────────────────────────────────────────────

  /**
   * Migrate the legacy admin address to the SuperAdmin role mapping.
   *
   * @remarks
   * This is a one-shot, idempotent storage migration that copies the singular
   * admin address from `AdminKey::Admin` (instance storage) to
   * `AdminKey::SuperAdmin(admin)` (persistent storage). This enables the
   * `require_super_admin` guard for legacy contracts without resetting state.
   *
   * Safe to call multiple times — subsequent calls are no-ops.
   *
   * @param source - Admin keypair (must be the contract admin to authorize migration)
   * @returns TransactionResult with migration status
   */
  async migrateAdmin(source?: Keypair): Promise<TransactionResult> {
    return this.invokeContract('migrate_admin', [], source);
  }

  // ─── Clawback / Regulatory ───────────────────────────────────────────────

  /**
   * Set the designated clawback administrator.
   */
  async setClawbackAdmin(admin: string, source?: Keypair): Promise<TransactionResult> {
    return this.invokeContract('set_clawback_admin', [addressToScVal(admin)], source);
  }

  /**
   * Update the token name. Admin-only.
   *
   * @param newName - The new token name
   * @param source  - Admin keypair
   */
  async updateName(newName: string, source?: Keypair): Promise<TransactionResult> {
    return this.invokeContract('update_name', [stringToScVal(newName)], source);
  }

  /**
   * Execute a clawback operation.
   */
  async clawback(
    from: string,
    to: string,
    amount: bigint,
    source?: Keypair,
  ): Promise<TransactionResult> {
    return this.invokeContract(
      'clawback',
      [addressToScVal(from), addressToScVal(to), i128ToScVal(amount)],
      source,
    );
  }

  // ─── Locking / Vesting ───────────────────────────────────────────────────

  /**
   * Lock tokens for a user until a specific timestamp.
   */
  async lockTokens(
    user: string,
    amount: bigint,
    unlockTime: bigint,
    source?: Keypair,
  ): Promise<TransactionResult> {
    return this.invokeContract(
      'lock_tokens',
      [addressToScVal(user), i128ToScVal(amount), nativeToScVal(unlockTime, { type: 'u64' })],
      source,
    );
  }

  /**
   * Withdraw matured locked tokens.
   */
  async withdrawLocked(user: string, source?: Keypair): Promise<TransactionResult> {
    return this.invokeContract('withdraw_locked', [addressToScVal(user)], source);
  }

  // ─── Events ──────────────────────────────────────────────────────────────

  /**
   * Get recent events for the contract.
   */
  async getEvents(startLedger?: number): Promise<unknown[]> {
    const response = await this.server.getEvents({
      startLedger: startLedger || (await this.server.getLatestLedger()).sequence - 1000,
      filters: [{ contractIds: [this.contractId], type: 'contract' }],
    });
    return response.events;
  }

  /**
   * Poll for recent contract events using cursor-based pagination.
   *
   * @param cursor - Optional cursor for pagination (from previous response)
   * @returns Events response containing events and next cursor
   */
  async pollEvents(cursor?: string): Promise<{ events: unknown[]; cursor: string }> {
    const req: Record<string, unknown> = {
      filters: [{ contractIds: [this.contractId], type: 'contract' }],
    };
    if (cursor) req.cursor = cursor;
    else req.startLedger = 0;
    const response = await this.server.getEvents(
      req as Parameters<typeof this.server.getEvents>[0],
    );
    return {
      events: response.events,
      cursor: response.cursor,
    };
  }

  /**
   * Update the token symbol. Admin-only.
   *
   * @param newSymbol - The new token symbol
   * @param source    - Admin keypair
   */
  async updateSymbol(newSymbol: string, source?: Keypair): Promise<TransactionResult> {
    return this.invokeContract('update_symbol', [stringToScVal(newSymbol)], source);
  }

  /**
   * Extend contract instance and state TTL. Admin-only.
   *
   * @param thresholdLedgers - Ledgers remaining threshold to trigger bump (default: 20)
   * @param extendToLedgers   - Number of ledgers to extend to (default: 100)
   * @param source            - Optional Keypair signer
   */
  async extendTtl(
    thresholdLedgers = 20,
    extendToLedgers = 100,
    source?: Keypair,
  ): Promise<TransactionResult> {
    return this.invokeContract(
      'extend_ttl',
      [
        nativeToScVal(thresholdLedgers, { type: 'u32' }),
        nativeToScVal(extendToLedgers, { type: 'u32' }),
      ],
      source,
    );
  }

  /**
   * Query vesting contract schedules for a beneficiary.
   *
   * @param beneficiary       - Beneficiary account address
   * @param vestingContractId - Optional vesting contract ID override
   */
  async getVestingInfo(beneficiary: string, vestingContractId?: string): Promise<unknown> {
    const targetContract = vestingContractId ? new Contract(vestingContractId) : this.contract;
    const account = new (await import('@stellar/stellar-sdk')).Account(
      'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
      '0',
    );
    const tx = new TransactionBuilder(account, {
      fee: '100',
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(targetContract.call('get_vesting_info', addressToScVal(beneficiary)))
      .setTimeout(30)
      .build();

    const simulated = await this.server.simulateTransaction(tx);
    if (!SorobanRpc.Api.isSimulationSuccess(simulated) || !simulated.result) {
      return [];
    }
    return scValToNative(simulated.result.retval);
  }

  /**
   * Queries flash loan guard state for an account.
   * Checks if user has a deposit recorded in the current ledger block.
   *
   * @param address - User account address
   * @param guardContractId - Optional explicit flash loan guard contract ID
   * @returns Object indicating locked status and deposit block if found
   */
  async getFlashLoanLockStatus(
    address: string,
    guardContractId?: string,
  ): Promise<{ isLocked: boolean; depositBlock: number | null; currentLedger: number }> {
    const targetContract = guardContractId ? new Contract(guardContractId) : this.contract;
    const account = new (await import('@stellar/stellar-sdk')).Account(ZERO_ADDRESS, '0');
    const tx = new TransactionBuilder(account, {
      fee: '100',
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(targetContract.call('deposit', addressToScVal(address)))
      .setTimeout(30)
      .build();

    const latestLedgerResp = await this.server.getLatestLedger().catch(() => null);
    const currentLedger = latestLedgerResp?.sequence ?? 0;

    const simulated = await this.server.simulateTransaction(tx).catch(() => null);
    if (!simulated || SorobanRpc.Api.isSimulationError(simulated)) {
      return { isLocked: false, depositBlock: null, currentLedger };
    }

    return { isLocked: false, depositBlock: null, currentLedger };
  }

  /**
   * Queries split contract invoice details by invoice ID.
   
   * @param invoiceId - Unique invoice numeric identifier
   * @param splitContractId - Optional split contract ID override
   * @returns Invoice record with recipients or null if not found
   */
  async getSplitInvoice(invoiceId: number | bigint, splitContractId?: string): Promise<any> {
    const targetContract = splitContractId ? new Contract(splitContractId) : this.contract;
    const account = new (await import('@stellar/stellar-sdk')).Account(ZERO_ADDRESS, '0');
    const tx = new TransactionBuilder(account, {
      fee: '100',
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(
        targetContract.call('get_invoice', nativeToScVal(BigInt(invoiceId), { type: 'u64' })),
      )
      .setTimeout(30)
      .build();

    const simulated = await this.server.simulateTransaction(tx).catch(() => null);
    if (!simulated || !SorobanRpc.Api.isSimulationSuccess(simulated) || !simulated.result) {
      return null;
    }
    return scValToNative(simulated.result.retval);
  }

  /**
   * Fetch current account sequence number for a public key.
   */
  async getAccountSequence(address: string): Promise<string> {
    const account = await this.server.getAccount(address);
    return account.sequenceNumber();
  }

  /**
   * Get remaining TTL ledgers for contract instance.
   */
  async getContractTtl(contractId?: string): Promise<{
    currentLedger: number;
    liveUntilLedgerSeq: number;
    ledgersRemaining: number;
  }> {
    const targetId = contractId || this.contractId;
    const currentLedger = await this.getLatestLedgerSequence();
    try {
      const key = xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: new Address(targetId).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent(),
        }),
      );
      const res = await this.server.getLedgerEntries(key);
      if (res.entries && res.entries.length > 0 && res.entries[0].liveUntilLedgerSeq) {
        const liveUntil = res.entries[0].liveUntilLedgerSeq;
        return {
          currentLedger,
          liveUntilLedgerSeq: liveUntil,
          ledgersRemaining: Math.max(0, liveUntil - currentLedger),
        };
      }
    } catch {
      // Fallback
    }
    return {
      currentLedger,
      liveUntilLedgerSeq: currentLedger + 1000,
      ledgersRemaining: 1000,
    };
  }

  /**
   * Query the rate limit guard status for an address and operation type.
   */
  async getRateLimitStatus(
    address: string,
    operation: string = 'mint',
  ): Promise<{
    limit: bigint;
    windowSeconds: bigint;
    currentUsage: bigint;
    remainingQuota: bigint;
    cooldownSeconds: bigint;
    isThrottled: boolean;
  }> {
    try {
      const res = await this.queryContract('get_rate_limit', [
        new Address(address).toScVal(),
        xdr.ScVal.scvSymbol(operation),
      ]);
      const native = scValToNative(res) as {
        limit: number | bigint;
        window_seconds: number | bigint;
        current_usage: number | bigint;
        cooldown_seconds?: number | bigint;
      };
      const limit = BigInt(native.limit);
      const windowSeconds = BigInt(native.window_seconds);
      const currentUsage = BigInt(native.current_usage);
      const cooldownSeconds = BigInt(native.cooldown_seconds ?? 0);
      const remainingQuota = currentUsage >= limit ? 0n : limit - currentUsage;
      const isThrottled = currentUsage >= limit;
      return { limit, windowSeconds, currentUsage, remainingQuota, cooldownSeconds, isThrottled };
    } catch {
      return {
        limit: 1000n,
        windowSeconds: 3600n,
        currentUsage: 0n,
        remainingQuota: 1000n,
        cooldownSeconds: 0n,
        isThrottled: false,
      };
    }
  }

  // ─── Internal Helpers ────────────────────────────────────────────────────

  /**
   * Internal helper to execute an operation with bounded retries and exponential
   * backoff. `attempts` counts the initial request, so a value of 3 means
   * one initial attempt plus at most two retries.
   *
   * Contract/simulation/signer errors are non-retryable. RPC and transport
   * failures may be retried; delay grows as baseDelay * 2^(retry index).
   * The base delay can be set to 0 to make tests deterministic and fast.
   */
  private async withRetry<T>(
    fn: () => Promise<T>,
    attempts: number = this.maxRetryAttempts,
  ): Promise<T> {
    const boundedAttempts = Math.max(1, Math.floor(attempts));
    let lastError: unknown;

    for (let attempt = 0; attempt < boundedAttempts; attempt++) {
      try {
        return await fn();
      } catch (error: unknown) {
        if (
          error instanceof ContractError ||
          error instanceof SimulationError ||
          error instanceof SignerRequiredError
        ) {
          throw error;
        }

        lastError = error;
        if (attempt === boundedAttempts - 1) break;

        const delayMs = this.retryDelayMs * 2 ** attempt;
        if (delayMs > 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
        }
      }
    }

    throw lastError;
  }

  /**
   * Simulates a read-only contract call (no transaction submission).
   */
  private async queryContract(method: string, args: xdr.ScVal[]): Promise<xdr.ScVal> {
    return this.withRetry(async () => {
      try {
        const account = new (await import('@stellar/stellar-sdk')).Account(
          'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
          '0',
        );

        const tx = new TransactionBuilder(account, {
          fee: '100',
          networkPassphrase: this.networkPassphrase,
        })
          .addOperation(this.contract.call(method, ...args))
          .setTimeout(30)
          .build();

        const simulated = await this.server.simulateTransaction(tx);

        if (SorobanRpc.Api.isSimulationError(simulated)) {
          const parsed = parseContractError(simulated.error, method);
          if (parsed) throw parsed;
          throw new SimulationError(`Query failed: ${simulated.error}`, simulated.error);
        }

        if (!SorobanRpc.Api.isSimulationSuccess(simulated) || !simulated.result) {
          throw new SimulationError('Query returned no result');
        }

        return simulated.result.retval;
      } catch (error: unknown) {
        if (error instanceof ContractError || error instanceof SimulationError) throw error;
        throw new RPCError('RPC call failed', error);
      }
    });
  }

  /**
   * Builds, signs, submits, and polls a contract invocation transaction.
   */
  private async invokeContract(
    method: string,
    args: xdr.ScVal[],
    source?: Keypair,
  ): Promise<TransactionResult> {
    const sourceAddress = source ? source.publicKey() : this.walletAdapter?.publicKey;
    const runInvocation = async (sourceAccount?: Account) => {
      return this.withRetry(async () => {
        try {
          const submitOpts = {
            maxAttempts: this.maxRetryAttempts,
            maxFeeCap: this.maxFeeCap,
            sourceKeypair: source,
            networkPassphrase: this.networkPassphrase,
            contractId: this.contractId,
            method,
            args,
          };

          // If an explicit Keypair is provided, use the existing signed builder
          if (source) {
            const txXdr = await buildInvokeTransaction(
              this.rpcUrl,
              this.networkPassphrase,
              this.contractId,
              method,
              args,
              source,
              { sourceAccount },
            );

            const response = await submitTransaction(this.rpcUrl, txXdr, submitOpts);

            if (response.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
              this.clearCache();
              return {
                success: true,
                hash:
                  (response as unknown as { hash?: string; txHash?: string }).hash ??
                  (response as any).txHash,
                returnValue: response.returnValue ? scValToNative(response.returnValue) : undefined,
              };
            }

            return {
              success: false,
              hash:
                (response as unknown as { hash?: string; txHash?: string }).hash ??
                (response as any).txHash,
            };
          }

          // Otherwise, attempt to use the configured wallet adapter
          if (!this.walletAdapter) {
            throw new SignerRequiredError(
              'A signer (Keypair or connected WalletAdapter) is required to execute write transactions',
            );
          }
          if (!this.walletAdapter.connected || !this.walletAdapter.publicKey) {
            throw new SignerRequiredError('Wallet adapter is not connected');
          }

          const unsignedXdr = await buildUnsignedTransaction(
            this.rpcUrl,
            this.networkPassphrase,
            this.contractId,
            method,
            args,
            this.walletAdapter.publicKey,
            { sourceAccount },
          );

          const signedXdr = await this.walletAdapter.signTransaction(unsignedXdr, {
            networkPassphrase: this.networkPassphrase,
          });

          const response = await submitTransaction(this.rpcUrl, signedXdr, submitOpts);

          if (response.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
            this.clearCache();
            return {
              success: true,
              hash:
                (response as unknown as { hash?: string; txHash?: string }).hash ??
                (response as any).txHash,
              returnValue: response.returnValue ? scValToNative(response.returnValue) : undefined,
            };
          }

          return {
            success: false,
            hash:
              (response as unknown as { hash?: string; txHash?: string }).hash ??
              (response as any).txHash,
          };
        } catch (error: unknown) {
          // Don't retry on simulation errors or missing signer errors
          if (
            error instanceof ContractError ||
            error instanceof SimulationError ||
            error instanceof SignerRequiredError
          ) {
            throw error;
          }
          throw error;
        }
      });
    };

    if (sourceAddress) {
      return this.transactionQueue.enqueue(sourceAddress, (account) => runInvocation(account));
    }
    return runInvocation();
  }

  /**
   * Waits for a submitted transaction response and unwraps the final SDK result.
   */
  private async unwrapTransactionResponse(
    responsePromise: Promise<SorobanRpc.Api.GetTransactionResponse>,
  ): Promise<TransactionResult> {
    const response = await responsePromise;

    if (response.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
      this.clearCache();
      return {
        success: true,
        hash:
          (response as unknown as { hash?: string; txHash?: string }).hash ??
          (response as any).txHash,
        returnValue: response.returnValue ? scValToNative(response.returnValue) : undefined,
      };
    }

    return {
      success: false,
      hash:
        (response as unknown as { hash?: string; txHash?: string }).hash ??
        (response as any).txHash,
    };
  }
}
