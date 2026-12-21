import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { z } from "zod";
import { timingSafeEqual } from "node:crypto";
import { getPrismaClient } from "./lib/prisma";
import { logger } from "./lib/logger";
import {
  createApiRateLimiter,
  type ApiRateLimiterOptions,
} from "./lib/rateLimit";
import { subscribeIndexerEvents, type IndexerEvent } from "./events";
import { validateWebhookUrl } from "./lib/urlSafety";

/**
 * Authenticated, rate-limited indexer read API.
 *
 * Every route below requires a shared secret supplied as a bearer token:
 *
 *   INDEXER_API_TOKEN=<secret>   # environment variable, loaded via dotenv
 *   Authorization: Bearer <secret>
 *
 * Requests with a missing or incorrect token receive HTTP 401. The configured
 * token is never logged. The `GET /health` probe in `index.ts` is registered
 * outside this router and stays unauthenticated so uptime checks keep working.
 */
const BEARER_PREFIX = "Bearer ";

/**
 * Constant-time comparison of the presented token against the configured one.
 */
function tokensMatch(presented: string, expected: string): boolean {
  const presentedBuffer = Buffer.from(presented);
  const expectedBuffer = Buffer.from(expected);

  if (presentedBuffer.length !== expectedBuffer.length) {
    return false;
  }

  return timingSafeEqual(presentedBuffer, expectedBuffer);
}

/**
 * Rejects requests that do not carry the configured bearer token.
 *
 * The expected token is read from the environment on every request so that
 * dotenv has finished loading and tests can configure it per run.
 */
export function requireApiToken(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const expectedToken = process.env.INDEXER_API_TOKEN;
  const header = req.get("authorization") ?? "";
  const presentedToken = header.startsWith(BEARER_PREFIX)
    ? header.slice(BEARER_PREFIX.length)
    : "";

  if (
    !expectedToken ||
    !presentedToken ||
    !tokensMatch(presentedToken, expectedToken)
  ) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  next();
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

type PaginatedDelegate = {
  // Prisma model delegates expose a generic findMany signature. The loose
  // argument type is intentionally limited to this internal adapter so
  // Mint/Transfer/Burn delegates can share one pagination implementation.
  findMany: (args: any) => Promise<Array<{ id: string }>>;
};

/**
 * Parse the `limit` query param.
 *
 * Returns the effective limit (capped at MAX_LIMIT) or `null` when the
 * caller supplied a non-integer or a value below 1.
 */
function parseLimit(query: Request["query"]): number | null {
  const raw = query.limit;
  if (raw === undefined) {
    return DEFAULT_LIMIT;
  }
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") {
    return null;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return null;
  }
  return Math.min(parsed, MAX_LIMIT);
}

/**
 * Extract the `cursor` query param (the id of the last row from the
 * previous page). Empty or missing values mean "first page".
 */
function parseCursor(query: Request["query"]): string | undefined {
  const raw = query.cursor;
  if (raw === undefined) {
    return undefined;
  }
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string" || value.length === 0) {
    return undefined;
  }
  return value;
}

/**
 * Extract the optional `address` query param.
 * Empty or missing values return undefined (no filter).
 */
function parseAddress(query: Request["query"]): string | undefined {
  const raw = query.address;
  if (raw === undefined) {
    return undefined;
  }
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string" || value.length === 0) {
    return undefined;
  }
  return value;
}

/**
 * Extract the optional `from_ledger` query param.
 *
 * Returns the ledger number, `undefined` when absent, or `null` when
 * the supplied value is not a valid non-negative integer.
 */
function parseFromLedger(query: Request["query"]): number | null | undefined {
  const raw = query.from_ledger;
  if (raw === undefined) {
    return undefined;
  }
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") {
    return null;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    return null;
  }
  return parsed;
}

/**
 * Extract the optional `resolved` query param.
 *
 * Returns `true` or `false` when present, or `null` when the value is
 * not one of those strings.
 */
function parseResolved(query: Request["query"]): boolean | null | undefined {
  const raw = query.resolved;
  if (raw === undefined) return undefined;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === "true") return true;
  if (value === "false") return false;
  return null;
}

