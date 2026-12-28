// SPDX-License-Identifier: MIT
import { Command } from "commander";
import { bcForgeClient } from "@bc-forge/sdk";
import { addNetworkOptions } from "../network.js";
import { loadAccounts, resolveAccount } from "../utils/address-book.js";
import { resolveSourceSecret } from "../utils/config.js";
import { resolveContractIdOption } from "../utils/registry.js";
import logger from "../utils/logger.js";
import { writeJson } from "../utils/output.js";

export interface BatchMintRecipient {
  to: string;
  amount: string;
}

/**
 * Parse one `address:amount` spec for `batch_mint`.
 * The amount is the trailing colon-separated field so addresses stay intact.
 */
export function parseRecipientSpec(spec: string): BatchMintRecipient {
  const separator = spec.lastIndexOf(":");
  if (separator <= 0 || separator === spec.length - 1) {
    throw new Error(
      `Invalid recipient "${spec}". Expected <address>:<amount>.`,
    );
  }
  const to = spec.slice(0, separator).trim();
  const amount = spec.slice(separator + 1).trim();
  if (!/^[1-9]\d*$/.test(amount)) {
    throw new Error(
      `Invalid amount "${amount}" for recipient ${to}. Expected a positive integer.`,
    );
  }
  if (to.length === 0) {
    throw new Error(`Invalid recipient "${spec}". Address is empty.`);
  }
  return { to, amount };
}

export function createBatchMintCommand(): Command {
  const cmd = new Command("batch-mint")
    .description(
      "Batch mint tokens to multiple recipients (address:amount).",
    )
    .requiredOption("--contract-id <id>", "Contract ID of the token to mint")
    .option(
      "--source <secret>",
      "Minter source account secret key (use STELLAR_SECRET_KEY instead)",
    )
    .option("--dry-run", "Validate and print the invocation without submitting", false)
    .option("--json", "Print result as JSON")
    .option(
      "--recipient <address:amount>",
      "Recipient public key or address-book name, and amount (repeatable)",
      (value: string, previous: BatchMintRecipient[]) => {
        const parsed = parseRecipientSpec(value);
        const accounts = loadAccounts();
        previous.push({
          to: resolveAccount(parsed.to, accounts),
          amount: parsed.amount,
        });
        return previous;
      },
      [] as BatchMintRecipient[],
    );

  addNetworkOptions(cmd);

  cmd.action(
    async (opts: { recipient?: BatchMintRecipient[]; source?: string; dryRun?: boolean; json?: boolean; rpcUrl?: string; networkPassphrase?: string; contractId?: string }, command) => {
      try {
        const recipients = (opts.recipient ?? []).map((r) => ({ ...r }));
        if (recipients.length === 0) {
          throw new Error(
            "batch-mint requires at least one --recipient <address:amount>.",
          );
        }
        const accounts = loadAccounts();
        const resolvedRecipients = recipients.map((recipient) => ({
          to: resolveAccount(recipient.to, accounts),
          amount: recipient.amount,
        }));

        const contractId = resolveContractIdOption(command, opts.contractId) ?? opts.contractId;
        if (!contractId) {
          throw new Error("No contract id: pass --contract-id <id> or set CONTRACT_ID in the environment.");
        }

        if (opts.dryRun) {
          const payload = { action: "batch-mint", dryRun: true, contractId, recipients: resolvedRecipients };
          if (opts.json) writeJson(payload);
          else {
            logger.info(`Dry run: batch-mint ${resolvedRecipients.length} recipient(s) on ${contractId}`);
            for (const r of resolvedRecipients) logger.info(`  ${r.to}: ${r.amount}`);
          }
          return;
        }

        const secret = await resolveSourceSecret(opts.source);
        const client = new bcForgeClient({
          rpcUrl: opts.rpcUrl as string,
          networkPassphrase: opts.networkPassphrase as string,
          contractId,
        });

        // Prefer batchMint if available; fall back to generic invoke-style method.
        const anyClient = client as any;
        let result: any;
        if (typeof anyClient.batchMint === "function") {
          result = await anyClient.batchMint(resolvedRecipients, secret);
        } else {
          throw new Error("SDK client does not expose batchMint(); update @bc-forge/sdk or use a supported client method.");
        }

        if (opts.json) {
          writeJson({ action: "batch-mint", submitted: true, contractId, recipients: resolvedRecipients, result });
        } else {
          logger.info(`Batch mint submitted for ${resolvedRecipients.length} recipient(s).`);
        }
      } catch (err: unknown) {
        logger.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    },
  );

  return cmd;
}
