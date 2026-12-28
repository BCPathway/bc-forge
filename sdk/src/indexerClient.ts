// SPDX-License-Identifier: MIT
/**
 * Typed, browser-safe REST client for the bc-forge Indexer API.
 *
 * Matches the contract in `indexer/openapi.yaml` and `indexer/src/api.ts`:
 *   - `GET /api/v1/mints`
 *   - `GET /api/v1/transfers`
 *   - `GET /api/v1/burns`
 *   - `GET /api/v1/holders`
 *   - `GET /api/v1/supply-history`
 *   - `GET /api/v1/stats`
 *   - `GET /health`
 *
 * All monetary amounts (`amount`, `balance`, `supply`) are preserved as exact
 * base-unit integer strings to prevent IEEE-754 precision loss.
 */

import { bcForgeError } from './errors';

/** Static bearer token or runtime provider (sync or async). */
export type IndexerTokenProvider =
  string | (() => string | undefined | Promise<string | undefined>);

/** Configuration for {@link IndexerClient}. */
export interface IndexerClientConfig {
  /** Base URL of the indexer server (e.g. `https://indexer.bc-forge.example.com`). */
  baseUrl: string;
  /** Optional bearer token or runtime token resolver for `Authorization: Bearer <token>`. */
  apiToken?: IndexerTokenProvider;
  /** Optional Fetch API implementation (defaults to `globalThis.fetch`). */
  fetch?: typeof fetch;
  /** Optional default headers merged into every request. */
  headers?: Record<string, string>;
}

/** Per-request overrides for {@link IndexerClient} methods. */
export interface IndexerRequestOptions {
  /** Override the bearer token for this single request (empty string omits auth). */
  apiToken?: string;
  /** Optional `AbortSignal` to cancel an in-flight request. */
  signal?: AbortSignal;
  /** Additional headers for this request. */
  headers?: Record<string, string>;
}

/** Cursor-paginated response envelope returned by indexer list routes. */
export interface IndexerPage<T> {
  data: T[];
  nextCursor: string | null;
}

/** Shared cursor pagination query options. */
export interface IndexerPaginationParams {
  /** Maximum rows per page (server default 50, capped at 100). */
  limit?: number;
  /** Opaque cursor returned as `nextCursor` by the previous page. */
  cursor?: string;
}

/** Optional ledger sequence range filters. */
export interface IndexerLedgerRangeParams {
  /** Include rows at or after this ledger sequence (`from_ledger`). */
  fromLedger?: number;
  /** Include rows at or before this ledger sequence (`to_ledger`). */
  toLedger?: number;
}

/** Optional ISO-8601 timestamp range filters. */
export interface IndexerTimeRangeParams {
  /** Include rows at or after this timestamp (`start_time`). */
  startTime?: string | Date;
  /** Include rows at or before this timestamp (`end_time`). */
  endTime?: string | Date;
}

/** Query parameters for `/api/v1/mints`, `/api/v1/transfers`, and `/api/v1/burns`. */
export interface IndexerEventQuery
  extends IndexerPaginationParams, IndexerLedgerRangeParams, IndexerTimeRangeParams {
  /** Filter by Stellar address (recipient for mints, sender/recipient for transfers, burner for burns). */
  address?: string;
}

/** Query parameters for `/api/v1/holders` (time range filters are not supported by the server). */
export interface IndexerHoldersQuery extends IndexerPaginationParams, IndexerLedgerRangeParams {
  /** Filter by exact holder Stellar address. */
  address?: string;
}

/** Query parameters for `/api/v1/supply-history`. */
export interface IndexerSupplyHistoryQuery
  extends IndexerPaginationParams, IndexerLedgerRangeParams, IndexerTimeRangeParams {}

/** Indexed mint event row (`GET /api/v1/mints`). */
export interface IndexerMintRow {
  id: string;
  to: string;
  /** Token amount in base units as an exact integer string. */
  amount: string;
  ledger: number;
  txHash: string;
  createdAt: string;
}

/** Indexed transfer event row (`GET /api/v1/transfers`). */
export interface IndexerTransferRow {
  id: string;
  from: string;
  to: string;
  /** Token amount in base units as an exact integer string. */
  amount: string;
  ledger: number;
  txHash: string;
  createdAt: string;
}

/** Indexed burn event row (`GET /api/v1/burns`). */
export interface IndexerBurnRow {
  id: string;
  from: string;
  /** Token amount in base units as an exact integer string. */
  amount: string;
  ledger: number;
  txHash: string;
  createdAt: string;
}

