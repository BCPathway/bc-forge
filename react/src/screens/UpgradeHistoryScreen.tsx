// SPDX-License-Identifier: MIT
import React, { useState, useEffect, useCallback } from "react";
import { Alert } from "../components/Alert";
import { theme } from "../theme";

export interface UpgradeHistoryEntry {
  contractId: string;
  previousHash: string;
  newHash: string;
  recordedAt: string;
  txHash?: string;
  ledger?: number;
  actor?: string;
}

export interface UpgradeHistoryScreenProps {
  /** Base URL for the indexer API (defaults to relative /api/v1) */
  apiBaseUrl?: string;
  /** Optional container style */
  style?: React.CSSProperties;
  /** Optional container CSS class */
  className?: string;
}

export const UpgradeHistoryScreen: React.FC<UpgradeHistoryScreenProps> = ({
  apiBaseUrl = "/api/v1",
  style,
  className,
}) => {
  const [upgrades, setUpgrades] = useState<UpgradeHistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadUpgrades = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${apiBaseUrl}/upgrades`, {
        headers: { accept: "application/json" },
      });
      if (!res.ok) {
        throw new Error(`Failed to load upgrades (HTTP ${res.status})`);
      }
      const data = await res.json();
      const items: UpgradeHistoryEntry[] = Array.isArray(data?.items) ? data.items : [];
      setUpgrades(items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load upgrade history.");
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl]);

  useEffect(() => {
    loadUpgrades();
  }, [loadUpgrades]);

  const emptyRows = upgrades.length === 0 && !loading && !error;

  // Sort newest first by recordedAt
  const sorted = React.useMemo(() => {
    return [...upgrades].sort(
      (a, b) => b.recordedAt.localeCompare(a.recordedAt)
    );
  }, [upgrades]);

  return (
    <div
      className={className}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "24px",
        padding: "24px",
        maxWidth: "1000px",
        margin: "0 auto",
        fontFamily: "inherit",
        color: theme.text,
        ...style,
      }}
    >
      <div>
        <h1 style={{ margin: "0 0 8px 0", fontSize: "24px", fontWeight: 700 }}>
          Upgrade History
        </h1>
        <p style={{ margin: 0, color: theme.neutralText, fontSize: "14px" }}>
          Review indexed WASM upgrade activity by contract. Each entry records the
          previous and new WASM hashes, the ledger, transaction hash, and actor.
        </p>
      </div>

      {error && (
        <Alert variant="danger" title="Error" onDismiss={() => setError(null)}>
          {error}
        </Alert>
      )}

      {loading && !error && (
        <div style={{ padding: "32px", textAlign: "center", color: theme.neutralText }}>
          Loading upgrade history…
        </div>
      )}

      {emptyRows && (
        <div style={{ padding: "32px", textAlign: "center", color: theme.neutralText }}>
          No upgrade history found. Upgrades will appear here after a successful
          WASM upgrade is submitted and indexed.
        </div>
      )}

      {!loading && !error && sorted.length > 0 && (
        <div style={{ overflowX: "auto" }}>
          <table
            style={{
              width: "100%",
              borderCollapse: "collapse",
              fontSize: "13px",
              backgroundColor: theme.surface,
            }}
          >
            <thead>
              <tr
                style={{
                  borderBottom: `1px solid ${theme.border}`,
                  textAlign: "left",
                }}
              >
                <th
                  style={{
                    padding: "12px 8px",
                    color: theme.neutralText,
                    fontWeight: 600,
                    fontSize: "11px",
                    textTransform: "uppercase",
                    letterSpacing: "0.05em",
                  }}
                >
                  Contract
                </th>
                <th
                  style={{
                    padding: "12px 8px",
                    color: theme.neutralText,
                    fontWeight: 600,
                    fontSize: "11px",
                    textTransform: "uppercase",
                    letterSpacing: "0.05em",
                  }}
                >
                  Previous Hash
                </th>
                <th
                  style={{
                    padding: "12px 8px",
                    color: theme.neutralText,
                    fontWeight: 600,
                    fontSize: "11px",
                    textTransform: "uppercase",
                    letterSpacing: "0.05em",
                  }}
                >
                  New Hash
                </th>
                <th
                  style={{
                    padding: "12px 8px",
                    color: theme.neutralText,
                    fontWeight: 600,
                    fontSize: "11px",
                    textTransform: "uppercase",
                    letterSpacing: "0.05em",
                  }}
                >
                  Ledger
                </th>
                <th
                  style={{
                    padding: "12px 8px",
                    color: theme.neutralText,
                    fontWeight: 600,
                    fontSize: "11px",
                    textTransform: "uppercase",
                    letterSpacing: "0.05em",
                  }}
                >
                  Actor
                </th>
                <th
                  style={{
                    padding: "12px 8px",
                    color: theme.neutralText,
                    fontWeight: 600,
                    fontSize: "11px",
                    textTransform: "uppercase",
                    letterSpacing: "0.05em",
                  }}
                >
                  Tx Hash
                </th>
                <th
                  style={{
                    padding: "12px 8px",
                    color: theme.neutralText,
                    fontWeight: 600,
                    fontSize: "11px",
                    textTransform: "uppercase",
                    letterSpacing: "0.05em",
                  }}
                >
                  Recorded At
                </th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((entry, index) => (
                <tr
                  key={`${entry.contractId}-${index}`}
                  style={{
                    borderBottom: `1px solid ${theme.line}`,
                  }}
                >
                  <td
                    style={{
                      padding: "10px 8px",
                      fontFamily: "monospace",
                      fontSize: "12px",
                      color: theme.text,
                    }}
                  >
                    {entry.contractId}
                  </td>
                  <td
                    style={{
                      padding: "10px 8px",
                      fontFamily: "monospace",
                      fontSize: "12px",
                      color: theme.neutralText,
                    }}
                  >
                    {entry.previousHash}
                  </td>
                  <td
                    style={{
                      padding: "10px 8px",
                      fontFamily: "monospace",
                      fontSize: "12px",
                      color: theme.text,
                    }}
                  >
                    {entry.newHash}
                  </td>
                  <td
                    style={{
                      padding: "10px 8px",
                      fontFamily: "monospace",
                      fontSize: "12px",
                      color: theme.neutralText,
                    }}
                  >
                    {entry.ledger ?? "—"}
                  </td>
                  <td
                    style={{
                      padding: "10px 8px",
                      fontFamily: "monospace",
                      fontSize: "12px",
                      color: theme.neutralText,
                    }}
                  >
                    {entry.actor ?? "—"}
                  </td>
                  <td
                    style={{
                      padding: "10px 8px",
                      fontFamily: "monospace",
                      fontSize: "12px",
                      color: entry.txHash ? theme.successText : theme.neutralText,
                    }}
                  >
                    {entry.txHash ?? "—"}
                  </td>
                  <td
                    style={{
                      padding: "10px 8px",
                      fontFamily: "monospace",
                      fontSize: "12px",
                      color: theme.neutralText,
                    }}
                  >
                    {new Date(entry.recordedAt).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p style={{ marginTop: "8px", fontSize: "12px", color: theme.neutralText }}>
            {sorted.length} upgrade entry{sorted.length !== 1 ? "s" : ""} recorded.
          </p>
        </div>
      )}
    </div>
  );
};
