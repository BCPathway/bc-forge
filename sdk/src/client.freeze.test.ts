// SPDX-License-Identifier: MIT
import { jest } from '@jest/globals';
import { Keypair, Networks, xdr } from '@stellar/stellar-sdk';
import { bcForgeClient } from './client';
import type { WalletAdapter } from './walletAdapter';
import {
  ContractError,
  RPCError,
  SignerRequiredError,
  TokenAccountFrozenError,
  TokenCannotFreezeReserveError,
  TokenNotInitializedError,
  UnauthorizedError,
  parseContractError,
} from './errors';
import { scValToNative } from './utils';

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
        isConnected: true,
        connect: async () => walletPubKey,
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
