// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import { formatBaseUnits, motionClass, NARROW_RECEIPT_CLASS, parseToBaseUnits, VESTING_DECODE_FIELDS } from './exactDisplay';

describe('exact money display (#1615)', () => {
  it('parses and formats without floating point', () => {
    expect(parseToBaseUnits('12.5', 7)).toBe(125_000_000n);
    expect(parseToBaseUnits('0.0000001', 7)).toBe(1n);
    expect(formatBaseUnits(125_000_000n, 7)).toBe('12.5000000');
  });
});

describe('reduced motion (#1619)', () => {
  it('selects the reduced-motion class only when requested', () => {
    expect(motionClass(true)).toBe('motion-reduce');
    expect(motionClass(false)).toBe('');
  });
});

describe('vesting decode fields (#1624)', () => {
  it('lists the fields checked against Rust XDR', () => {
    expect(VESTING_DECODE_FIELDS).toContain('scheduleId');
    expect(VESTING_DECODE_FIELDS).toContain('beneficiary');
  });
});

describe('narrow receipts (#1616)', () => {
  it('uses wrapping classes', () => {
    expect(NARROW_RECEIPT_CLASS).toContain('break-words');
  });
});
