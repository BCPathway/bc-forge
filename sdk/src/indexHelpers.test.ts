// SPDX-License-Identifier: MIT
import { describe, expect, it } from '@jest/globals';
import {
  foldAllowances,
  isStaleQuote,
  isValidInvoiceId,
  parseContractIds,
} from './indexHelpers';

describe('stale vault previews (#1620)', () => {
  it('ignores responses for older inputs', () => {
    expect(isStaleQuote('amount:10', 'amount:20')).toBe(true);
    expect(isStaleQuote('amount:20', 'amount:20')).toBe(false);
  });
});

describe('invoice id validation (#1627)', () => {
  it('accepts u128 ids and rejects negatives/overflow', () => {
    expect(isValidInvoiceId('0')).toBe(true);
    expect(isValidInvoiceId((1n << 128n) - 1n)).toBe(true);
    expect(isValidInvoiceId('-1')).toBe(false);
    expect(isValidInvoiceId(1n << 128n)).toBe(false);
    expect(isValidInvoiceId('abc')).toBe(false);
  });
});

describe('multi-contract ingestion (#1631)', () => {
  it('deduplicates and filters contract ids', () => {
    const id = 'G' + 'A'.repeat(55);
    expect(parseContractIds(`${id},${id},bad`)).toEqual([id]);
  });
});

describe('allowance projection (#1632)', () => {
  it('uses the latest approve and zeroes expired allowances', () => {
    const base = {
      contractId: 'c1',
      owner: 'G1',
      spender: 'G2',
      amount: 100n,
      expirationLedger: 0,
      updatedLedger: 5,
    };
    const [allowance] = foldAllowances([{ ...base, ledger: 5 }], 10);
    expect(allowance?.amount).toBe(100n);

    const [expired] = foldAllowances(
      [{ ...base, expirationLedger: 8, ledger: 5 }],
      10,
    );
    expect(expired?.amount).toBe(0n);
  });
});
