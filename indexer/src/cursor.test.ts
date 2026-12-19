import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasContinuousParentChain,
  reconcileLedgerCursor,
  type LedgerCoordinate,
} from './cursor';

type LedgerRow = { ledger: number };

type UpsertRecord = {
  where: unknown;
  create: unknown;
  update: unknown;
};

function makeFakeDatabase(
  persisted: LedgerCoordinate[],
  rows: Record<string, LedgerRow[]> = {},
) {
  const deletions: Array<{ model: string; where: unknown }> = [];
  const upserts: UpsertRecord[] = [];

  const operation = (model: string, where: unknown) => {
    deletions.push({ model, where });
    const gt =
      typeof where === 'object' &&
      where !== null &&
      'ledger' in where &&
      typeof (where as { ledger?: { gt?: unknown } }).ledger?.gt === 'number'
        ? (where as { ledger: { gt: number } }).ledger.gt
        : -Infinity;

    const entries = rows[model] ?? [];
    const retained = entries.filter((row) => row.ledger <= gt);
    rows[model] = retained;
    return Promise.resolve({ count: entries.length - retained.length });
  };

  const db = {
    indexedLedger: {
      findMany: async () => persisted,
      deleteMany: (args: { where: unknown }) => operation('indexedLedger', args.where),
    },
    mint: { deleteMany: (args: { where: unknown }) => operation('mint', args.where) },
    burn: { deleteMany: (args: { where: unknown }) => operation('burn', args.where) },
    transfer: { deleteMany: (args: { where: unknown }) => operation('transfer', args.where) },
    lastIndexedLedger: {
      upsert: async (args: UpsertRecord) => {
        upserts.push(args);
      },
    },
    $transaction: async (queries: Promise<unknown>[]) => Promise.all(queries),
  };

  return {
    db,
    deletions,
    upserts,
    latestCursor: () => upserts.at(-1)?.update,
  };
}

function remoteLedger(coordinate: LedgerCoordinate) {
  return {
    sequence: coordinate.ledger,
    hash: coordinate.hash,
    headerXdr: {
      header: () => ({
        previousLedgerHash: () => ({ toString: () => coordinate.parentHash }),
      }),
    },
  };
}

test('reorg reconciliation rewinds to last matching ledger and prunes later rows', async () => {
  const persisted: LedgerCoordinate[] = [
    { ledger: 1, hash: 'hash-1', parentHash: 'genesis' },
    { ledger: 2, hash: 'hash-2', parentHash: 'hash-1' },
    { ledger: 3, hash: 'old-hash-3', parentHash: 'hash-2' },
    { ledger: 4, hash: 'old-hash-4', parentHash: 'old-hash-3' },
  ];
  const rows: Record<string, LedgerRow[]> = {
    mint: [{ ledger: 1 }, { ledger: 3 }, { ledger: 4 }],
    burn: [{ ledger: 2 }, { ledger: 4 }],
    transfer: [{ ledger: 3 }, { ledger: 4 }],
    indexedLedger: persisted.map(({ ledger }) => ({ ledger })),
  };
  const fake = makeFakeDatabase(persisted, rows);
  const rpc = {
    getLedgers: async () => ({
      ledgers: [
        remoteLedger(persisted[0]!),
        remoteLedger(persisted[1]!),
        remoteLedger({ ledger: 3, hash: 'new-hash-3', parentHash: 'hash-2' }),
        remoteLedger({ ledger: 4, hash: 'new-hash-4', parentHash: 'new-hash-3' }),
      ],
    }),
  };

  const rewindTo = await reconcileLedgerCursor(fake.db as never, rpc as never, {
    ledger: 4,
    hash: 'old-hash-4',
    parentHash: 'old-hash-3',
  });

  assert.equal(rewindTo, 2);
  assert.deepEqual(fake.deletions, [
    { model: 'mint', where: { ledger: { gt: 2 } } },
    { model: 'burn', where: { ledger: { gt: 2 } } },
    { model: 'transfer', where: { ledger: { gt: 2 } } },
    { model: 'indexedLedger', where: { ledger: { gt: 2 } } },
  ]);
  assert.deepEqual(fake.latestCursor(), {
    ledger: 2,
    hash: 'hash-2',
    parentHash: 'hash-1',
  });
  assert.deepEqual(rows, {
    mint: [{ ledger: 1 }],
    burn: [{ ledger: 2 }],
    transfer: [],
    indexedLedger: [{ ledger: 1 }, { ledger: 2 }],
  });
});

