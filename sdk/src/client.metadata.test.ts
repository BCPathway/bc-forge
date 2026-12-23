// SPDX-License-Identifier: MIT
import { jest } from '@jest/globals';
import { Keypair, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { bcForgeClient } from './client';
import { SignerRequiredError, TokenMetadataImmutableError } from './errors';
import { scValToNative } from './utils';

const config = {
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
  contractId: 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526',
};

describe('bcForgeClient metadata management (#1653)', () => {
  it.each([false, true])('reads metadata lock state as %s', async (locked) => {
    const client = new bcForgeClient(config);
    const queryContract = jest.fn(async () => nativeToScVal(locked));
    (client as any).queryContract = queryContract;

    await expect(client.isMetadataLocked()).resolves.toBe(locked);
    expect(queryContract).toHaveBeenCalledWith('is_metadata_locked', []);
  });

  it('updates both metadata fields in one contract call', async () => {
    const client = new bcForgeClient(config);
    const signer = Keypair.random();
    const invokeContract = jest.fn(async () => ({ success: true, hash: 'metadata-tx' }));
    (client as any).invokeContract = invokeContract;

    await expect(client.updateMetadata('New Token', 'NEW', signer)).resolves.toEqual({
      success: true,
      hash: 'metadata-tx',
    });

    expect(invokeContract).toHaveBeenCalledTimes(1);
    const [method, args, source] = invokeContract.mock.calls[0] as unknown as [
      string,
      xdr.ScVal[],
      Keypair,
    ];
    expect(method).toBe('update_metadata');
    expect(scValToNative(args[0])).toBe(signer.publicKey());
    expect(scValToNative(args[1])).toBe('New Token');
    expect(scValToNative(args[2])).toBe('NEW');
    expect(source).toBe(signer);
  });

  it('preserves the existing symbol when only the name is updated', async () => {
    const client = new bcForgeClient(config);
    const signer = Keypair.random();
    const queryContract = jest.fn(async (method: string) => {
      if (method === 'symbol') return nativeToScVal('OLD');
      throw new Error(`Unexpected query: ${method}`);
    });
    const invokeContract = jest.fn(async () => ({ success: true, hash: 'metadata-tx' }));
    (client as any).queryContract = queryContract;
    (client as any).invokeContract = invokeContract;

    await client.updateMetadata('Renamed Token', undefined, signer);

    expect(queryContract).toHaveBeenCalledWith('symbol', []);
    const [method, args] = invokeContract.mock.calls[0] as unknown as [string, xdr.ScVal[]];
    expect(method).toBe('update_metadata');
    expect(scValToNative(args[1])).toBe('Renamed Token');
    expect(scValToNative(args[2])).toBe('OLD');
  });

  it('preserves the existing name when only the symbol is updated', async () => {
    const client = new bcForgeClient(config);
    const signer = Keypair.random();
    const queryContract = jest.fn(async (method: string) => {
      if (method === 'name') return nativeToScVal('Original Token');
      throw new Error(`Unexpected query: ${method}`);
    });
    const invokeContract = jest.fn(async () => ({ success: true, hash: 'metadata-tx' }));
    (client as any).queryContract = queryContract;
    (client as any).invokeContract = invokeContract;

    await client.updateMetadata(undefined, 'NEW', signer);

    expect(queryContract).toHaveBeenCalledWith('name', []);
    const [method, args] = invokeContract.mock.calls[0] as unknown as [string, xdr.ScVal[]];
    expect(method).toBe('update_metadata');
    expect(scValToNative(args[1])).toBe('Original Token');
    expect(scValToNative(args[2])).toBe('NEW');
  });

  it('rejects an empty partial update without invoking the contract', async () => {
    const client = new bcForgeClient(config);
    const invokeContract = jest.fn();
    (client as any).invokeContract = invokeContract;

    await expect(client.updateMetadata()).rejects.toThrow(RangeError);
    expect(invokeContract).not.toHaveBeenCalled();
  });

  it('requires a signer for metadata writes', async () => {
    const client = new bcForgeClient(config);

    await expect(client.updateMetadata('New Name')).rejects.toBeInstanceOf(SignerRequiredError);
    await expect(client.lockMetadata()).rejects.toBeInstanceOf(SignerRequiredError);
  });

  it('locks metadata using the signer as the caller', async () => {
    const client = new bcForgeClient(config);
    const signer = Keypair.random();
    const invokeContract = jest.fn(async () => ({ success: true, hash: 'lock-tx' }));
    (client as any).invokeContract = invokeContract;

    await expect(client.lockMetadata(signer)).resolves.toEqual({
      success: true,
      hash: 'lock-tx',
    });

    const [method, args, source] = invokeContract.mock.calls[0] as unknown as [
      string,
      xdr.ScVal[],
      Keypair,
    ];
    expect(method).toBe('lock_metadata');
    expect(scValToNative(args[0])).toBe(signer.publicKey());
    expect(source).toBe(signer);
  });

  it('propagates the typed metadata-immutable error from the contract invocation', async () => {
    const client = new bcForgeClient(config);
    const signer = Keypair.random();
    const failure = new TokenMetadataImmutableError('HostError: Error(Contract, #32)');
    const invokeContract = jest.fn(async () => {
      throw failure;
    });
    (client as any).invokeContract = invokeContract;

    await expect(client.updateMetadata('New Name', 'NEW', signer)).rejects.toBe(failure);
  });
});
