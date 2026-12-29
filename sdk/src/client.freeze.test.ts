// SPDX-License-Identifier: MIT
import { jest } from '@jest/globals';
import { Keypair, Networks, xdr } from '@stellar/stellar-sdk';
import { bcForgeClient, type TransactionResult } from './client';
import {
  parseContractError,
  SignerRequiredError,
  TokenAccountFrozenError,
  TokenCannotFreezeReserveError,
  TokenUnauthorizedError,
} from './errors';
import { addressToScVal } from './utils';

const MOCK_RPC_URL = 'https://soroban-testnet.stellar.org';
const MOCK_NETWORK = Networks.TESTNET;
const MOCK_CONTRACT_ID = 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526';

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
