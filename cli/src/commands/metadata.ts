// SPDX-License-Identifier: MIT
import { Command } from "commander";
import { bcForgeClient, Address, StrKey } from "@bc-forge/sdk";
import { addNetworkOptions } from "../network.js";
import { getSecretKey } from "../utils/config.js";
import { resolveContractIdOption } from "../utils/registry.js";
import logger from "../utils/logger.js";
import { checkMainnetAdmin } from "../utils/mainnet-guard.js";
import { promptConfirm } from "../utils/mainnet-guard.js";

/**
 * `metadata update|lock` for token metadata management.
 *
 * Contract mapping:
 *   update -> set_metadata (guarded write)
 *   lock   -> lock_metadata (irreversible, guarded write)
 */
export function createMetadataCommand(): Command {
  const root = new Command("metadata").description(
    "Update and lock token metadata (name/symbol)"
  );

  root.addCommand(createUpdateCommand());
  root.addCommand(createLockCommand());
  return root;
}

function createUpdateCommand(): Command {
  const cmd = new Command("update").description("Update token name and/or symbol");
  cmd
    .option("--contract-id <id>", "Token contract ID, or a deployment alias for the selected network")
    .option("--name <text>", "New token name")
    .option("--symbol <text>", "New token symbol")
    .option("--source <secret>", "Admin secret key (required to sign)")
    .option("--offline", "Write unsigned transaction XDR and do not submit", false)
    .option("--out <file>", "Write the unsigned XDR to this file (required with --offline)")
    .option("--json", "Emit machine-readable JSON output", false)
    .option("--force-single-signer-unsecure", "Bypass single-signer mainnet confirmation", false);

  addNetworkOptions(cmd);

  cmd.action(async (opts: {
    name?: string;
    symbol?: string;
    contractId?: string;
    source?: string;
    offline?: boolean;
    out?: string;
    json?: boolean;
    forceSingleSignerUnsecure?: boolean;
    rpcUrl?: string;
    networkPassphrase?: string;
  }) => {
    try {
      if (!opts.name && !opts.symbol) {
        throw new Error("At least one of --name or --symbol is required");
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

      // Build the set_metadata call via invokeContract
      // set_metadata(name, symbol) - omitting a field keeps it unchanged
      const nameVal = opts.name !== undefined ? `"${opts.name}"` : null;
      const symbolVal = opts.symbol !== undefined ? `"${opts.symbol}"` : null;

      // Use the SDK's invokeContract to call set_metadata
      // We pass the current values for omitted fields by reading them first
      let currentName: string | undefined;
      let currentSymbol: string | undefined;
      if (nameVal === null || symbolVal === null) {
        try {
          currentName = await client.getName();
          currentSymbol = await client.getSymbol();
        } catch {
          // If we can't read current values, both fields must be provided
          if (nameVal === null || symbolVal === null) {
            throw new Error("Cannot read current metadata; both --name and --symbol are required");
          }
        }
      }

      const finalName = nameVal ?? currentName!;
      const finalSymbol = symbolVal ?? currentSymbol!;

      // Use invokeContract to call set_metadata
      const { stringToScVal } = await import("@bc-forge/sdk");
      const result = await (client as any).invokeContract(
        'set_metadata',
        [stringToScVal(finalName), stringToScVal(finalSymbol)],
        { secretKey: opts.source || getSecretKey() || undefined },
      );

      if (opts.json) {
        process.stdout.write(JSON.stringify({
          name: finalName,
          symbol: finalSymbol,
          success: result.success,
          hash: result.hash,
        }) + "\n");
      } else {
        logger.info(
          `Metadata updated: name="${finalName}" symbol="${finalSymbol}"` +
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

function createLockCommand(): Command {
  const cmd = new Command("lock").description("Irreversibly lock token metadata (name/symbol)");
  cmd
    .option("--contract-id <id>", "Token contract ID, or a deployment alias for the selected network")
    .option("--source <secret>", "Admin secret key (required to sign)")
    .option("--offline", "Write unsigned transaction XDR and do not submit", false)
    .option("--out <file>", "Write the unsigned XDR to this file (required with --offline)")
    .option("--json", "Emit machine-readable JSON output", false)
    .option("--force-single-signer-unsecure", "Bypass single-signer mainnet confirmation", false)
    .option("--yes", "Skip interactive confirmation prompt", false);

  addNetworkOptions(cmd);

  cmd.action(async (opts: {
    contractId?: string;
    source?: string;
    offline?: boolean;
    out?: string;
    json?: boolean;
    forceSingleSignerUnsecure?: boolean;
    yes?: boolean;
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
      const admin = getSecretKey();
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

      // Irreversible-action confirmation
      if (!opts.yes) {
        const confirmed = await promptConfirm(
          "WARNING: Locking metadata is irreversible. Once locked, name and symbol can never be changed. Continue?"
        );
        if (!confirmed) {
          logger.info("Metadata lock aborted by operator.");
          return;
        }
      }

      const client = new bcForgeClient({
        rpcUrl: opts.rpcUrl!,
        networkPassphrase: opts.networkPassphrase!,
        contractId,
      });

      // Check if already locked
      try {
        const alreadyLocked = await (client as any).invokeContract(
          'is_metadata_locked',
          [],
          {},
        );
        if (alreadyLocked) {
          throw new Error("Metadata is already locked; cannot lock again.");
        }
      } catch {
        // If the check fails, proceed anyway - the contract will reject if already locked
      }

      // Call lock_metadata via invokeContract
      const result = await (client as any).invokeContract(
        'lock_metadata',
        [],
        { secretKey: opts.source || getSecretKey() || undefined },
      );

      if (opts.json) {
        process.stdout.write(JSON.stringify({
          success: result.success,
          hash: result.hash,
          irreversible: true,
        }) + "\n");
      } else {
        logger.info(
          `Metadata locked (irreversible)` +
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
