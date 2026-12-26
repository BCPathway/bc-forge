// SPDX-License-Identifier: MIT
import { Command } from "commander";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { bcForgeClient, type TransactionResult } from "@bc-forge/sdk";
import {
  addNetworkOptions,
  explicitNetworkOverrides,
  resolveNetworkConfig,
} from "../network.js";
import { getClientConfig, loadConfigFile, resolveSourceSecret } from "../utils/config.js";
import { resolveContractIdOption } from "../utils/registry.js";
import { resolveAccountReference } from "../utils/address-book.js";
import { checkMainnetAdmin, type MainnetGuardOptions } from "../utils/mainnet-guard.js";
import logger from "../utils/logger.js";
import { writeJson } from "../utils/output.js";

export type FreezeAction = "freeze" | "unfreeze";

/** Narrow SDK surface used by `bc-forge freeze` and `bc-forge unfreeze`. */
export interface FreezeCapableClient {
  freeze(account: string, source?: Keypair): Promise<TransactionResult>;
  unfreeze(account: string, source?: Keypair): Promise<TransactionResult>;
}

export type FreezeClientFactory = (config: {
  rpcUrl: string;
  networkPassphrase: string;
  contractId: string;
}) => FreezeCapableClient;

export interface FreezeRunOptions {
  action: FreezeAction;
  address: string;
  contractId: string;
  network: string;
  networkPassphrase: string;
  secretKey: string;
  client: FreezeCapableClient;
  forceSingleSigner?: boolean;
  /** Optional overrides for the mainnet guard (used in unit tests). */
  mainnetGuard?: Partial<
    Pick<MainnetGuardOptions, "interactive" | "fetchAccount" | "confirm" | "warn">
  >;
  checkMainnetGuard?: typeof checkMainnetAdmin;
  resolveAccount?: (ref: string) => string;
}

export interface FreezeRunResult {
  action: FreezeAction;
  address: string;
  contractId: string;
  network: string;
  success: boolean;
  hash: string;
}

/**
 * Validate and normalize a target Stellar account (`G...`) or contract (`C...`)
 * address (with optional address-book lookup).
 */
export function validateTargetAddress(
  rawAddress: string,
  resolveAccount: (ref: string) => string = resolveAccountReference,
): string {
  const trimmed = rawAddress.trim();
  if (!trimmed) {
    throw new Error("Target address is required.");
  }
  const resolved = resolveAccount(trimmed).trim();
  if (StrKey.isValidEd25519PublicKey(resolved) || StrKey.isValidContract(resolved)) {
    return resolved;
  }
  throw new Error(
    `Invalid address "${rawAddress}". Expected a valid Stellar public key (G...), contract address (C...), or address-book name.`,
  );
}

/**
 * Execute `freeze` or `unfreeze` against an injected client.
 *
 * Validation and the mainnet admin guard always run before signing or
 * submitting. Contract and RPC errors propagate unchanged.
 */
export async function runFreezeCommand(options: FreezeRunOptions): Promise<FreezeRunResult> {
  const targetAddress = validateTargetAddress(options.address, options.resolveAccount);

  if (!options.contractId || !StrKey.isValidContract(options.contractId.trim())) {
    throw new Error(
      `Invalid contract id "${options.contractId}". Expected a 56-character C... Soroban contract id.`,
    );
  }
  const contractId = options.contractId.trim();

  let signer: Keypair;
  try {
    signer = Keypair.fromSecret(options.secretKey.trim());
  } catch {
    throw new Error("Invalid signing secret key. Expected a valid Stellar secret seed (S...).");
  }

  const guardFn = options.checkMainnetGuard ?? checkMainnetAdmin;
  const guard = await guardFn({
    networkPassphrase: options.networkPassphrase,
    admin: signer.publicKey(),
    forceSingleSigner: options.forceSingleSigner,
    ...options.mainnetGuard,
  });

  if (!guard.allowed) {
    throw new Error(
      guard.reason ?? `Mainnet ${options.action} aborted by mainnet security guard.`,
    );
  }

  const result =
    options.action === "freeze"
      ? await options.client.freeze(targetAddress, signer)
      : await options.client.unfreeze(targetAddress, signer);

  return {
    action: options.action,
    address: targetAddress,
    contractId,
    network: options.network,
    success: result.success,
    hash: result.hash,
  };
}

export interface FreezeCommandDependencies {
  createClient?: FreezeClientFactory;
  resolveSecret?: (flagValue?: string) => Promise<string>;
  checkMainnetGuard?: typeof checkMainnetAdmin;
  mainnetGuard?: FreezeRunOptions["mainnetGuard"];
  resolveAccount?: (ref: string) => string;
}

