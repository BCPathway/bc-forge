// SPDX-License-Identifier: MIT
import '@testing-library/jest-dom';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { YieldCalculator, calculateCompoundedYield } from './YieldCalculator';

describe('YieldCalculator', () => {
  it('calculates compounded yield accurately', () => {
    const result = calculateCompoundedYield(1000, 10, 365);
    expect(result).toBeCloseTo(1105.1558, 2);
  });

  it('updates result when horizon changes', () => {
    render(<YieldCalculator apyPercent={10} initialDeposit={1000} />);
    const before = Number(screen.getByTestId('final-amount').textContent);
    fireEvent.change(screen.getByLabelText('Time horizon'), { target: { value: '5y' } });
    const after = Number(screen.getByTestId('final-amount').textContent);
    expect(after).toBeGreaterThan(before);
  });
});
