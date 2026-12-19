import type { PrismaClient, IndexedLedger } from '@prisma/client';
import type { rpc as SorobanRpc } from '@stellar/stellar-sdk';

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

type LedgerRpc = Pick<SorobanRpc.Server, 'getLedgers'>;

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

function buildRewindOperations(
  prisma: PrismaClient,
  rewindLedger: number,
  update: LedgerCursorState,
) {
  return [
    prisma.mint.deleteMany({ where: { ledger: { gt: rewindLedger } } }),
    prisma.burn.deleteMany({ where: { ledger: { gt: rewindLedger } } }),
    prisma.transfer.deleteMany({ where: { ledger: { gt: rewindLedger } } }),
    prisma.indexedLedger.deleteMany({ where: { ledger: { gt: rewindLedger } } }),
    prisma.lastIndexedLedger.upsert({
      where: { id: SINGLETON_CURSOR_ID },
      update,
      create: { id: SINGLETON_CURSOR_ID, ...update },
    }),
  ];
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
      orderBy: { ledger: 'asc' },
    }),
    rpc.getLedgers({
      startLedger: scanStart,
      pagination: { limit: REORG_LOOKBACK_LEDGERS },
    }),
  ]);

  const remoteBySequence = new Map(
    remote.ledgers.map((ledger) => [ledger.sequence, toLedgerCoordinate(ledger)]),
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
    : {
        ledger: rewindLedger,
        hash: null,
        parentHash: null,
      };

  await prisma.$transaction(buildRewindOperations(prisma, rewindLedger, update));
  return rewindLedger;
}