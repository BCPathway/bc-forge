// SPDX-License-Identifier: MIT
import React, { useMemo, useState } from 'react';

export type YieldHorizon = '7d' | '30d' | '1y' | '5y';

export interface YieldCalculatorProps {
  /** Annual percentage yield as a percent value (e.g. 8 for 8%). */
  apyPercent?: number;
  initialDeposit?: number;
  className?: string;
}

const HORIZON_DAYS: Record<YieldHorizon, number> = {
  '7d': 7,
  '30d': 30,
  '1y': 365,
  '5y': 365 * 5,
};

export function calculateCompoundedYield(principal: number, apyPercent: number, days: number): number {
  if (principal <= 0 || apyPercent <= 0 || days <= 0) return principal;
  const rate = apyPercent / 100;
  return principal * Math.pow(1 + rate / 365, days);
}

export function YieldCalculator({
  apyPercent = 5,
  initialDeposit = 1000,
  className,
}: YieldCalculatorProps) {
  const [deposit, setDeposit] = useState(initialDeposit);
  const [horizon, setHorizon] = useState<YieldHorizon>('1y');

  const result = useMemo(() => {
    const days = HORIZON_DAYS[horizon];
    const finalAmount = calculateCompoundedYield(deposit, apyPercent, days);
    return {
      days,
      finalAmount,
      earnings: finalAmount - deposit,
    };
  }, [deposit, apyPercent, horizon]);

  return (
    <div className={className} aria-label="Yield calculator">
      <h3>Yield Calculator</h3>
      <label htmlFor="yield-deposit">Deposit amount</label>
      <input
        id="yield-deposit"
        type="range"
        min={0}
        max={100000}
        step={100}
        value={deposit}
        onChange={(e) => setDeposit(Number(e.target.value))}
      />
      <div data-testid="deposit-value">{deposit.toFixed(2)}</div>

      <label htmlFor="yield-horizon">Time horizon</label>
      <select id="yield-horizon" value={horizon} onChange={(e) => setHorizon(e.target.value as YieldHorizon)}>
        <option value="7d">7d</option>
        <option value="30d">30d</option>
        <option value="1y">1y</option>
        <option value="5y">5y</option>
      </select>

      <div aria-live="polite">
        <div>APY: {apyPercent}%</div>
        <div data-testid="final-amount">{result.finalAmount.toFixed(2)}</div>
        <div data-testid="earnings">{result.earnings.toFixed(2)}</div>
      </div>
    </div>
  );
}

export default YieldCalculator;
