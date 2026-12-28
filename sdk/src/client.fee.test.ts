// SPDX-License-Identifier: MIT
import { jest } from '@jest/globals';
import { Keypair, Networks, xdr } from '@stellar/stellar-sdk';
import { bcForgeClient, type FeeConfig } from './client';
import { TokenFeeNotConfiguredError, RPCError } from './errors';
import { addressToScVal, i128ToScVal, u32ToScVal, scValToNative } from './utils';

const MOCK_RPC_URL = 'https://soroban-testnet.stellar.org';
const MOCK_NETWORK = Networks.TESTNET;
const MOCK_CONTRACT_ID = 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526';

describe('bcForgeClient fee configuration and treasury methods', () => {
  let client: bcForgeClient;
  let adminKeypair: Keypair;

  beforeEach(() => {
    client = new bcForgeClient({
      rpcUrl: MOCK_RPC_URL,
      networkPassphrase: MOCK_NETWORK,
      contractId: MOCK_CONTRACT_ID,
      retryDelayMs: 0,
    });
    adminKeypair = Keypair.random();
  });

  describe('getFeeConfig', () => {
    it('returns null when the contract reports TokenFeeNotConfiguredError', async () => {
      const queryContract = jest.fn(async () => {
        throw new TokenFeeNotConfiguredError();
      });
      (client as unknown as { queryContract: typeof queryContract }).queryContract = queryContract;

      const config = await client.getFeeConfig();
      expect(config).toBeNull();
      expect(queryContract).toHaveBeenCalledWith('get_fee_config', []);
    });

    it('decodes FeeConfig struct fields when configured', async () => {
      const configScVal = xdr.ScVal.scvMap([
        new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('base_fee'), val: i128ToScVal(150n) }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('complexity_multiplier'),
          val: u32ToScVal(4),
        }),
        new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('enabled'), val: xdr.ScVal.scvBool(true) }),
        new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('max_fee'), val: i128ToScVal(5000n) }),
      ]);
      const queryContract = jest.fn(async () => configScVal);
      (client as unknown as { queryContract: typeof queryContract }).queryContract = queryContract;

      const config = await client.getFeeConfig();
      expect(config).toEqual({
        base_fee: 150n,
        complexity_multiplier: 4,
        max_fee: 5000n,
        enabled: true,
      });
    });

    it('propagates non-FeeNotConfigured errors', async () => {
      const queryContract = jest.fn(async () => {
        throw new RPCError('network down');
      });
      (client as unknown as { queryContract: typeof queryContract }).queryContract = queryContract;

      await expect(client.getFeeConfig()).rejects.toThrow(RPCError);
    });
  });

  describe('setFeeConfig', () => {
    it('encodes caller and FeeConfig ScMap in sorted field order', async () => {
      const invokeContract = jest.fn(
        async (_method: string, _args: xdr.ScVal[], _source?: Keypair) => ({
          success: true,
          hash: 'mock-set-fee-hash',
        }),
      );
      (client as unknown as { invokeContract: typeof invokeContract }).invokeContract =
        invokeContract;

      const feeConfig: FeeConfig = {
        base_fee: 200n,
        complexity_multiplier: 3,
        max_fee: 2000n,
        enabled: false,
      };
      const result = await client.setFeeConfig(feeConfig, adminKeypair);
      expect(result).toEqual({ success: true, hash: 'mock-set-fee-hash' });

      expect(invokeContract).toHaveBeenCalledTimes(1);
      const [method, args, source] = invokeContract.mock.calls[0];
      expect(method).toBe('set_fee_config');
      expect(source).toBe(adminKeypair);
      expect(args).toHaveLength(2);
      expect(scValToNative(args[0])).toBe(adminKeypair.publicKey());

      const entries = args[1].map();
      expect(entries).not.toBeNull();
      expect(entries!.map((e: xdr.ScMapEntry) => e.key().sym().toString())).toEqual([
        'base_fee',
        'complexity_multiplier',
        'enabled',
        'max_fee',
      ]);
      expect(scValToNative(args[1])).toEqual({
        base_fee: 200n,
        complexity_multiplier: 3,
        enabled: false,
        max_fee: 2000n,
      });
    });

    it('rejects negative base_fee, negative max_fee, or out-of-range complexity_multiplier', async () => {
      await expect(
        client.setFeeConfig(
          { base_fee: -1n, complexity_multiplier: 1, max_fee: 100n, enabled: true },
          adminKeypair,
        ),
      ).rejects.toThrow(/base fee/i);

      await expect(
        client.setFeeConfig(
          { base_fee: 1n, complexity_multiplier: 1, max_fee: -1n, enabled: true },
          adminKeypair,
        ),
      ).rejects.toThrow(/max fee/i);

      await expect(
        client.setFeeConfig(
          { base_fee: 1n, complexity_multiplier: -1, max_fee: 100n, enabled: true },
          adminKeypair,
        ),
      ).rejects.toThrow(/complexity multiplier/i);
    });
  });

  describe('getTreasury and setTreasury', () => {
    it('returns null when treasury is not configured', async () => {
      const queryContract = jest.fn(async () => {
        throw new TokenFeeNotConfiguredError();
      });
      (client as unknown as { queryContract: typeof queryContract }).queryContract = queryContract;

      expect(await client.getTreasury()).toBeNull();
    });

    it('returns the configured treasury address', async () => {
      const treasury = Keypair.random().publicKey();
      const queryContract = jest.fn(async () => addressToScVal(treasury));
      (client as unknown as { queryContract: typeof queryContract }).queryContract = queryContract;

      expect(await client.getTreasury()).toBe(treasury);
    });

    it('invokes set_treasury with caller and treasury ScVals', async () => {
      const treasury = Keypair.random().publicKey();
      const invokeContract = jest.fn(
        async (_method: string, _args: xdr.ScVal[], _source?: Keypair) => ({
          success: true,
          hash: 'mock-treasury-hash',
        }),
      );
      (client as unknown as { invokeContract: typeof invokeContract }).invokeContract =
        invokeContract;

      const result = await client.setTreasury(treasury, adminKeypair);
      expect(result).toEqual({ success: true, hash: 'mock-treasury-hash' });

      const [method, args, source] = invokeContract.mock.calls[0];
      expect(method).toBe('set_treasury');
      expect(source).toBe(adminKeypair);
      expect(args).toHaveLength(2);
      expect(scValToNative(args[0])).toBe(adminKeypair.publicKey());
      expect(scValToNative(args[1])).toBe(treasury);
    });
  });
});
