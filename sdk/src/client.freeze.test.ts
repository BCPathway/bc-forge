// SPDX-License-Identifier: MIT
import { jest } from '@jest/globals';
import { Keypair, Networks, xdr } from '@stellar/stellar-sdk';
import { bcForgeClient, type TransactionResult } from './client';
import type { WalletAdapter } from './walletAdapter';
import {
  ContractError,
  RPCError,
  SignerRequiredError,
  TokenAccountFrozenError,
  TokenCannotFreezeReserveError,
  TokenNotInitializedError,
  TokenUnauthorizedError,
  UnauthorizedError,
  parseContractError,
} from './errors';
import { addressToScVal, scValToNative } from './utils';

const MOCK_RPC_URL = 'https://soroban-testnet.stellar.org';
const MOCK_NETWORK = Networks.TESTNET;
const MOCK_CONTRACT_ID = 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526';

describe('bcForgeClient isFrozen, freeze, and unfreeze (#1650)', () => {
  let client: bcForgeClient;
  let complianceKeypair: Keypair;
  let targetAccount: string;

  beforeEach(() => {
    client = new bcForgeClient({
      rpcUrl: MOCK_RPC_URL,
      networkPassphrase: MOCK_NETWORK,
      contractId: MOCK_CONTRACT_ID,
      retryDelayMs: 0,
    });
    complianceKeypair = Keypair.random();
    targetAccount = Keypair.random().publicKey();
  });

  describe('isFrozen', () => {
    it('queries is_frozen with exact account ScVal and returns boolean without requiring a signer', async () => {
      const queryContract = jest
        .fn<(_method: string, _args: xdr.ScVal[]) => Promise<xdr.ScVal>>()
        .mockResolvedValueOnce(xdr.ScVal.scvBool(true))
        .mockResolvedValueOnce(xdr.ScVal.scvBool(false));
      (client as unknown as { queryContract: typeof queryContract }).queryContract = queryContract;

      expect(await client.isFrozen(targetAccount)).toBe(true);
      expect(await client.isFrozen(targetAccount)).toBe(false);

      expect(queryContract).toHaveBeenCalledTimes(2);
      const [method, args] = queryContract.mock.calls[0];
      expect(method).toBe('is_frozen');
      expect(args).toHaveLength(1);
      expect(args[0].switch().name).toBe('scvAddress');
      expect(scValToNative(args[0])).toBe(targetAccount);
    });

    it('propagates contract and RPC errors', async () => {
      const queryContract = jest
        .fn<() => Promise<xdr.ScVal>>()
        .mockRejectedValueOnce(new TokenNotInitializedError())
        .mockRejectedValueOnce(new RPCError('rpc timeout'));
      (client as unknown as { queryContract: typeof queryContract }).queryContract = queryContract;

      await expect(client.isFrozen(targetAccount)).rejects.toThrow(TokenNotInitializedError);
      await expect(client.isFrozen(targetAccount)).rejects.toThrow(RPCError);
    });
  });

  describe('freeze', () => {
    it('invokes freeze(caller, account) with exact address ScVals and Keypair signer', async () => {
      const invokeContract = jest.fn(
        async (_method: string, _args: xdr.ScVal[], _source?: Keypair) => ({
          success: true,
          hash: 'mock-freeze-hash',
        }),
      );
      (client as unknown as { invokeContract: typeof invokeContract }).invokeContract =
        invokeContract;

      const result = await client.freeze(targetAccount, complianceKeypair);
      expect(result).toEqual({ success: true, hash: 'mock-freeze-hash' });

      expect(invokeContract).toHaveBeenCalledTimes(1);
      const [method, args, source] = invokeContract.mock.calls[0];
      expect(method).toBe('freeze');
      expect(source).toBe(complianceKeypair);
      expect(args).toHaveLength(2);
      expect(args[0].switch().name).toBe('scvAddress');
      expect(args[1].switch().name).toBe('scvAddress');
      expect(scValToNative(args[0])).toBe(complianceKeypair.publicKey());
      expect(scValToNative(args[1])).toBe(targetAccount);
    });

    it('uses connected walletAdapter publicKey when no explicit Keypair is passed', async () => {
      const walletPubKey = Keypair.random().publicKey();
      const walletAdapter: WalletAdapter = {
        name: 'MockWallet',
        publicKey: walletPubKey,
        connected: true,
        connect: async () => {},
        disconnect: async () => {},
        signTransaction: async (txXdr: string) => txXdr,
      };
      const walletClient = new bcForgeClient({
        rpcUrl: MOCK_RPC_URL,
        networkPassphrase: MOCK_NETWORK,
        contractId: MOCK_CONTRACT_ID,
        walletAdapter,
        retryDelayMs: 0,
      });

      const invokeContract = jest.fn(
        async (_method: string, _args: xdr.ScVal[], _source?: Keypair) => ({
          success: true,
          hash: 'mock-wallet-freeze',
        }),
      );
      (walletClient as unknown as { invokeContract: typeof invokeContract }).invokeContract =
        invokeContract;

      const result = await walletClient.freeze(targetAccount);
      expect(result).toEqual({ success: true, hash: 'mock-wallet-freeze' });

      const [method, args, source] = invokeContract.mock.calls[0];
      expect(method).toBe('freeze');
      expect(source).toBeUndefined();
      expect(scValToNative(args[0])).toBe(walletPubKey);
      expect(scValToNative(args[1])).toBe(targetAccount);
    });

    it('throws SignerRequiredError when called without a Keypair or wallet adapter', async () => {
      await expect(client.freeze(targetAccount)).rejects.toThrow(SignerRequiredError);
    });

    it('propagates contract rejection errors such as CannotFreezeReserve and Unauthorized', async () => {
      const invokeContract = jest
        .fn<() => Promise<{ success: boolean; hash: string }>>()
        .mockRejectedValueOnce(new TokenCannotFreezeReserveError('Error(Contract, #30)'))
        .mockRejectedValueOnce(new UnauthorizedError('Unauthorized'));
      (client as unknown as { invokeContract: typeof invokeContract }).invokeContract =
        invokeContract;

      await expect(client.freeze(MOCK_CONTRACT_ID, complianceKeypair)).rejects.toThrow(
        TokenCannotFreezeReserveError,
      );
      await expect(client.freeze(targetAccount, complianceKeypair)).rejects.toThrow(
        UnauthorizedError,
      );
    });
  });

  describe('unfreeze', () => {
    it('invokes unfreeze(caller, account) with exact address ScVals and Keypair signer', async () => {
      const invokeContract = jest.fn(
        async (_method: string, _args: xdr.ScVal[], _source?: Keypair) => ({
          success: true,
          hash: 'mock-unfreeze-hash',
        }),
      );
      (client as unknown as { invokeContract: typeof invokeContract }).invokeContract =
        invokeContract;

      const result = await client.unfreeze(targetAccount, complianceKeypair);
      expect(result).toEqual({ success: true, hash: 'mock-unfreeze-hash' });

      const [method, args, source] = invokeContract.mock.calls[0];
      expect(method).toBe('unfreeze');
      expect(source).toBe(complianceKeypair);
      expect(args).toHaveLength(2);
      expect(scValToNative(args[0])).toBe(complianceKeypair.publicKey());
      expect(scValToNative(args[1])).toBe(targetAccount);
    });

    it('throws SignerRequiredError without a signer and propagates contract errors', async () => {
      await expect(client.unfreeze(targetAccount)).rejects.toThrow(SignerRequiredError);

      const invokeContract = jest.fn(async () => {
        throw new UnauthorizedError('Unauthorized');
      });
      (client as unknown as { invokeContract: typeof invokeContract }).invokeContract =
        invokeContract;

      await expect(client.unfreeze(targetAccount, complianceKeypair)).rejects.toThrow(
        ContractError,
      );
    });
  });

  describe('freeze contract error decoding', () => {
    it('parses TokenError #24 (AccountFrozen) and #30 (CannotFreezeReserve)', () => {
      const frozenErr = parseContractError('HostError: Error(Contract, #24)', 'transfer');
      expect(frozenErr).toBeInstanceOf(TokenAccountFrozenError);

      const reserveErr = parseContractError('HostError: Error(Contract, #30)', 'freeze');
      expect(reserveErr).toBeInstanceOf(TokenCannotFreezeReserveError);
    });
  });
});

