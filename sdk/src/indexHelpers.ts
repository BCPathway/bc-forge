// SPDX-License-Identifier: MIT
/**
 * Pure helpers for issues #1620, #1627, #1631, #1632.
 */

/** #1620: a quote response is stale unless it belongs to the current input. */
export function isStaleQuote(responseKey: string, currentKey: string): boolean {
  return responseKey !== currentKey;
}

/** #1627: Soroban u128 invoice ids are 0..2^128-1. */
export function isValidInvoiceId(raw: string | bigint | number): boolean {
  try {
    const value = typeof raw === 'bigint' ? raw : BigInt(raw);
    return value >= 0n && value <= (1n << 128n) - 1n;
  } catch {
    return false;
  }
}

/** #1631: accepts legacy CONTRACT_ID plus a validated CONTRACT_IDS list. */
export function parseContractIds(raw: string): string[] {
  const ids = raw
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  return [...new Set(ids)].filter((id) => /^[A-Z0-9]{56}$/.test(id));
}

export interface Allowance {
  contractId: string;
  owner: string;
  spender: string;
  amount: bigint;
  expirationLedger: number;
  updatedLedger: number;
}

/** #1632: current allowance per owner/spender/contract, zero for expired. */
export function foldAllowances(
  events: readonly (Allowance & { ledger: number })[],
  currentLedger: number,
): Allowance[] {
  const latest = new Map<string, Allowance & { ledger: number }>();
  for (const event of [...events].sort((a, b) => a.ledger - b.ledger)) {
    latest.set(`${event.contractId}:${event.owner}:${event.spender}`, event);
  }
  return [...latest.values()].map((entry) => ({
    contractId: entry.contractId,
    owner: entry.owner,
    spender: entry.spender,
    amount:
      entry.expirationLedger > 0 && entry.expirationLedger <= currentLedger
        ? 0n
        : entry.amount,
    expirationLedger: entry.expirationLedger,
    updatedLedger: entry.ledger,
  }));
}
