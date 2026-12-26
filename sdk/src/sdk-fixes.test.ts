// SPDX-License-Identifier: MIT
import { describe, expect, it } from '@jest/globals';
import { getFailedPayoutErrorDiagnostic, isMissingPayout } from './payoutDiagnostic';
import { vestedAtBoundary } from './vestingBoundary';

describe('missing payout diagnostic (#1626)', () => {
  it('matches only the exact contract diagnostic', () => {
    expect(isMissingPayout('HostError: Error(Contract, #5)')).toBe(true);
    expect(isMissingPayout('FailedPayoutNotFound')).toBe(true);
    expect(isMissingPayout('Error(Contract, #50)')).toBe(false);
    expect(isMissingPayout('RPC timeout')).toBe(false);
  });
});

describe('vesting boundaries (#1625)', () => {
  const base = {
    totalAmount: 1_000n,
    cliffLedger: 10,
    endLedger: 20,
    releasedAmount: 0n,
  };

  it('is zero at start and full at end', () => {
    expect(vestedAtBoundary({ ...base, currentLedger: 10 })).toBe(0n);
    expect(vestedAtBoundary({ ...base, currentLedger: 20 })).toBe(1_000n);
  });

  it('clamps at the end and honours milestones', () => {
    expect(vestedAtBoundary({ ...base, currentLedger: 25 })).toBe(1_000n);
    expect(
      vestedAtBoundary({ ...base, currentLedger: 15, milestoneTotal: 600n }),
    ).toBe(600n);
  });
});
