// SPDX-License-Identifier: MIT
/**
 * MockBcForgeClient — In-memory mock for bcForgeClient
 *
 * Allows frontend devs to test logic without a live Soroban RPC.
 */
import {
  Role,
  type BatchMintRecipient,
  type bcForgeClientConfig,
  type RbacInitResult,
  type TransactionResult,
} from './client';
import { formatAtomicAmount } from './utils';

interface AccountState {
  balance: bigint;
  allowances: Record<string, bigint>;
}

export interface MockBcForgeClientConfig extends Partial<bcForgeClientConfig> {
  simulateRateLimit?: boolean;
  simulateReentrancy?: boolean;
}

export interface MockVaultClientConfig {
  rpcUrl?: string;
  networkPassphrase?: string;
  contractId?: string;
  simulateRateLimit?: boolean;
  simulateReentrancy?: boolean;
}

export class MockBcForgeClient {
  private accounts: Record<string, AccountState> = {};
  private roles: Record<string, Set<string>> = {};
  private totalSupply: bigint = 0n;
  private maxSupply: bigint | null = null;
  private frozenAccounts = new Set<string>();
  private name: string = 'MockToken';
  private symbol: string = 'MOCK';
  private decimals: number = 7;
  private adminAddress: string = 'GADMIN0000000000000000000000000000000000000000000000000000';
  private metadataLocked: boolean = false;
  private linkedContracts: Record<string, string> = {};
  private contractId: string;
  private simulateRateLimit: boolean;
  private simulateReentrancy: boolean;

  constructor(config?: MockBcForgeClientConfig) {
    this.contractId =
      config?.contractId ?? 'CMOCK000000000000000000000000000000000000000000000000000';
    this.simulateRateLimit = config?.simulateRateLimit ?? false;
    this.simulateReentrancy = config?.simulateReentrancy ?? false;
  }

  setSimulateRateLimit(enabled: boolean): void {
    this.simulateRateLimit = enabled;
  }

  setSimulateReentrancy(enabled: boolean): void {
    this.simulateReentrancy = enabled;
  }

  private checkSimulatedFailures(): TransactionResult | null {
    if (this.simulateReentrancy) {
      return {
        success: false,
        hash: 'mock-hash',
        returnValue: 'ReentrancyDetected: Reentrant call rejected',
      };
    }
    if (this.simulateRateLimit) {
      return {
        success: false,
        hash: 'mock-hash',
        returnValue: 'RateLimitExceeded: Operation rate limit exceeded',
      };
    }
    return null;
  }

  getContractId(): string {
    return this.contractId;
  }

  async getBalance(address: string): Promise<string> {
    return formatAtomicAmount(this.accounts[address]?.balance ?? 0n, this.decimals);
  }

  async getTotalSupply(): Promise<bigint> {
    return this.totalSupply;
  }

  async getMaxSupply(): Promise<bigint | null> {
    return this.maxSupply;
  }

  async setMaxSupply(maxSupply: bigint, _source?: unknown): Promise<TransactionResult> {
    const I128_MAX = (1n << 127n) - 1n;
    if (maxSupply < 0n) {
      throw new Error('Max supply cannot be negative');
    }
    if (maxSupply > I128_MAX) {
      throw new Error('Max supply exceeds maximum i128 value');
    }
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    this.maxSupply = maxSupply === I128_MAX ? null : maxSupply;
    return { success: true, hash: `mock-set-max-supply-${Date.now()}` };
  }

  async getName(): Promise<string> {
    return this.name;
  }

  async getSymbol(): Promise<string> {
    return this.symbol;
  }

  async getDecimals(): Promise<number> {
    return this.decimals;
  }

  async isMetadataLocked(): Promise<boolean> {
    return this.metadataLocked;
  }

  setMetadataLocked(locked: boolean): void {
    this.metadataLocked = locked;
  }

  async getAllowance(owner: string, spender: string): Promise<bigint> {
    return this.accounts[owner]?.allowances[spender] ?? 0n;
  }

  async isFrozen(account: string): Promise<boolean> {
    return this.frozenAccounts.has(account);
  }

