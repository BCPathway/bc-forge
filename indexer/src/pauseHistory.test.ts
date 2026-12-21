import { describe, expect, it } from 'vitest';
import { foldPauseHistory } from './pauseHistory';

describe('pause history (#1633)', () => {
  it('orders events and keeps the latest per-contract state', () => {
    const result = foldPauseHistory([
      { ledger: 2, contractId: 'c1', action: 'unpause' },
      { ledger: 1, contractId: 'c1', action: 'paused' },
    ]);
    expect(result.history.map((h) => h.ledger)).toEqual([1, 2]);
    expect(result.state.c1).toEqual({ paused: false, ledger: 2 });
  });
});
