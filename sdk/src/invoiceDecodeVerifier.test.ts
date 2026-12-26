// SPDX-License-Identifier: MIT
import { describe, expect, it } from '@jest/globals';
import { assertInvoiceMatches } from './invoiceDecodeVerifier';

describe('invoice decode verification (#1623)', () => {
  const invoice = { id: '1', amount: 100n, recipient: 'GX', status: 'open' };

  it('accepts a matching decode and rejects a divergence', () => {
    expect(() => assertInvoiceMatches(invoice, { ...invoice })).not.toThrow();
    expect(() => assertInvoiceMatches(invoice, { ...invoice, status: 'paid' })).toThrow();
  });
});
