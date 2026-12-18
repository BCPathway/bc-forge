// SPDX-License-Identifier: MIT
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { Command } from "commander";
import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { bcForgeClient, SplitClient, type Recipient } from "@bc-forge/sdk";
import {
  accountAddress,
  contractAddress,
  integer,
  MAX_I128,
  MAX_U64,
  operationalCommand,
  operationalConfig,
  operationalSigner,
  reportTransaction,
  submitOperation,
  writeJson,
} from "../utils/operational-command.js";

function loadSplitRecipients(path: string): Recipient[] {
  const parsed: unknown = JSON.parse(fs.readFileSync(path, "utf8"));
  const entries = Array.isArray(parsed)
    ? parsed
    : (parsed as { recipients?: unknown } | null)?.recipients;
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > 100) {
    throw new Error("Recipients file must contain 1 to 100 recipients");
  }

  const addresses = new Set<string>();
  let total = 0n;
  return entries.map((entry: unknown, index) => {
    const label = `Recipient ${index + 1}`;
    if (!entry || typeof entry !== "object")
      throw new Error(`${label} must be an object`);
    const { to, address, amount } = entry as {
      to?: unknown;
      address?: unknown;
      amount?: unknown;
    };
    const target = to ?? address;
    if (typeof target !== "string")
      throw new Error(`${label} is missing an address`);
    const recipient = accountAddress(target, label);
    if (addresses.has(recipient))
      throw new Error(`${label} duplicates an earlier address`);
    addresses.add(recipient);
    if (
      typeof amount !== "string" &&
      !(typeof amount === "number" && Number.isSafeInteger(amount))
    ) {
      throw new Error(
        `${label} amount must be a decimal string or safe JSON integer`,
      );
    }
    const units = integer(String(amount), `${label} amount`, MAX_I128, 1n);
    total += units;
    if (total > MAX_I128)
      throw new Error("Total recipient amount exceeds i128");
    return { to: recipient, amount: units };
  });
}

export function createSplitCommand(): Command {
  const root = new Command("split").description(
    "Manage split contract invoices",
  );

  root.addCommand(
    operationalCommand("create", "Create a split invoice", true)
      .requiredOption(
        "--recipients-file <path.json>",
        "JSON file of recipients and base-unit amounts",
      )
      .option("--token <id>", "Override the SEP-41 token contract ID")
      .action(async (opts, command: Command) => {
        const recipients = loadSplitRecipients(opts.recipientsFile);
        const { clientConfig, contracts } = operationalConfig(
          "split",
          opts,
          command,
        );
        const tokenId =
          opts.token ??
          contracts?.split?.tokenContractId ??
          contracts?.token?.contractId;
        if (!tokenId)
          throw new Error(
            "Set --token, contracts.split.tokenContractId, or contracts.token.contractId",
          );
        const token = contractAddress(tokenId, "Token ID");
        const source = await operationalSigner(opts);
        const invoiceId = randomBytes(8).readBigUInt64BE() || 1n;
        const total = recipients.reduce((sum, { amount }) => sum + amount, 0n);
        // Soroban requires canonical map ordering; the current SDK writes `to` first.
        const encoded = xdr.ScVal.scvVec(
          recipients.map(({ to, amount }) =>
            xdr.ScVal.scvMap([
              new xdr.ScMapEntry({
                key: xdr.ScVal.scvSymbol("amount"),
                val: nativeToScVal(amount, { type: "i128" }),
              }),
              new xdr.ScMapEntry({
                key: xdr.ScVal.scvSymbol("to"),
                val: new Address(to).toScVal(),
              }),
            ]),
          ),
        );
        const result = await submitOperation(
          clientConfig,
          "create_invoice",
          [
            new Address(source.publicKey()).toScVal(),
            nativeToScVal(invoiceId, { type: "u64" }),
            nativeToScVal(total, { type: "i128" }),
            encoded,
            new Address(token).toScVal(),
          ],
          source,
        );
        if (!result.success) reportTransaction(result);
        writeJson({ invoiceId, hash: result.hash });
      }),
  );

  root.addCommand(
    operationalCommand("release", "Release payments for an invoice", true)
      .requiredOption("--invoice-id <id>", "Invoice ID")
      .action(async (opts, command: Command) => {
        const invoiceId = integer(opts.invoiceId, "Invoice ID", MAX_U64);
        const { clientConfig } = operationalConfig("split", opts, command);
        const source = await operationalSigner(opts);
        reportTransaction(
          await new SplitClient(clientConfig).releasePayment(invoiceId, source),
        );
      }),
  );

  root.addCommand(
    operationalCommand("retry-failed", "Retry a failed recipient payout", true)
      .requiredOption("--invoice-id <id>", "Invoice ID")
      .requiredOption("--recipient <address>", "Recipient G-address")
      .action(async (opts, command: Command) => {
        const invoiceId = integer(opts.invoiceId, "Invoice ID", MAX_U64);
        const recipient = accountAddress(opts.recipient, "Recipient");
        const { clientConfig } = operationalConfig("split", opts, command);
        const source = await operationalSigner(opts);
        reportTransaction(
          await new SplitClient(clientConfig).retryFailedPayout(
            invoiceId,
            recipient,
            source,
          ),
        );
      }),
  );

  root.addCommand(
    operationalCommand("info", "Show an invoice and its status")
      .requiredOption("--invoice-id <id>", "Invoice ID")
      .action(async (opts, command: Command) => {
        const invoiceId = integer(opts.invoiceId, "Invoice ID", MAX_U64);
        const { clientConfig } = operationalConfig("split", opts, command);
        // The typed invoice decoder does not handle the deployed status vector.
        const invoice: unknown = await new bcForgeClient(
          clientConfig,
        ).getSplitInvoice(invoiceId);
        if (invoice == null)
          throw new Error(
            `Unable to read invoice ${invoiceId}: not found or RPC query failed`,
          );
        writeJson(invoice);
      }),
  );

  return root;
}
