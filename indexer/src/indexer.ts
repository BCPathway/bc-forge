import { rpc as SorobanRpc, xdr, scValToNative } from "@stellar/stellar-sdk";
import { PrismaClient } from "@prisma/client";
import dotenv from "dotenv";
import { publishIndexerEvent } from "./events";
import { applyLedgerEventAggregates, type AggregateStore } from "./aggregates";
import type { LedgerEvent } from "./ledger";
import { logger } from "./lib/logger";
import {
  setIndexedLedger,
  setLatestNetworkLedger,
  timeRpc,
} from "./metrics";
import {
  hasContinuousParentChain,
  reconcileLedgerCursor,
  seedLedgerCheckpoints,
  fetchLedgerRange,
  toLedgerCoordinate,
} from "./cursor";

dotenv.config();

const prisma = new PrismaClient();

const RPC_URL = process.env.RPC_URL || "https://soroban-testnet.stellar.org";
const CONTRACT_ID = process.env.CONTRACT_ID;
const LAG_THRESHOLD = Number.parseInt(
  process.env.INDEXER_LAG_THRESHOLD || "100",
  10,
);

if (!CONTRACT_ID) {
  throw new Error("CONTRACT_ID environment variable is required");
}

const server = new SorobanRpc.Server(RPC_URL);

/**
 * Main indexer loop to fetch and process Soroban events.
 */
