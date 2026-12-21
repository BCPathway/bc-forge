import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { nativeToScVal } from '@stellar/stellar-sdk';
import { createApiRouter } from './api';
import { setPrismaClientFactoryForTests } from './lib/prisma';

process.env.CONTRACT_ID ??= 'CCJZ5DGASBWQXR5MPFCJXMBI333XE5U3FSJTNQU7RIKE3P5GN2K2WYD5';
process.env.INDEXER_API_TOKEN ??= 'test-indexer-api-token';

let processEvent: typeof import('./indexer').processEvent;
let fetchWindowEvents: typeof import('./indexer').fetchWindowEvents;

before(async () => {
  ({ processEvent, fetchWindowEvents } = await import('./indexer'));
});

after(() => {
  setPrismaClientFactoryForTests();
});

type Row = Record<string, unknown> & { eventId?: string; txHash?: string };

/**
 * In-memory stand-in for the Prisma delegates these events write.
 * A second insert with the same eventId raises P2002, matching the unique index.
 */
function memoryDatabase() {
  const tables = new Map<string, Map<string, Row>>();

  const delegate = (name: string) => ({
    create: async ({ data }: { data: Row }) => {
      const rows = tables.get(name) ?? new Map<string, Row>();
      const eventId = (data.eventId ?? data.txHash) as string;
      if (rows.has(eventId)) {
        const error = new Error('unique constraint') as Error & { code: string };
        error.code = 'P2002';
        throw error;
      }
      rows.set(eventId, data);
      tables.set(name, rows);
      return data;
    },
    findMany: async () => [...(tables.get(name)?.values() ?? [])],
  });

  return {
    tables,
    webhook: { findMany: async () => [] },
    mint: delegate('mint'),
    vaultDeposit: delegate('vaultDeposit'),
    wrapperUpdate: delegate('wrapperUpdate'),
    vestingClaim: delegate('vestingClaim'),
    splitDistribution: delegate('splitDistribution'),
  };
}

function contractEvent(topic: string, value: unknown[], txHash: string, id = txHash) {
  return {
    id,
    topic: [nativeToScVal(topic, { type: 'symbol' })],
    value: nativeToScVal(value),
    ledger: 42,
    txHash,
  } as never;
}

test('decodes vault, wrapper, vesting, and split events and keeps txHash unique', async () => {
  const database = memoryDatabase();
  setPrismaClientFactoryForTests(() => database as never);

  await processEvent(
    contractEvent('deposit', ['GCALLER', '1000', '900', 1], 'deposit-tx'),
    database as never,
  );
  await processEvent(
    contractEvent('deposit', ['GCALLER', '1000', '900'], 'deposit-tx'),
    database as never,
  );
  await processEvent(
    contractEvent('wrap', ['GWRAPPER', '50', '50'], 'wrap-tx'),
    database as never,
  );
  await processEvent(
    contractEvent('unwrap', ['GWRAPPER', '20', '19'], 'unwrap-tx'),
    database as never,
  );
  await processEvent(
    contractEvent('v_rel', ['GBENEFICIARY', '15'], 'claim-tx'),
    database as never,
  );
  await processEvent(
    contractEvent('pyo_succ', ['7', 'GRECIPIENT', '15'], 'payout-tx'),
    database as never,
  );
  await processEvent(
    contractEvent('pyo_succ', ['7', 'GRECIPIENT', '15'], 'payout-tx'),
    database as never,
  );

  assert.equal(database.tables.get('vaultDeposit')?.size, 1);
  assert.deepEqual(database.tables.get('vaultDeposit')?.get('deposit-tx'), {
    eventId: 'deposit-tx',
    caller: 'GCALLER',
    assets: '1000',
    shares: '900',
    ledger: 42,
    txHash: 'deposit-tx',
  });
  assert.deepEqual(database.tables.get('wrapperUpdate')?.get('wrap-tx'), {
    eventId: 'wrap-tx',
    kind: 'wrap',
    caller: 'GWRAPPER',
    amount: '50',
    resultAmount: '50',
    ledger: 42,
    txHash: 'wrap-tx',
  });
  assert.deepEqual(database.tables.get('wrapperUpdate')?.get('unwrap-tx'), {
    eventId: 'unwrap-tx',
    kind: 'unwrap',
    caller: 'GWRAPPER',
    amount: '20',
    resultAmount: '19',
    ledger: 42,
    txHash: 'unwrap-tx',
  });
  assert.deepEqual(database.tables.get('vestingClaim')?.get('claim-tx'), {
    eventId: 'claim-tx',
    beneficiary: 'GBENEFICIARY',
    amount: '15',
    ledger: 42,
    txHash: 'claim-tx',
  });
  assert.equal(database.tables.get('splitDistribution')?.size, 1);
  assert.deepEqual(database.tables.get('splitDistribution')?.get('payout-tx'), {
    eventId: 'payout-tx',
    invoiceId: '7',
    recipient: 'GRECIPIENT',
    amount: '15',
    ledger: 42,
    txHash: 'payout-tx',
  });
});