/**
 * Builds the `freeze <address>` or `unfreeze <address>` CLI command.
 */
export function createFreezeCommand(
  action: FreezeAction,
  deps: FreezeCommandDependencies = {},
): Command {
  const verb = action === "freeze" ? "Freeze" : "Unfreeze";
  const pastTense = action === "freeze" ? "frozen" : "unfrozen";

  const cmd = new Command(action)
    .description(`${verb} an account on the token contract (compliance control)`)
    .argument(
      "<address>",
      "Target Stellar public key (G...), contract address (C...), or address-book name",
    )
    .option("--contract-id <id>", "Token contract ID, or a deployment alias for the selected network")
    .option("-c, --config <file>", "Path to a .bc-forge.json deployment configuration file")
    .option("--source <secret>", "Admin or compliance signer secret key (prefer STELLAR_SECRET_KEY)")
    .option(
      "--force-single-signer-unsecure",
      "Bypass single-signer mainnet confirmation",
      false,
    )
    .option("--json", "Print the transaction result as JSON");

  addNetworkOptions(cmd);

  cmd.action(
    async (
      address: string,
      opts: {
        contractId?: string;
        config?: string;
        source?: string;
        forceSingleSignerUnsecure?: boolean;
        json?: boolean;
        network?: string;
        rpcUrl?: string;
        networkPassphrase?: string;
      },
      command: Command,
    ) => {
      try {
        // Validate address first so malformed input fails before loading signers or RPC.
        const validatedAddress = validateTargetAddress(address, deps.resolveAccount);

        let fileConfig: ReturnType<typeof loadConfigFile>["config"];
        if (opts.config) {
          const parsed = loadConfigFile(opts.config);
          if (!parsed.success || !parsed.config) {
            parsed.errors?.forEach((err) => logger.error(`  - ${err}`));
            throw new Error("Failed to load deployment configuration");
          }
          fileConfig = parsed.config;
        }

        const cliOverrides = explicitNetworkOverrides(command);
        const clientConfig = getClientConfig(cliOverrides);

        const resolvedNetwork = fileConfig
          ? resolveNetworkConfig({
              network:
                cliOverrides.network ??
                (fileConfig.network && fileConfig.network !== "custom"
                  ? fileConfig.network
                  : clientConfig.network),
              rpcUrl:
                cliOverrides.rpcUrl ??
                (cliOverrides.network ? undefined : fileConfig.rpcUrl ?? clientConfig.rpcUrl),
              networkPassphrase:
                cliOverrides.networkPassphrase ??
                (cliOverrides.network
                  ? undefined
                  : fileConfig.networkPassphrase ?? clientConfig.networkPassphrase),
            })
          : {
              name: clientConfig.network,
              rpcUrl: clientConfig.rpcUrl,
              networkPassphrase: clientConfig.networkPassphrase,
            };

        const contractId =
          resolveContractIdOption(command, opts.contractId) ??
          fileConfig?.contracts?.token?.contractId ??
          clientConfig.contractId;

        if (!contractId) {
          throw new Error(
            "No contract id: pass --contract-id <id>, configure contracts.token.contractId in .bc-forge.json, or set CONTRACT_ID.",
          );
        }

        const resolveSecret = deps.resolveSecret ?? ((flag?: string) => resolveSourceSecret(flag));
        const secretKey = await resolveSecret(opts.source);

        const createClient: FreezeClientFactory =
          deps.createClient ?? ((cfg) => new bcForgeClient(cfg));

        const client = createClient({
          rpcUrl: resolvedNetwork.rpcUrl,
          networkPassphrase: resolvedNetwork.networkPassphrase,
          contractId,
        });

        const result = await runFreezeCommand({
          action,
          address: validatedAddress,
          contractId,
          network: resolvedNetwork.name,
          networkPassphrase: resolvedNetwork.networkPassphrase,
          secretKey,
          client,
          forceSingleSigner: opts.forceSingleSignerUnsecure,
          mainnetGuard: deps.mainnetGuard,
          checkMainnetGuard: deps.checkMainnetGuard,
          resolveAccount: deps.resolveAccount,
        });

        if (opts.json) {
          writeJson(result);
        } else if (result.success) {
          logger.success(`Account ${result.address} ${pastTense} (tx ${result.hash})`);
        } else {
          logger.error(`Failed to ${action} account ${result.address} (tx ${result.hash})`);
        }

        if (!result.success) {
          process.exitCode = 1;
        }
      } catch (err: unknown) {
        logger.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    },
  );

  return cmd;
}
