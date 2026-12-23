// SPDX-License-Identifier: MIT
/**
 * @bc-forge/sdk — Tests for the event data decoders and poll-based listeners (#924, #928)
 *
 * Pure unit tests; all inputs are plain tuples as produced by
 * `scValToNative` on Soroban event data.
 */

import { jest } from '@jest/globals';
import { xdr } from '@stellar/stellar-sdk';
import {
  EVENT_SCHEMA_VERSION,
  decodeMintEventData,
  decodeBurnEventData,
  decodeTransferEventData,
  decodeTransferFromEventData,
  decodeDepositEventData,
  decodeWithdrawEventData,
  onMint,
  onTransfer,
  onVaultDeposit,
  subscribeEvents,
  type bcForgeEvent,
  type MintEventData,
} from './events';

const mintTopic = xdr.ScVal.scvSymbol('mint');
const mintValue = xdr.ScVal.scvVec([
  xdr.ScVal.scvString('GADMIN'),
  xdr.ScVal.scvString('GTO'),
  xdr.ScVal.scvI128(
    new xdr.Int128Parts({ lo: xdr.Uint64.fromString('100'), hi: xdr.Int64.fromString('0') }),
  ),
  xdr.ScVal.scvI128(
    new xdr.Int128Parts({ lo: xdr.Uint64.fromString('100'), hi: xdr.Int64.fromString('0') }),
  ),
  xdr.ScVal.scvI128(
    new xdr.Int128Parts({ lo: xdr.Uint64.fromString('100'), hi: xdr.Int64.fromString('0') }),
  ),
  xdr.ScVal.scvU32(1),
]);

function makeMintEventResponse(id: string) {
  return {
    id,
    txHash: id,
    ledger: 10,
    contractId: 'C123',
    topic: [mintTopic],
    value: mintValue,
  };
}

describe('EVENT_SCHEMA_VERSION', () => {
  it('starts at schema version 1', () => {
    expect(EVENT_SCHEMA_VERSION).toBe(1);
  });
});

describe('decodeMintEventData', () => {
  it('decodes a versioned mint tuple', () => {
    const data = ['GADMIN', 'GTO', 1000, 2000, 5000, 1];
    expect(decodeMintEventData(data)).toEqual({
      version: 1,
      admin: 'GADMIN',
      to: 'GTO',
      amount: 1000,
      new_balance: 2000,
      new_supply: 5000,
    });
  });

  it('decodes a legacy mint tuple without a version as schema 0', () => {
    const data = ['GADMIN', 'GTO', 1000, 2000, 5000];
    expect(decodeMintEventData(data)).toMatchObject({ version: 0, to: 'GTO' });
  });

  it('returns null for tuples with an unexpected length', () => {
    expect(decodeMintEventData(['GADMIN', 'GTO'])).toBeNull();
    expect(decodeMintEventData([1, 2, 3, 4, 5, 6, 7])).toBeNull();
  });

  it('returns null for non-array data', () => {
    expect(decodeMintEventData('nope')).toBeNull();
    expect(decodeMintEventData(undefined)).toBeNull();
  });
});

describe('decodeBurnEventData', () => {
  it('decodes a versioned burn tuple', () => {
    const data = ['GFROM', 300, 700, 10000, 1];
    expect(decodeBurnEventData(data)).toEqual({
      version: 1,
      from: 'GFROM',
      amount: 300,
      new_balance: 700,
      new_supply: 10000,
    });
  });

  it('decodes a legacy burn tuple as schema 0', () => {
    expect(decodeBurnEventData(['GFROM', 300, 700, 10000])).toMatchObject({
      version: 0,
      from: 'GFROM',
    });
  });

  it('returns null for invalid tuples', () => {
    expect(decodeBurnEventData(['GFROM'])).toBeNull();
    expect(decodeBurnEventData(42)).toBeNull();
  });
});

