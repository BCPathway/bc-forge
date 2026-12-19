import test, { after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { createApiRouter, jsonErrorHandler } from "./api";
import { publishIndexerEvent } from "./events";
import { setPrismaClientFactoryForTests } from "./lib/prisma";
import { setWebhookDnsResolverForTests } from "./lib/urlSafety";

// Webhook URL validation resolves public-looking hostnames; tests stay
// deterministic and offline (issue #1320).
setWebhookDnsResolverForTests(async () => [
  { address: "93.184.216.34", family: 4 },
]);

const API_TOKEN = "test-indexer-api-token";
process.env.INDEXER_API_TOKEN = API_TOKEN;

// Use the default limiter settings so the rate-limit assertions below are
// deterministic regardless of the ambient environment.
delete process.env.INDEXER_RATE_LIMIT_MAX;
delete process.env.INDEXER_RATE_LIMIT_WINDOW_MS;

after(() => {
  setPrismaClientFactoryForTests(null as never);
  setWebhookDnsResolverForTests(null as never);
});

type Row = {
  id: string;
  createdAt: Date;
  [key: string]: unknown;
};

type FindManyArgs = {
  take?: number;
  skip?: number;
  cursor?: { id: string };
  orderBy?: unknown;
  where?: Record<string, unknown>;
};

function sortRows(rows: Row[]): Row[] {
  return [...rows].sort((a, b) => {
    const timeDiff = b.createdAt.getTime() - a.createdAt.getTime();
    if (timeDiff !== 0) {
      return timeDiff;
    }
    if (a.id === b.id) {
      return 0;
    }
    // id DESC tie-break so pages are stable when createdAt collides.
    return a.id < b.id ? 1 : -1;
  });
}

function applyWhere(
  rows: Row[],
  where: Record<string, unknown> | undefined,
): Row[] {
  if (!where) return rows;

  function matchesFilter(row: Row, filter: Record<string, unknown>): boolean {
    if ("AND" in filter) {
      return (filter.AND as Record<string, unknown>[]).every((f) =>
        matchesFilter(row, f),
      );
    }
    if ("OR" in filter) {
      return (filter.OR as Record<string, unknown>[]).some((f) =>
        matchesFilter(row, f),
      );
    }
    return Object.entries(filter).every(([key, condition]) => {
      if (
        typeof condition === "object" &&
        condition !== null &&
        "gte" in condition
      ) {
        return (row[key] as number) >= (condition as { gte: number }).gte;
      }
      return row[key] === condition;
    });
  }

  return rows.filter((row) => matchesFilter(row, where));
}

function createListMock(seed: Row[], seenArgs?: FindManyArgs[]) {
  return async (args: FindManyArgs = {}) => {
    seenArgs?.push(args);
    const filtered = applyWhere(seed, args.where);
    const sorted = sortRows(filtered);
    let start = 0;
    if (args.cursor) {
      const index = sorted.findIndex((row) => row.id === args.cursor?.id);
      if (index === -1) {
        const err = Object.assign(
          new Error(
            "An operation failed because it depends on one or more records that were required but not found.",
          ),
          { code: "P2025" },
        );
        throw err;
      }
      start = index + (args.skip ?? 0);
    } else if (args.skip) {
      start = args.skip;
    }
    const take = args.take ?? sorted.length;
    return sorted.slice(start, start + take);
  };
}

function useMockLists(options: {
  mints?: Row[];
  transfers?: Row[];
  burns?: Row[];
  holders?: Row[];
  supplyPoints?: Row[];
  seenMintsArgs?: FindManyArgs[];
  seenTransfersArgs?: FindManyArgs[];
  seenBurnsArgs?: FindManyArgs[];
  seenHoldersArgs?: FindManyArgs[];
  seenSupplyPointsArgs?: FindManyArgs[];
}): void {
  const mints = options.mints ?? [];
  const transfers = options.transfers ?? [];
  const burns = options.burns ?? [];
  const holders = options.holders ?? [];
  const supplyPoints = options.supplyPoints ?? [];
  setPrismaClientFactoryForTests(
    () =>
      ({
        mint: {
          findMany: createListMock(mints, options.seenMintsArgs),
          count: async () => mints.length,
        },
        transfer: {
          findMany: createListMock(transfers, options.seenTransfersArgs),
          count: async () => transfers.length,
        },
        burn: {
          findMany: createListMock(burns, options.seenBurnsArgs),
          count: async () => burns.length,
        },
        holder: {
          findMany: createListMock(holders, options.seenHoldersArgs),
        },
        supplyPoint: {
          findMany: createListMock(supplyPoints, options.seenSupplyPointsArgs),
        },
        webhook: {
          findMany: async () => [],
        },
      }) as never,
  );
}

function makeRows(count: number, prefix: string, sameTimestamp = false): Row[] {
  const base = Date.UTC(2026, 0, 1);
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${String(i).padStart(4, "0")}`,
    createdAt: new Date(sameTimestamp ? base : base + i * 1000),
    amount: "100",
  }));
}

const readRoutes = [
  "/api/v1/mints",
  "/api/v1/transfers",
  "/api/v1/burns",
  "/api/v1/holders",
  "/api/v1/supply-history",
  "/api/v1/stats",
];

const paginatedRoutes = [
  "/api/v1/mints",
  "/api/v1/transfers",
  "/api/v1/burns",
  "/api/v1/holders",
  "/api/v1/supply-history",
];

async function withServer<T>(
  run: (baseUrl: string) => Promise<T>,
  router = createApiRouter(),
): Promise<T> {
  const app = express();
  app.use(express.json());
  app.use("/api/v1", router);
  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });
  app.use(jsonErrorHandler);

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;

  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

function authHeaders(): Record<string, string> {
  return { authorization: `Bearer ${API_TOKEN}` };
}

async function captureStdoutJsonLines(
  run: () => Promise<void>,
): Promise<{ rawLines: string[]; records: Record<string, unknown>[] }> {
  const chunks: string[] = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: unknown, ...args: unknown[]) => {
    chunks.push(String(chunk));
    return (originalWrite as (...a: unknown[]) => boolean)(chunk, ...args);
  }) as typeof process.stdout.write;

  try {
    await run();
  } finally {
    process.stdout.write = originalWrite;
  }

  const rawLines = chunks
    .flatMap((chunk) => chunk.split("\n"))
    .filter((line) => {
      if (!line.startsWith("{")) return false;
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        return (
          typeof parsed.level === "string" && typeof parsed.message === "string"
        );
      } catch {
        return false;
      }
    });

  const records = rawLines.map(
    (line) => JSON.parse(line) as Record<string, unknown>,
  );
  return { rawLines, records };
}

test("health endpoint responds 200 without authentication", async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "ok" });
  });
});

test("webhook registration accepts HTTPS targets and deletion removes the saved row", async () => {
  const saved = {
    id: "hook-1",
    url: "https://hooks.example.test/events",
    createdAt: new Date(Date.UTC(2026, 8, 27)),
  };
  const operations: string[] = [];

  setPrismaClientFactoryForTests(
    () =>
      ({
        webhook: {
          upsert: async (args: {
            where: { url: string };
            create: { url: string };
          }) => {
            operations.push(`upsert:${args.where.url}`);
            assert.equal(args.where.url, saved.url);
            assert.equal(args.create.url, saved.url);
            return saved;
          },
          delete: async (args: { where: { id: string } }) => {
            operations.push(`delete:${args.where.id}`);
            assert.equal(args.where.id, saved.id);
            return saved;
          },
          findMany: async () => [],
        },
      }) as never,
  );

  await withServer(async (baseUrl) => {
    const create = await fetch(`${baseUrl}/api/v1/webhooks`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "content-type": "application/json",
      },
      body: JSON.stringify({ url: saved.url }),
    });
    assert.equal(create.status, 201);
    assert.deepEqual(await create.json(), {
      data: JSON.parse(JSON.stringify(saved)),
    });

    const remove = await fetch(`${baseUrl}/api/v1/webhooks/${saved.id}`, {
      method: "DELETE",
      headers: authHeaders(),
    });
    assert.equal(remove.status, 204);
    assert.equal(await remove.text(), "");
  });

  assert.deepEqual(operations, [`upsert:${saved.url}`, `delete:${saved.id}`]);
});

test("webhook registration rejects non-HTTPS targets", async () => {
  setPrismaClientFactoryForTests(
    () =>
      ({
        webhook: {
          upsert: async () => {
            throw new Error("upsert must not run for invalid URL");
          },
          findMany: async () => [],
        },
      }) as never,
  );

  await withServer(async (baseUrl) => {
    for (const url of [
      "http://example.test/hook",
      "not-a-url",
      "https://user:pw@example.test/hook",
    ]) {
      const res = await fetch(`${baseUrl}/api/v1/webhooks`, {
        method: "POST",
        headers: {
          ...authHeaders(),
          "content-type": "application/json",
        },
        body: JSON.stringify({ url }),
      });
      assert.equal(res.status, 400, url);
    }
  });
});

test("SSE stream emits one newly published indexer event", async () => {
  useMockLists({});

  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v1/events/stream`, {
      headers: authHeaders(),
    });
    assert.equal(response.status, 200);
    assert.match(
      response.headers.get("content-type") ?? "",
      /^text\/event-stream/,
    );
    assert.ok(response.body);

    const reader = response.body.getReader();
    const decoder = new TextDecoder();

    const first = await reader.read();
    assert.equal(first.done, false);
    assert.match(decoder.decode(first.value), /connected/);

    const event = {
      type: "mint" as const,
      data: { id: "mint-live-1", to: "GABC", amount: "5", ledger: 999 },
    };
    publishIndexerEvent(event);

    let payload = "";
    for (let i = 0; i < 4 && !payload.includes("mint-live-1"); i += 1) {
      const chunk = await reader.read();
      if (chunk.done) break;
      payload += decoder.decode(chunk.value, { stream: true });
    }

    assert.match(payload, /event: mint/);
    assert.match(payload, /mint-live-1/);
    assert.match(payload, /"ledger":999/);

    await reader.cancel();
  });
});

