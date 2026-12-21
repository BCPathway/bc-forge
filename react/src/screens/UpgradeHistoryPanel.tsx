// SPDX-License-Identifier: MIT
import React, { useState, useEffect } from "react";
import { ExternalLink } from "../ExternalLink";
import { theme } from "../theme";

interface UpgradeHistoryPanelProps {
  /** Optional contract address to filter upgrades */
  contract?: string;
  /** Optional connected public key */
  publicKey?: string;
}

/** Fetches and displays upgrade history for a contract. */
const UpgradeHistoryPanel: React.FC<UpgradeHistoryPanelProps> = ({
  contract,
  publicKey,
}) => {
  const [upgrades, setUpgrades] = useState<Array<{
    ledger: number;
    txHash?: string;
    actor?: string;
    status?: string;
  }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const fetchUpgrades = async () => {
      try {
        const params: Record<string, string> = {};
        if (contract) params.contract = contract;
        if (publicKey) params.publicKey = publicKey;

        const queryString = new URLSearchParams(params).toString();
        const url = `/api/v1/upgrades?${queryString}`;

        const response = await fetch(url, {
          method: "GET",
          headers: {
            "Authorization": `Bearer ${process.env.REACT_APP_INDEXER_API_TOKEN}`,
          },
        });

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const result = await response.json();
        setUpgrades(result.upgrades || []);
      } catch (err: any) {
        setError(err?.message || "Failed to fetch upgrades");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    fetchUpgrades();

    return () => {
      cancelled = true;
    };
  }, [contract, publicKey]);

  if (loading) {
    return (
      <div className="flex items-baseline gap-2">
        <span className="text-sm text-neutral-500">Loading...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-baseline gap-2">
        <span className="text-sm text-red-600">Error: {error}</span>
      </div>
    );
  }

  if (upgrades.length === 0) {
    return (
      <div className="text-sm text-neutral-500">
        No upgrades found.
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm text-neutral-600">
        <thead className="bg-neutral-50 border-b border-neutral-200">
          <tr>
            <th className="text-left text-xs font-medium text-neutral-500 px-6 py-3">
              Ledger
            </th>
            <th className="text-left text-xs font-medium text-neutral-500 px-6 py-3">
              Transaction
            </th>
            <th className="text-left text-xs font-medium text-neutral-500 px-6 py-3">
              Actor
            </th>
            <th className="text-left text-xs font-medium text-neutral-500 px-6 py-3">
              Status
            </th>
          </tr>
        </thead>
        <tbody>
          {upgrades.map((upgrade) => (
            <tr key={upgrade.txHash} className="hover:bg-neutral-50">
              <td className="text-right px-6 py-4">
                {upgrade.ledger}
              </td>
              <td className="px-6 py-4">
                <ExternalLink
                  href={upgrade.txHash ? `/explorer/tx/${upgrade.txHash}` : "#"}
                >
                  {upgrade.txHash?.slice(0, 12) + "..."}
                </ExternalLink>
              </td>
              <td className="px-6 py-4">
                {upgrade.actor ?? "N/A"}
              </td>
              <td className="px-6 py-4">
                {upgrade.status ?? "unknown"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

export { UpgradeHistoryPanel };