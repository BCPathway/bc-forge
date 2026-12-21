// SPDX-License-Identifier: MIT
import { Command } from "commander";
import { Keypair } from "@stellar/stellar-sdk";
import { bcForgeClient, type TransactionResult } from "@bc-forge/sdk";
import { addNetworkOptions } from "../network.js";
import { resolveAccount } from "../utils/address-book.js";
import { parseTokenAmount } from "../utils/amount.js";
import { resolveSourceSecret } from "../utils/config.js";
import {
  checkMainnetAdmin,
  type FetchAccountSigners,
  type MainnetGuardResult,
} from "../utils/mainnet-guard.js";
import { writeJson } from "../utils/output.js";
import { resolveContractIdOption } from "../utils/registry.js";
import logger from "../utils/logger.js";

/** The subset of `bcForgeClient` the transfer command uses. */
export interface TransferCapableClient {
  getDecimals(): Promise<number>;
  transfer(
    from: string,
    to: string,
    amount: bigint,
    source?: Keypair
  ): Promise<TransactionResult>;
}

export interface RunTransferOptions {
  client: TransferCapableClient;
  /** Recipient address or address-book name. */
  recipient: string;
  /** Amount in token units (may contain a decimal point). */
  amount: string;
  networkPassphrase: string;
  /** Sender secret key used to sign and submit. */
  secretKey: string;
  forceSingleSigner?: boolean;
  /** Injectable guard for tests; defaults to {@link checkMainnetAdmin}. */
  guard?: (opts: {
    networkPassphrase: string;
    admin: string;
    forceSingleSigner?: boolean;
    interactive?: boolean;
    fetchAccount?: FetchAccountSigners;
    confirm?: (question: string) => Promise<boolean>;
    warn?: (message: string) => void;
  }) => Promise<MainnetGuardResult>;
  interactive?: boolean;
  fetchAccount?: FetchAccountSigners;
  confirm?: (question: string) => Promise<boolean>;
  warn?: (message: string) => void;
}

export interface RunTransferResult {
  from: string;
  recipient: string;
  amount: bigint;
  hash: string;
}

/**
 * Validate the recipient and amount, apply the mainnet guard, then submit the
 * transfer via the SDK. Validation happens before the guard and before any
 * signing/submission so a precision error fails immediately.
 */
export async function runTransfer(
  options: RunTransferOptions
): Promise<RunTransferResult> {
  // Validate recipient (StrKey checksum or address-book entry).
  const recipient = resolveAccount(options.recipient);

  // Token precision comes from the contract; parse against it before signing.
  const decimals = await options.client.getDecimals();
  const amount = parseTokenAmount(options.amount, decimals);

  const source = Keypair.fromSecret(options.secretKey);
  const from = source.publicKey();

  const guard = options.guard ?? checkMainnetAdmin;
  const guardResult = await guard({
    networkPassphrase: options.networkPassphrase,
    admin: from,
    forceSingleSigner: options.forceSingleSigner,
    interactive: options.interactive,
    fetchAccount: options.fetchAccount,
    confirm: options.confirm,
    warn: options.warn,
  });
  if (!guardResult.allowed) {
    throw new Error(guardResult.reason ?? "Transfer aborted by mainnet guard.");
  }

  const result = await options.client.transfer(from, recipient, amount, source);
  if (!result.success) {
    throw new Error(`Transfer failed (tx ${result.hash ?? "unknown"}).`);
  }
  return { from, recipient, amount, hash: result.hash };
}

/** Register `bc-forge transfer <recipient> <amount>`. */
export function createTransferCommand(): Command {
  const cmd = new Command("transfer")
    .description("Transfer tokens to a recipient")
    .argument("<recipient>", "Recipient Stellar address or address-book name")
    .argument("<amount>", "Amount in token units (for example 12.5)")
    .option(
      "--contract-id <id>",
      "Contract ID, or a deployment alias for the selected network"
    )
    .option("--source <secret>", "Sender source account secret key")
    .option(
      "--force-single-signer-unsecure",
      "Allow a mainnet transfer from a single-signer account (unsafe)",
      false
    )
    .option("--json", "Print the confirmation as JSON");

  addNetworkOptions(cmd);

  cmd.action(
    async (
      recipient: string,
      amount: string,
      opts: {
        contractId?: string;
        source?: string;
        forceSingleSignerUnsecure?: boolean;
        json?: boolean;
        rpcUrl?: string;
        networkPassphrase?: string;
      },
      command: Command
    ) => {
      try {
        const contractId =
          resolveContractIdOption(command, opts.contractId) ?? opts.contractId;
        if (!contractId) {
          throw new Error(
            "No contract id: pass --contract-id <id> or set CONTRACT_ID in the environment."
          );
        }
        const secretKey = await resolveSourceSecret(opts.source);
        const client = new bcForgeClient({
          rpcUrl: opts.rpcUrl as string,
          networkPassphrase: opts.networkPassphrase as string,
          contractId,
        });

        const result = await runTransfer({
          client,
          recipient,
          amount,
          networkPassphrase: opts.networkPassphrase as string,
          secretKey,
          forceSingleSigner: opts.forceSingleSignerUnsecure,
        });

        if (opts.json) {
          writeJson({
            from: result.from,
            recipient: result.recipient,
            amount: result.amount.toString(),
            hash: result.hash,
          });
        } else {
          logger.success(
            `Transferred ${result.amount.toString()} base units to ${result.recipient} (tx ${result.hash})`
          );
        }
      } catch (err: unknown) {
        logger.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    }
  );

  return cmd;
}