test("read routes return 401 without or with an invalid bearer token", async () => {
  useMockLists({});
  await withServer(async (baseUrl) => {
    for (const route of readRoutes) {
      const missing = await fetch(`${baseUrl}${route}`);
      assert.equal(missing.status, 401, `${route} should require auth`);
      assert.deepEqual(await missing.json(), { error: "Unauthorized" });
    }

    const invalid = await fetch(`${baseUrl}/api/v1/mints`, {
      headers: { authorization: "Bearer not-the-configured-token" },
    });
    assert.equal(invalid.status, 401);
  });
});

test("small lists return { data, nextCursor: null } and stats is unchanged", async () => {
  const mintRows: Row[] = [
    { id: "mint-1", to: "GABC", amount: "100", createdAt: new Date() },
  ];
  const transferRows: Row[] = [
    {
      id: "transfer-1",
      from: "GABC",
      to: "GDEF",
      amount: "50",
      createdAt: new Date(),
    },
  ];
  const burnRows: Row[] = [
    { id: "burn-1", from: "GDEF", amount: "25", createdAt: new Date() },
  ];
  useMockLists({ mints: mintRows, transfers: transferRows, burns: burnRows });

  await withServer(async (baseUrl) => {
    for (const [route, rows] of [
      ["/api/v1/mints", mintRows],
      ["/api/v1/transfers", transferRows],
      ["/api/v1/burns", burnRows],
    ] as const) {
      const res = await fetch(`${baseUrl}${route}`, { headers: authHeaders() });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), {
        data: JSON.parse(JSON.stringify(rows)),
        nextCursor: null,
      });
    }

    const stats = await fetch(`${baseUrl}/api/v1/stats`, {
      headers: authHeaders(),
    });
    assert.equal(stats.status, 200);
    assert.deepEqual(await stats.json(), {
      mintCount: mintRows.length,
      transferCount: transferRows.length,
      burnCount: burnRows.length,
    });
  });
});

