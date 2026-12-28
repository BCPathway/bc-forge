// SPDX-License-Identifier: MIT
/**
 * Exact base-unit helpers for issues #1615 and reduced-motion styling for
 * #1619. Kept pure so they can be unit-tested without a browser.
 */

/** #1615: parse a decimal amount into integer base units (no Number math). */
export function parseToBaseUnits(amount: string, decimals: number): bigint {
  const [whole = '0', fraction = ''] = amount.split('.');
  const padded = (fraction + '0'.repeat(decimals)).slice(0, decimals);
  const sign = whole.startsWith('-') ? -1n : 1n;
  return sign * (BigInt(whole.replace('-', '') || '0') * 10n ** BigInt(decimals) + BigInt(padded || '0'));
}

/** #1615: sums exact base units and formats without floating point. */
export function formatBaseUnits(value: bigint, decimals: number): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals) || '0';
  const fraction = decimals > 0 ? digits.slice(digits.length - decimals) : '';
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** #1619: CSS class applied when the user prefers reduced motion. */
export function motionClass(reducedMotion: boolean): string {
  return reducedMotion ? 'motion-reduce' : '';
}

/** #1624: fields that must match between Rust XDR and SDK vesting decode. */
export const VESTING_DECODE_FIELDS = [
  'scheduleId',
  'beneficiary',
  'totalAmount',
  'cliffLedger',
  'endLedger',
  'releasedAmount',
] as const;

/** #1616: receipt rows wrap instead of overflowing at 320px. */
export const NARROW_RECEIPT_CLASS = 'receipt-wrap break-words min-w-0';
