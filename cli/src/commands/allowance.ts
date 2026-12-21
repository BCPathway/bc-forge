// SPDX-License-Identifier: MIT
import { Command } from "commander";
import { bcForgeClient } from "@bc-forge/sdk";
import { addNetworkOptions } from "../network.js";
import { getSecretKey } from "../utils/config.js";
import { resolveContractIdOption } from "../utils/registry.js";
import logger from "../utils/logger.js";
import { checkMainnetAdmin } from "../utils/mainnet-guard.js";
import { formatAmount } from "../utils/output.js";

/**
 * `allowance show|approve|revoke` for SEP-41 token allowance management.
 *
 * Contract mapping:
 *   show   -> allowance (read)
 *   approve -> approve (guarded write)
 *   revoke  -> approve with amount 0 (guarded write)
 */
export function createAllowanceCommand(): Command {
  const root = new Command("allowance").description(
    "Show, approve, or revoke token spending allowances (SEP-41)"
  );

  root.addCommand(createShowCommand());
  root.addCommand(createApproveCommand());
  root.addCommand(createRevokeCommand());
  return root;
}

function createShowCommand(): Command {
  const cmd = new Command("show").description("Show the spending allowance from owner to spender");
  cmd
    .argument("<owner>", "Token owner Stellar public key (G...)")
    .argument("<spender>", "Spender Stellar public key (G...)")
    .option("--contract-id <id>", "Token contract ID, or a deployment alias for the selected network")
    .option("--json", "Emit machine-readable JSON output", false);

  addNetworkOptions(cmd);

  cmd.action(async (opts: { owner: string; spender: string; contractId?: string; json?: boolean; rpcUrl?: string; networkPassphrase?: string }) => {
    try {
      const contractId = resolveContractIdOption({} as any, opts.contractId) ?? opts.contractId;
      if (!contractId) {
        throw new Error(
          "No contract id: pass --contract-id <id> or set CONTRACT_ID in the environment."
        );
      }

      const client = new bcForgeClient({
        rpcUrl: opts.rpcUrl!,
        networkPassphrase: opts.networkPassphrase!,
        contractId,
      });

      const allowance = await client.getAllowance(opts.owner, opts.spender);

      if (opts.json) {
        process.stdout.write(JSON.stringify({ owner: opts.owner, spender: opts.spender, allowance: allowance.toString() }) + "\n");
      } else {
        logger.info(`Allowance ${opts.owner} -> ${opts.spender}: ${formatAmount(allowance)}`);
      }
    } catch (err: unknown) {
      logger.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

  return cmd;
}

function createApproveCommand(): Command {
  const cmd = new Command("approve").description("Approve a spender to spend tokens on your behalf");
  cmd
    .argument("<spender>", "Spender Stellar public key (G...)")
    .argument("<amount>", "Maximum amount to approve (integer string in base units)")
    .option("--contract-id <id>", "Token contract ID, or a deployment alias for the selected network")
    .option("--source <secret>", "Owner secret key (required to sign)")
    .option("--public-key <key>", "Owner public key (required with --offline)")
    .option("--offline", "Write unsigned transaction XDR and do not submit", false)
    .option("--out <file>", "Write the unsigned XDR to this file (required with --offline)")
    .option("--expiration-ledger <ledger>", "Expiration ledger sequence (0 = no expiration)", "0")
    .option("--json", "Emit machine-readable JSON output", false)
    .option("--force-single-signer-unsecure", "Bypass single-signer mainnet confirmation", false);

  addNetworkOptions(cmd);

  cmd.action(async (opts: {
    spender: string;
    amount: string;
    contractId?: string;
    source?: string;
    publicKey?: string;
    offline?: boolean;
    out?: string;
    expirationLedger?: string;
    json?: boolean;
    forceSingleSignerUnsecure?: boolean;
    rpcUrl?: string;
    networkPassphrase?: string;
  }) => {
    try {
      const contractId = resolveContractIdOption({} as any, opts.contractId) ?? opts.contractId;
      if (!contractId) {
        throw new Error(
          "No contract id: pass --contract-id <id> or set CONTRACT_ID in the environment."
        );
      }

      // Mainnet guard before signed mutation
      const admin = opts.publicKey || getSecretKey();
      if (admin) {
        const guard = await checkMainnetAdmin({
          networkPassphrase: opts.networkPassphrase!,
          admin,
          forceSingleSigner: opts.forceSingleSignerUnsecure,
          interactive: false,
        });
        if (!guard.allowed) {
          logger.error(guard.reason);
          process.exitCode = 1;
          return;
        }
      }

      const client = new bcForgeClient({
        rpcUrl: opts.rpcUrl!,
        networkPassphrase: opts.networkPassphrase!,
        contractId,
      });

      const amount = BigInt(opts.amount);
      const expirationLedger = BigInt(opts.expirationLedger ?? "0");

      const result = await client.approve(opts.spender, amount, {
        secretKey: opts.source || getSecretKey() || undefined,
      });

      if (opts.json) {
        process.stdout.write(JSON.stringify({
          spender: opts.spender,
          amount: amount.toString(),
          expirationLedger: expirationLedger.toString(),
          success: result.success,
          hash: result.hash,
        }) + "\n");
      } else {
        logger.info(
          `Approved ${opts.spender} to spend ${formatAmount(amount)}` +
          (result.success ? ` (tx ${result.hash})` : ` (failed: ${result.hash})`)
        );
      }
    } catch (err: unknown) {
      logger.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

  return cmd;
}

function createRevokeCommand(): Command {
  const cmd = new Command("revoke").description("Revoke a spender's allowance by approving zero");
  cmd
    .argument("<spender>", "Spender Stellar public key (G...)")
    .option("--contract-id <id>", "Token contract ID, or a deployment alias for the selected network")
    .option("--source <secret>", "Owner secret key (required to sign)")
    .option("--public-key <key>", "Owner public key (required with --offline)")
    .option("--offline", "Write unsigned transaction XDR and do not submit", false)
    .option("--out <file>", "Write the unsigned XDR to this file (required with --offline)")
    .option("--json", "Emit machine-readable JSON output", false)
    .option("--force-single-signer-unsecure", "Bypass single-signer mainnet confirmation", false);

  addNetworkOptions(cmd);

  cmd.action(async (opts: {
    spender: string;
    contractId?: string;
    source?: string;
    publicKey?: string;
    offline?: boolean;
    out?: string;
    json?: boolean;
    forceSingleSignerUnsecure?: boolean;
    rpcUrl?: string;
    networkPassphrase?: string;
  }) => {
    try {
      const contractId = resolveContractIdOption({} as any, opts.contractId) ?? opts.contractId;
      if (!contractId) {
        throw new Error(
          "No contract id: pass --contract-id <id> or set CONTRACT_ID in the environment."
        );
      }

      // Mainnet guard before signed mutation
      const admin = opts.publicKey || getSecretKey();
      if (admin) {
        const guard = await checkMainnetAdmin({
          networkPassphrase: opts.networkPassphrase!,
          admin,
          forceSingleSigner: opts.forceSingleSignerUnsecure,
          interactive: false,
        });
        if (!guard.allowed) {
          logger.error(guard.reason);
          process.exitCode = 1;
          return;
        }
      }

      const client = new bcForgeClient({
        rpcUrl: opts.rpcUrl!,
        networkPassphrase: opts.networkPassphrase!,
        contractId,
      });

      // Revoke by approving zero
      const result = await client.approve(opts.spender, BigInt(0), {
        secretKey: opts.source || getSecretKey() || undefined,
      });

      if (opts.json) {
        process.stdout.write(JSON.stringify({
          spender: opts.spender,
          amount: "0",
          success: result.success,
          hash: result.hash,
        }) + "\n");
      } else {
        logger.info(
          `Revoked allowance for ${opts.spender}` +
          (result.success ? ` (tx ${result.hash})` : ` (failed: ${result.hash})`)
        );
      }
    } catch (err: unknown) {
      logger.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

  return cmd;
}
