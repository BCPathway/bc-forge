// SPDX-License-Identifier: MIT
import React from 'react';

export interface AllowanceItem {
  spender: string;
  amount: string;
  expirationLedger?: number;
}

export interface AllowancesScreenProps {
  allowances: AllowanceItem[];
  onRevoke?: (spender: string) => void | Promise<void>;
  loading?: boolean;
}

export function AllowancesScreen({ allowances, onRevoke, loading = false }: AllowancesScreenProps) {
  return (
    <div aria-label="Allowances screen">
      <h2>Token Allowances</h2>
      {loading && <div role="status">Loading allowances...</div>}
      {!loading && allowances.length === 0 && <div>No active allowances.</div>}
      <ul>
        {allowances.map((item) => (
          <li key={item.spender} aria-label={`allowance-${item.spender}`}>
            <div>
              <strong>Spender:</strong> <span>{item.spender}</span>
            </div>
            <div>
              <strong>Amount:</strong> <span>{item.amount}</span>
            </div>
            <div>
              <strong>Expiration ledger:</strong> <span>{item.expirationLedger ?? '—'}</span>
            </div>
            <button type="button" onClick={() => onRevoke?.(item.spender)}>
              Revoke
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default AllowancesScreen;
