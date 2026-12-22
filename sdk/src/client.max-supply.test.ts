// SPDX-License-Identifier: MIT
import { jest } from '@jest/globals';
import { Keypair, Networks, xdr } from '@stellar/stellar-sdk';
import { bcForgeClient } from './client';
import {
  ContractError,
  RPCError,
  SignerRequiredError,
  TokenNotInitializedError,
  UnauthorizedError,
} from './errors';
import { i128ToScVal, scValToNative } from './utils';

const MOCK_RPC_URL = 'https://soroban-testnet.stellar.org';
const MOCK_NETWORK = Networks.TESTNET;
const MOCK_CONTRACT_ID = 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526';
const I128_MAX = (1n << 127n) - 1n;

describe('bcForgeClient getMaxSupply and setMaxSupply (#1651)', () => {
  let client: bcForgeClient;
  let minterKeypair: Keypair;

  beforeEach(() => {
    client = new bcForgeClient({
      rpcUrl: MOCK_RPC_URL,
      networkPassphrase: MOCK_NETWORK,
      contractId: MOCK_CONTRACT_ID,
      retryDelayMs: 0,
    });
    minterKeypair = Keypair.random();
  });

  describe('getMaxSupply', () => {
    it('preserves large bigint values beyond Number.MAX_SAFE_INTEGER', async () => {
      const largeCap = 12345678901234567890123456789012345678n;
      const queryContract = jest.fn(async () => i128ToScVal(largeCap));
      (client as unknown as { queryContract: typeof queryContract }).queryContract = queryContract;

      const cap = await client.getMaxSupply();
      expect(cap).toBe(largeCap);
      expect(queryContract).toHaveBeenCalledWith('get_max_supply', []);
    });

    it('preserves exact cap at I128_MAX - 1 and zero cap 0n', async () => {
      const nearMax = I128_MAX - 1n;
      const queryContract = jest
        .fn<() => Promise<xdr.ScVal>>()
        .mockResolvedValueOnce(i128ToScVal(nearMax))
        .mockResolvedValueOnce(i128ToScVal(0n));
      (client as unknown as { queryContract: typeof queryContract }).queryContract = queryContract;

      expect(await client.getMaxSupply()).toBe(nearMax);
      expect(await client.getMaxSupply()).toBe(0n);
    });

    it('returns null when the contract reports i128::MAX (unbounded)', async () => {
      const queryContract = jest.fn(async () => i128ToScVal(I128_MAX));
      (client as unknown as { queryContract: typeof queryContract }).queryContract = queryContract;

      expect(await client.getMaxSupply()).toBeNull();
    });

    it('propagates contract and RPC errors rather than translating failures into values', async () => {
      const queryContract = jest
        .fn<() => Promise<xdr.ScVal>>()
        .mockRejectedValueOnce(new TokenNotInitializedError())
        .mockRejectedValueOnce(new RPCError('rpc unavailable'));
      (client as unknown as { queryContract: typeof queryContract }).queryContract = queryContract;

      await expect(client.getMaxSupply()).rejects.toThrow(TokenNotInitializedError);
      await expect(client.getMaxSupply()).rejects.toThrow(RPCError);
    });
  });

  describe('setMaxSupply', () => {
    it('encodes caller address and exact i128 ScVal for large bigint caps', async () => {
      const largeCap = 98765432109876543210987654321098765432n;
      const invokeContract = jest.fn(
        async (_method: string, _args: xdr.ScVal[], _source?: Keypair) => ({
          success: true,
          hash: 'mock-max-supply-hash',
        }),
      );
      (client as unknown as { invokeContract: typeof invokeContract }).invokeContract =
        invokeContract;

      const result = await client.setMaxSupply(largeCap, minterKeypair);
      expect(result).toEqual({ success: true, hash: 'mock-max-supply-hash' });

      expect(invokeContract).toHaveBeenCalledTimes(1);
      const [method, args, source] = invokeContract.mock.calls[0];
      expect(method).toBe('set_max_supply');
      expect(source).toBe(minterKeypair);
      expect(args).toHaveLength(2);
      expect(args[0].switch().name).toBe('scvAddress');
      expect(args[1].switch().name).toBe('scvI128');
      expect(scValToNative(args[0])).toBe(minterKeypair.publicKey());
      expect(BigInt(scValToNative(args[1]) as bigint)).toBe(largeCap);
    });

    it('rejects negative values and values above I128_MAX before submitting', async () => {
      const invokeContract = jest.fn();
      (client as unknown as { invokeContract: typeof invokeContract }).invokeContract =
        invokeContract;

      await expect(client.setMaxSupply(-1n, minterKeypair)).rejects.toThrow(/negative/i);
      await expect(client.setMaxSupply(I128_MAX + 1n, minterKeypair)).rejects.toThrow(/i128/i);
      expect(invokeContract).not.toHaveBeenCalled();
    });

    it('propagates contract rejection errors without swallowing them', async () => {
      const invokeContract = jest.fn(async () => {
        throw new UnauthorizedError('Error(Contract, #2)');
      });
      (client as unknown as { invokeContract: typeof invokeContract }).invokeContract =
        invokeContract;

      await expect(client.setMaxSupply(1_000n, minterKeypair)).rejects.toThrow(ContractError);
      await expect(client.setMaxSupply(1_000n, minterKeypair)).rejects.toThrow(
        UnauthorizedError,
      );
    });

    it('throws SignerRequiredError when called without a keypair or wallet adapter', async () => {
      await expect(client.setMaxSupply(1_000n)).rejects.toThrow(SignerRequiredError);
    });
  });
});
