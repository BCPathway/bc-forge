// SPDX-License-Identifier: MIT
import { Command } from "commander";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { bcForgeClient, type TransactionResult } from "@bc-forge/sdk";
import { addNetworkOptions } from "../network.js";
import { getSecretKey } from "../utils/config.js";
import { resolveContractIdOption } from "../utils/registry.js";
import logger from "../utils/logger.js";
import {
  checkMainnetAdmin,
  type MainnetGuardOptions,
  type MainnetGuardResult,
} from "../utils/mainnet-guard.js";
import { parseTokenAmount } from "../utils/amount.js";

export interface TransferCapableClient {
  getDecimals(): Promise<number>;
  transfer(
    from: string,
    to: string,
    amount: bigint,
    source?: Keypair
  ): Promise<TransactionResult>;
}

export async function runTransfer(params: {
  client: TransferCapableClient;
  recipient: string;
  amount: string;
  networkPassphrase: string;
  secretKey: string;
  forceSingleSigner?: boolean;
  guard?: (opts: MainnetGuardOptions) => Promise<MainnetGuardResult>;
}): Promise<{
  from: string;
  recipient: string;
  amount: bigint;
  success: boolean;
  hash: string;
}> {
  const recipient = params.recipient.trim();
  if (!StrKey.isValidEd25519PublicKey(recipient)) {
    throw new Error(`Invalid recipient address: ${params.recipient}`);
  }
  const decimals = await params.client.getDecimals();
  const baseUnits = parseTokenAmount(params.amount, decimals);
  const keypair = Keypair.fromSecret(params.secretKey);
  const from = keypair.publicKey();
  const guardFn = params.guard ?? checkMainnetAdmin;
  const guardResult = await guardFn({
    networkPassphrase: params.networkPassphrase,
    admin: from,
    forceSingleSigner: params.forceSingleSigner,
    interactive: false,
  });
  if (!guardResult.allowed) {
    throw new Error(guardResult.reason ?? "Transfer aborted by mainnet guard.");
  }
  const tx = await params.client.transfer(from, recipient, baseUnits, keypair);
  return { from, recipient, amount: baseUnits, success: tx.success, hash: tx.hash };
}

function parsePositiveInteger(text: string): bigint | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  if (!/^\d+$/.test(trimmed)) return null;
  const n = BigInt(trimmed);
  return n > 0n ? n : null;
}

/**
 * `transfer <recipient> <amount>` for authenticated token transfers.
 *
 * Contract mapping:
 *   transfer -> transfer(from, to, amount) via SDK client.transfer
 *
 * Validates the recipient address and amount before submission, applies the
 * mainnet guard before any signing/submission, and outputs confirmation/hash
 * in human and --json modes.
 */
export function createTransferCommand(): Command {
  const cmd = new Command("transfer").description(
    "Transfer tokens to a recipient address (authenticated)"
  );
  cmd
    .argument("<recipient>", "Recipient Stellar public key (G...)")
    .argument("<amount>", "Amount to transfer (integer string in base units)")
    .option("--contract-id <id>", "Token contract ID, or a deployment alias for the selected network")
    .option("--from <address>", "Sender Stellar public key (defaults to configured secret key)")
    .option("--source <secret>", "Sender secret key (required to sign)")
    .option("--json", "Emit machine-readable JSON output", false)
    .option("--force-single-signer-unsecure", "Bypass single-signer mainnet confirmation", false);

  addNetworkOptions(cmd);

  cmd.action(async (opts: {
    recipient: string;
    amount: string;
    contractId?: string;
    from?: string;
    source?: string;
    json?: boolean;
    forceSingleSignerUnsecure?: boolean;
    rpcUrl?: string;
    networkPassphrase?: string;
  }) => {
    try {
      // Validate recipient address
      if (!StrKey.isValidEd25519PublicKey(opts.recipient.trim())) {
        throw new Error(`Invalid recipient address: ${opts.recipient}`);
      }

      // Validate amount in token precision
      const amount = parsePositiveInteger(opts.amount);
      if (amount === null) {
        throw new Error(`Invalid amount: ${opts.amount}. Must be a positive whole number.`);
      }

      const contractId = resolveContractIdOption({} as any, opts.contractId) ?? opts.contractId;
      if (!contractId) {
        throw new Error(
          "No contract id: pass --contract-id <id> or set CONTRACT_ID in the environment."
        );
      }

      // Resolve sender address and signing keypair
      const from = opts.from || getSecretKey();
      if (!from) {
        throw new Error(
          "No sender: pass --from <address> or set SECRET_KEY in the environment."
        );
      }
      const sourceKeypair = opts.source ? Keypair.fromSecret(opts.source) : undefined;

      // Mainnet guard before signed mutation
      const admin = getSecretKey();
      if (admin) {
        const guard = await checkMainnetAdmin({
          networkPassphrase: opts.networkPassphrase!,
          admin,
          forceSingleSigner: opts.forceSingleSignerUnsecure,
          interactive: false,
        });
        if (!guard.allowed) {
          logger.error(guard.reason ?? "Transfer aborted by mainnet guard.");
          process.exitCode = 1;
          return;
        }
      }

      const client = new bcForgeClient({
        rpcUrl: opts.rpcUrl!,
        networkPassphrase: opts.networkPassphrase!,
        contractId,
      });

      const result = await client.transfer(from, opts.recipient.trim(), amount, sourceKeypair);

      if (opts.json) {
        process.stdout.write(JSON.stringify({
          from,
          recipient: opts.recipient.trim(),
          amount: amount.toString(),
          success: result.success,
          hash: result.hash,
        }) + "\n");
      } else {
        logger.info(
          `Transferred ${amount} from ${from} to ${opts.recipient.trim()}` +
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