/** Derived holder balance row (`GET /api/v1/holders`). */
export interface IndexerHolderRow {
  id: string;
  address: string;
  /** Current holder balance in base units as an exact integer string. */
  balance: string;
  ledger: number;
  createdAt: string;
  updatedAt: string;
}

/** Timestamped supply history point (`GET /api/v1/supply-history`). */
export interface IndexerSupplyPointRow {
  id: string;
  timestamp: string;
  /** Total token supply in base units as an exact integer string. */
  supply: string;
  ledger: number;
  txHash: string;
  createdAt: string;
}

/** Aggregate operation counters (`GET /api/v1/stats`). */
export interface IndexerStats {
  mintCount: number;
  transferCount: number;
  burnCount: number;
}

/** Liveness probe payload (`GET /health`). */
export interface IndexerHealthStatus {
  status: string;
}

/**
 * Typed HTTP failure surfaced whenever the indexer API responds with a non-2xx status.
 */
export class IndexerApiError extends bcForgeError {
  public readonly status: number;
  public readonly statusText: string;
  public readonly url: string;
  public readonly method: string;
  /** Structured `error` string returned by the indexer JSON error payload, if present. */
  public readonly apiError?: string;
  /** Parsed JSON body or raw response text, if any. */
  public readonly body?: unknown;

  constructor(params: {
    status: number;
    statusText: string;
    url: string;
    method: string;
    apiError?: string;
    body?: unknown;
  }) {
    const detail = params.apiError
      ? `: ${params.apiError}`
      : params.statusText
        ? `: ${params.statusText}`
        : '';
    super(`Indexer API ${params.method} ${params.url} failed (HTTP ${params.status})${detail}`);
    this.name = 'IndexerApiError';
    this.status = params.status;
    this.statusText = params.statusText;
    this.url = params.url;
    this.method = params.method;
    this.apiError = params.apiError;
    this.body = params.body;
  }
}

function normalizeBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new bcForgeError('IndexerClient requires a non-empty baseUrl');
  }
  const withoutTrailingSlash = trimmed.replace(/\/+$/, '');
  return withoutTrailingSlash.replace(/\/api\/v1$/i, '');
}

function formatTimestamp(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : value;
}

function buildQueryParams(params: {
  address?: string;
  fromLedger?: number;
  toLedger?: number;
  startTime?: string | Date;
  endTime?: string | Date;
  limit?: number;
  cursor?: string;
}): URLSearchParams {
  const search = new URLSearchParams();
  if (params.address !== undefined && params.address !== '') {
    search.set('address', params.address);
  }
  if (params.fromLedger !== undefined) {
    search.set('from_ledger', String(params.fromLedger));
  }
  if (params.toLedger !== undefined) {
    search.set('to_ledger', String(params.toLedger));
  }
  if (params.startTime !== undefined) {
    search.set('start_time', formatTimestamp(params.startTime));
  }
  if (params.endTime !== undefined) {
    search.set('end_time', formatTimestamp(params.endTime));
  }
  if (params.limit !== undefined) {
    search.set('limit', String(params.limit));
  }
  if (params.cursor !== undefined && params.cursor !== '') {
    search.set('cursor', params.cursor);
  }
  return search;
}

async function readResponseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/**
 * Browser-safe typed REST client for the bc-forge Indexer API.
 */
export class IndexerClient {
  private readonly baseUrl: string;
  private readonly apiToken?: IndexerTokenProvider;
  private readonly fetchImpl: typeof fetch;
  private readonly defaultHeaders: Record<string, string>;

  constructor(config: IndexerClientConfig) {
    this.baseUrl = normalizeBaseUrl(config.baseUrl);
    this.apiToken = config.apiToken;
    this.defaultHeaders = { ...(config.headers ?? {}) };

    if (config.fetch) {
      this.fetchImpl = config.fetch;
    } else if (typeof globalThis.fetch === 'function') {
      this.fetchImpl = (input, init) => globalThis.fetch(input, init);
    } else {
      throw new bcForgeError(
        'No fetch implementation available; pass config.fetch or run in an environment with global fetch.',
      );
    }
  }

  private async resolveAuthToken(options?: IndexerRequestOptions): Promise<string | undefined> {
    if (options && 'apiToken' in options) {
      const override = options.apiToken?.trim();
      return override || undefined;
    }
    if (typeof this.apiToken === 'function') {
      const resolved = await this.apiToken();
      const trimmed = resolved?.trim();
      return trimmed || undefined;
    }
    const trimmed = this.apiToken?.trim();
    return trimmed || undefined;
  }

