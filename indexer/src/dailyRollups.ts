import cron from "node-cron";
import { getPrismaClient } from "./lib/prisma";
import { logger } from "./lib/logger";
import { fromBigInt, toBigInt } from "./ledger";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Event tables and the address columns that count towards daily activity. */
const ACTIVITY_SOURCES = [
  ["mint", ["to"]],
  ["transfer", ["from", "to"]],
  ["burn", ["from"]],
  ["vaultDeposit", ["caller"]],
  ["vaultWithdrawal", ["caller"]],
  ["vaultClaim", ["caller"]],
  ["wrapperUpdate", ["caller"]],
  ["vestingClaim", ["beneficiary"]],
] as const;

export function startOfUtcDay(date: Date): Date {
  return new Date(Math.floor(date.getTime() / DAY_MS) * DAY_MS);
}

async function earliestEvent(
  db: any,
  where?: Record<string, unknown>,
): Promise<Date | undefined> {
  const rows = await Promise.all(
    ACTIVITY_SOURCES.map(([model]) =>
      db[model].findFirst({ where, orderBy: { createdAt: "asc" } }),
    ),
  );
  const times = rows.filter(Boolean).map((row) => row.createdAt.getTime());
  return times.length ? new Date(Math.min(...times)) : undefined;
}

async function rollUpDay(db: any, day: Date, ledger: number): Promise<void> {
  const next = new Date(day.getTime() + DAY_MS);
  const addresses = new Set<string>();
  for (const [model, fields] of ACTIVITY_SOURCES) {
    const rows: Array<Record<string, string>> = await db[model].findMany({
      where: { createdAt: { gte: day, lt: next } },
      select: Object.fromEntries(fields.map((field) => [field, true])),
    });
    for (const row of rows) {
      for (const field of fields) addresses.add(row[field]!);
    }
  }

  const point = await db.supplyPoint.findFirst({
    where: { timestamp: { lt: next } },
    orderBy: [{ ledger: "desc" }, { createdAt: "desc" }],
  });
  const supply = point ? fromBigInt(toBigInt(point.supply)) : "0";

  const users = { activeUsers: addresses.size, ledger };
  await db.dailyActiveUsers.upsert({
    where: { day },
    update: users,
    create: { day, ...users },
  });
  await db.dailySupplySnapshot.upsert({
    where: { day },
    update: { supply, ledger },
    create: { day, supply, ledger },
  });
}

/**
 * Store a summary for every finished UTC day that is missing or that gained
 * events since it was computed (for example while the indexer was catching up).
 * Each row remembers the indexed ledger it was computed at.
 */
export async function computeDailyRollups(
  now: Date = new Date(),
): Promise<void> {
  const db = getPrismaClient() as any;
  const cursor = await db.lastIndexedLedger.findUnique({ where: { id: 1 } });
  const ledger: number = cursor?.ledger ?? 0;

  const last = await db.dailyActiveUsers.findFirst({
    orderBy: { day: "desc" },
  });
  let from: Date | undefined;
  if (!last) {
    from = await earliestEvent(db);
  } else {
    const newest = await db.dailyActiveUsers.findFirst({
      orderBy: { ledger: "desc" },
    });
    const late = await earliestEvent(db, { ledger: { gt: newest.ledger } });
    const following = last.day.getTime() + DAY_MS;
    from = new Date(Math.min(following, late?.getTime() ?? following));
  }
  if (!from) return;

  const today = startOfUtcDay(now).getTime();
  for (let t = startOfUtcDay(from).getTime(); t < today; t += DAY_MS) {
    await rollUpDay(db, new Date(t), ledger);
  }
}

/** Run once at startup, then hourly. Returns a stop function. */
export function startDailyRollupJob(): () => void {
  let running = false;
  const run = () => {
    if (running) return;
    running = true;
    void computeDailyRollups()
      .catch((error: unknown) => {
        logger.error("daily rollup failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        running = false;
      });
  };
  run();
  const task = cron.schedule("5 * * * *", run);
  return () => task.stop();
}