test('persists multiple events of the same type emitted in one transaction', async () => {
  const database = memoryDatabase();
  setPrismaClientFactoryForTests(() => database as never);

  await processEvent(
    contractEvent('mint', ['GADMIN', 'GALICE', '100', '100', '100', 1], 'batch-tx', 'ev-1'),
    database as never,
  );
  await processEvent(
    contractEvent('mint', ['GADMIN', 'GBOB', '200', '200', '300', 1], 'batch-tx', 'ev-2'),
    database as never,
  );

  assert.equal(database.tables.get('mint')?.size, 2);
  assert.equal(database.tables.get('mint')?.get('ev-1')?.to, 'GALICE');
  assert.equal(database.tables.get('mint')?.get('ev-2')?.to, 'GBOB');
});

test('fetchWindowEvents paginates through all getEvents cursors within the ledger window', async () => {
  const calls: Array<Record<string, unknown>> = [];
  const server = {
    getEvents: async (req: Record<string, unknown>) => {
      calls.push(req);
      if (!req.cursor) {
        return {
          events: [
            { id: 'ev-1', ledger: 10, txHash: 'tx-1' },
            { id: 'ev-2', ledger: 11, txHash: 'tx-2' },
          ],
          cursor: 'cursor-1',
        };
      }
      if (req.cursor === 'cursor-1') {
        return {
          events: [
            { id: 'ev-3', ledger: 12, txHash: 'tx-3' },
            { id: 'ev-4', ledger: 13, txHash: 'tx-4' },
          ],
          cursor: 'cursor-2',
        };
      }
      return { events: [], cursor: 'cursor-2' };
    },
  };

  const events = await fetchWindowEvents(server as never, 10, 12, 'CONTRACT_1');
  assert.equal(calls.length, 2);
  assert.equal('startLedger' in calls[0]!, true);
  assert.equal('startLedger' in calls[1]!, false);
  assert.equal(calls[1]?.cursor, 'cursor-1');
  assert.deepEqual(
    events.map((e) => e.id),
    ['ev-1', 'ev-2', 'ev-3'],
  );
});

test('does not invent a rate-limit row when no contract topic is emitted', async () => {
  const database = memoryDatabase();
  setPrismaClientFactoryForTests(() => database as never);

  await processEvent(contractEvent('rate_limit', ['GADDR', 'mint', '1'], 'rl-tx'), database as never);

  assert.equal(database.tables.size, 0);
});

test('lists the new event families beside /mints', async () => {
  const database = memoryDatabase();
  database.tables.set(
    'vaultDeposit',
    new Map([
      [
        'deposit-tx',
        {
          id: 'vd-1',
          caller: 'GCALLER',
          assets: '1000',
          shares: '900',
          ledger: 42,
          txHash: 'deposit-tx',
          createdAt: new Date('2026-09-30T00:00:00.000Z'),
        },
      ],
    ]),
  );
  setPrismaClientFactoryForTests(() => database as never);

  const app = express();
  app.use('/api/v1', createApiRouter());
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/vault-deposits`, {
      headers: { authorization: `Bearer ${process.env.INDEXER_API_TOKEN}` },
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { data: Array<{ txHash: string }> };
    assert.equal(body.data.length, 1);
    assert.equal(body.data[0]?.txHash, 'deposit-tx');
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});
