// SPDX-License-Identifier: MIT
import { rpc, scValToNative } from "@stellar/stellar-sdk";
import chalk from "chalk";
import { Command } from "commander";
import { addNetworkOptions, explicitNetworkOverrides } from "../network.js";
import { getClientConfig } from "../utils/config.js";
import logger from "../utils/logger.js";

const PAGE_SIZE = 100;
/** Without --from-ledger, start about ten minutes back. */
const DEFAULT_LOOKBACK_LEDGERS = 120;

export interface ContractEvent {
  ledger: number;
  closedAt: string;
  txHash: string;
  topics: unknown[];
  value: unknown;
}

export type EventSource = Pick<rpc.Server, "getEvents" | "getLatestLedger">;

export interface TailOptions {
  contractId: string;
  topic?: string;
  fromLedger?: number;
  follow: boolean;
  intervalMs?: number;
  signal?: AbortSignal;
  onEvent: (event: ContractEvent) => void;
  onError?: (error: unknown) => void;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
  });
}

/**
 * Print contract events from a starting ledger and, with `follow`, keep
 * polling for new ones until aborted.
 */
export async function tailEvents(
  server: EventSource,
  options: TailOptions,
): Promise<void> {
  const filters = [
    { type: "contract" as const, contractIds: [options.contractId] },
  ];
  const startLedger =
    options.fromLedger ??
    Math.max(
      1,
      (await server.getLatestLedger()).sequence - DEFAULT_LOOKBACK_LEDGERS,
    );
  let cursor: string | undefined;
  let connected = false;

  while (!options.signal?.aborted) {
    let caughtUp = true;
    try {
      const response = await server.getEvents(
        cursor
          ? { filters, cursor, limit: PAGE_SIZE }
          : { filters, startLedger, limit: PAGE_SIZE },
      );
      connected = true;
      for (const event of response.events) {
        const topics = event.topic.map((topic) => scValToNative(topic));
        if (options.topic && String(topics[0]) !== options.topic) continue;
        options.onEvent({
          ledger: event.ledger,
          closedAt: event.ledgerClosedAt,
          txHash: event.txHash,
          topics,
          value: scValToNative(event.value),
        });
      }
      const moved = response.cursor !== cursor;
      cursor = response.cursor || cursor;
      caughtUp = response.events.length < PAGE_SIZE || !moved;
    } catch (error) {
      // A bad contract id or ledger fails at once; later blips are retried.
      if (!connected || !options.follow) throw error;
      options.onError?.(error);
    }
    if (!caughtUp) continue;
    if (!options.follow) return;
    await sleep(options.intervalMs ?? 5000, options.signal);
  }
}

export function formatEvent(event: ContractEvent): string {
  const show = (value: unknown) =>
    JSON.stringify(value, (_key, item) =>
      typeof item === "bigint" ? item.toString() : item,
    );
  const [name, ...rest] = event.topics;
  return [
    chalk.gray(`${event.closedAt} #${event.ledger}`),
    chalk.cyan.bold(String(name)),
    ...rest.map((topic) => chalk.yellow(show(topic))),
    chalk.green(show(event.value)),
    chalk.gray(event.txHash),
  ].join(" ");
}

function positiveInteger(flag: string): (value: string) => number {
  return (value) => {
    const parsed = Number(value);
    if (!/^\d+$/.test(value) || parsed < 1) {
      throw new Error(`Invalid ${flag} "${value}": expected a positive integer`);
    }
    return parsed;
  };
}

export function createEventsCommand(): Command {
  const cmd = new Command("events")
    .description("Show or stream the events emitted by a contract")
    .requiredOption("--contract <id>", "Contract ID")
    .option("--tail", "Keep streaming new events until interrupted")
    .option("--topic <name>", "Only events whose first topic matches")
    .option(
      "--from-ledger <ledger>",
      "First ledger to read",
      positiveInteger("--from-ledger"),
    )
    .option(
      "--interval <ms>",
      "Polling interval",
      positiveInteger("--interval"),
      5000,
    )
    .option("--json", "Print one JSON object per event");

  addNetworkOptions(cmd);

  cmd.action(async (options, command: Command) => {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    try {
      const config = getClientConfig(explicitNetworkOverrides(command));
      const server = new rpc.Server(config.rpcUrl, {
        allowHttp: config.rpcUrl.startsWith("http://"),
      });
      await tailEvents(server, {
        contractId: options.contract,
        topic: options.topic,
        fromLedger: options.fromLedger,
        follow: Boolean(options.tail),
        intervalMs: options.interval,
        signal: controller.signal,
        onEvent: (event) => {
          const line = options.json
            ? JSON.stringify(event, (_key, item) =>
                typeof item === "bigint" ? item.toString() : item,
              )
            : formatEvent(event);
          process.stdout.write(`${line}\n`);
        },
        onError: (error) =>
          logger.warn(
            `RPC request failed, retrying: ${error instanceof Error ? error.message : String(error)}`,
          ),
      });
    } catch (err: any) {
      logger.error(err?.message ?? String(err));
      process.exitCode = 1;
    } finally {
      process.removeListener("SIGINT", stop);
    }
  });

  return cmd;
}