test('parent hash mismatch triggers a rewind even when a cursor hash is unchanged', async () => {
  const persisted: LedgerCoordinate[] = [
    { ledger: 1, hash: 'hash-1', parentHash: 'genesis' },
    { ledger: 2, hash: 'hash-2', parentHash: 'old-parent' },
  ];
  const rows: Record<string, LedgerRow[]> = {
    mint: [{ ledger: 1 }, { ledger: 2 }],
  };
  const fake = makeFakeDatabase(persisted, rows);
  const rpc = {
    getLedgers: async () => ({
      ledgers: [
        remoteLedger(persisted[0]!),
        remoteLedger({ ledger: 2, hash: 'hash-2', parentHash: 'new-parent' }),
      ],
    }),
  };

  const rewindTo = await reconcileLedgerCursor(fake.db as never, rpc as never, {
    ledger: 2,
    hash: 'hash-2',
    parentHash: 'old-parent',
  });

  assert.equal(rewindTo, 1);
  assert.ok(
    fake.deletions.some(
      ({ model, where }) =>
        model === 'mint' &&
        JSON.stringify(where) === JSON.stringify({ ledger: { gt: 1 } }),
    ),
  );
  assert.deepEqual(rows.mint, [{ ledger: 1 }]);
});

test('matching chain performs no deletions or cursor rewrites', async () => {
  const persisted: LedgerCoordinate[] = [
    { ledger: 1, hash: 'hash-1', parentHash: 'genesis' },
    { ledger: 2, hash: 'hash-2', parentHash: 'hash-1' },
  ];
  const fake = makeFakeDatabase(persisted);
  const rpc = {
    getLedgers: async () => ({
      ledgers: persisted.map(remoteLedger),
    }),
  };

  const rewindTo = await reconcileLedgerCursor(fake.db as never, rpc as never, {
    ledger: 2,
    hash: 'hash-2',
    parentHash: 'hash-1',
  });

  assert.equal(rewindTo, 2);
  assert.equal(fake.deletions.length, 0);
  assert.equal(fake.upserts.length, 0);
});

test('continuous-chain validation handles empty batches, gaps, and fork mismatches', () => {
  const previous = { ledger: 7, hash: 'hash-7', parentHash: 'hash-6' };

  assert.equal(hasContinuousParentChain([], previous), true);
  assert.equal(
    hasContinuousParentChain([{ ledger: 8, hash: 'hash-8', parentHash: 'hash-7' }], previous),
    true,
  );
  assert.equal(
    hasContinuousParentChain(
      [
        { ledger: 8, hash: 'hash-8', parentHash: 'hash-7' },
        { ledger: 9, hash: 'hash-9', parentHash: 'hash-8' },
      ],
      previous,
    ),
    true,
  );
  assert.equal(
    hasContinuousParentChain(
      [
        { ledger: 8, hash: 'hash-8', parentHash: 'hash-7' },
        { ledger: 10, hash: 'hash-10', parentHash: 'hash-8' },
      ],
      previous,
    ),
    false,
  );
  assert.equal(
    hasContinuousParentChain([{ ledger: 9, hash: 'hash-9', parentHash: 'hash-7' }], previous),
    false,
  );
  assert.equal(
    hasContinuousParentChain([{ ledger: 8, hash: 'hash-8', parentHash: 'fork-parent' }], previous),
    false,
  );
});