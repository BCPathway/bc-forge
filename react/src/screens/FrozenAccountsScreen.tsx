// SPDX-License-Identifier: MIT
import React, { useCallback, useEffect, useState } from "react";
import { useBcForgeClient, truncatePublicKey } from "../context";
import { Alert } from "../components/Alert";
import { EmptyState } from "../components/EmptyState";
import { theme } from "../theme";

/** One row returned by `GET /api/v1/frozen-accounts` (#1670, #1333). */
export interface FrozenAccountRecord {
  /** Stellar address currently frozen. */
  address: string;
  /** Ledger sequence the freeze was confirmed in. */
  ledger: number;
  /** Transaction hash that most recently froze this address. */
  freezeTxHash: string;
}

/** One page of frozen accounts. */
export interface FrozenAccountsPage {
  accounts: FrozenAccountRecord[];
  /** Cursor for the next page, or `null` on the last page. */
  nextCursor: string | null;
}

export interface FrozenAccountsScreenProps {
  /**
   * Fetches one page of frozen accounts for the configured contract.
   *
   * This screen never calls the indexer directly so no indexer credential is
   * bundled into the frontend: wire this to a same-origin proxy (or any
   * backend you control) that holds the indexer's bearer token server-side
   * and forwards to `GET /api/v1/frozen-accounts`.
   */
  fetchFrozenAccounts: (params: {
    contractId: string;
    cursor?: string;
    limit?: number;
  }) => Promise<FrozenAccountsPage>;
  /** Page size requested from `fetchFrozenAccounts`. @default 20 */
  pageSize?: number;
  /** Optional container style. */
  style?: React.CSSProperties;
  /** Optional container CSS class. */
  className?: string;
}

/**
 * Admin list of currently frozen addresses for the configured contract
 * (#1670). Resets and reloads whenever the configured contract changes.
 */
export const FrozenAccountsScreen: React.FC<FrozenAccountsScreenProps> = ({
  fetchFrozenAccounts,
  pageSize = 20,
  style,
  className,
}) => {
  const client = useBcForgeClient();
  const contractId =
    typeof (client as unknown as { getContractId?: () => string })
      .getContractId === "function"
      ? (client as unknown as { getContractId: () => string }).getContractId()
      : "";

  const [accounts, setAccounts] = useState<FrozenAccountRecord[]>([]);
  const [cursorStack, setCursorStack] = useState<Array<string | undefined>>([
    undefined,
  ]);
  const [pageIndex, setPageIndex] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadPage = useCallback(
    async (cursor: string | undefined) => {
      if (!contractId) {
        setAccounts([]);
        setNextCursor(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const page = await fetchFrozenAccounts({
          contractId,
          cursor,
          limit: pageSize,
        });
        setAccounts(page.accounts);
        setNextCursor(page.nextCursor);
      } catch (err) {
        setAccounts([]);
        setNextCursor(null);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [contractId, fetchFrozenAccounts, pageSize],
  );

  // Reset to page 1 and reload whenever the configured contract changes.
  useEffect(() => {
    setCursorStack([undefined]);
    setPageIndex(0);
    void loadPage(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contractId]);

  const goToNextPage = () => {
    if (!nextCursor) return;
    const newStack = [...cursorStack.slice(0, pageIndex + 1), nextCursor];
    setCursorStack(newStack);
    setPageIndex(pageIndex + 1);
    void loadPage(nextCursor);
  };

  const goToPreviousPage = () => {
    if (pageIndex === 0) return;
    const previousIndex = pageIndex - 1;
    setPageIndex(previousIndex);
    void loadPage(cursorStack[previousIndex]);
  };

  return (
    <div
      className={className}
      data-testid="frozen-accounts-screen"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "16px",
        padding: "24px",
        maxWidth: "800px",
        margin: "0 auto",
        fontFamily: "inherit",
        color: theme.text,
        ...style,
      }}
    >
      <div>
        <h1 style={{ margin: "0 0 8px 0", fontSize: "24px", fontWeight: 700 }}>
          Frozen Accounts
        </h1>
        <p style={{ margin: 0, color: theme.neutralText, fontSize: "14px" }}>
          Addresses currently frozen on this contract.
        </p>
      </div>

      {error && (
        <Alert
          variant="danger"
          title="Failed to load frozen accounts"
          onDismiss={() => setError(null)}
        >
          {error}
        </Alert>
      )}

      {loading ? (
        <div data-testid="frozen-accounts-loading" role="status">
          Loading frozen accounts…
        </div>
      ) : !error && accounts.length === 0 ? (
        <EmptyState
          data-testid="frozen-accounts-empty"
          title="No frozen accounts"
          description="No addresses are currently frozen on this contract."
        />
      ) : !error ? (
        <table
          data-testid="frozen-accounts-table"
          style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}
        >
          <thead>
            <tr>
              <th style={{ textAlign: "left", padding: "8px 4px" }}>
                Address
              </th>
              <th style={{ textAlign: "left", padding: "8px 4px" }}>
                Freeze ledger
              </th>
              <th style={{ textAlign: "left", padding: "8px 4px" }}>
                Transaction
              </th>
            </tr>
          </thead>
          <tbody>
            {accounts.map((account) => (
              <tr
                key={account.address}
                data-testid="frozen-account-row"
                style={{ borderTop: `1px solid ${theme.border}` }}
              >
                <td
                  style={{ padding: "8px 4px", fontFamily: "monospace" }}
                  title={account.address}
                >
                  {truncatePublicKey(account.address)}
                </td>
                <td style={{ padding: "8px 4px" }}>{account.ledger}</td>
                <td
                  style={{ padding: "8px 4px", fontFamily: "monospace" }}
                  title={account.freezeTxHash}
                >
                  {truncatePublicKey(account.freezeTxHash)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
        <button
          type="button"
          data-testid="frozen-accounts-prev"
          disabled={pageIndex === 0 || loading}
          onClick={goToPreviousPage}
          style={{
            padding: "6px 12px",
            borderRadius: "6px",
            border: `1px solid ${theme.border}`,
            backgroundColor: theme.surface,
            color: theme.text,
            cursor: pageIndex === 0 || loading ? "not-allowed" : "pointer",
          }}
        >
          Previous
        </button>
        <button
          type="button"
          data-testid="frozen-accounts-next"
          disabled={!nextCursor || loading}
          onClick={goToNextPage}
          style={{
            padding: "6px 12px",
            borderRadius: "6px",
            border: `1px solid ${theme.border}`,
            backgroundColor: theme.surface,
            color: theme.text,
            cursor: !nextCursor || loading ? "not-allowed" : "pointer",
          }}
        >
          Next
        </button>
      </div>
    </div>
  );
};