  async freeze(account: string, _source?: unknown): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    this.frozenAccounts.add(account);
    return { success: true, hash: `mock-freeze-${Date.now()}` };
  }

  async unfreeze(account: string, _source?: unknown): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    this.frozenAccounts.delete(account);
    return { success: true, hash: `mock-unfreeze-${Date.now()}` };
  }

  async getAdmin(): Promise<string> {
    return this.adminAddress;
  }

  async getRoleAdmin(_role: Role | string): Promise<string> {
    return this.adminAddress;
  }

  async setAdmin(admin: string): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    this.adminAddress = admin;
    return { success: true, hash: 'mock-hash', returnValue: null };
  }

  async hasRole(role: Role | string, address: string): Promise<boolean> {
    if (this.adminAddress === address) return true;
    return this.roles[address]?.has(role) ?? false;
  }

  async verifySuperAdmin(address: string): Promise<boolean> {
    return this.hasRole(Role.SuperAdmin, address);
  }

  async grantRole(role: Role | string, address: string): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    if (!this.roles[address]) this.roles[address] = new Set();
    this.roles[address].add(role);
    return { success: true, hash: 'mock-hash', returnValue: null };
  }

  async revokeRole(role: Role | string, address: string): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    this.roles[address]?.delete(role);
    return { success: true, hash: 'mock-hash', returnValue: null };
  }

  async setAdminContract(adminContractId: string): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    this.linkedContracts['admin'] = adminContractId;
    return { success: true, hash: 'mock-hash', returnValue: null };
  }

  async setDependentToken(tokenContractId: string): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    this.linkedContracts['token'] = tokenContractId;
    return { success: true, hash: 'mock-hash', returnValue: null };
  }

  getLinkedContracts(): Record<string, string> {
    return { ...this.linkedContracts };
  }

  async mint(from: string, to: string, amount: bigint): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    if (!this.accounts[to]) this.accounts[to] = { balance: 0n, allowances: {} };
    this.accounts[to].balance += amount;
    this.totalSupply += amount;
    return { success: true, hash: 'mock-hash', returnValue: null };
  }

  async batchMint(from: string, recipients: BatchMintRecipient[]): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    if (recipients.length === 0) {
      return { success: false, hash: 'mock-hash', returnValue: 'Recipients list cannot be empty' };
    }
    if (recipients.some(({ amount }) => amount <= 0n)) {
      return { success: false, hash: 'mock-hash', returnValue: 'Mint amount must be positive' };
    }

    for (const { to, amount } of recipients) {
      if (!this.accounts[to]) this.accounts[to] = { balance: 0n, allowances: {} };
      this.accounts[to].balance += amount;
      this.totalSupply += amount;
    }
    return { success: true, hash: 'mock-hash', returnValue: null };
  }

  async transfer(from: string, to: string, amount: bigint): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    if ((this.accounts[from]?.balance ?? 0n) < amount) {
      return { success: false, hash: 'mock-hash', returnValue: 'Insufficient balance' };
    }
    if (!this.accounts[to]) this.accounts[to] = { balance: 0n, allowances: {} };
    this.accounts[from].balance -= amount;
    this.accounts[to].balance += amount;
    return { success: true, hash: 'mock-hash', returnValue: null };
  }

  async approve(owner: string, spender: string, amount: bigint): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    if (!this.accounts[owner]) this.accounts[owner] = { balance: 0n, allowances: {} };
    this.accounts[owner].allowances[spender] = amount;
    return { success: true, hash: 'mock-hash', returnValue: null };
  }

  async batchTransfer(from: string, recipients: BatchMintRecipient[]): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    if ((this.accounts[from]?.balance ?? 0n) < recipients.reduce((sum, r) => sum + r.amount, 0n)) {
      return { success: false, hash: 'mock-hash', returnValue: 'Insufficient balance' };
    }
    for (const { to, amount } of recipients) {
      if (!this.accounts[to]) this.accounts[to] = { balance: 0n, allowances: {} };
      this.accounts[from].balance -= amount;
      this.accounts[to].balance += amount;
    }
    return { success: true, hash: 'mock-hash', returnValue: null };
  }

  async updateName(newName: string): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    this.name = newName;
    return { success: true, hash: 'mock-hash', returnValue: null };
  }

  async updateSymbol(newSymbol: string): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    this.symbol = newSymbol;
    return { success: true, hash: 'mock-hash', returnValue: null };
  }

  async grantMinter(address: string): Promise<TransactionResult> {
    return this.grantRole(Role.Minter, address);
  }

  async revokeMinter(address: string): Promise<TransactionResult> {
    return this.revokeRole(Role.Minter, address);
  }

  async grantSuperAdmin(address: string): Promise<TransactionResult> {
    return this.grantRole(Role.SuperAdmin, address);
  }

  async revokeSuperAdmin(address: string): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    if (!this.roles[address]?.has(Role.SuperAdmin) && !this.roles[address]?.has('SuperAdmin')) {
      return { success: false, hash: 'mock-hash', returnValue: 'SuperAdmin role not held' };
    }
    return this.revokeRole(Role.SuperAdmin, address);
  }

  async initRbac(superAdmin: string): Promise<RbacInitResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) {
      return {
        migrate: failure,
        grant: failure,
      };
    }
    const grant = await this.grantSuperAdmin(superAdmin);
    return {
      migrate: { success: true, hash: 'mock-hash', returnValue: null },
      grant,
    };
  }

  async transferFrom(
    owner: string,
    spender: string,
    to: string,
    amount: bigint,
  ): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    const allowance = this.accounts[owner]?.allowances[spender] ?? 0n;
    if (allowance < amount) {
      return { success: false, hash: 'mock-hash', returnValue: 'Insufficient allowance' };
    }
    if ((this.accounts[owner]?.balance ?? 0n) < amount) {
      return { success: false, hash: 'mock-hash', returnValue: 'Insufficient balance' };
    }
    if (!this.accounts[to]) this.accounts[to] = { balance: 0n, allowances: {} };
    this.accounts[owner].balance -= amount;
    this.accounts[to].balance += amount;
    this.accounts[owner].allowances[spender] -= amount;
    return { success: true, hash: 'mock-hash', returnValue: null };
  }

  async getFlashLoanLockStatus(
    _address: string,
    _guardContractId?: string,
  ): Promise<{ isLocked: boolean; depositBlock: number | null; currentLedger: number }> {
    return { isLocked: false, depositBlock: null, currentLedger: 100 };
  }

  async getSplitInvoice(_invoiceId: number | bigint, _splitContractId?: string): Promise<any> {
    return null;
  }
}

