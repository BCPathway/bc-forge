import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test, { afterEach } from 'node:test';
import express from 'express';
import { createApiRouter } from '../api';
import { setPrismaClientFactoryForTests } from '../lib/prisma';
import { createApiRateLimiter } from '../lib/rateLimit';
import { createGraphQLRouter } from './index';

const token = 'graphql-test-api-token';
const headers = {
  authorization: `Bearer ${token}`,
  'content-type': 'application/json',
  accept: 'application/graphql-response+json',
};
const createdAt = new Date('2026-12-01T00:00:00.000Z');
const bigAmount = '170141183460469231731687303715884105727';
process.env.INDEXER_API_TOKEN = token;
process.env.CONTRACT_ID = 'indexed-contract';

afterEach(() => setPrismaClientFactoryForTests());

async function withServer(run: (base: string) => Promise<void>, limit = 60) {
  const app = express();
  const limiter = createApiRateLimiter({ limit, windowMs: 60_000 });
  app.use('/graphql', createGraphQLRouter(limiter));
  app.use('/api/v1', createApiRouter({}, limiter));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

function post(base: string, operation: unknown, auth = headers) {
  return fetch(`${base}/graphql`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify(operation),
  });
}

test('queries the indexer models together and batches related holders and invoices per request', async () => {
  const holderCalls: string[][] = [];
  const invoiceCalls: string[][] = [];
  let balance = '42';
  const invoice = { id: 'invoice-row', invoiceId: '18446744073709551615', totalAmount: bigAmount, createdAt };
  const db = {
    supplyPoint: { findFirst: async () => ({ supply: bigAmount }) },
    transfer: {
      findMany: async () => [
        { id: 't1', from: 'alice', to: 'bob', amount: bigAmount, createdAt },
        { id: 't2', from: 'bob', to: 'alice', amount: '2', createdAt },
        { id: 't3', from: 'alice', to: 'unknown', amount: '3', createdAt },
      ],
    },
    holder: {
      findMany: async ({ where }: { where: { address: { in: string[] } } }) => {
        holderCalls.push(where.address.in);
        return [
          { address: 'bob', balance: '5' },
          { address: 'alice', balance },
        ];
      },
    },
    vestingSchedule: {
      findMany: async () => [{ scheduleId: '1', amount: bigAmount, endLedger: 4294967295n }],
    },
    splitInvoice: {
      findMany: async ({ where }: { where: { invoiceId?: { in: string[] } } }) => {
        if (where.invoiceId) invoiceCalls.push(where.invoiceId.in);
        return [invoice];
      },
    },
    splitDistribution: {
      findMany: async () => [
        { invoiceId: invoice.invoiceId },
        { invoiceId: invoice.invoiceId },
        { invoiceId: 'not-indexed' },
      ],
    },
  };
  setPrismaClientFactoryForTests(() => db as never);
  const query = `query {
    token { id totalSupply }
    transfers { nodes { amount sender { address balance } recipient { address } } }
    vestingSchedules { nodes { scheduleId amount endLedger } }
    splitInvoices { nodes { invoiceId totalAmount } }
    splitDistributions { nodes { invoice { invoiceId } } }
  }`;

  await withServer(async (base) => {
    const response = await post(base, { query });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      data: {
        token: { id: 'indexed-contract', totalSupply: bigAmount },
        transfers: { nodes: [
          { amount: bigAmount, sender: { address: 'alice', balance: '42' }, recipient: { address: 'bob' } },
          { amount: '2', sender: { address: 'bob', balance: '5' }, recipient: { address: 'alice' } },
          { amount: '3', sender: { address: 'alice', balance: '42' }, recipient: null },
        ] },
        vestingSchedules: { nodes: [{ scheduleId: '1', amount: bigAmount, endLedger: '4294967295' }] },
        splitInvoices: { nodes: [{ invoiceId: invoice.invoiceId, totalAmount: bigAmount }] },
        splitDistributions: { nodes: [
          { invoice: { invoiceId: invoice.invoiceId } },
          { invoice: { invoiceId: invoice.invoiceId } },
          { invoice: null },
        ] },
      },
    });
    assert.deepEqual(holderCalls, [['alice', 'bob', 'unknown']]);
    assert.deepEqual(invoiceCalls, [[invoice.invoiceId, 'not-indexed']]);

    balance = '99';
    const next = await post(base, { query: '{ holder(address: "alice") { balance } }' });
    assert.deepEqual(await next.json(), { data: { holder: { balance: '99' } } });
    assert.deepEqual(holderCalls[1], ['alice']);
  });
});

