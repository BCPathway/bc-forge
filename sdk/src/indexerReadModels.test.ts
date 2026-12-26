// SPDX-License-Identifier: MIT
import { describe, expect, it } from '@jest/globals';
import {
  capabilityReport,
  foldFreezes,
  foldMetadataHistory,
  supplyCapById,
} from './indexerReadModels';

describe('read-only indexer projections', () => {
  it('reports method-level capability (#1630)', () => {
    const report = capabilityReport({ getHealth: true, getEvents: false });
    expect(report.getHealth).toBe('supported');
    expect(report.getEvents).toBe('unavailable');
    expect(report.getNetwork).toBe('not tested');
  });

  it('folds freeze events into current state (#1635)', () => {
    const state = foldFreezes([
      { contractId: 'c1', address: 'G1', ledger: 2, txHash: 't2', action: 'acc_unfrz' },
      { contractId: 'c1', address: 'G1', ledger: 1, txHash: 't1', action: 'acc_frz' },
    ]);
    expect(state['c1:G1']).toEqual({ frozen: false, ledger: 2, txHash: 't2' });
  });

  it('keeps metadata history ordered per contract (#1636)', () => {
    const history = foldMetadataHistory([
      { contractId: 'c1', ledger: 2, field: 'symbol', txHash: 't2' },
      { contractId: 'c1', ledger: 1, field: 'name', txHash: 't1' },
    ]);
    expect(history.c1.map((e) => e.field)).toEqual(['name', 'symbol']);
  });

  it('returns exact caps without merging across contracts (#1637)', () => {
    expect(supplyCapById({ c1: 1000n, c2: null })).toEqual({
      c1: '1000',
      c2: null,
    });
  });
});