  private async requestJson<T>(
    path: string,
    query?: URLSearchParams,
    options?: IndexerRequestOptions,
    includeAuth: boolean = true,
  ): Promise<T> {
    const queryString = query?.toString();
    const url = `${this.baseUrl}${path}${queryString ? `?${queryString}` : ''}`;

    const headers = new Headers(this.defaultHeaders);
    headers.set('Accept', 'application/json');

    if (options?.headers) {
      for (const [key, value] of Object.entries(options.headers)) {
        headers.set(key, value);
      }
    }

    if (includeAuth) {
      const token = await this.resolveAuthToken(options);
      if (token) {
        const headerValue = /^Bearer\s+/i.test(token) ? token : `Bearer ${token}`;
        headers.set('Authorization', headerValue);
      }
    }

    const response = await this.fetchImpl(url, {
      method: 'GET',
      headers,
      signal: options?.signal,
    });

    const body = await readResponseBody(response);

    if (!response.ok) {
      const apiError =
        body &&
        typeof body === 'object' &&
        'error' in body &&
        typeof (body as { error?: unknown }).error === 'string'
          ? (body as { error: string }).error
          : undefined;
      throw new IndexerApiError({
        status: response.status,
        statusText: response.statusText,
        url,
        method: 'GET',
        apiError,
        body,
      });
    }

    return body as T;
  }

  /** `GET /health` — Unauthenticated liveness probe. */
  async getHealth(options?: IndexerRequestOptions): Promise<IndexerHealthStatus> {
    return this.requestJson<IndexerHealthStatus>('/health', undefined, options, false);
  }

  /** `GET /api/v1/mints` — Paginated mint events. */
  async listMints(
    query: IndexerEventQuery = {},
    options?: IndexerRequestOptions,
  ): Promise<IndexerPage<IndexerMintRow>> {
    return this.requestJson<IndexerPage<IndexerMintRow>>(
      '/api/v1/mints',
      buildQueryParams(query),
      options,
    );
  }

  /** `GET /api/v1/transfers` — Paginated transfer events. */
  async listTransfers(
    query: IndexerEventQuery = {},
    options?: IndexerRequestOptions,
  ): Promise<IndexerPage<IndexerTransferRow>> {
    return this.requestJson<IndexerPage<IndexerTransferRow>>(
      '/api/v1/transfers',
      buildQueryParams(query),
      options,
    );
  }

  /** `GET /api/v1/burns` — Paginated burn events. */
  async listBurns(
    query: IndexerEventQuery = {},
    options?: IndexerRequestOptions,
  ): Promise<IndexerPage<IndexerBurnRow>> {
    return this.requestJson<IndexerPage<IndexerBurnRow>>(
      '/api/v1/burns',
      buildQueryParams(query),
      options,
    );
  }

  /** `GET /api/v1/holders` — Paginated current holder balances. */
  async listHolders(
    query: IndexerHoldersQuery = {},
    options?: IndexerRequestOptions,
  ): Promise<IndexerPage<IndexerHolderRow>> {
    return this.requestJson<IndexerPage<IndexerHolderRow>>(
      '/api/v1/holders',
      buildQueryParams(query),
      options,
    );
  }

  /** `GET /api/v1/supply-history` — Paginated supply history points. */
  async listSupplyHistory(
    query: IndexerSupplyHistoryQuery = {},
    options?: IndexerRequestOptions,
  ): Promise<IndexerPage<IndexerSupplyPointRow>> {
    return this.requestJson<IndexerPage<IndexerSupplyPointRow>>(
      '/api/v1/supply-history',
      buildQueryParams(query),
      options,
    );
  }

  /** `GET /api/v1/stats` — Aggregate mint, transfer, and burn counts. */
  async getStats(options?: IndexerRequestOptions): Promise<IndexerStats> {
    return this.requestJson<IndexerStats>('/api/v1/stats', undefined, options);
  }

  /**
   * Async generator helper that walks cursor-paginated pages until `nextCursor` is `null`.
   */
  async *paginate<T>(
    fetchPage: (cursor?: string) => Promise<IndexerPage<T>>,
    initialCursor?: string,
  ): AsyncGenerator<IndexerPage<T>, void, void> {
    let cursor = initialCursor;
    while (true) {
      const page = await fetchPage(cursor);
      yield page;
      if (!page.nextCursor) {
        break;
      }
      cursor = page.nextCursor;
    }
  }
}
