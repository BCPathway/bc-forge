// SPDX-License-Identifier: MIT
import type { Keypair, rpc, xdr } from "@stellar/stellar-sdk";

/** Test/build shim so CLI unit tests do not hit live Soroban RPC. */
export interface TransactionResult {
  success: boolean;
  hash: string;
  returnValue?: unknown;
}

export enum Role {
  Admin = "Admin",
  SuperAdmin = "SuperAdmin",
  Minter = "Minter",
  Pauser = "Pauser",
}

interface ClientConfig {
  rpcUrl: string;
  networkPassphrase: string;
  contractId: string;
}

export namespace generatedToken {
  export type Role = {
    tag: "Admin" | "SuperAdmin" | "Minter" | "Pauser" | "Compliance";
    values: void;
  };
}

export class BcForgeTokenClient {
  constructor(_config: ClientConfig) {}
  async has_role(_args: {
    address: string;
    role: generatedToken.Role;
  }): Promise<{ result: boolean }> {
    unexpectedCall();
  }
}

interface RoleHierarchy {
  address: string;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  isMinter: boolean;
  isPauser: boolean;
}

interface CreateVestingParams {
  beneficiary: string;
  totalAmount: bigint;
  cliffLedgers: number;
  durationLedgers: number;
  revocable: boolean;
}

interface VestingSchedule {
  scheduleId: bigint;
  beneficiary: string;
  totalAmount: bigint;
  cliffLedger: number;
  endLedger: number;
  releasedAmount: bigint;
  revocable: boolean;
}

export interface Recipient {
  to: string;
  amount: bigint;
}

function unexpectedCall(): never {
  throw new Error("Operational CLI tests must mock this SDK call");
}

export async function buildInvokeTransaction(
  _rpcUrl: string,
  _networkPassphrase: string,
  _contractId: string,
  _method: string,
  _args: xdr.ScVal[],
  _source: Keypair,
): Promise<string> {
  unexpectedCall();
}

export async function submitTransaction(
  _rpcUrl: string,
  _xdr: string,
  _options: { networkPassphrase: string; method: string },
): Promise<rpc.Api.GetTransactionResponse> {
  unexpectedCall();
}

export class VestingClient {
  constructor(_config: ClientConfig) {}
  async createVesting(
    _params: CreateVestingParams,
    _source?: Keypair,
  ): Promise<TransactionResult> {
    unexpectedCall();
  }
  async release(
    _beneficiary: string,
    _source?: Keypair,
  ): Promise<TransactionResult> {
    unexpectedCall();
  }
  async revoke(_id: bigint, _source?: Keypair): Promise<TransactionResult> {
    unexpectedCall();
  }
  async getVestingInfo(_beneficiary: string): Promise<VestingSchedule[]> {
    unexpectedCall();
  }
}

export class SplitClient {
  constructor(_config: ClientConfig) {}
  async createInvoice(
    _recipients: Recipient[],
    _token: string,
    _source?: Keypair,
  ): Promise<bigint> {
    unexpectedCall();
  }
  async releasePayment(
    _id: bigint,
    _source?: Keypair,
  ): Promise<TransactionResult> {
    unexpectedCall();
  }
  async retryFailedPayout(
    _id: bigint,
    _recipient: string,
    _source?: Keypair,
  ): Promise<TransactionResult> {
    unexpectedCall();
  }
}

export class bcForgeClient {
  constructor(_config: ClientConfig) {}

  async getRoleHierarchy(_address: string): Promise<RoleHierarchy> {
    unexpectedCall();
  }

  async getSplitInvoice(_id: bigint, _contractId?: string): Promise<unknown> {
    unexpectedCall();
  }

  async initialize(
    _admin: string,
    _decimals: number,
    _name: string,
    _symbol: string,
    _source: unknown,
  ): Promise<{ success: boolean; hash: string }> {
    return { success: true, hash: "mock-init-tx" };
  }

  async verifySuperAdmin(_address: string): Promise<boolean> {
    return true;
  }

  async getAdmin(): Promise<string> {
    return "";
  }

  async setAdminContract(
    _adminContractId: string,
    _source: unknown,
  ): Promise<{ success: boolean; hash: string }> {
    return { success: true, hash: "mock-set-admin-contract" };
  }

  async setDependentToken(
    _tokenContractId: string,
    _source: unknown,
  ): Promise<{ success: boolean; hash: string }> {
    return { success: true, hash: "mock-set-dependent-token" };
  }

  async pause(_source?: unknown): Promise<TransactionResult> {
    return { success: true, hash: "mock-pause" };
  }

  async unpause(_source?: unknown): Promise<TransactionResult> {
    return { success: true, hash: "mock-unpause" };
  }

  async buildPauseTx(_sourcePublicKey: string): Promise<string> {
    return "mock-unsigned-pause";
  }

  async buildUnpauseTx(_sourcePublicKey: string): Promise<string> {
    return "mock-unsigned-unpause";
  }

  async submitSignedTransaction(_txXdr: string): Promise<TransactionResult> {
    return { success: true, hash: "mock-submitted" };
  }

  async createProposal(
    _creator: string,
    _description: string,
    _source?: unknown,
  ): Promise<TransactionResult> {
    return { success: true, hash: "mock-propose", returnValue: 1n };
  }

  async approveProposal(
    _admin: string,
    _proposalId: bigint,
    _source?: unknown,
  ): Promise<TransactionResult> {
    return { success: true, hash: "mock-approve" };
  }

  async executeUpgrade(
    _executor: string,
    _proposalId: bigint,
    _wasmHash: string,
    _source?: unknown,
  ): Promise<TransactionResult> {
    return { success: true, hash: "mock-execute-upgrade" };
  }

  async buildCreateProposalTx(
    _creator: string,
    _description: string,
    _sourcePublicKey: string,
  ): Promise<string> {
    return "mock-unsigned-propose";
  }

  async buildApproveProposalTx(
    _admin: string,
    _proposalId: bigint,
    _sourcePublicKey: string,
  ): Promise<string> {
    return "mock-unsigned-approve";
  }

  async buildExecuteUpgradeTx(
    _executor: string,
    _proposalId: bigint,
    _wasmHash: string,
    _sourcePublicKey: string,
  ): Promise<string> {
    return "mock-unsigned-execute";
  }

  async execute(signedXdr: string): Promise<TransactionResult> {
    return this.submitSignedTransaction(signedXdr);
  }
}
