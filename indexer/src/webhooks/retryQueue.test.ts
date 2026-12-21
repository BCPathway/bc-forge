import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { backoffDelayMs, processDueWebhookDeliveries } from "./retryQueue";
import {
  deliverIndexerEventToWebhooks,
  setWebhookFetchForTests,
} from "../events";
import { setPrismaClientFactoryForTests } from "../lib/prisma";

afterEach(() => {
  setWebhookFetchForTests();
  setPrismaClientFactoryForTests();
});

type Delivery = Record<string, any>;

function useQueue(rows: Delivery[]) {
  setPrismaClientFactoryForTests(
    () =>
      ({
        webhook: {
          findMany: async () => [
            { id: "hook-1", url: "https://hooks.example.test/a" },
          ],
        },
        webhookDelivery: {
          create: async ({ data }: { data: Delivery }) => {
            rows.push({ id: String(rows.length + 1), ...data });
          },
          findMany: async () =>
            rows
              .filter((row) => row.status === "pending")
              .map((row) => ({
                ...row,
                webhook: { url: "https://hooks.example.test/a" },
              })),
          update: async ({ where, data }: any) => {
            Object.assign(
              rows.find((row) => row.id === where.id)!,
              data,
            );
          },
          delete: async ({ where }: any) => {
            rows.splice(
              rows.findIndex((row) => row.id === where.id),
              1,
            );
          },
        },
      }) as never,
  );
}

const respond = (status: number) => async () => new Response(null, { status });
const event = { type: "mint" as const, data: { id: "mint-1" } };

test("a 5xx delivery is queued, then dead-lettered after five attempts", async () => {
  const rows: Delivery[] = [];
  useQueue(rows);
  setWebhookFetchForTests(respond(503));
  await deliverIndexerEventToWebhooks(event);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.attempts, 2);
  assert.equal(rows[0]!.status, "pending");

  for (let i = 0; i < 3; i += 1) {
    await processDueWebhookDeliveries(respond(503));
  }
  assert.equal(rows[0]!.attempts, 5);
  assert.equal(rows[0]!.status, "dead");
  assert.equal(rows[0]!.lastError, "HTTP 503");
});

test("a permanent 4xx is dead-lettered without scheduling retries", async () => {
  const rows: Delivery[] = [];
  useQueue(rows);
  setWebhookFetchForTests(respond(404));
  await deliverIndexerEventToWebhooks(event);
  assert.equal(rows[0]!.status, "dead");
});

test("a queued delivery is removed once it succeeds", async () => {
  const rows: Delivery[] = [];
  useQueue(rows);
  setWebhookFetchForTests(respond(500));
  await deliverIndexerEventToWebhooks(event);
  await processDueWebhookDeliveries(respond(204));
  assert.equal(rows.length, 0);
});

test("backoff doubles between attempts", () => {
  assert.deepEqual([2, 3, 4].map(backoffDelayMs), [30_000, 60_000, 120_000]);
});
