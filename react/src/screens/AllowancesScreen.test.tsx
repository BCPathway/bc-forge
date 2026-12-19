// SPDX-License-Identifier: MIT
import '@testing-library/jest-dom';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { AllowancesScreen } from './AllowancesScreen';

describe('AllowancesScreen', () => {
  it('displays active allowances', () => {
    render(
      <AllowancesScreen
        allowances={[{ spender: 'GABC', amount: '100', expirationLedger: 123 }]}
      />,
    );
    expect(screen.getByText('GABC')).toBeInTheDocument();
    expect(screen.getByText('100')).toBeInTheDocument();
    expect(screen.getByText('123')).toBeInTheDocument();
  });

  it('calls revoke action for an allowance', () => {
    const onRevoke = jest.fn();
    render(
      <AllowancesScreen
        allowances={[{ spender: 'GABC', amount: '100', expirationLedger: 123 }]}
        onRevoke={onRevoke}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    expect(onRevoke).toHaveBeenCalledWith('GABC');
  });
});