export async function runIndexer() {
  logger.info("starting contract indexer", { contractId: CONTRACT_ID });

  // 1. Get the last indexed ledger
  let lastLedger = await prisma.lastIndexedLedger.findUnique({
    where: { id: 1 },
  });
  if (lastLedger) {
    await seedLedgerCheckpoints(prisma, server, lastLedger);
  }
  let startLedger = lastLedger ? lastLedger.ledger + 1 : 1;

  // 2. Continuous loop
  while (true) {
    try {
      const currentLedger = (
        await timeRpc("getLatestLedger", () => server.getLatestLedger())
      ).sequence;

      setLatestNetworkLedger(currentLedger);
      setIndexedLedger(startLedger - 1);
      const lag = Math.max(0, currentLedger - (startLedger - 1));
      if (lag > LAG_THRESHOLD) {
        logger.warn("indexer lag threshold exceeded", {
          alert: "indexer_lag_threshold_exceeded",
          lastIndexedLedger: startLedger - 1,
          latestNetworkLedger: currentLedger,
          lag,
          threshold: LAG_THRESHOLD,
        });
      }

      if (startLedger > currentLedger) {
        // Wait for new ledgers
        await new Promise((resolve) => setTimeout(resolve, 5000));
        continue;
      }

      const endLedger = Math.min(startLedger + 1000, currentLedger);
      logger.info("indexing ledger range", { startLedger, endLedger });

      const ledgerStart = Math.max(1, startLedger - 1);
      const ledgers = await timeRpc("getLedgers", () => fetchLedgerRange(server, ledgerStart, endLedger));
      const coordinates = ledgers
        .filter(
          (ledger) =>
            ledger.sequence >= startLedger && ledger.sequence <= endLedger,
        )
        .map(toLedgerCoordinate);
      const previousCoordinate =
        lastLedger?.ledger === startLedger - 1 && lastLedger.hash
          ? {
              ledger: lastLedger.ledger,
              hash: lastLedger.hash,
              parentHash: lastLedger.parentHash ?? "",
            }
          : ledgers
              .filter((ledger) => ledger.sequence === startLedger - 1)
              .map(toLedgerCoordinate)[0];

      if (
        coordinates.length !== endLedger - startLedger + 1 ||
        !hasContinuousParentChain(coordinates, previousCoordinate)
      ) {
        if (lastLedger) {
          await reconcileLedgerCursor(prisma, server, lastLedger);
          // Resume from the rewound cursor, not the one read before it.
          lastLedger = await prisma.lastIndexedLedger.findUnique({
            where: { id: 1 },
          });
          startLedger = lastLedger ? lastLedger.ledger + 1 : 1;
        }
        throw new Error(
          `Ledger sequence or parent hash mismatch at ${startLedger}`,
        );
      }

      const events = await timeRpc("getEvents", () =>
        fetchWindowEvents(server, startLedger, endLedger, CONTRACT_ID as string),
      );

      for (const event of events) {
        await processEvent(event);
      }

      const latestCoordinate = coordinates[coordinates.length - 1];
      if (!latestCoordinate)
        throw new Error(`No ledger coordinates returned through ${endLedger}`);
      await prisma.$transaction([
        prisma.indexedLedger.createMany({
          data: coordinates,
          skipDuplicates: true,
        }),
        prisma.lastIndexedLedger.upsert({
          where: { id: 1 },
          update: {
            ledger: latestCoordinate.ledger,
            hash: latestCoordinate.hash,
            parentHash: latestCoordinate.parentHash,
          },
          create: { id: 1, ...latestCoordinate },
        }),
      ]);
      lastLedger = { id: 1, ...latestCoordinate };

      startLedger = endLedger + 1;
      setIndexedLedger(endLedger);

      // Small delay to avoid hammering the RPC
      await new Promise((resolve) => setTimeout(resolve, 1000));
    } catch (error) {
      logger.error("indexer ingestion error", {
        error: error instanceof Error ? error.message : String(error),
      });
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }
}

/**
 * Fetch all contract events in `[startLedger, endLedger]` by following
 * Soroban RPC `cursor` pagination until the window is exhausted (#1567).
 */
export async function fetchWindowEvents(
  server: Pick<SorobanRpc.Server, "getEvents">,
  startLedger: number,
  endLedger: number,
  contractId: string,
): Promise<SorobanRpc.Api.EventResponse[]> {
  const filters: SorobanRpc.Api.EventFilter[] = [
    {
      type: "contract",
      contractIds: [contractId],
    },
  ];

  const collected: SorobanRpc.Api.EventResponse[] = [];
  let cursor: string | undefined;

  while (true) {
    const response = await server.getEvents(
      cursor ? { cursor, filters } : { startLedger, endLedger, filters },
    );

    const pageEvents = response.events ?? [];
    for (const event of pageEvents) {
      if (event.ledger > endLedger) {
        return collected;
      }
      collected.push(event);
    }

    if (
      pageEvents.length === 0 ||
      !response.cursor ||
      response.cursor === cursor
    ) {
      break;
    }
    cursor = response.cursor;
  }

  return collected;
}

function resolveEventId(event: SorobanRpc.Api.EventResponse): string {
  const id = (event as { id?: unknown }).id;
  if (typeof id === "string" && id.length > 0) {
    return id;
  }
  return event.txHash;
}

/**
 * Resolve the ledger close time for an event, falling back to the current
 * time when the RPC response does not carry a parseable `ledgerClosedAt`.
 */
function ledgerCloseTime(event: SorobanRpc.Api.EventResponse): Date {
  const closedAt = (event as { ledgerClosedAt?: unknown }).ledgerClosedAt;
  if (typeof closedAt === "string") {
    const parsed = new Date(closedAt);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return new Date();
}

/**
 * Date event rows by ledger close time, so time-range filters and daily
 * rollups follow the chain rather than the moment of ingestion.
 */
function eventTimeFields(event: SorobanRpc.Api.EventResponse): {
  createdAt?: Date;
} {
  return (event as { ledgerClosedAt?: unknown }).ledgerClosedAt
    ? { createdAt: ledgerCloseTime(event) }
    : {};
}

/**
 * Persist an event row and its derived holder/supply aggregates in a single
 * transaction so a re-index cannot apply an event twice.
 */
async function persistEventRow(
  client: PrismaClient,
  model: "mint" | "transfer" | "burn",
  data: Record<string, unknown>,
  ledgerEvent: LedgerEvent,
  event: SorobanRpc.Api.EventResponse,
  newSupply?: string,
): Promise<unknown> {
  const run = async (
    tx: AggregateStore &
      Record<
        string,
        {
          create: (args: { data: Record<string, unknown> }) => Promise<unknown>;
        }
      >,
  ) => {
    const created = await (tx as any)[model].create({
      data: { ...data, ...eventTimeFields(event) },
    });
    if (typeof (tx as AggregateStore).holder?.upsert === "function") {
      await applyLedgerEventAggregates(
        tx as unknown as AggregateStore,
        ledgerEvent,
        {
          ledger: event.ledger,
          txHash: event.txHash,
          timestamp: ledgerCloseTime(event),
          newSupply,
        },
      );
    }
    return created;
  };
  const transactional = client as PrismaClient & {
    $transaction?: <T>(fn: (tx: PrismaClient) => Promise<T>) => Promise<T>;
  };
  if (typeof transactional.$transaction === "function") {
    return transactional.$transaction((tx) => run(tx as never));
  }
  return run(client as never);
}

type IndexedEventModel =
  | "vaultDeposit"
  | "vaultWithdrawal"
  | "vaultClaim"
  | "wrapperUpdate"
  | "vestingClaim"
  | "splitDistribution"
  | "splitFailure";

/**
 * Stringify a decoded Soroban value. Amounts and ids arrive as bigint.
 */
function scValString(value: unknown): string {
  if (value === null || value === undefined) {
    throw new Error("missing event field");
  }
  return typeof value === "bigint" ? value.toString() : String(value);
}

/**
 * Persist a non-token event row. These families do not change holder or
 * supply aggregates. A duplicate `eventId` is rejected by the unique index.
 */
async function persistIndexedRow(
  client: PrismaClient,
  model: IndexedEventModel,
  data: Record<string, unknown>,
): Promise<unknown> {
  const delegate = (
    client as unknown as Record<
      IndexedEventModel,
      { create: (args: { data: Record<string, unknown> }) => Promise<unknown> }
    >
  )[model];
  return delegate.create({ data });
}

export async function processEvent(
  event: SorobanRpc.Api.EventResponse,
  database: PrismaClient = prisma,
) {
  if (!event.topic || event.topic.length === 0) return;
  const topic = scValToNative(event.topic[0] as any);
  const data = event.value as any;

  const eventId = resolveEventId(event);

  try {
    // Event schema version (#924): as of schema version 1, every token event
    // data tuple ends with a trailing `version: u32` field (currently 1).
    // This parser reads fixed indices only, so appended fields do not shift
    // the positions below and decoding `version` here is not required.
    // FOLLOW-UP: if a future schema version adds, removes, or reorders
    // fields, switch on the trailing `version` in these cases before
    // interpreting the other elements.
    switch (topic) {
      case "mint": {
        const decoded = scValToNative(data as any);
        // (admin, to, amount, new_balance, new_supply, version)
        const ledgerEvent: LedgerEvent = {
          type: "mint",
          to: decoded[1],
          amount: decoded[2].toString(),
        };
        const row = await persistEventRow(
          database,
          "mint",
          {
            eventId,
            to: decoded[1],
            amount: decoded[2].toString(),
            ledger: event.ledger,
            txHash: event.txHash,
          },
          ledgerEvent,
          event,
          decoded[4]?.toString(),
        );
        publishIndexerEvent({
          type: "mint",
          data: row as unknown as Record<string, unknown>,
        });
        break;
      }
      case "burn": {
        const decoded = scValToNative(data as any);
        // (from, amount, new_balance, new_supply, version)
        const ledgerEvent: LedgerEvent = {
          type: "burn",
          from: decoded[0],
          amount: decoded[1].toString(),
        };
        const row = await persistEventRow(
          database,
          "burn",
          {
            eventId,
            from: decoded[0],
            amount: decoded[1].toString(),
            ledger: event.ledger,
            txHash: event.txHash,
          },
          ledgerEvent,
          event,
          decoded[3]?.toString(),
        );
        publishIndexerEvent({
          type: "burn",
          data: row as unknown as Record<string, unknown>,
        });
        break;
      }
      case "xfer": {
        const decoded = scValToNative(data as any);
        // (from, to, amount, version)
        const ledgerEvent: LedgerEvent = {
          type: "transfer",
          from: decoded[0],
          to: decoded[1],
          amount: decoded[2].toString(),
        };
        const row = await persistEventRow(
          database,
          "transfer",
          {
            eventId,
            from: decoded[0],
            to: decoded[1],
            amount: decoded[2].toString(),
            ledger: event.ledger,
            txHash: event.txHash,
          },
          ledgerEvent,
          event,
        );
        publishIndexerEvent({
          type: "transfer",
          data: row as unknown as Record<string, unknown>,
        });
        break;
      }
      case "xfer_frm": {
        const decoded = scValToNative(data as any);
        // (spender, from, to, amount, remaining_allowance, version)
        const ledgerEvent: LedgerEvent = {
          type: "transfer",
          from: decoded[1],
          to: decoded[2],
          amount: decoded[3].toString(),
        };
        const row = await persistEventRow(
          database,
          "transfer",
          {
            eventId,
            from: decoded[1],
            to: decoded[2],
            amount: decoded[3].toString(),
            ledger: event.ledger,
            txHash: event.txHash,
          },
          ledgerEvent,
          event,
        );
        publishIndexerEvent({
          type: "transfer",
          data: row as unknown as Record<string, unknown>,
        });
        break;
      }
      case "deposit": {
        const decoded = scValToNative(data as any);
        // yield_vault `deposit`: (caller, assets, shares)
        // wrapper `deposit`: (caller, assets, shares, version)
        const row = await persistIndexedRow(database, "vaultDeposit", {
          eventId,
          caller: scValString(decoded[0]),
          assets: scValString(decoded[1]),
          shares: scValString(decoded[2]),
          ledger: event.ledger,
          txHash: event.txHash,
          ...eventTimeFields(event),
        });
        publishIndexerEvent({
          type: "vaultDeposit",
          data: row as unknown as Record<string, unknown>,
        });
        break;
      }
      case "wrap": {
        const decoded = scValToNative(data as any);
        // wrapper `wrap`: (caller, amount, wrapped_amount)
        const row = await persistIndexedRow(database, "wrapperUpdate", {
          eventId,
          kind: "wrap",
          caller: scValString(decoded[0]),
          amount: scValString(decoded[1]),
          resultAmount: scValString(decoded[2]),
          ledger: event.ledger,
          txHash: event.txHash,
          ...eventTimeFields(event),
        });
        publishIndexerEvent({
          type: "wrapperUpdate",
          data: row as unknown as Record<string, unknown>,
        });
        break;
      }
      case "unwrap": {
        const decoded = scValToNative(data as any);
        // wrapper `unwrap`: (caller, wrapped_amount, underlying_amount)
        const row = await persistIndexedRow(database, "wrapperUpdate", {
          eventId,
          kind: "unwrap",
          caller: scValString(decoded[0]),
          amount: scValString(decoded[1]),
          resultAmount: scValString(decoded[2]),
          ledger: event.ledger,
          txHash: event.txHash,
          ...eventTimeFields(event),
        });
        publishIndexerEvent({
          type: "wrapperUpdate",
          data: row as unknown as Record<string, unknown>,
        });
        break;
      }
      case "v_create":
      case "v_topup":
      case "v_revoke":
      case "v_trans": {
        const decoded = scValToNative(data as any);
        // Minimal vesting schedule lifecycle projection (#40): publish decoded event.
        const row = await persistIndexedRow(database as any, "vestingScheduleEvent" as any, {
          eventType: topic,
          scheduleId: scValString(decoded[0]),
          contractId: (event as any).contractId?.toString?.() ?? null,
          payload: JSON.stringify(decoded, (_k, v) => typeof v === "bigint" ? v.toString() : v),
          ledger: event.ledger,
          txHash: event.txHash,
        }).catch(() => null);
        publishIndexerEvent({
          type: "vestingSchedule",
          data: (row ?? { eventType: topic, scheduleId: scValString(decoded[0]), ledger: event.ledger, txHash: event.txHash }) as any,
        });
        break;
      }
      case "miles_set":
      case "miles_can": {
        const decoded = scValToNative(data as any);
        // Minimal vesting milestone lifecycle projection (#41).
        const row = await persistIndexedRow(database as any, "vestingMilestoneEvent" as any, {
          eventType: topic,
          scheduleId: scValString(decoded[0]),
          contractId: (event as any).contractId?.toString?.() ?? null,
          amount: decoded[1] !== undefined ? scValString(decoded[1]) : null,
          ledger: event.ledger,
          txHash: event.txHash,
        }).catch(() => null);
        publishIndexerEvent({
          type: "vestingMilestone",
          data: (row ?? { eventType: topic, scheduleId: scValString(decoded[0]), ledger: event.ledger, txHash: event.txHash }) as any,
        });
        break;
      }
      case "v_rel": {
        const decoded = scValToNative(data as any);
        // vesting `v_rel`: (beneficiary, amount)
        const row = await persistIndexedRow(database, "vestingClaim", {
          eventId,
          beneficiary: scValString(decoded[0]),
          amount: scValString(decoded[1]),
          ledger: event.ledger,
          txHash: event.txHash,
          ...eventTimeFields(event),
        });
        publishIndexerEvent({
          type: "vestingClaim",
          data: row as unknown as Record<string, unknown>,
        });
        break;
      }
      case "pyo_succ": {
        const decoded = scValToNative(data as any);
        // split `pyo_succ` data: (invoice_id, recipient, amount)
        const row = await persistIndexedRow(database, "splitDistribution", {
          eventId,
          invoiceId: scValString(decoded[0]),
          recipient: scValString(decoded[1]),
          amount: scValString(decoded[2]),
          ledger: event.ledger,
          txHash: event.txHash,
          ...eventTimeFields(event),
        });
        publishIndexerEvent({
          type: "splitDistribution",
          data: row as unknown as Record<string, unknown>,
        });
        await (database as any).splitFailure?.updateMany?.({
          where: {
            invoiceId: scValString(decoded[0]),
            recipient: scValString(decoded[1]),
            resolved: false,
          },
          data: { resolved: true },
        });
        break;
      }
      case "withdraw":
      case "withdrw": {
        const decoded = scValToNative(data as any);
        const row = await persistIndexedRow(database, "vaultWithdrawal", {
          eventId,
          caller: scValString(decoded[0]),
          shares: scValString(decoded[1]),
          assets: scValString(decoded[2]),
          ledger: event.ledger,
          txHash: event.txHash,
          ...eventTimeFields(event),
        });
        publishIndexerEvent({
          type: "vaultWithdraw",
          data: row as unknown as Record<string, unknown>,
        });
        break;
      }
      case "v_claim":
      case "w_claim": {
        const decoded = scValToNative(data as any);
        const row = await persistIndexedRow(database, "vaultClaim", {
          eventId,
          caller: scValString(decoded[0]),
          amount: scValString(decoded[2]),
          ledger: event.ledger,
          txHash: event.txHash,
          ...eventTimeFields(event),
        });
        publishIndexerEvent({
          type: "vaultClaim",
          data: row as unknown as Record<string, unknown>,
        });
        break;
      }
      case "pyo_fail": {
        const decoded = scValToNative(data as any);
        const invoiceId = scValString(decoded[0]);
        const recipient = scValString(decoded[1]);
        const amount = scValString(decoded[2]);
        const retryCount = Number(decoded[3] ?? 0);
        const delegate = (database as any).splitFailure;
        const row = await delegate.upsert({
          where: { eventId },
          update: { retryCount, resolved: false },
          create: {
            eventId,
            invoiceId,
            recipient,
            amount,
            retryCount,
            resolved: false,
            ledger: event.ledger,
            txHash: event.txHash,
            ...eventTimeFields(event),
          },
        });
        publishIndexerEvent({
          type: "splitFailure",
          data: row as unknown as Record<string, unknown>,
        });
        break;
      }
      case "acc_frz": {
        const decoded = scValToNative(data as any);
        // (caller, account, version)
        const address = scValString(decoded[1]);
        const delegate = (database as any).frozenAccount;
        const row = await delegate.upsert({
          where: { address },
          update: { ledger: event.ledger, freezeTxHash: event.txHash },
          create: {
            address,
            ledger: event.ledger,
            freezeTxHash: event.txHash,
          },
        });
        publishIndexerEvent({
          type: "frozenAccount",
          data: row as unknown as Record<string, unknown>,
        });
        break;
      }
      case "acc_unfrz": {
        const decoded = scValToNative(data as any);
        // (caller, account, version)
        const address = scValString(decoded[1]);
        await (database as any).frozenAccount.deleteMany({
          where: { address },
        });
        publishIndexerEvent({
          type: "frozenAccount",
          data: { address, frozen: false },
        });
        break;
      }
    }
  } catch (err: any) {
    // Unique constraint violation might happen if we re-index a ledger
    if (err.code !== "P2002") {
      logger.error("event processing error", {
        topic,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
