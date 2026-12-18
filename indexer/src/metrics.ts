import type { Request, Response } from "express";
import {
  collectDefaultMetrics,
  Counter,
  Gauge,
  Histogram,
  Registry,
} from "prom-client";

let latestNetworkLedger = 0;
let indexedLedger: number | undefined;

export const registry = new Registry();
collectDefaultMetrics({ register: registry });

new Gauge({
  name: "bc_forge_indexer_ledger_lag",
  help: "Latest on-chain ledger minus the last indexed ledger",
  registers: [registry],
  collect() {
    if (indexedLedger !== undefined) {
      this.set(Math.max(0, latestNetworkLedger - indexedLedger));
    }
  },
});

export const eventsProcessed = new Counter({
  name: "bc_forge_indexer_events_processed_total",
  help: "Events persisted by the indexer",
  labelNames: ["type"],
  registers: [registry],
});

const rpcLatency = new Histogram({
  name: "bc_forge_indexer_rpc_latency_seconds",
  help: "Soroban RPC request duration",
  labelNames: ["method"],
  registers: [registry],
});

const rpcErrors = new Counter({
  name: "bc_forge_indexer_rpc_errors_total",
  help: "Soroban RPC requests that failed",
  labelNames: ["method"],
  registers: [registry],
});

/** Time one RPC request and count it if it fails. */
export async function timeRpc<T>(
  method: string,
  request: () => Promise<T>,
): Promise<T> {
  const stop = rpcLatency.startTimer({ method });
  try {
    return await request();
  } catch (error) {
    rpcErrors.inc({ method });
    throw error;
  } finally {
    stop();
  }
}

export async function metricsHandler(
  _req: Request,
  res: Response,
): Promise<void> {
  res.set("content-type", registry.contentType);
  res.end(await registry.metrics());
}

export function setLatestNetworkLedger(ledger: number): void {
  latestNetworkLedger = ledger;
}

export function getLatestNetworkLedger(): number {
  return latestNetworkLedger;
}

export function setIndexedLedger(ledger: number): void {
  indexedLedger = ledger;
}

export function resetMetricsForTests(): void {
  latestNetworkLedger = 0;
  indexedLedger = undefined;
  registry.resetMetrics();
}
