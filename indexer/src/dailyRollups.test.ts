import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { computeDailyRollups } from "./dailyRollups";
import { setPrismaClientFactoryForTests } from "./lib/prisma";

afterEach(() => setPrismaClientFactoryForTests());

type Row = Record<string, any>;

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, c]: [string, any]) => {
    if (c.gt !== undefined && !(row[key] > c.gt)) return false;
    if (c.gte !== undefined && !(row[key] >= c.gte)) return false;
    if (c.lt !== undefined && !(row[key] < c.lt)) return false;
    return true;
  });
}

function table(rows: Row[]) {
  const sorted = (where: Row | undefined, orderBy: any) => {
    const found = rows.filter((row) => matches(row, where));
    const first = [orderBy].flat()[0];
    if (!first) return found;
    const [key, dir] = Object.entries(first)[0]!;
    return found.sort((a, b) => (a[key] - b[key]) * (dir === "desc" ? -1 : 1));
  };
  return {
    findMany: async (args: Row) => sorted(args.where, args.orderBy),
    findFirst: async (args: Row) => sorted(args.where, args.orderBy)[0] ?? null,
    upsert: async ({ where, update, create }: any) => {
      const row = rows.find((r) => r.day.getTime() === where.day.getTime());
      if (row) Object.assign(row, update);
      else rows.push(create);
    },
  };
}

test("rolls up finished UTC days and recomputes a day that gains late events", async () => {
  const mints: Row[] = [
    { to: "A", ledger: 1, createdAt: new Date("2026-01-01T23:59:00Z") },
  ];
  const transfers: Row[] = [];
  const users: Row[] = [];
  const supplies: Row[] = [];
  const cursor = { ledger: 1 };
  const empty = () => table([]);
  setPrismaClientFactoryForTests(
    () =>
      ({
        mint: table(mints),
        transfer: table(transfers),
        burn: empty(),
        vaultDeposit: empty(),
        vaultWithdrawal: empty(),
        vaultClaim: empty(),
        wrapperUpdate: empty(),
        vestingClaim: empty(),
        supplyPoint: table([
          {
            supply: "10",
            ledger: 1,
            timestamp: new Date("2026-01-01T23:59:00Z"),
          },
        ]),
        lastIndexedLedger: { findUnique: async () => cursor },
        dailyActiveUsers: table(users),
        dailySupplySnapshot: table(supplies),
      }) as never,
  );

  const now = new Date("2026-01-03T12:00:00Z");
  await computeDailyRollups(now);
  const summary = () =>
    [...users]
      .sort((a, b) => a.day - b.day)
      .map((row) => [row.day.toISOString().slice(0, 10), row.activeUsers]);
  assert.deepEqual(summary(), [
    ["2026-01-01", 1],
    ["2026-01-02", 0],
  ]);
  assert.deepEqual(
    supplies.map((row) => row.supply),
    ["10", "10"],
  );

  transfers.push({
    from: "A",
    to: "B",
    ledger: 5,
    createdAt: new Date("2026-01-01T23:59:30Z"),
  });
  cursor.ledger = 5;
  await computeDailyRollups(now);
  assert.deepEqual(summary()[0], ["2026-01-01", 2]);
});