describe('decodeTransferEventData', () => {
  it('decodes a versioned xfer tuple', () => {
    const data = ['GFROM', 'GTO', 250, 1];
    expect(decodeTransferEventData(data)).toEqual({
      version: 1,
      from: 'GFROM',
      to: 'GTO',
      amount: 250,
    });
  });

  it('decodes a legacy xfer tuple as schema 0', () => {
    expect(decodeTransferEventData(['GFROM', 'GTO', 250])).toMatchObject({
      version: 0,
      amount: 250,
    });
  });

  it('returns null for invalid tuples', () => {
    expect(decodeTransferEventData([])).toBeNull();
    expect(decodeTransferEventData(['a', 'b'])).toBeNull();
  });
});

describe('decodeTransferFromEventData', () => {
  it('decodes a versioned xfer_frm tuple', () => {
    const data = ['GSPENDER', 'GFROM', 'GTO', 500, 150, 1];
    expect(decodeTransferFromEventData(data)).toEqual({
      version: 1,
      spender: 'GSPENDER',
      from: 'GFROM',
      to: 'GTO',
      amount: 500,
      remaining_allowance: 150,
    });
  });

  it('decodes a legacy xfer_frm tuple as schema 0', () => {
    const data = ['GSPENDER', 'GFROM', 'GTO', 500, 150];
    expect(decodeTransferFromEventData(data)).toMatchObject({ version: 0 });
  });

  it('returns null for invalid tuples', () => {
    expect(decodeTransferFromEventData(['a'])).toBeNull();
  });
});

describe('decodeDepositEventData', () => {
  it('decodes a versioned vault deposit tuple', () => {
    const data = ['GCALLER', 8000, 8000, 1];
    expect(decodeDepositEventData(data)).toEqual({
      version: 1,
      caller: 'GCALLER',
      assets: 8000,
      shares: 8000,
    });
  });

  it('decodes a legacy deposit tuple as schema 0', () => {
    expect(decodeDepositEventData(['GCALLER', 8000, 8000])).toMatchObject({
      version: 0,
      assets: 8000,
    });
  });

  it('returns null for invalid tuples', () => {
    expect(decodeDepositEventData(['GCALLER'])).toBeNull();
  });
});

describe('decodeWithdrawEventData', () => {
  it('decodes a versioned vault withdraw tuple', () => {
    const data = ['GCALLER', 4000, 3900, 1];
    expect(decodeWithdrawEventData(data)).toEqual({
      version: 1,
      caller: 'GCALLER',
      shares: 4000,
      underlying_amount: 3900,
    });
  });

  it('decodes a legacy withdraw tuple as schema 0', () => {
    expect(decodeWithdrawEventData(['GCALLER', 4000, 3900])).toMatchObject({
      version: 0,
      underlying_amount: 3900,
    });
  });

  it('returns null for invalid tuples', () => {
    expect(decodeWithdrawEventData(null)).toBeNull();
  });
});