/**
 * Build the Prisma `where` filter object for a Mint row.
 *
 * Mints have a `to` address field. An address filter matches that field.
 */
function buildMintWhere(
  address: string | undefined,
  fromLedger: number | undefined,
): Record<string, unknown> | undefined {
  const conditions: Record<string, unknown>[] = [];
  if (address !== undefined) {
    conditions.push({ to: address });
  }
  if (fromLedger !== undefined) {
    conditions.push({ ledger: { gte: fromLedger } });
  }
  if (conditions.length === 0) {
    return undefined;
  }
  return conditions.length === 1 ? conditions[0] : { AND: conditions };
}

/**
 * Build the Prisma `where` filter object for a Transfer row.
 *
 * Transfers have both a `from` and a `to` address field. An address filter
 * matches either side (OR semantics).
 */
function buildTransferWhere(
  address: string | undefined,
  fromLedger: number | undefined,
): Record<string, unknown> | undefined {
  const andConditions: Record<string, unknown>[] = [];
  if (address !== undefined) {
    andConditions.push({ OR: [{ from: address }, { to: address }] });
  }
  if (fromLedger !== undefined) {
    andConditions.push({ ledger: { gte: fromLedger } });
  }
  if (andConditions.length === 0) {
    return undefined;
  }
  return andConditions.length === 1 ? andConditions[0] : { AND: andConditions };
}

/**
 * Build the Prisma `where` filter object for a Burn row.
 *
 * Burns have a `from` address field. An address filter matches that field.
 */
/**
 * Build a `where` filter for an indexed event row with one address column.
 */
function buildAddressFieldWhere(
  field: string,
  address: string | undefined,
  fromLedger: number | undefined,
): Record<string, unknown> | undefined {
  const conditions: Record<string, unknown>[] = [];
  if (address !== undefined) {
    conditions.push({ [field]: address });
  }
  if (fromLedger !== undefined) {
    conditions.push({ ledger: { gte: fromLedger } });
  }
  if (conditions.length === 0) {
    return undefined;
  }
  return conditions.length === 1 ? conditions[0] : { AND: conditions };
}

function buildBurnWhere(
  address: string | undefined,
  fromLedger: number | undefined,
): Record<string, unknown> | undefined {
  const conditions: Record<string, unknown>[] = [];
  if (address !== undefined) {
    conditions.push({ from: address });
  }
  if (fromLedger !== undefined) {
    conditions.push({ ledger: { gte: fromLedger } });
  }
  if (conditions.length === 0) {
    return undefined;
  }
  return conditions.length === 1 ? conditions[0] : { AND: conditions };
}

/**
 * Build the Prisma `where` filter object for a Holder row.
 *
 * Holders are keyed by `address`; an address filter matches that field and a
 * `from_ledger` filter matches holders last touched at or after the ledger.
 */
function buildHolderWhere(
  address: string | undefined,
  fromLedger: number | undefined,
): Record<string, unknown> | undefined {
  const conditions: Record<string, unknown>[] = [];
  if (address !== undefined) {
    conditions.push({ address });
  }
  if (fromLedger !== undefined) {
    conditions.push({ ledger: { gte: fromLedger } });
  }
  if (conditions.length === 0) {
    return undefined;
  }
  return conditions.length === 1 ? conditions[0] : { AND: conditions };
}

/**
 * Build the Prisma `where` filter object for a FrozenAccount row.
 */
function buildFrozenAccountWhere(
  address: string | undefined,
  fromLedger: number | undefined,
): Record<string, unknown> | undefined {
  return buildHolderWhere(address, fromLedger);
}

/**
 * Build the Prisma `where` filter object for a SupplyPoint row.
 *
 * Supply points carry a ledger sequence; a `from_ledger` filter matches
 * points at or after the given ledger.
 */
function buildSupplyPointWhere(
  fromLedger: number | undefined,
): Record<string, unknown> | undefined {
  if (fromLedger === undefined) {
    return undefined;
  }
  return { ledger: { gte: fromLedger } };
}

