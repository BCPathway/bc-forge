// SPDX-License-Identifier: MIT
import { jest } from '@jest/globals';
import {
  IndexerApiError,
  IndexerClient,
  type IndexerBurnRow,
  type IndexerHolderRow,
  type IndexerMintRow,
  type IndexerPage,
  type IndexerStats,
  type IndexerSupplyPointRow,
  type IndexerTransferRow,
} from './indexerClient';
import { bcForgeError } from './errors';

function jsonResponse(body: unknown, status = 200, statusText = 'OK'): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { 'content-type': 'application/json' },
  });
}

describe('IndexerClient (#1654)', () => {
  it('sends bearer authorization from static and dynamic runtime token providers', async () => {
    const calls: Array<{ url: string; headers: Headers }> = [];
    const mockFetch = jest.fn<typeof fetch>(async (input, init) => {
      calls.push({ url: String(input), headers: new Headers(init?.headers) });
      return jsonResponse({
        mintCount: 10,
        transferCount: 25,
        burnCount: 2,
      } satisfies IndexerStats);
    });

    const staticClient = new IndexerClient({
      baseUrl: 'https://indexer.example.com/',
      apiToken: 'static-secret-token',
      fetch: mockFetch as unknown as typeof fetch,
    });
    const stats = await staticClient.getStats();
    expect(stats).toEqual({ mintCount: 10, transferCount: 25, burnCount: 2 });
    expect(calls[0].url).toBe('https://indexer.example.com/api/v1/stats');
    expect(calls[0].headers.get('authorization')).toBe('Bearer static-secret-token');

    let currentToken = 'runtime-token-1';
    const dynamicClient = new IndexerClient({
      baseUrl: 'https://indexer.example.com/api/v1',
      apiToken: async () => currentToken,
      fetch: mockFetch as unknown as typeof fetch,
    });
    await dynamicClient.getStats();
    expect(calls[1].url).toBe('https://indexer.example.com/api/v1/stats');
    expect(calls[1].headers.get('authorization')).toBe('Bearer runtime-token-1');

    currentToken = 'runtime-token-2';
    await dynamicClient.getStats();
    expect(calls[2].headers.get('authorization')).toBe('Bearer runtime-token-2');

    // Per-request override takes precedence and empty string omits auth header
    await dynamicClient.getStats({ apiToken: '' });
    expect(calls[3].headers.get('authorization')).toBeNull();
  });

  it('omits Authorization header when apiToken is not configured and for /health', async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    const mockFetch = jest.fn<typeof fetch>(async (input, init) => {
      calls.push({ url: String(input), auth: new Headers(init?.headers).get('authorization') });
      return jsonResponse({ status: 'ok' });
    });

    const noAuthClient = new IndexerClient({
      baseUrl: 'http://localhost:3000',
      fetch: mockFetch as unknown as typeof fetch,
    });
    await noAuthClient.getStats();
    expect(calls[0]).toEqual({ url: 'http://localhost:3000/api/v1/stats', auth: null });

    const authedClient = new IndexerClient({
      baseUrl: 'http://localhost:3000',
      apiToken: 'secret',
      fetch: mockFetch as unknown as typeof fetch,
    });
    const health = await authedClient.getHealth();
    expect(health).toEqual({ status: 'ok' });
    expect(calls[1]).toEqual({ url: 'http://localhost:3000/health', auth: null });
  });

  it('constructs exact query parameters across mints, transfers, burns, holders, and supply history', async () => {
    const requestedUrls: URL[] = [];
    const mockFetch = jest.fn<typeof fetch>(async (input) => {
      requestedUrls.push(new URL(String(input)));
      return jsonResponse({ data: [], nextCursor: null });
    });

    const client = new IndexerClient({
      baseUrl: 'https://indexer.example.com',
      apiToken: 'tok',
      fetch: mockFetch as unknown as typeof fetch,
    });

    const startDate = new Date('2026-01-01T00:00:00.000Z');
    await client.listMints({
      address: 'GABC123',
      fromLedger: 0,
      toLedger: 500,
      startTime: startDate,
      endTime: '2026-01-31T23:59:59.000Z',
      limit: 25,
      cursor: 'cursor-1',
    });

    expect(requestedUrls[0].pathname).toBe('/api/v1/mints');
    expect(requestedUrls[0].searchParams.get('address')).toBe('GABC123');
    expect(requestedUrls[0].searchParams.get('from_ledger')).toBe('0');
    expect(requestedUrls[0].searchParams.get('to_ledger')).toBe('500');
    expect(requestedUrls[0].searchParams.get('start_time')).toBe('2026-01-01T00:00:00.000Z');
    expect(requestedUrls[0].searchParams.get('end_time')).toBe('2026-01-31T23:59:59.000Z');
    expect(requestedUrls[0].searchParams.get('limit')).toBe('25');
    expect(requestedUrls[0].searchParams.get('cursor')).toBe('cursor-1');

    await client.listTransfers({ address: 'GTRANSFER', limit: 10 });
    expect(requestedUrls[1].pathname).toBe('/api/v1/transfers');
    expect(requestedUrls[1].searchParams.get('address')).toBe('GTRANSFER');
    expect(requestedUrls[1].searchParams.get('limit')).toBe('10');

    await client.listBurns({ address: 'GBURN', fromLedger: 42 });
    expect(requestedUrls[2].pathname).toBe('/api/v1/burns');
    expect(requestedUrls[2].searchParams.get('address')).toBe('GBURN');
    expect(requestedUrls[2].searchParams.get('from_ledger')).toBe('42');

    await client.listHolders({ address: 'GHOLDER', fromLedger: 100, toLedger: 200, limit: 50 });
    expect(requestedUrls[3].pathname).toBe('/api/v1/holders');
    expect(requestedUrls[3].searchParams.get('address')).toBe('GHOLDER');
    expect(requestedUrls[3].searchParams.get('from_ledger')).toBe('100');
    expect(requestedUrls[3].searchParams.get('to_ledger')).toBe('200');
    expect(requestedUrls[3].searchParams.get('limit')).toBe('50');

    await client.listSupplyHistory({
      fromLedger: 10,
      startTime: '2026-02-01T00:00:00Z',
      limit: 100,
      cursor: 'sup-cursor',
    });
    expect(requestedUrls[4].pathname).toBe('/api/v1/supply-history');
    expect(requestedUrls[4].searchParams.get('from_ledger')).toBe('10');
    expect(requestedUrls[4].searchParams.get('start_time')).toBe('2026-02-01T00:00:00Z');
    expect(requestedUrls[4].searchParams.get('limit')).toBe('100');
    expect(requestedUrls[4].searchParams.get('cursor')).toBe('sup-cursor');
  });

  it('preserves exact large integer strings for monetary fields across all read endpoints', async () => {
    const exactMintAmount = '170141183460469231731687303715884105727';
    const exactTransferAmount = '90071992547409939876543210';
    const exactBurnAmount = '123456789012345678901234567890';
    const exactBalance = '999999999999999999999999999999';
    const exactSupply = '340282366920938463463374607431768211455';

    const mockFetch = jest.fn<typeof fetch>(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/v1/mints') {
        const page: IndexerPage<IndexerMintRow> = {
          data: [
            {
              id: 'm1',
              to: 'GTO',
              amount: exactMintAmount,
              ledger: 1,
              txHash: 'tx1',
              createdAt: '2026-01-15T12:00:00.000Z',
            },
          ],
          nextCursor: null,
        };
        return jsonResponse(page);
      }
      if (path === '/api/v1/transfers') {
        const page: IndexerPage<IndexerTransferRow> = {
          data: [
            {
              id: 't1',
              from: 'GFROM',
              to: 'GTO',
              amount: exactTransferAmount,
              ledger: 2,
              txHash: 'tx2',
              createdAt: '2026-01-15T12:01:00.000Z',
            },
          ],
          nextCursor: null,
        };
        return jsonResponse(page);
      }
      if (path === '/api/v1/burns') {
        const page: IndexerPage<IndexerBurnRow> = {
          data: [
            {
              id: 'b1',
              from: 'GFROM',
              amount: exactBurnAmount,
              ledger: 3,
              txHash: 'tx3',
              createdAt: '2026-01-15T12:02:00.000Z',
            },
          ],
          nextCursor: null,
        };
        return jsonResponse(page);
      }
      if (path === '/api/v1/holders') {
        const page: IndexerPage<IndexerHolderRow> = {
          data: [
            {
              id: 'h1',
              address: 'GHOLDER',
              balance: exactBalance,
              ledger: 4,
              createdAt: '2026-01-15T12:00:00.000Z',
              updatedAt: '2026-01-15T12:03:00.000Z',
            },
          ],
          nextCursor: null,
        };
        return jsonResponse(page);
      }
      const page: IndexerPage<IndexerSupplyPointRow> = {
        data: [
          {
            id: 's1',
            timestamp: '2026-01-15T12:04:00.000Z',
            supply: exactSupply,
            ledger: 5,
            txHash: 'tx5',
            createdAt: '2026-01-15T12:04:01.000Z',
          },
        ],
        nextCursor: null,
      };
      return jsonResponse(page);
    });

    const client = new IndexerClient({
      baseUrl: 'https://indexer.example.com',
      fetch: mockFetch as unknown as typeof fetch,
    });

    const mints = await client.listMints();
    expect(typeof mints.data[0].amount).toBe('string');
    expect(mints.data[0].amount).toBe(exactMintAmount);

    const transfers = await client.listTransfers();
    expect(transfers.data[0].amount).toBe(exactTransferAmount);

    const burns = await client.listBurns();
    expect(burns.data[0].amount).toBe(exactBurnAmount);

    const holders = await client.listHolders();
    expect(holders.data[0].balance).toBe(exactBalance);

    const supply = await client.listSupplyHistory();
    expect(supply.data[0].supply).toBe(exactSupply);
  });

  it('handles cursor page tokens across multi-page iteration', async () => {
    const seenCursors: Array<string | null> = [];
    const mockFetch = jest.fn<typeof fetch>(async (input) => {
      const cursor = new URL(String(input)).searchParams.get('cursor');
      seenCursors.push(cursor);
      if (cursor === null) {
        return jsonResponse({
          data: [
            { id: 'row-1', to: 'GA', amount: '100', ledger: 1, txHash: 'h1', createdAt: 't1' },
          ],
          nextCursor: 'row-1',
        });
      }
      if (cursor === 'row-1') {
        return jsonResponse({
          data: [
            { id: 'row-2', to: 'GB', amount: '200', ledger: 2, txHash: 'h2', createdAt: 't2' },
          ],
          nextCursor: null,
        });
      }
      throw new Error(`Unexpected cursor: ${cursor}`);
    });

    const client = new IndexerClient({
      baseUrl: 'https://indexer.example.com',
      apiToken: 'token',
      fetch: mockFetch as unknown as typeof fetch,
    });

    const rows: IndexerMintRow[] = [];
    for await (const page of client.paginate((cursor) => client.listMints({ limit: 1, cursor }))) {
      rows.push(...page.data);
    }

    expect(seenCursors).toEqual([null, 'row-1']);
    expect(rows.map((r) => r.id)).toEqual(['row-1', 'row-2']);
  });

  it('surfaces typed IndexerApiError for non-2xx JSON and plain-text HTTP failures', async () => {
    const mockFetch = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ error: 'Unauthorized' }, 401, 'Unauthorized'))
      .mockResolvedValueOnce(
        jsonResponse({ error: 'Invalid limit: must be an integer >= 1' }, 400, 'Bad Request'),
      )
      .mockResolvedValueOnce(
        new Response('Bad Gateway', { status: 502, statusText: 'Bad Gateway' }),
      );

    const client = new IndexerClient({
      baseUrl: 'https://indexer.example.com',
      fetch: mockFetch as unknown as typeof fetch,
    });

    await expect(client.getStats()).rejects.toMatchObject({
      name: 'IndexerApiError',
      status: 401,
      statusText: 'Unauthorized',
      apiError: 'Unauthorized',
      method: 'GET',
      url: 'https://indexer.example.com/api/v1/stats',
    });

    try {
      await client.listMints({ limit: 0 });
      throw new Error('Expected listMints to reject');
    } catch (err) {
      expect(err).toBeInstanceOf(IndexerApiError);
      expect(err).toBeInstanceOf(bcForgeError);
      const apiErr = err as IndexerApiError;
      expect(apiErr.status).toBe(400);
      expect(apiErr.apiError).toBe('Invalid limit: must be an integer >= 1');
      expect(apiErr.body).toEqual({ error: 'Invalid limit: must be an integer >= 1' });
    }

    try {
      await client.listHolders();
      throw new Error('Expected listHolders to reject');
    } catch (err) {
      expect(err).toBeInstanceOf(IndexerApiError);
      const apiErr = err as IndexerApiError;
      expect(apiErr.status).toBe(502);
      expect(apiErr.apiError).toBeUndefined();
      expect(apiErr.body).toBe('Bad Gateway');
    }
  });

  it('rejects empty baseUrl on construction', () => {
    expect(() => new IndexerClient({ baseUrl: '   ' })).toThrow(bcForgeError);
  });
});
