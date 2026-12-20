export interface UpgradeHistoryEntry {
  contractId: string;
  ledger: number;
  txHash: string;
  wasmHash?: string;
  actor?: string;
}

export interface UpgradeHistoryPanelState {
  loading: boolean;
  error: string | null;
  items: UpgradeHistoryEntry[];
  nextCursor: string | null;
}

export function normalizeUpgradeHistoryPayload(
  raw: { items?: Partial<UpgradeHistoryEntry>[]; nextCursor?: string | null },
  contractId: string,
): UpgradeHistoryEntry[] {
  return (raw.items ?? []).map((entry) => ({
    contractId: entry.contractId ?? contractId,
    ledger: typeof entry.ledger === "number" ? entry.ledger : 0,
    txHash: entry.txHash ?? "",
    wasmHash: entry.wasmHash || undefined,
    actor: entry.actor || undefined,
  }));
}

export function formatUpgradeExplorerUrl(
  network: "testnet" | "mainnet",
  txHash: string,
): string | null {
  if (!txHash) return null;
  const segment = network === "mainnet" ? "public" : "testnet";
  return `https://stellar.expert/explorer/${segment}/tx/${encodeURIComponent(txHash)}`;
}
