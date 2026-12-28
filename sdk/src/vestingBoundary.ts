// SPDX-License-Identifier: MIT
/**
 * #1625: client-side vested amount calculation must match the contract's
 * integer math at schedule boundaries. This helper exposes the same clamp
 * rules so boundary tests can compare directly.
 */
export function vestedAtBoundary(params: {
  totalAmount: bigint;
  cliffLedger: number;
  endLedger: number;
  currentLedger: number;
  releasedAmount: bigint;
  milestoneTotal?: bigint;
}): bigint {
  const { totalAmount, cliffLedger, endLedger, currentLedger, releasedAmount } = params;
  if (currentLedger <= cliffLedger) {
    const unlocked = params.milestoneTotal ?? 0n;
    return unlocked > releasedAmount ? unlocked - releasedAmount : 0n;
  }
  const elapsed = BigInt(currentLedger - cliffLedger);
  const duration = BigInt(endLedger - cliffLedger);
  const linear = duration > 0n ? (totalAmount * elapsed) / duration : 0n;
  const milestoneTotal = params.milestoneTotal ?? 0n;
  let vested = linear > milestoneTotal ? linear : milestoneTotal;
  if (vested > totalAmount) vested = totalAmount;
  const claimable = vested - releasedAmount;
  return claimable > 0n ? claimable : 0n;
}