export class MockVaultClient {
  private shareBalances: Record<string, bigint> = {};
  private allowances: Record<string, Record<string, bigint>> = {};
  private totalShares: bigint = 0n;
  private totalAssetsAmount: bigint = 0n;
  private pendingRewardsAmount: bigint = 0n;
  private underlyingTokenAddress: string =
    'CDUMMYUNDERLYINGTOKENADDRESS0000000000000000000000000000';
  private name: string = 'Mock Vault Share';
  private symbol: string = 'mvSHARE';
  private decimals: number = 7;
  private simulateRateLimit: boolean;
  private simulateReentrancy: boolean;

  constructor(config?: MockVaultClientConfig) {
    this.simulateRateLimit = config?.simulateRateLimit ?? false;
    this.simulateReentrancy = config?.simulateReentrancy ?? false;
  }

  setSimulateRateLimit(enabled: boolean): void {
    this.simulateRateLimit = enabled;
  }

  setSimulateReentrancy(enabled: boolean): void {
    this.simulateReentrancy = enabled;
  }

  private checkSimulatedFailures(): TransactionResult | null {
    if (this.simulateReentrancy) {
      return {
        success: false,
        hash: 'mock-hash',
        returnValue: 'ReentrancyDetected: Reentrant call rejected',
      };
    }
    if (this.simulateRateLimit) {
      return {
        success: false,
        hash: 'mock-hash',
        returnValue: 'RateLimitExceeded: Operation rate limit exceeded',
      };
    }
    return null;
  }

  async getBalance(address: string): Promise<bigint> {
    return this.shareBalances[address] ?? 0n;
  }

  async getShareBalance(address: string): Promise<bigint> {
    return this.shareBalances[address] ?? 0n;
  }

  async getTotalSupply(): Promise<bigint> {
    return this.totalShares;
  }

