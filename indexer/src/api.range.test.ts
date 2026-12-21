import test, { after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { createApiRouter } from "./api";
import { setPrismaClientFactoryForTests } from "./lib/prisma";

process.env.INDEXER_API_TOKEN = "range-test-token";

const seen: any[] = [];
setPrismaClientFactoryForTests(
  () =>
    ({
      mint: {
        findMany: async (args: unknown) => {
          seen.push(args);
          return [];
        },
      },
      holder: { findMany: async () => [] },
      dailyActiveUsers: {
        findMany: async () => [
          { day: new Date("2026-01-02"), activeUsers: 3, ledger: 9 },
        ],
      },
      dailySupplySnapshot: {
        findMany: async () => [
          { day: new Date("2026-01-02"), supply: "100", ledger: 9 },
        ],
      },
    }) as never,
);

const app = express();
app.use("/api/v1", createApiRouter());
const server = app.listen(0);
after(() => {
  server.close();
  setPrismaClientFactoryForTests();
});

async function get(path: string) {
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
    headers: { authorization: "Bearer range-test-token" },
  });
  return { status: res.status, body: (await res.json()) as any };
}

test("ledger and time bounds reach the query and limit is capped", async () => {
  const res = await get(
    "/mints?from_ledger=5&to_ledger=9&start_time=2026-01-01T00:00:00Z&end_time=2026-01-02T00:00:00Z&limit=5000",
  );
  assert.equal(res.status, 200);
  assert.equal(seen[0].take, 101);
  assert.deepEqual(seen[0].where, {
    AND: [
      { ledger: { gte: 5 } },
      { ledger: { lte: 9 } },
      {
        createdAt: {
          gte: new Date("2026-01-01T00:00:00Z"),
          lte: new Date("2026-01-02T00:00:00Z"),
        },
      },
    ],
  });
});

test("invalid ranges are rejected", async () => {
  for (const query of [
    "/mints?to_ledger=-1",
    "/mints?to_ledger=99999999999",
    "/mints?from_ledger=9&to_ledger=5",
    "/mints?start_time=yesterday",
    "/mints?start_time=2026-01-02T00:00:00Z&end_time=2026-01-01T00:00:00Z",
    "/holders?start_time=2026-01-01T00:00:00Z",
    "/analytics/daily?from=2026-13-01",
  ]) {
    assert.equal((await get(query)).status, 400, query);
  }
});

test("daily analytics joins supply and active users by day", async () => {
  const res = await get("/analytics/daily");
  assert.deepEqual(res.body.data, [
    { date: "2026-01-02", activeUsers: 3, totalSupply: "100" },
  ]);
});
