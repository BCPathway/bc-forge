import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import {
  metricsHandler,
  resetMetricsForTests,
  setIndexedLedger,
  setLatestNetworkLedger,
  timeRpc,
} from "./metrics";
import { publishIndexerEvent } from "./events";
import { setPrismaClientFactoryForTests } from "./lib/prisma";

test("/metrics exposes lag, processed events and RPC latency", async () => {
  resetMetricsForTests();
  setPrismaClientFactoryForTests(
    () => ({ webhook: { findMany: async () => [] } }) as never,
  );
  setLatestNetworkLedger(120);
  setIndexedLedger(100);
  publishIndexerEvent({ type: "mint", data: {} });
  await timeRpc("getEvents", async () => null);
  await assert.rejects(
    timeRpc("getEvents", async () => {
      throw new Error("rpc down");
    }),
  );

  const app = express();
  app.get("/metrics", (req, res) => void metricsHandler(req, res));
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/metrics`);
    const body = await res.text();
    assert.match(res.headers.get("content-type") ?? "", /^text\/plain/);
    assert.match(body, /^bc_forge_indexer_ledger_lag 20$/m);
    assert.match(
      body,
      /^bc_forge_indexer_events_processed_total\{type="mint"\} 1$/m,
    );
    assert.match(
      body,
      /^bc_forge_indexer_rpc_latency_seconds_count\{method="getEvents"\} 2$/m,
    );
    assert.match(
      body,
      /^bc_forge_indexer_rpc_errors_total\{method="getEvents"\} 1$/m,
    );
  } finally {
    server.close();
    setPrismaClientFactoryForTests();
  }
});