describe('Poll-based listeners (#928)', () => {
  it('delivers one new event, ignores duplicate transaction hashes, and unsubscribe stops calls', async () => {
    const mintScValTopic = xdr.ScVal.scvSymbol('mint');
    const mintValueScVal = xdr.ScVal.scvVec([
      xdr.ScVal.scvString('GADMIN'),
      xdr.ScVal.scvString('GTO'),
      xdr.ScVal.scvI128(
        new xdr.Int128Parts({ lo: xdr.Uint64.fromString('100'), hi: xdr.Int64.fromString('0') }),
      ),
      xdr.ScVal.scvI128(
        new xdr.Int128Parts({ lo: xdr.Uint64.fromString('100'), hi: xdr.Int64.fromString('0') }),
      ),
      xdr.ScVal.scvI128(
        new xdr.Int128Parts({ lo: xdr.Uint64.fromString('100'), hi: xdr.Int64.fromString('0') }),
      ),
      xdr.ScVal.scvU32(1),
    ]);

    const mockEvents = [
      {
        id: 'tx_hash_1',
        txHash: 'tx_hash_1',
        ledger: 10,
        contractId: 'C123',
        topic: [mintScValTopic],
        value: mintValueScVal,
      },
    ];

    const mockServer = {
      getLatestLedger: jest.fn(async () => ({ sequence: 10 })),
      getEvents: jest.fn(async () => ({ events: mockEvents })),
    };

    const mintCallback = jest.fn();

    const unsub = await onMint('http://localhost', 'C123', mintCallback, {
      pollingIntervalMs: 50,
      startLedger: 10,
      server: mockServer as any,
    });

    await new Promise((r) => setTimeout(r, 120));

    expect(mintCallback).toHaveBeenCalledTimes(1);
    expect(mintCallback.mock.calls[0][1]).toMatchObject({
      admin: 'GADMIN',
      to: 'GTO',
    });

    // Same tx hash delivered again -> ignored
    await new Promise((r) => setTimeout(r, 120));
    expect(mintCallback).toHaveBeenCalledTimes(1);

    // Unsubscribe stops polling
    unsub();
    mintCallback.mockClear();
    await new Promise((r) => setTimeout(r, 150));
    expect(mintCallback).not.toHaveBeenCalled();
  });

  it('onTransfer delivers transfer events and ignores duplicates', async () => {
    const xferTopic = xdr.ScVal.scvSymbol('xfer');
    const xferVal = xdr.ScVal.scvVec([
      xdr.ScVal.scvString('GFROM'),
      xdr.ScVal.scvString('GTO'),
      xdr.ScVal.scvI128(
        new xdr.Int128Parts({ lo: xdr.Uint64.fromString('250'), hi: xdr.Int64.fromString('0') }),
      ),
      xdr.ScVal.scvU32(1),
    ]);

    const mockEvents = [
      {
        id: 'tx_transfer_1',
        txHash: 'tx_transfer_1',
        ledger: 10,
        contractId: 'C123',
        topic: [xferTopic],
        value: xferVal,
      },
    ];

    const mockServer = {
      getLatestLedger: jest.fn(async () => ({ sequence: 10 })),
      getEvents: jest.fn(async () => ({ events: mockEvents })),
    };

    const xferCallback = jest.fn();

    const unsub = await onTransfer('http://localhost', 'C123', xferCallback, {
      pollingIntervalMs: 50,
      startLedger: 10,
      server: mockServer as any,
    });

    await new Promise((r) => setTimeout(r, 120));
    expect(xferCallback).toHaveBeenCalledTimes(1);
    expect(xferCallback.mock.calls[0][1]).toMatchObject({
      from: 'GFROM',
      to: 'GTO',
      amount: 250n,
    });

    unsub();
  });

  it('onVaultDeposit delivers deposit events and ignores duplicates', async () => {
    const depositTopic = xdr.ScVal.scvSymbol('deposit');
    const depositVal = xdr.ScVal.scvVec([
      xdr.ScVal.scvString('GCALLER'),
      xdr.ScVal.scvI128(
        new xdr.Int128Parts({ lo: xdr.Uint64.fromString('500'), hi: xdr.Int64.fromString('0') }),
      ),
      xdr.ScVal.scvI128(
        new xdr.Int128Parts({ lo: xdr.Uint64.fromString('500'), hi: xdr.Int64.fromString('0') }),
      ),
      xdr.ScVal.scvU32(1),
    ]);

    const mockEvents = [
      {
        id: 'tx_deposit_1',
        txHash: 'tx_deposit_1',
        ledger: 10,
        contractId: 'C123',
        topic: [depositTopic],
        value: depositVal,
      },
    ];

    const mockServer = {
      getLatestLedger: jest.fn(async () => ({ sequence: 10 })),
      getEvents: jest.fn(async () => ({ events: mockEvents })),
    };

    const depositCallback = jest.fn();

    const unsub = await onVaultDeposit('http://localhost', 'C123', depositCallback, {
      pollingIntervalMs: 50,
      startLedger: 10,
      server: mockServer as any,
    });

    await new Promise((r) => setTimeout(r, 120));
    expect(depositCallback).toHaveBeenCalledTimes(1);
    expect(depositCallback.mock.calls[0][1]).toMatchObject({
      caller: 'GCALLER',
      assets: 500n,
    });

    unsub();
  });

  it('onMint delivers multiple mint events emitted in the same transaction (#1570)', async () => {
    const mintTopic = xdr.ScVal.scvSymbol('mint');
    const makeMintVal = (to: string) =>
      xdr.ScVal.scvVec([
        xdr.ScVal.scvString('GADMIN'),
        xdr.ScVal.scvString(to),
        xdr.ScVal.scvI128(
          new xdr.Int128Parts({ lo: xdr.Uint64.fromString('100'), hi: xdr.Int64.fromString('0') }),
        ),
        xdr.ScVal.scvI128(
          new xdr.Int128Parts({ lo: xdr.Uint64.fromString('100'), hi: xdr.Int64.fromString('0') }),
        ),
        xdr.ScVal.scvI128(
          new xdr.Int128Parts({ lo: xdr.Uint64.fromString('200'), hi: xdr.Int64.fromString('0') }),
        ),
        xdr.ScVal.scvU32(1),
      ]);

    const mockServer = {
      getLatestLedger: jest.fn(async () => ({ sequence: 10 })),
      getEvents: jest.fn(async () => ({
        latestLedger: 10,
        events: [
          {
            id: 'ev-batch-1',
            txHash: 'shared_batch_tx',
            ledger: 10,
            contractId: 'C123',
            topic: [mintTopic],
            value: makeMintVal('GALICE'),
          },
          {
            id: 'ev-batch-2',
            txHash: 'shared_batch_tx',
            ledger: 10,
            contractId: 'C123',
            topic: [mintTopic],
            value: makeMintVal('GBOB'),
          },
        ],
      })),
    };

    const mintCallback = jest.fn();
    const unsub = await onMint('http://localhost:8000', 'C123', mintCallback, {
      pollingIntervalMs: 50,
      startLedger: 10,
      server: mockServer as any,
    });

    await new Promise((r) => setTimeout(r, 90));
    expect(mintCallback).toHaveBeenCalledTimes(2);
    expect(mintCallback.mock.calls[0][1]).toMatchObject({ to: 'GALICE' });
    expect(mintCallback.mock.calls[1][1]).toMatchObject({ to: 'GBOB' });
    unsub();
  });

  it('onMint reports polling failures and retries on the next poll', async () => {
    const pollingError = new Error('RPC unavailable');
    let firstPoll = true;
    const getEvents = jest.fn(async () => {
      if (firstPoll) {
        firstPoll = false;
        throw pollingError;
      }
      return { latestLedger: 10, events: [] };
    });
    const mockServer = { getEvents };
    const onError = jest.fn();
    const unsub = await onMint('http://localhost', 'C123', jest.fn(), {
      pollingIntervalMs: 10,
      startLedger: 10,
      server: mockServer as any,
      onError,
    });

    for (let attempt = 0; attempt < 20 && getEvents.mock.calls.length < 2; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    unsub();

    expect(onError).toHaveBeenCalledWith(pollingError);
    expect(mockServer.getEvents).toHaveBeenCalledTimes(2);
  });

  it('onMint reports callback failures and retries the event without advancing its cursor', async () => {
    const callbackError = new Error('handler failed');
    const getEvents = jest.fn(async (_request?: unknown) => ({
      latestLedger: 10,
      events: [makeMintEventResponse('retry-mint')],
    }));
    const mockServer = { getEvents };
    let shouldThrow = true;
    const callback = jest.fn(async (_event: bcForgeEvent, _data: MintEventData) => {
      if (shouldThrow) {
        shouldThrow = false;
        throw callbackError;
      }
    });
    const onError = jest.fn();
    const unsub = await onMint('http://localhost', 'C123', callback, {
      pollingIntervalMs: 10,
      startLedger: 10,
      server: mockServer as any,
      onError,
    });

    await new Promise((resolve) => setTimeout(resolve, 40));
    unsub();

    const requestedLedgers = mockServer.getEvents.mock.calls
      .slice(0, 2)
      .map(([request]) => (request as { startLedger: number }).startLedger);
    expect(onError).toHaveBeenCalledWith(callbackError);
    expect(callback).toHaveBeenCalledTimes(2);
    expect(requestedLedgers).toEqual([10, 10]);
  });

  it('onMint evicts old event IDs while deduplicating recent IDs', async () => {
    const cacheCapacity = 10_000;
    const allEvents = Array.from({ length: cacheCapacity + 1 }, (_, index) =>
      makeMintEventResponse(`mint-${index}`),
    );
    let pollCount = 0;
    const mockServer = {
      getEvents: jest.fn(async () => {
        pollCount += 1;
        if (pollCount === 1) {
          return { latestLedger: 10, events: allEvents };
        }
        if (pollCount === 2) {
          return {
            latestLedger: 10,
            events: [allEvents[0], allEvents[allEvents.length - 1]],
          };
        }
        return { latestLedger: 10, events: [] };
      }),
    };
    const callback = jest.fn((_event: bcForgeEvent, _data: MintEventData) => {});
    const unsub = await onMint('http://localhost', 'C123', callback, {
      pollingIntervalMs: 5,
      startLedger: 10,
      server: mockServer as any,
    });

    for (
      let attempt = 0;
      attempt < 100 && callback.mock.calls.length < cacheCapacity + 2;
      attempt += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    unsub();

    expect(callback).toHaveBeenCalledTimes(cacheCapacity + 2);
    expect(callback.mock.calls.filter(([event]) => event.txHash === 'mint-0')).toHaveLength(2);
    expect(
      callback.mock.calls.filter(([event]) => event.txHash === `mint-${cacheCapacity}`),
    ).toHaveLength(1);
  });

  it('subscribeEvents paginates cursors without skipping same-ledger events and clears timer on unsubscribe (#1570)', async () => {
    const xferTopic = xdr.ScVal.scvSymbol('xfer');
    const makeXferVal = (to: string) =>
      xdr.ScVal.scvVec([
        xdr.ScVal.scvString('GFROM'),
        xdr.ScVal.scvString(to),
        xdr.ScVal.scvI128(
          new xdr.Int128Parts({ lo: xdr.Uint64.fromString('50'), hi: xdr.Int64.fromString('0') }),
        ),
        xdr.ScVal.scvU32(1),
      ]);

    const mockServer = {
      getLatestLedger: jest.fn(async () => ({ sequence: 20 })),
      getEvents: jest.fn(async (req: Record<string, unknown>) => {
        if (req.cursor === 'page-2') {
          return {
            latestLedger: 20,
            events: [
              {
                id: 'ev-2',
                txHash: 'tx-2',
                ledger: 20,
                contractId: 'C123',
                topic: [xferTopic],
                value: makeXferVal('GBOB'),
              },
            ],
            cursor: 'page-2',
          };
        }
        if (req.startLedger === 20) {
          return {
            latestLedger: 20,
            events: [
              {
                id: 'ev-1',
                txHash: 'tx-1',
                ledger: 20,
                contractId: 'C123',
                topic: [xferTopic],
                value: makeXferVal('GALICE'),
              },
            ],
            cursor: 'page-2',
          };
        }
        return { latestLedger: 21, events: [] };
      }),
    };

    const callback = jest.fn();
    const unsub = await subscribeEvents('http://localhost:8000', 'C123', callback, {
      pollingIntervalMs: 50,
      startLedger: 20,
      server: mockServer as any,
    });

    await new Promise((r) => setTimeout(r, 90));
    expect(callback).toHaveBeenCalledTimes(2);
    unsub();

    const callsAfterUnsub = mockServer.getEvents.mock.calls.length;
    await new Promise((r) => setTimeout(r, 120));
    expect(mockServer.getEvents.mock.calls.length).toBe(callsAfterUnsub);
  });

  it('constructs HTTP SorobanRpc.Server without throwing on http:// URLs (#1570)', async () => {
    // subscribeEvents with an http:// URL should not throw "allowHttp is required"
    await expect(
      subscribeEvents('http://127.0.0.1:1', 'C123', () => {}, {
        startLedger: 1,
        pollingIntervalMs: 5000,
      }).then((u) => u()),
    ).resolves.toBeUndefined();
  });
});
