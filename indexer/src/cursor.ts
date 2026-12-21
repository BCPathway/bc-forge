import type { PrismaClient, IndexedLedger } from "@prisma/client";
import type { rpc as SorobanRpc } from "@stellar/stellar-sdk";
import { fromBigInt, toBigInt } from "./ledger";

export const REORG_LOOKBACK_LEDGERS = 1000;
const SINGLETON_CURSOR_ID = 1;

export interface LedgerCoordinate {
  ledger: number;
  hash: string;
  parentHash: string;
}

export interface LedgerCursorState {
  ledger: number;
  hash: string | null;
  parentHash: string | null;
}

type LedgerRpc = Pick<SorobanRpc.Server, "getLedgers">;

/** RPC providers cap `getLedgers` pages, so ranges are read in pieces. */
const LEDGER_PAGE_SIZE = 200;

export async function fetchLedgerRange(
  rpc: LedgerRpc,
  startLedger: number,
  endLedger: number,
): Promise<SorobanRpc.Api.LedgerResponse[]> {
  const ledgers: SorobanRpc.Api.LedgerResponse[] = [];
  let next = startLedger;
  while (next <= endLedger) {
    const response = await rpc.getLedgers({
      startLedger: next,
      pagination: { limit: Math.min(LEDGER_PAGE_SIZE, endLedger - next + 1) },
    });
    const page = response.ledgers.filter(
      (ledger) => ledger.sequence >= next && ledger.sequence <= endLedger,
    );
    if (page.length === 0) break;
    ledgers.push(...page);
    next = page[page.length - 1]!.sequence + 1;
  }
  return ledgers;
}

/** Recompute balances for addresses touched by rolled-back token events. */
async function rebuildHolders(tx: any, addresses: Set<string>): Promise<void> {
  for (const address of addresses) {
    const [mints, burns, transfers] = await Promise.all([
      tx.mint.findMany({ where: { to: address } }),
      tx.burn.findMany({ where: { from: address } }),
      tx.transfer.findMany({
        where: { OR: [{ from: address }, { to: address }] },
      }),
    ]);
    let balance = 0n;
    let ledger = 0;
    const apply = (row: { amount: string; ledger: number }, sign: bigint) => {
      balance += toBigInt(row.amount) * sign;
      ledger = Math.max(ledger, row.ledger);
    };
    for (const row of mints) apply(row, 1n);
    for (const row of burns) apply(row, -1n);
    for (const row of transfers) {
      // A self-transfer adds and removes the same amount.
      apply(
        row,
        (row.to === address ? 1n : 0n) - (row.from === address ? 1n : 0n),
      );
    }
    if (balance === 0n) {
      await tx.holder.deleteMany({ where: { address } });
      continue;
    }
    const data = { balance: fromBigInt(balance), ledger };
    await tx.holder.upsert({
      where: { address },
      update: data,
      create: { address, ...data },
    });
  }
}

export function toLedgerCoordinate(
  ledger: SorobanRpc.Api.LedgerResponse,
): LedgerCoordinate {
  return {
    ledger: ledger.sequence,
    hash: ledger.hash,
    parentHash: ledger.headerXdr
      .header()
      .previousLedgerHash()
      .toString('hex')
      .toLowerCase(),
  };
}

export function hasContinuousParentChain(
  ledgers: LedgerCoordinate[],
  previous?: LedgerCoordinate | null,
): boolean {
  let parent = previous ?? null;
  for (const ledger of ledgers) {
    if (
      parent &&
      (ledger.ledger !== parent.ledger + 1 || ledger.parentHash !== parent.hash)
    ) {
      return false;
    }
    parent = ledger;
  }
  return true;
}

function coordinatesMatch(
  left: Pick<LedgerCoordinate, 'hash' | 'parentHash'>,
  right: Pick<LedgerCoordinate, 'hash' | 'parentHash'>,
  checkParent = true,
): boolean {
  if (left.hash !== right.hash) return false;
  if (checkParent && left.parentHash !== right.parentHash) return false;
  return true;
}

export async function seedLedgerCheckpoints(
  prisma: PrismaClient,
  rpc: LedgerRpc,
  cursor: { ledger: number; hash: string | null },
): Promise<void> {
  if (cursor.ledger <= 0 || cursor.hash) return;

  const startLedger = Math.max(1, cursor.ledger - REORG_LOOKBACK_LEDGERS + 1);
  const response = await rpc.getLedgers({
    startLedger,
    pagination: { limit: REORG_LOOKBACK_LEDGERS },
  });
  const coordinates = response.ledgers
    .filter((ledger) => ledger.sequence <= cursor.ledger)
    .map(toLedgerCoordinate);
  const cursorCoordinate = coordinates.find(
    (coordinate) => coordinate.ledger === cursor.ledger,
  );
  if (!cursorCoordinate) return;

  await prisma.$transaction([
    prisma.indexedLedger.createMany({
      data: coordinates,
      skipDuplicates: true,
    }),
    prisma.lastIndexedLedger.update({
      where: { id: SINGLETON_CURSOR_ID },
      data: {
        hash: cursorCoordinate.hash,
        parentHash: cursorCoordinate.parentHash,
      },
    }),
  ]);
}

