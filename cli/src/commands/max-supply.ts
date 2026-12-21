// SPDX-License-Identifier: MIT
import { Command } from "commander";
import { Keypair } from "@stellar/stellar-sdk";
import { bcForgeClient, type TransactionResult } from "@bc-forge/sdk";
import { addNetworkOptions } from "../network.js";
import { parseBaseUnitsAmount } from "../utils/amount.js";
import { resolveSourceSecret } from "../utils/config.js";
import {
  checkMainnetAdmin,
  type FetchAccountSigners,
  type MainnetGuardResult,
} from "../utils/mainnet-guard.js";
import { writeJson } from "../utils/output.js";
import { resolveContractIdOption } from "../utils/registry.js";
import logger from "../utils/logger.js";

/** Read-only subset used by `max-supply show`. */
export interface SupplyCapReadClient {
  getMaxSupply(): Promise<bigint | null>;
}

/** Write-capable subset used by `max-supply set`. */
export interface SupplyCapWriteClient extends SupplyCapReadClient {
  setMaxSupply(
    maxSupply: bigint,
    source?: Keypair
  ): Promise<TransactionResult>;
}

export interface RunMaxSupplyShowResult {
  /** Exact cap in base units, or `null` when unbounded. */
  maxSupply: bigint | null;
}

/** Read the cap without signing or touching any secret. */
export async function runMaxSupplyShow(options: {
  client: SupplyCapReadClient;
}): Promise<RunMaxSupplyShowResult> {
  const maxSupply = await options.client.getMaxSupply();
  return { maxSupply };
}

export interface RunMaxSupplySetOptions {
  client: SupplyCapWriteClient;
  /** Exact cap in base units (whole integer, digits only). */
  amount: string;
  networkPassphrase: string;
  secretKey: string;
  forceSingleSigner?: boolean;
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

export interface RunMaxSupplySetResult {
  maxSupply: bigint;
  success: boolean;
  hash: string;
  /** Raw contract return value when the wrapper returns one. */
  returnValue?: unknown;
}

/**
 * Parse the exact cap, apply the mainnet guard, then submit the update.
 * Any rejection from the guard surfaces before `setMaxSupply` is called.
 */
export async function runMaxSupplySet(
  options: RunMaxSupplySetOptions
): Promise<RunMaxSupplySetResult> {
  const maxSupply = parseBaseUnitsAmount(options.amount);
  const source = Keypair.fromSecret(options.secretKey);
  const admin = source.publicKey();

  const guard = options.guard ?? checkMainnetAdmin;
  const guardResult = await guard({
    networkPassphrase: options.networkPassphrase,
    admin,
    forceSingleSigner: options.forceSingleSigner,
    interactive: options.interactive,
    fetchAccount: options.fetchAccount,
    confirm: options.confirm,
    warn: options.warn,
  });
  if (!guardResult.allowed) {
    throw new Error(
      guardResult.reason ?? "Max supply update aborted by mainnet guard."
    );
  }

  const result = await options.client.setMaxSupply(maxSupply, source);
  if (!result.success) {
    throw new Error(
      `Max supply update was not applied (tx ${result.hash ?? "unknown"}).`
    );
  }
  return {
    maxSupply,
    success: result.success,
    hash: result.hash,
    returnValue: result.returnValue,
  };
}

/** Register `bc-forge max-supply show|set`. */
export function createMaxSupplyCommand(): Command {
  const root = new Command("max-supply").description(
    "Read or update the token maximum supply cap"
  );

  const show = new Command("show")
    .description("Show the token maximum supply cap (read-only, no signing)")
    .option(
      "--contract-id <id>",
      "Contract ID, or a deployment alias for the selected network"
    )
    .option("--json", "Print the cap as JSON (bigint as decimal string)");
  addNetworkOptions(show);
  show.action(
    async (
      opts: {
        contractId?: string;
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
        const client = new bcForgeClient({
          rpcUrl: opts.rpcUrl as string,
          networkPassphrase: opts.networkPassphrase as string,
          contractId,
        });
        const { maxSupply } = await runMaxSupplyShow({ client });
        if (opts.json) {
          writeJson({
            maxSupply: maxSupply === null ? null : maxSupply.toString(),
          });
        } else if (maxSupply === null) {
          logger.info("Max supply: unlimited (no cap configured)");
        } else {
          logger.info(`Max supply: ${maxSupply.toString()} base units`);
        }
      } catch (err: unknown) {
        logger.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    }
  );

  const set = new Command("set")
    .description("Set the token maximum supply cap (admin/mainnet-guarded)")
    .argument(
      "<amount>",
      "Exact cap in base units (non-negative whole integer, no decimals)"
    )
    .option(
      "--contract-id <id>",
      "Contract ID, or a deployment alias for the selected network"
    )
    .option("--source <secret>", "Minter/Admin source account secret key")
    .option(
      "--force-single-signer-unsecure",
      "Allow a mainnet update from a single-signer account (unsafe)",
      false
    )
    .option("--json", "Print the result as JSON (bigint as decimal string)");
  addNetworkOptions(set);
  set.action(
    async (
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
        const result = await runMaxSupplySet({
          client,
          amount,
          networkPassphrase: opts.networkPassphrase as string,
          secretKey,
          forceSingleSigner: opts.forceSingleSignerUnsecure,
        });
        if (opts.json) {
          writeJson({
            maxSupply: result.maxSupply.toString(),
            success: result.success,
            hash: result.hash,
            ...(result.returnValue !== undefined
              ? {
                  returnValue:
                    typeof result.returnValue === "bigint"
                      ? result.returnValue.toString()
                      : result.returnValue,
                }
              : {}),
          });
        } else {
          logger.success(
            `Max supply set to ${result.maxSupply.toString()} base units (tx ${result.hash})`
          );
        }
      } catch (err: unknown) {
        logger.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    }
  );

  root.addCommand(show);
  root.addCommand(set);
  return root;
}
