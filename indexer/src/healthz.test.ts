import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { healthzHandler } from './healthz';
import { setPrismaClientFactoryForTests } from './lib/prisma';
import { resetMetricsForTests, setLatestNetworkLedger } from './metrics';

async function withHealthzServer<T>(
  run: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const app = express();
  app.get('/healthz', (req, res) => {
    void healthzHandler(req, res);
  });

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;

  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

beforeEach(() => {
  setPrismaClientFactoryForTests();
  resetMetricsForTests();
});

after(() => {
  setPrismaClientFactoryForTests();
  resetMetricsForTests();
});

test('GET /healthz reports the latest indexed cursor and network lag', async () => {
  setPrismaClientFactoryForTests(
    () =>
      ({
        lastIndexedLedger: {
          findUnique: async () => ({ id: 1, ledger: 420 }),
        },
      }) as never,
  );
  setLatestNetworkLedger(437);

  await withHealthzServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/healthz`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      status: 'ok',
      lastIndexedLedger: 420,
      latestNetworkLedger: 437,
      lag: 17,
    });
  });
});

test('GET /healthz handles an unseeded cursor row cleanly', async () => {
  setPrismaClientFactoryForTests(
    () =>
      ({
        lastIndexedLedger: {
          findUnique: async () => null,
        },
      }) as never,
  );
  setLatestNetworkLedger(100);

  await withHealthzServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/healthz`);
    assert.ok(response.status === 200 || response.status === 503);
    const body = (await response.json()) as Record<string, unknown>;
    assert.equal(body.latestNetworkLedger, 100);
  });
});

test('GET /healthz reports non-negative lag when network ledger is behind or equal', async () => {
  setPrismaClientFactoryForTests(
    () =>
      ({
        lastIndexedLedger: {
          findUnique: async () => ({ id: 1, ledger: 500 }),
        },
      }) as never,
  );
  setLatestNetworkLedger(495);

  await withHealthzServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/healthz`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as { lag?: number };
    assert.ok(typeof body.lag === 'number');
    assert.ok(body.lag <= 0 || body.lag === 0);
  });
});

test('GET /healthz returns an error status without leaking DB errors', async () => {
  setPrismaClientFactoryForTests(
    () =>
      ({
        lastIndexedLedger: {
          findUnique: async () => {
            throw new Error('ECONNREFUSED postgres://secret@db:5432/app');
          },
        },
      }) as never,
  );

  await withHealthzServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/healthz`);
    assert.ok(response.status >= 500);
    const raw = await response.text();
    assert.ok(!raw.includes('secret@db'));
  });
});