  async getTotalAssets(): Promise<bigint> {
    return this.totalAssetsAmount;
  }

  async getPendingRewards(): Promise<bigint> {
    return this.pendingRewardsAmount;
  }

  async calculateSharePrice(): Promise<bigint> {
    if (this.totalShares === 0n) {
      throw new Error('ZeroShares: No shares outstanding');
    }
    return this.totalAssetsAmount / this.totalShares;
  }

  async calculateRewards(userShares: bigint): Promise<bigint> {
    if (userShares < 0n) {
      throw new Error('InvalidAmount: Negative shares');
    }
    if (this.totalShares === 0n) {
      throw new Error('ZeroShares: No shares outstanding');
    }
    return (userShares * this.totalAssetsAmount) / this.totalShares;
  }

  async getUnderlyingToken(): Promise<string> {
    return this.underlyingTokenAddress;
  }

  async getName(): Promise<string> {
    return this.name;
  }

  async getSymbol(): Promise<string> {
    return this.symbol;
  }

  async getDecimals(): Promise<number> {
    return this.decimals;
  }

  async getAllowance(owner: string, spender: string): Promise<bigint> {
    return this.allowances[owner]?.[spender] ?? 0n;
  }

  async deposit(
    caller: string,
    amount: bigint,
    _source?: unknown,
    minSharesOut: bigint = 0n,
  ): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    if (amount <= 0n) {
      return {
        success: false,
        hash: 'mock-hash',
        returnValue: 'InvalidAmount: Amount must be positive',
      };
    }

    const sharesOut =
      this.totalShares === 0n ? amount : (amount * this.totalShares) / this.totalAssetsAmount;

    if (sharesOut <= 0n) {
      return {
        success: false,
        hash: 'mock-hash',
        returnValue: 'InvalidAmount: Calculated shares are zero',
      };
    }

    if (sharesOut < minSharesOut) {
      return {
        success: false,
        hash: 'mock-hash',
        returnValue: 'SlippageExceeded: Minted shares less than minSharesOut',
      };
    }

    this.shareBalances[caller] = (this.shareBalances[caller] ?? 0n) + sharesOut;
    this.totalShares += sharesOut;
    this.totalAssetsAmount += amount;