const MAX_LEDGER = 2_147_483_647;
const ledgerParam = z
  .string()
  .regex(/^\d+$/, "must be a non-negative integer")
  .transform(Number)
  .pipe(z.number().max(MAX_LEDGER));
const timeParam = z.iso.datetime({
  offset: true,
  error: "must be an ISO 8601 timestamp",
});
const rangeSchema = z.object({
  to_ledger: ledgerParam.optional(),
  start_time: timeParam.optional(),
  end_time: timeParam.optional(),
});

/** Column that `start_time` and `end_time` apply to, or `null` if unsupported. */
type TimeField = "createdAt" | "timestamp" | null;

/**
 * Validate the upper ledger bound and the time window. Returns the extra Prisma
 * conditions, or an error message for a 400.
 */
function parseRange(
  query: Request["query"],
  timeField: TimeField,
): { conditions: Record<string, unknown>[] } | { error: string } {
  const parsed = rangeSchema.safeParse(query);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return { error: `Invalid ${String(issue.path[0])}: ${issue.message}` };
  }
  const { to_ledger, start_time, end_time } = parsed.data;
  const conditions: Record<string, unknown>[] = [];

  if (to_ledger !== undefined) {
    const fromLedger = parseFromLedger(query);
    if (typeof fromLedger === "number" && fromLedger > to_ledger) {
      return { error: "from_ledger must not be greater than to_ledger" };
    }
    conditions.push({ ledger: { lte: to_ledger } });
  }

  if (start_time !== undefined || end_time !== undefined) {
    if (timeField === null) {
      return {
        error: "start_time and end_time are not supported on this endpoint",
      };
    }
    const gte = start_time === undefined ? undefined : new Date(start_time);
    const lte = end_time === undefined ? undefined : new Date(end_time);
    if (gte && lte && gte > lte) {
      return { error: "start_time must not be after end_time" };
    }
    conditions.push({
      [timeField]: { ...(gte ? { gte } : {}), ...(lte ? { lte } : {}) },
    });
  }

  return { conditions };
}

/**
 * Shared cursor-paginated list handler.
 *
 * Ordering is `createdAt DESC, id DESC` so pages stay stable when several
 * rows share the same timestamp. We fetch `limit + 1` rows to detect
 * whether another page exists without ever returning more than `limit`
 * rows to the caller.
 *
 * Optional `where` is forwarded directly to Prisma to filter by address
 * and/or ledger without affecting cursor semantics.
 */
async function handlePaginatedList(
  req: Request,
  res: Response,
  delegate: PaginatedDelegate,
  where?: Record<string, unknown>,
  timeField: TimeField = "createdAt",
): Promise<void> {
  const limit = parseLimit(req.query);
  if (limit === null) {
    res.status(400).json({ error: "Invalid limit: must be an integer >= 1" });
    return;
  }
  const cursor = parseCursor(req.query);
  const range = parseRange(req.query, timeField);
  if ("error" in range) {
    res.status(400).json({ error: range.error });
    return;
  }
  if (range.conditions.length > 0) {
    where = { AND: [...(where ? [where] : []), ...range.conditions] };
  }

  let rows: Array<{ id: string }>;
  try {
    rows = await delegate.findMany({
      take: limit + 1,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      ...(where ? { where } : {}),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
  } catch (err: unknown) {
    if (
      typeof err === "object" &&
      err !== null &&
      (err as { code?: string }).code === "P2025"
    ) {
      res.status(400).json({ error: "Invalid cursor" });
      return;
    }
    throw err;
  }

  const hasNextPage = rows.length > limit;
  const data = hasNextPage ? rows.slice(0, limit) : rows;
  res.json({
    data,
    nextCursor:
      hasNextPage && data.length > 0 ? data[data.length - 1].id : null,
  });
}

/**
 * Wrap an async route handler so rejected promises reach Express error
 * middleware via `next(err)` instead of becoming unhandled rejections
 * (Express 4 does not forward async errors on its own). Works for any
 * thrown value, including non-Error rejections.
 */
function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    void fn(req, res, next).catch(next);
  };
}