test('caps and cursor-paginates filtered results, and rejects invalid list arguments before querying', async () => {
  const calls: unknown[] = [];
  const ids = Array.from({ length: 101 }, (_, index) => ({ id: `row-${index}` }));
  setPrismaClientFactoryForTests(() => ({
    transfer: {
      findMany: async (args: { take: number; cursor?: { id: string }; skip?: number }) => {
        calls.push(args);
        const start = args.cursor ? ids.findIndex(({ id }) => id === args.cursor?.id) + args.skip! : 0;
        return ids.slice(start, start + args.take);
      },
    },
  }) as never);

  await withServer(async (base) => {
    const query = `query($after: ID) {
      transfers(address: "alice", fromLedger: 42, limit: 500, cursor: $after) { nodes { id } nextCursor }
    }`;
    const first = await post(base, { query });
    assert.deepEqual(await first.json(), {
      data: { transfers: { nodes: ids.slice(0, 100), nextCursor: 'row-99' } },
    });
    const next = await post(base, { query, variables: { after: 'row-99' } });
    assert.deepEqual(await next.json(), {
      data: { transfers: { nodes: [{ id: 'row-100' }], nextCursor: null } },
    });
    const filters = {
      where: { OR: [{ from: 'alice' }, { to: 'alice' }], ledger: { gte: 42 } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 101,
    };
    assert.deepEqual(calls, [filters, { ...filters, cursor: { id: 'row-99' }, skip: 1 }]);

    for (const [args, message] of [
      ['limit: 0', /limit must be an integer >= 1/],
      ['fromLedger: -1', /fromLedger must be a non-negative integer/],
    ] as const) {
      const invalid = await post(base, { query: `{ transfers(${args}) { nextCursor } }` });
      assert.match((await invalid.json()).errors[0].message, message);
    }
    assert.equal(calls.length, 2);
  });
});

test('requires authentication and shares a single request quota with REST', async () => {
  await withServer(async (base) => {
    const unauthenticated = await post(base, { query: '{ token { id } }' }, {
      ...headers, authorization: 'Bearer invalid',
    });
    assert.equal(unauthenticated.status, 401);
    assert.deepEqual(await unauthenticated.json(), { error: 'Unauthorized' });

    const rest = await fetch(`${base}/api/v1/not-a-route`, { headers });
    assert.equal(rest.status, 404);
    const limited = await post(base, { query: '{ token { id } }' });
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get('retry-after'));
  }, 2);
});

test('rejects large, batched and over-budget requests without executing resolvers', async () => {
  let databaseAccesses = 0;
  setPrismaClientFactoryForTests(() => {
    databaseAccesses++;
    throw new Error('Invalid queries must not acquire the database');
  });
  await withServer(async (base) => {
    const endpoint = `${base}/graphql`;
    assert.equal((await fetch(endpoint, { headers })).status, 405);
    assert.equal((await fetch(endpoint, {
      method: 'POST', headers: { authorization: headers.authorization }, body: '{ __typename }',
    })).status, 415);
    assert.equal((await post(base, { query: ' '.repeat(103 * 1024) })).status, 413);
    assert.equal((await post(base, [{ query: '{ __typename }' }])).status, 400);

    const fragment = 'fragment Repeated on Query { a: holders { nextCursor } b: transfers { nextCursor } }';
    const wide = await post(base, { query: `{ ${'...Repeated '.repeat(6)} } ${fragment}` });
    assert.equal(wide.status, 400);
    assert.match((await wide.json()).errors[0].message, /selection budget/);
    const tokens = await post(base, { query: `{ ${'__typename '.repeat(1001)} }` });
    assert.equal(tokens.status, 400);
    assert.match((await tokens.json()).errors[0].message, /tokens/i);
  });
  assert.equal(databaseAccesses, 0);
});