test("throwing and non-Error rejections return 500 JSON with one scrubbed log line", async () => {
  const cases = [
    {
      name: "Error",
      factory: () => ({
        mint: {
          findMany: async () => {
            throw new Error("boom");
          },
          count: async () => 0,
        },
        transfer: { findMany: async () => [], count: async () => 0 },
        burn: { findMany: async () => [], count: async () => 0 },
      }),
      forbiddenSubstrings: ["boom", API_TOKEN, "DATABASE_URL"],
    },
    {
      name: "non-Error",
      factory: () => ({
        mint: {
          findMany: async () => {
            throw "connection failed: postgresql://user:pw@host/db with Bearer abc-def-123";
          },
          count: async () => 0,
        },
        transfer: { findMany: async () => [], count: async () => 0 },
        burn: { findMany: async () => [], count: async () => 0 },
      }),
      forbiddenSubstrings: ["pw@host", "abc-def-123", API_TOKEN, "DATABASE_URL"],
    },
  ];

  for (const scenario of cases) {
    setPrismaClientFactoryForTests(scenario.factory as never);

    const { rawLines, records } = await captureStdoutJsonLines(async () => {
      await withServer(async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/v1/mints`, {
          headers: authHeaders(),
        });
        assert.equal(res.status, 500);
        const body = (await res.json()) as Record<string, unknown>;
        assert.deepEqual(body, { error: "internal_error" });
        assert.ok(!JSON.stringify(body).includes("boom"));
      });
    });

    assert.equal(records.length, 1, `${scenario.name}: expected 1 log line`);
    assert.equal(records[0].level, "error");
    assert.equal(records[0].method, "GET");
    assert.equal(records[0].path, "/api/v1/mints");
    for (const needle of scenario.forbiddenSubstrings) {
      assert.ok(
        !rawLines[0].includes(needle),
        `${scenario.name}: log must omit ${needle}`,
      );
    }
  }

  useMockLists({});
});

test("list endpoints default to 50 rows and cap limit at 100", async () => {
  const seenMintsArgs: FindManyArgs[] = [];
  useMockLists({
    mints: makeRows(150, "mint"),
    transfers: makeRows(150, "transfer"),
    burns: makeRows(150, "burn"),
    holders: makeRows(150, "holder"),
    supplyPoints: makeRows(150, "point"),
    seenMintsArgs,
  });

  await withServer(async (baseUrl) => {
    for (const route of paginatedRoutes) {
      const defRes = await fetch(`${baseUrl}${route}`, {
        headers: authHeaders(),
      });
      assert.equal(defRes.status, 200);
      const defBody = (await defRes.json()) as {
        data: Row[];
        nextCursor: string | null;
      };
      assert.equal(defBody.data.length, 50);
      assert.ok(defBody.nextCursor);

      const cappedRes = await fetch(`${baseUrl}${route}?limit=200`, {
        headers: authHeaders(),
      });
      assert.equal(cappedRes.status, 200);
      const cappedBody = (await cappedRes.json()) as {
        data: Row[];
        nextCursor: string | null;
      };
      assert.equal(cappedBody.data.length, 100);
      assert.ok(cappedBody.nextCursor);
    }

    assert.equal(seenMintsArgs[0]?.take, 51);
    assert.deepEqual(seenMintsArgs[0]?.orderBy, [
      { createdAt: "desc" },
      { id: "desc" },
    ]);
  });
});

test("invalid limit, from_ledger, and cursor query params return 400", async () => {
  useMockLists({ mints: makeRows(5, "mint") });

  await withServer(async (baseUrl) => {
    for (const badLimit of ["0", "-5", "abc", "1.5", "NaN"]) {
      for (const route of paginatedRoutes) {
        const res = await fetch(
          `${baseUrl}${route}?limit=${encodeURIComponent(badLimit)}`,
          { headers: authHeaders() },
        );
        assert.equal(res.status, 400, `${route}?limit=${badLimit}`);
      }
    }

    for (const badLedger of ["-1", "abc", "1.5", "NaN"]) {
      for (const route of paginatedRoutes) {
        const res = await fetch(
          `${baseUrl}${route}?from_ledger=${encodeURIComponent(badLedger)}`,
          { headers: authHeaders() },
        );
        assert.equal(res.status, 400, `${route}?from_ledger=${badLedger}`);
        const body = (await res.json()) as { error: string };
        assert.ok(body.error.includes("from_ledger"));
      }
    }

    const badCursor = await fetch(
      `${baseUrl}/api/v1/mints?cursor=nonexistent-cursor-id`,
      { headers: authHeaders() },
    );
    assert.ok(badCursor.status === 400 || badCursor.status === 404);
  });
});

test("callers can walk every row with nextCursor without gaps or duplicates", async () => {
  const mints = makeRows(12, "mint", true);
  useMockLists({ mints });

  await withServer(async (baseUrl) => {
    const collected: Row[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const url = cursor
        ? `${baseUrl}/api/v1/mints?limit=5&cursor=${encodeURIComponent(cursor)}`
        : `${baseUrl}/api/v1/mints?limit=5`;
      const res = await fetch(url, { headers: authHeaders() });
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        data: Row[];
        nextCursor: string | null;
      };
      assert.ok(body.data.length <= 5);
      collected.push(...body.data);
      cursor = body.nextCursor;
      pages += 1;
      assert.ok(pages < 10);
    } while (cursor !== null);

    assert.equal(pages, 3);
    assert.deepEqual(
      collected.map((row) => row.id),
      sortRows(mints).map((row) => row.id),
    );
    assert.equal(new Set(collected.map((row) => row.id)).size, mints.length);
  });
});

test("holders paginates with nextCursor without gaps or duplicates", async () => {
  const base = Date.UTC(2026, 0, 1);
  const holders = Array.from({ length: 8 }, (_, i) => ({
    id: `h-${String(i).padStart(3, "0")}`,
    address: `G-${String(i).padStart(3, "0")}`,
    balance: `${i}000`,
    createdAt: new Date(base + i * 1000),
  }));
  useMockLists({ holders });

  await withServer(async (baseUrl) => {
    const collected: Row[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const url = cursor
        ? `${baseUrl}/api/v1/holders?limit=3&cursor=${encodeURIComponent(cursor)}`
        : `${baseUrl}/api/v1/holders?limit=3`;
      const res = await fetch(url, { headers: authHeaders() });
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        data: Row[];
        nextCursor: string | null;
      };
      assert.ok(body.data.length <= 3);
      collected.push(...body.data);
      cursor = body.nextCursor;
      pages += 1;
      assert.ok(pages < 10);
    } while (cursor !== null);

    assert.equal(pages, 3);
    assert.deepEqual(
      collected.map((row) => row.id),
      sortRows(holders).map((row) => row.id),
    );
    assert.equal(new Set(collected.map((row) => row.id)).size, holders.length);
  });
});

test("rate limiter enforces burst cap on fresh router instances", async () => {
  useMockLists({});
  const prevMax = process.env.INDEXER_RATE_LIMIT_MAX;
  process.env.INDEXER_RATE_LIMIT_MAX = "3";

  try {
    await withServer(async (baseUrl) => {
      const statuses: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        const res = await fetch(`${baseUrl}/api/v1/stats`, {
          headers: authHeaders(),
        });
        statuses.push(res.status);
      }
      assert.ok(statuses.includes(429), `expected 429 in ${statuses.join(",")}`);
    }, createApiRouter());
  } finally {
    if (prevMax === undefined) {
      delete process.env.INDEXER_RATE_LIMIT_MAX;
    } else {
      process.env.INDEXER_RATE_LIMIT_MAX = prevMax;
    }
  }
});