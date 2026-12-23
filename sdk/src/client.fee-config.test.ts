// SPDX-License-Identifier: MIT
import { jest } from '@jest/globals';
import { Keypair, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { bcForgeClient } from './client';
import type { FeeConfig, FeeExemption } from './generated/src';
import {
  SignerRequiredError,
  TokenFeeNotConfiguredError,
  TokenInvalidAmountError,
} from './errors';
import { scValToNative } from './utils';

const config = {
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
  contractId: 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526',
};

const feeConfig: FeeConfig = {
  base_fee: 100n,
  complexity_multiplier: 3,
  max_fee: 1_000n,
  enabled: true,
};

const feeExemption: FeeExemption = { exemption_type: 1 };

function feeConfigScVal(value: FeeConfig): xdr.ScVal {
  return nativeToScVal(value, {
    type: {
      base_fee: ['symbol', 'i128'],
      complexity_multiplier: ['symbol', 'u32'],
      enabled: ['symbol', 'bool'],
      max_fee: ['symbol', 'i128'],
    },
  });
}

describe('bcForgeClient fee configuration (#1652)', () => {
  it('returns null when the contract has no fee configuration', async () => {
    const client = new bcForgeClient(config);
    const notConfigured = new TokenFeeNotConfiguredError(
      'HostError: Error(Contract, #7)',
    );
    const queryContract = jest.fn(async () => {
      throw notConfigured;
    });
    (client as any).queryContract = queryContract;

    await expect(client.getFeeConfig()).resolves.toBeNull();
    expect(queryContract).toHaveBeenCalledWith('get_fee_config', []);
  });

  it('returns the configured fee fields when present', async () => {
    const client = new bcForgeClient(config);
    const queryContract = jest.fn(async () => feeConfigScVal(feeConfig));
    (client as any).queryContract = queryContract;

    await expect(client.getFeeConfig()).resolves.toEqual(feeConfig);
    expect(queryContract).toHaveBeenCalledWith('get_fee_config', []);
  });

  it('propagates contract errors other than fee-not-configured on reads', async () => {
    const client = new bcForgeClient(config);
    const failure = new TokenInvalidAmountError('HostError: Error(Contract, #3)');
    (client as any).queryContract = jest.fn(async () => {
      throw failure;
    });

    await expect(client.getFeeConfig()).rejects.toBe(failure);
  });

  it('encodes fee configuration fields and caller for the signed mutation', async () => {
    const client = new bcForgeClient(config);
    const signer = Keypair.random();
    const invokeContract = jest.fn(async () => ({ success: true, hash: 'fee-config-tx' }));
    (client as any).invokeContract = invokeContract;

    await expect(client.setFeeConfig(feeConfig, signer)).resolves.toEqual({
      success: true,
      hash: 'fee-config-tx',
    });

    expect(invokeContract).toHaveBeenCalledTimes(1);
    const [method, args, source] = invokeContract.mock.calls[0] as unknown as [
      string,
      xdr.ScVal[],
      Keypair,
    ];
    expect(method).toBe('set_fee_config');
    expect(scValToNative(args[0])).toBe(signer.publicKey());
    expect(scValToNative(args[1])).toEqual(feeConfig);
    expect(source).toBe(signer);
  });

  it('encodes the exemption address, type, and caller for the signed mutation', async () => {
    const client = new bcForgeClient(config);
    const signer = Keypair.random();
    const exemptAddress = Keypair.random().publicKey();
    const invokeContract = jest.fn(async () => ({ success: true, hash: 'fee-exemption-tx' }));
    (client as any).invokeContract = invokeContract;

    await expect(
      client.setFeeExemption(exemptAddress, feeExemption, signer),
    ).resolves.toEqual({
      success: true,
      hash: 'fee-exemption-tx',
    });

    expect(invokeContract).toHaveBeenCalledTimes(1);
    const [method, args, source] = invokeContract.mock.calls[0] as unknown as [
      string,
      xdr.ScVal[],
      Keypair,
    ];
    expect(method).toBe('set_fee_exemption');
    expect(scValToNative(args[0])).toBe(signer.publicKey());
    expect(scValToNative(args[1])).toBe(exemptAddress);
    expect(scValToNative(args[2])).toEqual(feeExemption);
    expect(source).toBe(signer);
  });

  it('requires a signer for both fee mutations', async () => {
    const client = new bcForgeClient(config);

    await expect(client.setFeeConfig(feeConfig)).rejects.toBeInstanceOf(
      SignerRequiredError,
    );
    await expect(
      client.setFeeExemption(Keypair.random().publicKey(), feeExemption),
    ).rejects.toBeInstanceOf(SignerRequiredError);
  });

  it('propagates typed contract errors from fee mutations', async () => {
    const client = new bcForgeClient(config);
    const signer = Keypair.random();
    const failure = new TokenInvalidAmountError('HostError: Error(Contract, #3)');
    (client as any).invokeContract = jest.fn(async () => {
      throw failure;
    });

    await expect(client.setFeeConfig(feeConfig, signer)).rejects.toBe(failure);
  });
});