/**
 * Shared JSON error handler. Register after the API router (and any other
 * routes) so every forwarded error lands here.
 *
 * Logs one structured JSON line with the request method and path, then
 * responds with HTTP 500 and a fixed body. Stack traces and error details
 * stay in the server logs and are never sent to the client. Authorization
 * headers and connection strings are never logged.
 */
export function jsonErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  logger.error("request failed", {
    method: req.method,
    path: req.path,
    error: err instanceof Error ? err.message : String(err),
  });

  if (res.headersSent) {
    next(err);
    return;
  }

  res.status(500).json({ error: "internal_error" });
}

/**
 * Builds the `/api/v1` read API router.
 *
 * Every route on this router is guarded by a single shared per-IP rate limiter
 * (60 requests per minute by default, configurable with
 * `INDEXER_RATE_LIMIT_WINDOW_MS` and `INDEXER_RATE_LIMIT_MAX`). Requests over
 * the limit receive HTTP 429 with a JSON body, before any handler runs.
 *
 * `GET /health` is registered on the app in `index.ts`, outside this router, so
 * uptime probes are never counted against the limit.
 */
export function createApiRouter(
  options: ApiRateLimiterOptions = {},
): express.Router {
  const router = express.Router();

  // Applies to every route below. Routes added by other modules before this
  // point would be counted too, but this router owns all of `/api/v1`.
  router.use(createApiRateLimiter(options));

  // Every route also requires the configured bearer token.
  router.use(requireApiToken);

  /**
   * GET /events/stream
   * Stream newly persisted mint, transfer, and burn rows using SSE.
   */
  router.get("/events/stream", (req, res) => {
    res.status(200);
    res.set({
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.flushHeaders();
    res.write(": connected\n\n");

    const unsubscribe = subscribeIndexerEvents((event: IndexerEvent) => {
      if (res.writableEnded || res.destroyed) {
        return;
      }
      res.write(`event: ${event.type}\n`);
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    });

    const cleanup = () => {
      unsubscribe();
    };
    req.once("close", cleanup);
    res.once("close", cleanup);
  });

  /**
   * GET /webhooks
   * List registered webhook targets (no secrets/credentials).
   */
  router.get(
    "/webhooks",
    asyncHandler(async (req, res) => {
      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize ?? 20) || 20));
      const skip = (page - 1) * pageSize;
      const client = getPrismaClient() as any;
      const [items, total] = await Promise.all([
        client.webhook.findMany({
          skip,
          take: pageSize,
          orderBy: { createdAt: "desc" },
          select: { id: true, url: true, createdAt: true, eventTypes: true },
        }),
        client.webhook.count(),
      ]);
      res.json({ data: items, pagination: { page, pageSize, total } });
    }),
  );

  /**
   * POST /webhooks
   * Register an HTTPS webhook target. Re-registering the same URL is
   * idempotent and returns the existing row.
   */
  router.post(
    "/webhooks",
    asyncHandler(async (req, res) => {
      const body = (req.body as { url?: unknown; eventTypes?: unknown } | undefined) ?? {};
      const rawUrl = body.url;
      const safety = await validateWebhookUrl(rawUrl);
      if (!safety.ok) {
        res.status(400).json({ error: safety.reason ?? "invalid webhook url" });
        return;
      }

      let eventTypes: string[] | undefined;
      if (body.eventTypes !== undefined) {
        if (!Array.isArray(body.eventTypes) || body.eventTypes.some((t) => typeof t !== "string" || !t.trim())) {
          res.status(400).json({ error: "eventTypes must be an array of non-empty strings" });
          return;
        }
        eventTypes = [...new Set(body.eventTypes.map((t) => t.trim()))];
      }

      const parsed = new URL(rawUrl as string);
      const client = getPrismaClient() as any;
      const data: any = { url: parsed.toString() };
      if (eventTypes) data.eventTypes = eventTypes;
      const webhook = await client.webhook.upsert({
        where: { url: parsed.toString() },
        update: eventTypes ? { eventTypes } : {},
        create: data,
        select: { id: true, url: true, createdAt: true, eventTypes: true },
      });

      res.status(201).json({ data: webhook });
    }),
  );

  /**
   * DELETE /webhooks/:id
   * Remove a previously registered webhook target.
   */
  router.delete(
    "/webhooks/:id",
    asyncHandler(async (req, res) => {
      try {
        await getPrismaClient().webhook.delete({
          where: { id: req.params.id },
        });
      } catch (error: unknown) {
        if (
          typeof error === "object" &&
          error !== null &&
          (error as { code?: string }).code === "P2025"
        ) {
          res.status(404).json({ error: "webhook_not_found" });
          return;
        }
        throw error;
      }

      res.status(204).end();
    }),
  );

  /**
   * GET /mints
   * Retrieve mint logs (paginated, optionally filtered).
   */
  router.get(
    "/mints",
    asyncHandler(async (req, res) => {
      const address = parseAddress(req.query);
      const fromLedger = parseFromLedger(req.query);
      if (fromLedger === null) {
        res.status(400).json({
          error: "Invalid from_ledger: must be a non-negative integer",
        });
        return;
      }
      const where = buildMintWhere(address, fromLedger);
      await handlePaginatedList(req, res, getPrismaClient().mint, where);
    }),
  );

  /**
   * GET /transfers
   * Retrieve transfer logs (paginated, optionally filtered).
   */
  router.get(
    "/transfers",
    asyncHandler(async (req, res) => {
      const address = parseAddress(req.query);
      const fromLedger = parseFromLedger(req.query);
      if (fromLedger === null) {
        res.status(400).json({
          error: "Invalid from_ledger: must be a non-negative integer",
        });
        return;
      }
      const where = buildTransferWhere(address, fromLedger);
      await handlePaginatedList(req, res, getPrismaClient().transfer, where);
    }),
  );

  /**
   * GET /burns
   * Retrieve burn logs (paginated, optionally filtered).
   */
  router.get(
    "/burns",
    asyncHandler(async (req, res) => {
      const address = parseAddress(req.query);
      const fromLedger = parseFromLedger(req.query);
      if (fromLedger === null) {
        res.status(400).json({
          error: "Invalid from_ledger: must be a non-negative integer",
        });
        return;
      }
      const where = buildBurnWhere(address, fromLedger);
      await handlePaginatedList(req, res, getPrismaClient().burn, where);
    }),
  );

  /**
   * GET /vault-deposits
   * Retrieve yield-vault and wrapper deposit logs.
   */
  router.get(
    "/vault-deposits",
    asyncHandler(async (req, res) => {
      const address = parseAddress(req.query);
      const fromLedger = parseFromLedger(req.query);
      if (fromLedger === null) {
        res.status(400).json({
          error: "Invalid from_ledger: must be a non-negative integer",
        });
        return;
      }
      const where = buildAddressFieldWhere("caller", address, fromLedger);
      await handlePaginatedList(
        req,
        res,
        getPrismaClient().vaultDeposit,
        where,
      );
    }),
  );

  /**
   * GET /wrapper-updates
   * Retrieve wrapper wrap and unwrap logs.
   */
  router.get(
    "/wrapper-updates",
    asyncHandler(async (req, res) => {
      const address = parseAddress(req.query);
      const fromLedger = parseFromLedger(req.query);
      if (fromLedger === null) {
        res.status(400).json({
          error: "Invalid from_ledger: must be a non-negative integer",
        });
        return;
      }
      const where = buildAddressFieldWhere("caller", address, fromLedger);
      await handlePaginatedList(
        req,
        res,
        getPrismaClient().wrapperUpdate,
        where,
      );
    }),
  );

  /**
   * GET /vesting-claims
   * Retrieve vesting token-release logs.
   */
  router.get(
    "/vesting-claims",
    asyncHandler(async (req, res) => {
      const address = parseAddress(req.query);
      const fromLedger = parseFromLedger(req.query);
      if (fromLedger === null) {
        res.status(400).json({
          error: "Invalid from_ledger: must be a non-negative integer",
        });
        return;
      }
      const where = buildAddressFieldWhere("beneficiary", address, fromLedger);
      await handlePaginatedList(
        req,
        res,
        getPrismaClient().vestingClaim,
        where,
      );
    }),
  );

  /**
   * GET /split-distributions
   * Retrieve successful split payout logs.
   */
  router.get(
    "/split-distributions",
    asyncHandler(async (req, res) => {
      const address = parseAddress(req.query);
      const fromLedger = parseFromLedger(req.query);
      if (fromLedger === null) {
        res.status(400).json({
          error: "Invalid from_ledger: must be a non-negative integer",
        });
        return;
      }
      const where = buildAddressFieldWhere("recipient", address, fromLedger);
      await handlePaginatedList(
        req,
        res,
        getPrismaClient().splitDistribution,
        where,
      );
    }),
  );

  /**
   * GET /holders
   * Retrieve current holder balances (paginated, optionally filtered).
   *
   * Balances are derived from the indexed mint, transfer, and burn events at
   * ingestion time; holders with a zero balance are not listed.
   */
  /**
   * GET /upgrades
   * Retrieve upgrade logs by contract with ledger, transaction and emitted hash/actor.
   */
  router.get(
    "/upgrades",
    asyncHandler(async (req, res) => {
      const address = parseAddress(req.query);
      const fromLedger = parseFromLedger(req.query);
      if (fromLedger === null) {
        res.status(400).json({
          error: "Invalid from_ledger: must be a non-negative integer",
        });
        return;
      }
      const where = buildAddressFieldWhere("contract", address, fromLedger);
      await handlePaginatedList(
        req,
        res,
        getPrismaClient().upgrade,
        where,
      );
    }),
  );

  router.get(
    "/holders",
    asyncHandler(async (req, res) => {
      const address = parseAddress(req.query);
      const fromLedger = parseFromLedger(req.query);
      if (fromLedger === null) {
        res.status(400).json({
          error: "Invalid from_ledger: must be a non-negative integer",
        });
        return;
      }
      const where = buildHolderWhere(address, fromLedger);
      await handlePaginatedList(
        req,
        res,
        getPrismaClient().holder,
        where,
        null,
      );
    }),
  );

  /**
   * GET /frozen-accounts
   * Retrieve currently frozen addresses (paginated, optionally filtered).
   *
   * An address is listed only while frozen; `unfreeze_account` removes its
   * row rather than flagging it, so this endpoint never needs an `unfrozen`
   * filter.
   */
  router.get(
    "/frozen-accounts",
    asyncHandler(async (req, res) => {
      const address = parseAddress(req.query);
      const fromLedger = parseFromLedger(req.query);
      if (fromLedger === null) {
        res.status(400).json({
          error: "Invalid from_ledger: must be a non-negative integer",
        });
        return;
      }
      const where = buildFrozenAccountWhere(address, fromLedger);
      await handlePaginatedList(
        req,
        res,
        getPrismaClient().frozenAccount,
        where,
      );
    }),
  );

  /**
   * GET /supply-history
   * Retrieve timestamped supply points (paginated, optionally filtered).
   *
   * One supply point is recorded per supply-changing event (mint or burn)
   * with the authoritative supply reported by the indexed event.
   */
  router.get(
    "/supply-history",
    asyncHandler(async (req, res) => {
      const fromLedger = parseFromLedger(req.query);
      if (fromLedger === null) {
        res.status(400).json({
          error: "Invalid from_ledger: must be a non-negative integer",
        });
        return;
      }
      const where = buildSupplyPointWhere(fromLedger);
      await handlePaginatedList(
        req,
        res,
        getPrismaClient().supplyPoint,
        where,
        "timestamp",
      );
    }),
  );

  /**
   * GET /analytics/daily
   * Precomputed total supply and active users per UTC day, newest first.
   */
  router.get(
    "/analytics/daily",
    asyncHandler(async (req, res) => {
      const limit = parseLimit(req.query);
      if (limit === null) {
        res
          .status(400)
          .json({ error: "Invalid limit: must be an integer >= 1" });
        return;
      }
      const parsed = z
        .object({
          from: z.iso.date().optional(),
          to: z.iso.date().optional(),
        })
        .safeParse(req.query);
      if (!parsed.success) {
        res
          .status(400)
          .json({ error: "Invalid from or to: expected YYYY-MM-DD" });
        return;
      }
      const { from, to } = parsed.data;
      if (from && to && from > to) {
        res.status(400).json({ error: "from must not be after to" });
        return;
      }

      const prisma = getPrismaClient();
      const users = await prisma.dailyActiveUsers.findMany({
        where: {
          day: {
            ...(from ? { gte: new Date(from) } : {}),
            ...(to ? { lte: new Date(to) } : {}),
          },
        },
        orderBy: { day: "desc" },
        take: limit,
      });
      const supplies = await prisma.dailySupplySnapshot.findMany({
        where: { day: { in: users.map((row) => row.day) } },
      });
      const supplyByDay = new Map(
        supplies.map((row) => [row.day.getTime(), row.supply]),
      );

      res.json({
        data: users.map((row) => ({
          date: row.day.toISOString().slice(0, 10),
          activeUsers: row.activeUsers,
          totalSupply: supplyByDay.get(row.day.getTime()) ?? null,
        })),
      });
    }),
  );

  /**
   * GET /stats
   * Retrieve basic token operation stats.
   */
  router.get(
    "/stats",
    asyncHandler(async (req, res) => {
      const prisma = getPrismaClient();
      const [mintCount, transferCount, burnCount] = await Promise.all([
        prisma.mint.count(),
        prisma.transfer.count(),
        prisma.burn.count(),
      ]);

      res.json({
        mintCount,
        transferCount,
        burnCount,
      });
    }),
  );

  /**
   * GET /vault-withdrawals
   * Retrieve vault withdrawal logs.
   */
  router.get(
    "/vault-withdrawals",
    asyncHandler(async (req, res) => {
      const address = parseAddress(req.query);
      const fromLedger = parseFromLedger(req.query);
      if (fromLedger === null) {
        res.status(400).json({
          error: "Invalid from_ledger: must be a non-negative integer",
        });
        return;
      }
      const where = buildAddressFieldWhere("caller", address, fromLedger);
      await handlePaginatedList(
        req,
        res,
        getPrismaClient().vaultWithdrawal as any,
        where,
      );
    }),
  );

  /**
   * GET /vault-claims
   * Retrieve vault claim logs.
   */
  router.get(
    "/vault-claims",
    asyncHandler(async (req, res) => {
      const address = parseAddress(req.query);
      const fromLedger = parseFromLedger(req.query);
      if (fromLedger === null) {
        res.status(400).json({
          error: "Invalid from_ledger: must be a non-negative integer",
        });
        return;
      }
      const where = buildAddressFieldWhere("caller", address, fromLedger);
      await handlePaginatedList(
        req,
        res,
        getPrismaClient().vaultClaim as any,
        where,
      );
    }),
  );

  /**
   * GET /split-failures
   * Retrieve failed split payout logs.
   */
  router.get(
    "/split-failures",
    asyncHandler(async (req, res) => {
      const invoiceId =
        typeof req.query.invoice_id === "string"
          ? req.query.invoice_id
          : undefined;
      const recipient =
        typeof req.query.recipient === "string"
          ? req.query.recipient
          : undefined;
      const resolved = parseResolved(req.query);
      const fromLedger = parseFromLedger(req.query);
      if (resolved === null) {
        res
          .status(400)
          .json({ error: "Invalid resolved: must be true or false" });
        return;
      }
      if (fromLedger === null) {
        res.status(400).json({
          error: "Invalid from_ledger: must be a non-negative integer",
        });
        return;
      }
      const conditions: Record<string, unknown>[] = [];
      if (invoiceId) conditions.push({ invoiceId });
      if (recipient) conditions.push({ recipient });
      if (resolved !== undefined) conditions.push({ resolved });
      if (fromLedger !== undefined)
        conditions.push({ ledger: { gte: fromLedger } });
      const where =
        conditions.length === 0
          ? undefined
          : conditions.length === 1
            ? conditions[0]
            : { AND: conditions };
      await handlePaginatedList(
        req,
        res,
        getPrismaClient().splitFailure as any,
        where,
      );
    }),
  );

  return router;
}

export default createApiRouter();
