// SPDX-License-Identifier: MIT
import React, { useState } from "react";
import { StrKey } from "@stellar/stellar-sdk";
import type { Keypair } from "@stellar/stellar-sdk";
import type { TransactionResult } from "@bc-forge/sdk";

import { useBcForgeClient } from "../context";
import { BALANCE_UPDATED_EVENT, useWallet } from "../hooks";
import { parsePositiveInteger } from "../utils";
import { Alert } from "./Alert";
import { Modal } from "./Modal";

/** Largest token amount the contract can hold (`i128::MAX`). */
const MAX_AMOUNT = (1n << 127n) - 1n;

export interface BatchMintRow {
  line: number;
  to: string;
  amount: string;
  error?: string;
}

/**
 * Parse `address,amount` lines. A leading header row is skipped. Amounts are
 * whole numbers in the smallest unit, and each address may appear once.
 */
export function parseBatchMintCsv(csv: string): BatchMintRow[] {
  const seen = new Set<string>();
  const rows: BatchMintRow[] = [];
  let first = true;

  csv
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .forEach((text, index) => {
      if (!text.trim()) return;
      const cells = text
        .split(",")
        .map((cell) => cell.trim().replace(/^"(.*)"$/, "$1"));
      const isHeader =
        first && /^(address|recipient)$/i.test(cells[0] ?? "");
      first = false;
      if (isHeader) return;

      const [to = "", amount = ""] = cells;
      const parsed = parsePositiveInteger(amount);
      let error: string | undefined;
      if (cells.length !== 2) error = "Expected address,amount";
      else if (
        !StrKey.isValidEd25519PublicKey(to) &&
        !StrKey.isValidContract(to)
      )
        error = "Invalid Stellar address";
      else if (parsed === null || parsed > MAX_AMOUNT)
        error = "Amount must be a positive integer";
      else if (seen.has(to)) error = "Duplicate address";
      seen.add(to);
      rows.push({ line: index + 1, to, amount, error });
    });

  return rows;
}

export interface BatchMintModalProps {
  open: boolean;
  onClose: () => void;
  /** Signing keypair. Leave unset to sign with the connected wallet. */
  source?: Keypair;
  /** Block submission until a wallet is connected. @default true */
  requireConnected?: boolean;
  /** Largest number of recipients in one transaction. @default 100 */
  maxRecipients?: number;
  onSuccess?: (result: TransactionResult) => void;
  onError?: (error: Error) => void;
}

function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsText(file);
  });
}

/** Upload a recipient CSV, review it, and mint to everyone with `batchMint`. */
export const BatchMintModal: React.FC<BatchMintModalProps> = ({
  open,
  onClose,
  source,
  requireConnected = true,
  maxRecipients = 100,
  onSuccess,
  onError,
}) => {
  const client = useBcForgeClient();
  const { connected } = useWallet();
  const [rows, setRows] = useState<BatchMintRow[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hash, setHash] = useState<string | null>(null);

  const invalid = rows.filter((row) => row.error);
  const tooMany = rows.length > maxRecipients;
  const total = rows.reduce(
    (sum, row) => (row.error ? sum : sum + BigInt(row.amount)),
    0n,
  );
  const canSubmit =
    rows.length > 0 &&
    invalid.length === 0 &&
    !tooMany &&
    !submitting &&
    (!requireConnected || connected);

  const handleFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Allow the same file to be picked again after it has been edited.
    event.target.value = "";
    if (!file) return;
    setError(null);
    setHash(null);
    try {
      const parsed = parseBatchMintCsv(await readText(file));
      setRows(parsed);
      if (parsed.length === 0) setError("The file has no recipient rows.");
    } catch (err) {
      setRows([]);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const fail = (failure: Error) => {
    setError(failure.message);
    onError?.(failure);
  };

  const handleSubmit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const result = await client.batchMint(
        rows.map((row) => ({ to: row.to, amount: BigInt(row.amount) })),
        source,
      );
      if (!result.success) {
        fail(new Error(`Batch mint failed with transaction: ${result.hash}`));
        return;
      }
      // Clear the rows so a second click cannot mint the same list again.
      setRows([]);
      setHash(result.hash);
      window.dispatchEvent(new CustomEvent(BALANCE_UPDATED_EVENT));
      onSuccess?.(result);
    } catch (err) {
      fail(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Batch mint"
      description="Upload a CSV with one address,amount pair per line."
      size="lg"
      footer={
        <button type="button" onClick={handleSubmit} disabled={!canSubmit}>
          {submitting ? "Minting…" : "Mint all"}
        </button>
      }
    >
      {error ? (
        <Alert variant="danger" title="Error">
          {error}
        </Alert>
      ) : null}
      {hash ? (
        <Alert variant="success" title="Batch minted">
          Transaction {hash}
        </Alert>
      ) : null}
      {requireConnected && !connected ? (
        <p>Connect a wallet before minting.</p>
      ) : null}

      <label>
        Recipient CSV
        <input
          type="file"
          accept=".csv,text/csv"
          onChange={handleFile}
          disabled={submitting}
        />
      </label>

      {rows.length > 0 ? (
        <>
          <p data-testid="batch-mint-summary">
            {rows.length} recipients, total {total.toString()}
            {invalid.length > 0 ? `, ${invalid.length} invalid` : ""}
          </p>
          {tooMany ? (
            <p role="alert">At most {maxRecipients} recipients per batch.</p>
          ) : null}
          <div style={{ maxHeight: 280, overflowY: "auto" }}>
            <table style={{ width: "100%", fontSize: 12 }}>
              <thead>
                <tr>
                  <th>Line</th>
                  <th>Address</th>
                  <th>Amount</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.line}>
                    <td>{row.line}</td>
                    <td style={{ fontFamily: "monospace" }}>{row.to}</td>
                    <td>{row.amount}</td>
                    <td>{row.error ?? "OK"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </Modal>
  );
};
