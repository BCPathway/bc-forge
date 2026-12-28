// SPDX-License-Identifier: MIT
/**
 * Read-only projections for issues #1630, #1635, #1636, #1637.
 * All helpers are pure so they can be tested without a running indexer.
 */

export type Availability = 'supported' | 'unavailable' | 'not tested';

export const PROBED_METHODS = [
  'getHealth',
  'getNetwork',
  'getLatestLedger',
  'getEvents',
  'simulateTransaction',
] as const;

/** #1630: reports method-level availability from a read-only probe. */
export function capabilityReport(responses: Partial<Record<(typeof PROBED_METHODS)[number], boolean>>) {
  return Object.fromEntries(
    PROBED_METHODS.map((method) => [
      method,
      responses[method] === undefined
        ? 'not tested'
        : responses[method]
          ? 'supported'
          : 'unavailable',
    ]),
  ) as Record<(typeof PROBED_METHODS)[number], Availability>;
}

export interface FreezeEvent {
  contractId: string;
  address: string;
  ledger: number;
  txHash: string;
  action: 'acc_frz' | 'acc_unfrz';
}

/** #1635: current frozen accounts keyed by contract and address. */
export function foldFreezes(events: readonly FreezeEvent[]) {
  const state: Record<string, { frozen: boolean; ledger: number; txHash: string }> = {};
  for (const event of [...events].sort((a, b) => a.ledger - b.ledger)) {
    state[`${event.contractId}:${event.address}`] = {
      frozen: event.action === 'acc_frz',
      ledger: event.ledger,
      txHash: event.txHash,
    };
  }
  return state;
}

export interface MetadataEvent {
  contractId: string;
  ledger: number;
  field: 'name' | 'symbol' | 'meta' | 'lock';
  actor?: string;
  txHash: string;
}

/** #1636: ordered metadata-change history per contract. */
export function foldMetadataHistory(events: readonly MetadataEvent[]) {
  const history: Record<string, MetadataEvent[]> = {};
  for (const event of [...events].sort((a, b) => a.ledger - b.ledger)) {
    (history[event.contractId] ??= []).push(event);
  }
  return history;
}

/** #1637: exact supply cap per contract, never merged across contracts. */
export function supplyCapById(
  caps: Readonly<Record<string, bigint | null>>,
): Record<string, string | null> {
  return Object.fromEntries(
    Object.entries(caps).map(([id, cap]) => [id, cap === null ? null : cap.toString()]),
  );
}
