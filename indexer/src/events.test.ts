import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  deliverIndexerEventToWebhooks,
  setWebhookFetchForTests,
  type IndexerEvent,
} from './events';
import { setPrismaClientFactoryForTests } from './lib/prisma';

const originalWebhookSecret = process.env.INDEXER_WEBHOOK_SECRET;
const testSecret = 'test-webhook-signing-secret';

afterEach(() => {
  if (originalWebhookSecret === undefined) {
    delete process.env.INDEXER_WEBHOOK_SECRET;
  } else {
    process.env.INDEXER_WEBHOOK_SECRET = originalWebhookSecret;
  }
  setWebhookFetchForTests();
  setPrismaClientFactoryForTests();
});

test('registered webhook receives a timestamped body signature and retries the same delivery once', async (t) => {
  process.env.INDEXER_WEBHOOK_SECRET = testSecret;
  const timestamp = 1_779_515_123_456;
  let now = timestamp;
  t.mock.method(Date, 'now', () => now);
  setPrismaClientFactoryForTests(
    () =>
      ({
        webhook: {
          findMany: async () => [{ id: 'hook-1', url: 'https://hooks.example.test/events' }],
        },
      }) as never,
  );

  const calls: Array<{ url: string; init?: RequestInit }> = [];
  setWebhookFetchForTests(async (input, init) => {
    calls.push({ url: String(input), init });
    now += 1_000;
    return new Response(null, { status: calls.length === 1 ? 503 : 204 });
  });

  const event: IndexerEvent = {
    type: 'mint',
    data: { id: 'mint-1', to: 'GABC', amount: '10', ledger: 123, memo: 'café' },
  };

  await deliverIndexerEventToWebhooks(event);

  assert.equal(calls.length, 2, 'one failed delivery should be retried exactly once');
  assert.equal(calls[0]?.url, 'https://hooks.example.test/events');
  assert.equal(calls[1]?.url, 'https://hooks.example.test/events');
  assert.equal(calls[0]?.init?.method, 'POST');
  const body = JSON.stringify(event);
  const expectedSignature = createHmac('sha256', testSecret)
    .update(`${timestamp}.`, 'utf8')
    .update(Buffer.from(body, 'utf8'))
    .digest('hex');
  for (const { init } of calls) {
    const headers = new Headers(init?.headers);
    assert.equal(init?.body, body);
    assert.equal(headers.get('x-indexer-timestamp'), String(timestamp));
    assert.equal(headers.get('x-indexer-signature'), `sha256=${expectedSignature}`);
  }
});

test('successful webhook delivery is not retried', async () => {
  process.env.INDEXER_WEBHOOK_SECRET = testSecret;
  setPrismaClientFactoryForTests(
    () =>
      ({
        webhook: {
          findMany: async () => [{ id: 'hook-2', url: 'https://hooks.example.test/ok' }],
        },
      }) as never,
  );

  let calls = 0;
  setWebhookFetchForTests(async () => {
    calls += 1;
    return new Response(null, { status: 204 });
  });

  await deliverIndexerEventToWebhooks({
    type: 'burn',
    data: { id: 'burn-1', from: 'GABC', amount: '2', ledger: 124 },
  });

  assert.equal(calls, 1);
});

test('missing or blank webhook configuration fails closed only when there are targets', async () => {
  delete process.env.INDEXER_WEBHOOK_SECRET;
  const targets: Array<{ id: string; url: string }> = [];
  setPrismaClientFactoryForTests(
    () => ({ webhook: { findMany: async () => targets } }) as never,
  );
  let calls = 0;
  setWebhookFetchForTests(async () => {
    calls += 1;
    return new Response(null, { status: 204 });
  });
  const event: IndexerEvent = { type: 'mint', data: { id: 'mint-1' } };

  await deliverIndexerEventToWebhooks(event);
  targets.push({ id: 'hook-1', url: 'https://hooks.example.test/events' });
  await assert.rejects(deliverIndexerEventToWebhooks(event), /INDEXER_WEBHOOK_SECRET is required/);

  process.env.INDEXER_WEBHOOK_SECRET = '   ';
  await assert.rejects(deliverIndexerEventToWebhooks(event), /INDEXER_WEBHOOK_SECRET is required/);
  assert.equal(calls, 0);
});