    return { success: true, hash: 'mock-hash', returnValue: sharesOut };
  }

  async withdraw(
    caller: string,
    shares: bigint,
    _source?: unknown,
    minTokensOut: bigint = 0n,
  ): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    if (shares <= 0n) {
      return {
        success: false,
        hash: 'mock-hash',
        returnValue: 'InvalidAmount: Shares must be positive',
      };
    }

    const userBalance = this.shareBalances[caller] ?? 0n;
    if (userBalance < shares) {
      return {
        success: false,
        hash: 'mock-hash',
        returnValue: 'InsufficientBalance: Not enough shares',
      };
    }

    if (this.totalShares === 0n) {
      return { success: false, hash: 'mock-hash', returnValue: 'ZeroShares: No shares in vault' };
    }

    const tokensOut = (shares * this.totalAssetsAmount) / this.totalShares;

    if (tokensOut <= 0n) {
      return {
        success: false,
        hash: 'mock-hash',
        returnValue: 'InvalidAmount: Payout rounds down to zero',
      };
    }

    if (tokensOut < minTokensOut) {
      return {
        success: false,
        hash: 'mock-hash',
        returnValue: 'SlippageExceeded: Returned tokens less than minTokensOut',
      };
    }

    this.shareBalances[caller] = userBalance - shares;
    this.totalShares -= shares;
    this.totalAssetsAmount -= tokensOut;

    return { success: true, hash: 'mock-hash', returnValue: tokensOut };
  }

  async distributeRewards(
    _caller: string,
    amount: bigint,
    _source?: unknown,
  ): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    if (amount <= 0n) {
      return {
        success: false,
        hash: 'mock-hash',
        returnValue: 'InvalidAmount: Reward amount must be positive',
      };
    }
    this.totalAssetsAmount += amount;
    this.pendingRewardsAmount += amount;
    return { success: true, hash: 'mock-hash', returnValue: null };
  }

  async compound(_caller: string, _source?: unknown): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    this.pendingRewardsAmount = 0n;
    return { success: true, hash: 'mock-hash', returnValue: null };
  }

  async compoundFees(caller: string, source?: unknown): Promise<TransactionResult> {
    return this.compound(caller, source);
  }

  async transfer(
    from: string,
    to: string,
    amount: bigint,
    _source?: unknown,
  ): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    const fromBalance = this.shareBalances[from] ?? 0n;
    if (fromBalance < amount) {
      return { success: false, hash: 'mock-hash', returnValue: 'InsufficientBalance' };
    }
    this.shareBalances[from] = fromBalance - amount;
    this.shareBalances[to] = (this.shareBalances[to] ?? 0n) + amount;
    return { success: true, hash: 'mock-hash', returnValue: null };
  }

  async approve(
    from: string,
    spender: string,
    amount: bigint,
    _exp?: number,
    _source?: unknown,
  ): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    if (!this.allowances[from]) this.allowances[from] = {};
    this.allowances[from][spender] = amount;
    return { success: true, hash: 'mock-hash', returnValue: null };
  }

  async extendTtl(
    _thresholdLedgers?: number,
    _extendToLedgers?: number,
    _source?: unknown,
  ): Promise<TransactionResult> {
    const failure = this.checkSimulatedFailures();
    if (failure) return failure;
    return { success: true, hash: 'mock-ttl-bump-hash', returnValue: null };
  }

  async getVestingInfo(_beneficiary: string, _vestingContractId?: string): Promise<unknown[]> {
    return [];
  }

  private mockEvents: unknown[] = [];
  private mockAccountSequences: Record<string, bigint> = {};
  private mockContractTtlRemaining: number = 500;
  private mockRateLimits: Record<
    string,
    { limit: bigint; windowSeconds: bigint; currentUsage: bigint; cooldownSeconds: bigint }
  > = {};

  setEvents(events: unknown[]): void {
    this.mockEvents = events;
  }

  async getEvents(_startLedger?: number): Promise<unknown[]> {
    return this.mockEvents;
  }

  setAccountSequence(address: string, seq: bigint): void {
    this.mockAccountSequences[address] = seq;
  }

  async getAccountSequence(address: string): Promise<string> {
    const seq = this.mockAccountSequences[address] ?? 100n;
    return seq.toString();
  }

  setContractTtlRemaining(remaining: number): void {
    this.mockContractTtlRemaining = remaining;
  }

  async getContractTtl(_contractId?: string): Promise<{
    currentLedger: number;
    liveUntilLedgerSeq: number;
    ledgersRemaining: number;
  }> {
    const current = 1000;
    return {
      currentLedger: current,
      liveUntilLedgerSeq: current + this.mockContractTtlRemaining,
      ledgersRemaining: this.mockContractTtlRemaining,
    };
  }

  setRateLimitStatus(
    address: string,
    status: {
      limit: bigint;
      windowSeconds: bigint;
      currentUsage: bigint;
      cooldownSeconds?: bigint;
    },
  ): void {
    this.mockRateLimits[address] = {
      limit: status.limit,
      windowSeconds: status.windowSeconds,
      currentUsage: status.currentUsage,
      cooldownSeconds: status.cooldownSeconds ?? 0n,
    };
  }

  async getRateLimitStatus(
    address: string,
    _operation: string = 'mint',
  ): Promise<{
    limit: bigint;
    windowSeconds: bigint;
    currentUsage: bigint;
    remainingQuota: bigint;
    cooldownSeconds: bigint;
    isThrottled: boolean;
  }> {
    const config = this.mockRateLimits[address] ?? {
      limit: 1000n,
      windowSeconds: 3600n,
      currentUsage: 0n,
      cooldownSeconds: 0n,
    };
    const remainingQuota =
      config.currentUsage >= config.limit ? 0n : config.limit - config.currentUsage;
    const isThrottled = config.currentUsage >= config.limit;
    return {
      limit: config.limit,
      windowSeconds: config.windowSeconds,
      currentUsage: config.currentUsage,
      remainingQuota,
      cooldownSeconds: config.cooldownSeconds,
      isThrottled,
    };
  }
}
