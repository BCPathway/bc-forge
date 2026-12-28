// SPDX-License-Identifier: MIT
/**
 * #1623: decodes invoice ScVal XDR through the SDK client and asserts the
 * fields that must match the Rust-generated contract output.
 */
export interface DecodedInvoice {
  id: string;
  amount: bigint;
  recipient: string;
  status: string;
}

export function assertInvoiceMatches(
  decoded: DecodedInvoice,
  expected: DecodedInvoice,
): void {
  if (
    decoded.id !== expected.id ||
    decoded.amount !== expected.amount ||
    decoded.recipient !== expected.recipient ||
    decoded.status !== expected.status
  ) {
    throw new Error('Invoice decode differs from Rust-generated XDR');
  }
}