/** Compare persisted coordinates with RPC and roll back to their last common ledger. */
export async function reconcileLedgerCursor(
  prisma: PrismaClient,
  rpc: LedgerRpc,
  cursor: LedgerCursorState,
): Promise<number> {
  if (cursor.ledger <= 0) return cursor.ledger;

  const scanStart = Math.max(1, cursor.ledger - REORG_LOOKBACK_LEDGERS + 1);
  const [persisted, remote] = await Promise.all([
    prisma.indexedLedger.findMany({
      where: { ledger: { gte: scanStart, lte: cursor.ledger } },
      orderBy: { ledger: "asc" },
    }),
    fetchLedgerRange(rpc, scanStart, cursor.ledger),
  ]);
  // An empty answer says nothing about a fork; never roll back on it.
  if (remote.length === 0) return cursor.ledger;

  const remoteBySequence = new Map(
    remote.map((ledger) => [ledger.sequence, toLedgerCoordinate(ledger)]),
  );

  let commonCheckpoint: IndexedLedger | LedgerCoordinate | null = null;
  let mismatchFound = false;

  for (const checkpoint of persisted) {
    const remoteCoord = remoteBySequence.get(checkpoint.ledger);
    if (!remoteCoord || !coordinatesMatch(remoteCoord, checkpoint)) {
      mismatchFound = true;
      break;
    }
    if (
      commonCheckpoint &&
      checkpoint.parentHash !== commonCheckpoint.hash
    ) {
      mismatchFound = true;
      break;
    }
    commonCheckpoint = checkpoint;
  }

  const lastPersisted = persisted[persisted.length - 1];
  if (lastPersisted && lastPersisted.ledger !== cursor.ledger && cursor.hash) {
    const remoteCursor = remoteBySequence.get(cursor.ledger);
    const parentMatches =
      cursor.parentHash === null ||
      remoteCursor?.parentHash === cursor.parentHash;
    if (!remoteCursor || remoteCursor.hash !== cursor.hash || !parentMatches) {
      mismatchFound = true;
    }
  }

  if (persisted.length === 0 && cursor.hash) {
    const remoteCursor = remoteBySequence.get(cursor.ledger);
    const parentMatches =
      cursor.parentHash === null ||
      remoteCursor?.parentHash === cursor.parentHash;
    if (!remoteCursor || remoteCursor.hash !== cursor.hash || !parentMatches) {
      mismatchFound = true;
      const previous = remoteBySequence.get(cursor.ledger - 1);
      if (previous && cursor.parentHash && previous.hash === cursor.parentHash) {
        commonCheckpoint = previous;
      }
    }
  }

  if (!mismatchFound) return cursor.ledger;

  const rewindLedger = commonCheckpoint?.ledger ?? 0;
  const update: LedgerCursorState = commonCheckpoint
    ? {
        ledger: rewindLedger,
        hash: commonCheckpoint.hash,
        parentHash: commonCheckpoint.parentHash,
      }
    : { ledger: rewindLedger, hash: null, parentHash: null };

  const orphaned = { ledger: { gt: rewindLedger } };
  await prisma.$transaction(
    async (tx) => {
      const [mints, burns, transfers, payouts] = await Promise.all([
        tx.mint.findMany({ where: orphaned }),
        tx.burn.findMany({ where: orphaned }),
        tx.transfer.findMany({ where: orphaned }),
        tx.splitDistribution.findMany({ where: orphaned }),
      ]);
      const holders = new Set<string>([
        ...mints.map((row) => row.to),
        ...burns.map((row) => row.from),
        ...transfers.flatMap((row) => [row.from, row.to]),
      ]);

      await tx.mint.deleteMany({ where: orphaned });
      await tx.burn.deleteMany({ where: orphaned });
      await tx.transfer.deleteMany({ where: orphaned });
      await tx.vaultDeposit.deleteMany({ where: orphaned });
      await tx.vaultWithdrawal.deleteMany({ where: orphaned });
      await tx.vaultClaim.deleteMany({ where: orphaned });
      await tx.wrapperUpdate.deleteMany({ where: orphaned });
      await tx.vestingClaim.deleteMany({ where: orphaned });
      await tx.splitDistribution.deleteMany({ where: orphaned });
      await tx.splitFailure.deleteMany({ where: orphaned });
      await tx.supplyPoint.deleteMany({ where: orphaned });
      await tx.dailyActiveUsers.deleteMany({ where: orphaned });
      await tx.dailySupplySnapshot.deleteMany({ where: orphaned });
      await tx.indexedLedger.deleteMany({ where: orphaned });

      // A payout that no longer exists cannot have resolved an older failure.
      for (const { invoiceId, recipient } of payouts) {
        await tx.splitFailure.updateMany({
          where: { invoiceId, recipient },
          data: { resolved: false },
        });
      }
      await rebuildHolders(tx, holders);
      await tx.lastIndexedLedger.upsert({
        where: { id: SINGLETON_CURSOR_ID },
        update,
        create: { id: SINGLETON_CURSOR_ID, ...update },
      });
    },
    { timeout: 60_000 },
  );

  return rewindLedger;
}