type InvokeContractMock = jest.Mock<
  (method: string, args: unknown[], source?: Keypair) => Promise<TransactionResult>
>;
type QueryContractMock = jest.Mock<(method: string, args: unknown[]) => Promise<xdr.ScVal>>;

function makeClient() {
  return new bcForgeClient({
    rpcUrl: MOCK_RPC_URL,
    networkPassphrase: MOCK_NETWORK,
    contractId: MOCK_CONTRACT_ID,
  });
}

describe('bcForgeClient freeze/unfreeze wrappers (#1658)', () => {
  it('queries is_frozen with the target address ScVal', async () => {
    const client = makeClient();
    const target = Keypair.random().publicKey();
    const queryContract = jest.fn(async () => xdr.ScVal.scvBool(true));
    (client as unknown as { queryContract: QueryContractMock }).queryContract =
      queryContract as unknown as QueryContractMock;

    const frozen = await client.isFrozen(target);

    expect(frozen).toBe(true);
    expect(queryContract).toHaveBeenCalledTimes(1);
    const [method, args] = queryContract.mock.calls[0] as unknown as [string, xdr.ScVal[]];
    expect(method).toBe('is_frozen');
    expect(args).toHaveLength(1);
    expect(args[0].toXDR('base64')).toBe(addressToScVal(target).toXDR('base64'));
  });

  it('invokes freeze with (caller, account) arguments and signer keypair', async () => {
    const client = makeClient();
    const admin = Keypair.random();
    const target = Keypair.random().publicKey();
    const invokeContract = jest.fn(async () => ({ success: true, hash: 'tx-freeze-1' }));
    (client as unknown as { invokeContract: InvokeContractMock }).invokeContract =
      invokeContract as unknown as InvokeContractMock;

    const result = await client.freeze(target, admin);

    expect(result).toEqual({ success: true, hash: 'tx-freeze-1' });
    expect(invokeContract).toHaveBeenCalledTimes(1);
    const [method, args, source] = invokeContract.mock.calls[0] as unknown as [
      string,
      xdr.ScVal[],
      Keypair,
    ];
    expect(method).toBe('freeze');
    expect(args).toHaveLength(2);
    expect(args[0].toXDR('base64')).toBe(addressToScVal(admin.publicKey()).toXDR('base64'));
    expect(args[1].toXDR('base64')).toBe(addressToScVal(target).toXDR('base64'));
    expect(source).toBe(admin);
  });

  it('invokes unfreeze with (caller, account) arguments and signer keypair', async () => {
    const client = makeClient();
    const admin = Keypair.random();
    const target = Keypair.random().publicKey();
    const invokeContract = jest.fn(async () => ({ success: true, hash: 'tx-unfreeze-1' }));
    (client as unknown as { invokeContract: InvokeContractMock }).invokeContract =
      invokeContract as unknown as InvokeContractMock;

    const result = await client.unfreeze(target, admin);

    expect(result).toEqual({ success: true, hash: 'tx-unfreeze-1' });
    expect(invokeContract).toHaveBeenCalledTimes(1);
    const [method, args, source] = invokeContract.mock.calls[0] as unknown as [
      string,
      xdr.ScVal[],
      Keypair,
    ];
    expect(method).toBe('unfreeze');
    expect(args).toHaveLength(2);
    expect(args[0].toXDR('base64')).toBe(addressToScVal(admin.publicKey()).toXDR('base64'));
    expect(args[1].toXDR('base64')).toBe(addressToScVal(target).toXDR('base64'));
    expect(source).toBe(admin);
  });

  it('throws SignerRequiredError when freeze or unfreeze is called without a signer', async () => {
    const client = makeClient();
    const target = Keypair.random().publicKey();

    await expect(client.freeze(target)).rejects.toBeInstanceOf(SignerRequiredError);
    await expect(client.unfreeze(target)).rejects.toBeInstanceOf(SignerRequiredError);
  });

  it('propagates contract errors from freeze and unfreeze and decodes freeze error codes', async () => {
    const client = makeClient();
    const admin = Keypair.random();
    const target = Keypair.random().publicKey();
    const err = new TokenCannotFreezeReserveError('HostError: Error(Contract, #30)');
    const invokeContract = jest.fn(async () => {
      throw err;
    });
    (client as unknown as { invokeContract: InvokeContractMock }).invokeContract =
      invokeContract as unknown as InvokeContractMock;

    await expect(client.freeze(target, admin)).rejects.toBe(err);
    await expect(client.unfreeze(target, admin)).rejects.toBe(err);

    expect(parseContractError('HostError: Error(Contract, #24)')).toBeInstanceOf(
      TokenAccountFrozenError,
    );
    expect(parseContractError('HostError: Error(Contract, #30)', 'freeze')).toBeInstanceOf(
      TokenCannotFreezeReserveError,
    );
    expect(parseContractError('HostError: Error(Contract, #31)', 'freeze')).toBeInstanceOf(
      TokenUnauthorizedError,
    );
  });
});
