/**
 * #1633: folds ordered pause events into a current state and a per-contract
 * history. Later events win; history keeps every transition.
 */
export interface PauseEvent {
  ledger: number;
  contractId: string;
  action: 'paused' | 'unpause' | 'scope_pse';
  scope?: string;
}

export interface PauseState {
  paused: boolean;
  scope?: string;
  ledger: number;
}

export function foldPauseHistory(events: readonly PauseEvent[]): {
  history: PauseEvent[];
  state: Record<string, PauseState>;
} {
  const ordered = [...events].sort((a, b) => a.ledger - b.ledger);
  const state: Record<string, PauseState> = {};

  for (const event of ordered) {
    state[event.contractId] = {
      paused: event.action !== 'unpause',
      ...(event.scope ? { scope: event.scope } : {}),
      ledger: event.ledger,
    };
  }

  return { history: ordered, state };
}
