// SPDX-License-Identifier: MIT
import { Command } from "commander";
import { Keypair } from "@stellar/stellar-sdk";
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
import { parseBaseUnitsAmount } from "../utils/amount.js";

export interface SupplyCapWriteClient {
  getMaxSupply(): Promise<bigint | null>;
  setMaxSupply(maxSupply: bigint, source?: Keypair): Promise<TransactionResult>;
}

export async function runMaxSupplyShow(params: {
  client: Pick<SupplyCapWriteClient, "getMaxSupply">;
}): Promise<{ maxSupply: bigint | null }> {
  const maxSupply = await params.client.getMaxSupply();
  return { maxSupply };
}

export async function runMaxSupplySet(params: {
  client: Pick<SupplyCapWriteClient, "setMaxSupply">;
  amount: string;
  networkPassphrase: string;
  secretKey: string;
  forceSingleSigner?: boolean;
  guard?: (opts: MainnetGuardOptions) => Promise<MainnetGuardResult>;
}): Promise<{ maxSupply: bigint; success: boolean; hash: string }> {
  const maxSupply = parseBaseUnitsAmount(params.amount);
  const keypair = Keypair.fromSecret(params.secretKey);
  const guardFn = params.guard ?? checkMainnetAdmin;
  const guardResult = await guardFn({
    networkPassphrase: params.networkPassphrase,
    admin: keypair.publicKey(),
    forceSingleSigner: params.forceSingleSigner,
    interactive: false,
  });
  if (!guardResult.allowed) {
    throw new Error(
      guardResult.reason ?? "Max supply update rejected by mainnet guard."
    );
  }
  const tx = await params.client.setMaxSupply(maxSupply, keypair);
  return { maxSupply, success: tx.success, hash: tx.hash };
}

function parseBigInt(text: string): bigint | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  if (!/^\d+$/.test(trimmed)) return null;
  return BigInt(trimmed);
}

/**
 * `max-supply show` and `max-supply set` for token supply-cap management.
 *
 * Contract mapping:
 *   show   -> max_supply (read)
 *   set    -> set_max_supply (guarded write)
 *
 * Reads do not sign; writes apply the mainnet guard before submission.
 * Both support --json output.
 */
export function createMaxSupplyCommand(): Command {
  const root = new Command("max-supply").description(
    "Show or set the token maximum supply cap"
  );

  root.addCommand(createShowCommand());
  root.addCommand(createSetCommand());
  return root;
}

function createShowCommand(): Command {
  const cmd = new Command("show").description("Show the configured maximum supply cap");
  cmd
    .option("--contract-id <id>", "Token contract ID, or a deployment alias for the selected network")
    .option("--json", "Emit machine-readable JSON output", false);

  addNetworkOptions(cmd);

  cmd.action(async (opts: {
    contractId?: string;
    json?: boolean;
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

      const client = new bcForgeClient({
        rpcUrl: opts.rpcUrl!,
        networkPassphrase: opts.networkPassphrase!,
        contractId,
      });

      const maxSupply = await client.getMaxSupply();

      if (opts.json) {
        process.stdout.write(JSON.stringify({
          contractId,
          maxSupply: maxSupply === null ? null : maxSupply.toString(),
          unbounded: maxSupply === null,
        }) + "\n");
      } else {
        if (maxSupply === null) {
          logger.info(`Maximum supply: unbounded (no cap configured)`);
        } else {
          logger.info(`Maximum supply: ${maxSupply}`);
        }
      }
    } catch (err: unknown) {
      logger.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

  return cmd;
}

function createSetCommand(): Command {
  const cmd = new Command("set").description("Set (or raise) the maximum supply cap");
  cmd
    .argument("<maxSupply>", "New maximum supply cap (integer string in base units)")
    .option("--contract-id <id>", "Token contract ID, or a deployment alias for the selected network")
    .option("--source <secret>", "Admin secret key (required to sign)")
    .option("--json", "Emit machine-readable JSON output", false)
    .option("--force-single-signer-unsecure", "Bypass single-signer mainnet confirmation", false);

  addNetworkOptions(cmd);

  cmd.action(async (opts: {
    maxSupply: string;
    contractId?: string;
    source?: string;
    json?: boolean;
    forceSingleSignerUnsecure?: boolean;
    rpcUrl?: string;
    networkPassphrase?: string;
  }) => {
    try {
      const maxSupply = parseBigInt(opts.maxSupply);
      if (maxSupply === null) {
        throw new Error(`Invalid max supply: ${opts.maxSupply}. Must be a non-negative integer.`);
      }

      const contractId = resolveContractIdOption({} as any, opts.contractId) ?? opts.contractId;
      if (!contractId) {
        throw new Error(
          "No contract id: pass --contract-id <id> or set CONTRACT_ID in the environment."
        );
      }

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
          logger.error(guard.reason ?? "Max supply update rejected by mainnet guard.");
          process.exitCode = 1;
          return;
        }
      }

      const client = new bcForgeClient({
        rpcUrl: opts.rpcUrl!,
        networkPassphrase: opts.networkPassphrase!,
        contractId,
      });

      const sourceKeypair = opts.source ? Keypair.fromSecret(opts.source) : undefined;
      const result = await client.setMaxSupply(maxSupply, sourceKeypair);

      if (opts.json) {
        process.stdout.write(JSON.stringify({
          maxSupply: maxSupply.toString(),
          success: result.success,
          hash: result.hash,
        }) + "\n");
      } else {
        logger.info(
          `Maximum supply set to ${maxSupply}` +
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
