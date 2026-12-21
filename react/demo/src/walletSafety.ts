/**
 * #1622: browser-only wallet APIs must never run during SSR of a disconnected
 * view. Detection is deferred to a client effect via `onClient`.
 */
export interface WalletLike {
  isConnected(): boolean;
}

export function canDetectWallet(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export function detectWalletOnClient(
  factory: () => WalletLike | null,
  onClient: (wallet: WalletLike | null) => void,
): void {
  if (!canDetectWallet()) {
    onClient(null);
    return;
  }
  onClient(factory());
}
