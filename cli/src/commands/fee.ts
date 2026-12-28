// SPDX-License-Identifier: MIT
import { Command } from "commander";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import {
  bcForgeClient,
  type FeeConfig,
  type TransactionResult,
} from "@bc-forge/sdk";
import {
  addNetworkOptions,
  mergeNetworkOptions,
  resolveNetworkConfig,
} from "../network.js";
import { getClientConfig, resolveSourceSecret } from "../utils/config.js";
import { resolveContractIdOption } from "../utils/registry.js";
import { resolveAccountReference } from "../utils/address-book.js";
import logger from "../utils/logger.js";
import { addJsonOption, writeJson } from "../utils/output.js";
import {
  checkMainnetAdmin,
  type MainnetGuardOptions,
  type MainnetGuardResult,
} from "../utils/mainnet-guard.js";

const U32_MAX = 0xffffffff;

export interface FeeCapableClient {
  getFeeConfig(): Promise<FeeConfig | null>;
  setFeeConfig(config: FeeConfig, source?: Keypair): Promise<TransactionResult>;
  getTreasury(): Promise<string | null>;
  setTreasury(treasury: string, source?: Keypair): Promise<TransactionResult>;
}

export interface FeeCommandDeps {
  createClient?: (config: {
    rpcUrl: string;
    networkPassphrase: string;
    contractId: string;
  }) => FeeCapableClient;
  checkMainnetAdmin?: (opts: MainnetGuardOptions) => Promise<MainnetGuardResult>;
  resolveSecret?: (flagValue?: string) => Promise<string>;
  writeJson?: (value: unknown) => void;
  logInfo?: (message: string) => void;
  logError?: (message: string) => void;
}

export interface FeeShowResult {
  contractId: string;
  configured: boolean;
  feeConfig: FeeConfig | null;
  treasury: string | null;
}

export interface FeeSetResult {
  contractId: string;
  submitted: boolean;
  feeConfig?: {
    config: FeeConfig;
    success: boolean;
    hash: string;
  };
  treasury?: {
    address: string;
    success: boolean;
    hash: string;
  };
}

export interface RawFeeSetOptions {
  baseFee?: string;
  complexityMultiplier?: string;
  maxFee?: string;
  enabled?: boolean;
  disabled?: boolean;
  treasury?: string;
  contractId?: string;
  source?: string;
  json?: boolean;
  forceSingleSignerUnsecure?: boolean;
}

export interface ParsedFeeSetInput {
  feeConfig?: FeeConfig;
  treasury?: string;
}

function parseNonNegativeBigInt(raw: string, label: string): bigint {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${label}: "${raw}". Must be a non-negative integer.`);
  }
  return BigInt(trimmed);
}

function parseU32(raw: string, label: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid ${label}: "${raw}". Must be a non-negative integer (0..${U32_MAX}).`
    );
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 0 || value > U32_MAX) {
    throw new Error(
      `Invalid ${label}: "${raw}". Must be between 0 and ${U32_MAX}.`
    );
  }
  return value;
}

function parseTreasuryAddress(raw: string): string {
  const resolved = resolveAccountReference(raw).trim();
  if (
    StrKey.isValidEd25519PublicKey(resolved) ||
    StrKey.isValidContract(resolved)
  ) {
    return resolved;
  }
  throw new Error(
    `Invalid treasury address: "${raw}". Expected a valid Stellar public key (G...), contract ID (C...), or address-book name.`
  );
}

/**
 * Validate and normalize `fee set` arguments before any guard check or RPC call.
 */
export function parseFeeSetInputs(opts: RawFeeSetOptions): ParsedFeeSetInput {
  if (opts.enabled && opts.disabled) {
    throw new Error("Cannot pass both --enabled and --disabled.");
  }

  const hasAnyRateField =
    opts.baseFee !== undefined ||
    opts.complexityMultiplier !== undefined ||
    opts.maxFee !== undefined ||
    opts.enabled === true ||
    opts.disabled === true;

  let feeConfig: FeeConfig | undefined;
  if (hasAnyRateField) {
    if (
      opts.baseFee === undefined ||
      opts.complexityMultiplier === undefined ||
      opts.maxFee === undefined
    ) {
      throw new Error(
        "When updating fee configuration, --base-fee, --complexity-multiplier, and --max-fee are all required."
      );
    }

    const baseFee = parseNonNegativeBigInt(opts.baseFee, "--base-fee");
    const complexityMultiplier = parseU32(
      opts.complexityMultiplier,
      "--complexity-multiplier"
    );
    const maxFee = parseNonNegativeBigInt(opts.maxFee, "--max-fee");
    const enabled = opts.disabled ? false : true;

    feeConfig = {
      base_fee: baseFee,
      complexity_multiplier: complexityMultiplier,
      max_fee: maxFee,
      enabled,
    };
  }

  const treasury =
    opts.treasury !== undefined ? parseTreasuryAddress(opts.treasury) : undefined;

  if (!feeConfig && !treasury) {
    throw new Error(
      "Nothing to update: provide fee parameters (--base-fee, --complexity-multiplier, --max-fee) and/or --treasury <address>."
    );
  }

  return { feeConfig, treasury };
}

function resolveContractId(command: Command, explicit?: string): string {
  const fromFlag = resolveContractIdOption(command, explicit);
  if (fromFlag) return fromFlag;

  const fromConfig = getClientConfig(mergeNetworkOptions(command)).contractId;
  if (fromConfig) return fromConfig;

  throw new Error(
    "No contract id: pass --contract-id <id> or set CONTRACT_ID in the environment."
  );
}

export async function runFeeShow(params: {
  client: FeeCapableClient;
  contractId: string;
}): Promise<FeeShowResult> {
  const [feeConfig, treasury] = await Promise.all([
    params.client.getFeeConfig(),
    params.client.getTreasury(),
  ]);

  return {
    contractId: params.contractId,
    configured: feeConfig !== null,
    feeConfig,
    treasury,
  };
}

export async function runFeeSet(params: {
  client: FeeCapableClient;
  contractId: string;
  networkPassphrase: string;
  sourceKeypair: Keypair;
  feeConfig?: FeeConfig;
  treasury?: string;
  forceSingleSigner?: boolean;
  mainnetGuard?: (opts: MainnetGuardOptions) => Promise<MainnetGuardResult>;
}): Promise<{ allowed: boolean; reason?: string; result?: FeeSetResult }> {
  const guard = params.mainnetGuard ?? checkMainnetAdmin;
  const guardResult = await guard({
    networkPassphrase: params.networkPassphrase,
    admin: params.sourceKeypair.publicKey(),
    forceSingleSigner: params.forceSingleSigner,
  });

  if (!guardResult.allowed) {
    return {
      allowed: false,
      reason: guardResult.reason ?? "Fee update aborted by mainnet guard.",
    };
  }

  const result: FeeSetResult = {
    contractId: params.contractId,
    submitted: true,
  };

  if (params.feeConfig) {
    const tx = await params.client.setFeeConfig(
      params.feeConfig,
      params.sourceKeypair
    );
    result.feeConfig = {
      config: params.feeConfig,
      success: tx.success,
      hash: tx.hash,
    };
  }

  if (params.treasury) {
    const tx = await params.client.setTreasury(
      params.treasury,
      params.sourceKeypair
    );
    result.treasury = {
      address: params.treasury,
      success: tx.success,
      hash: tx.hash,
    };
  }

  return { allowed: true, result };
}

/**
 * `fee show` and `fee set` for token contract fee and treasury management.
 *
 * Contract mapping:
 *   show -> get_fee_config, get_treasury (read-only, no signing, no mainnet guard)
 *   set  -> set_fee_config, set_treasury (signed admin mutations, mainnet-guarded)
 */
export function createFeeCommand(deps: FeeCommandDeps = {}): Command {
  const root = new Command("fee").description(
    "Show or set token fee configuration and treasury address"
  );

  root.addCommand(createShowCommand(deps));
  root.addCommand(createSetCommand(deps));
  return root;
}

function createShowCommand(deps: FeeCommandDeps): Command {
  const cmd = new Command("show").description(
    "Show the configured token fee parameters and treasury address"
  );
  cmd.option(
    "--contract-id <id>",
    "Token contract ID, or a deployment alias for the selected network"
  );
  addJsonOption(cmd, "Emit machine-readable JSON output");
  addNetworkOptions(cmd);

  cmd.action(
    async (
      opts: { contractId?: string; json?: boolean },
      command: Command
    ) => {
      const emitJson = deps.writeJson ?? writeJson;
      const logInfo = deps.logInfo ?? ((msg: string) => logger.info(msg));
      const logError = deps.logError ?? ((msg: string) => logger.error(msg));

      try {
        const contractId = resolveContractId(command, opts.contractId);
        const network = resolveNetworkConfig(mergeNetworkOptions(command));
        const createClient =
          deps.createClient ?? ((cfg) => new bcForgeClient(cfg));
        const client = createClient({
          rpcUrl: network.rpcUrl,
          networkPassphrase: network.networkPassphrase,
          contractId,
        });

        const result = await runFeeShow({ client, contractId });

        if (opts.json) {
          emitJson(result);
        } else {
          if (result.feeConfig === null) {
            logInfo("Fee configuration: not configured");
          } else {
            logInfo("Fee configuration:");
            logInfo(`  Base fee: ${result.feeConfig.base_fee}`);
            logInfo(
              `  Complexity multiplier: ${result.feeConfig.complexity_multiplier}`
            );
            logInfo(`  Max fee: ${result.feeConfig.max_fee}`);
            logInfo(`  Enabled: ${result.feeConfig.enabled}`);
          }
          if (result.treasury === null) {
            logInfo("Treasury: not configured");
          } else {
            logInfo(`Treasury: ${result.treasury}`);
          }
        }
      } catch (err: unknown) {
        logError(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    }
  );

  return cmd;
}

function createSetCommand(deps: FeeCommandDeps): Command {
  const cmd = new Command("set").description(
    "Set token fee configuration parameters and/or treasury address"
  );
  cmd
    .option("--base-fee <amount>", "Base fee amount in base units (non-negative integer)")
    .option(
      "--complexity-multiplier <multiplier>",
      "Complexity multiplier applied to operation fee (u32)"
    )
    .option("--max-fee <amount>", "Maximum fee cap in base units (non-negative integer)")
    .option("--enabled", "Enable fee charging (default when setting fee parameters)")
    .option("--disabled", "Disable fee charging")
    .option(
      "--treasury <address>",
      "Treasury address (G... public key, C... contract ID, or address-book name)"
    )
    .option(
      "--contract-id <id>",
      "Token contract ID, or a deployment alias for the selected network"
    )
    .option("--source <secret>", "Admin secret key (or set STELLAR_SECRET_KEY)")
    .option(
      "--force-single-signer-unsecure",
      "Bypass single-signer mainnet confirmation",
      false
    );
  addJsonOption(cmd, "Emit machine-readable JSON output");
  addNetworkOptions(cmd);

  cmd.action(async (opts: RawFeeSetOptions, command: Command) => {
    const emitJson = deps.writeJson ?? writeJson;
    const logInfo = deps.logInfo ?? ((msg: string) => logger.info(msg));
    const logError = deps.logError ?? ((msg: string) => logger.error(msg));

    try {
      const parsed = parseFeeSetInputs(opts);
      const contractId = resolveContractId(command, opts.contractId);
      const network = resolveNetworkConfig(mergeNetworkOptions(command));

      const resolveSecret = deps.resolveSecret ?? resolveSourceSecret;
      const secret = await resolveSecret(opts.source);
      const sourceKeypair = Keypair.fromSecret(secret);

      const createClient =
        deps.createClient ?? ((cfg) => new bcForgeClient(cfg));
      const client = createClient({
        rpcUrl: network.rpcUrl,
        networkPassphrase: network.networkPassphrase,
        contractId,
      });

      const outcome = await runFeeSet({
        client,
        contractId,
        networkPassphrase: network.networkPassphrase,
        sourceKeypair,
        feeConfig: parsed.feeConfig,
        treasury: parsed.treasury,
        forceSingleSigner: opts.forceSingleSignerUnsecure,
        mainnetGuard: deps.checkMainnetAdmin,
      });

      if (!outcome.allowed || !outcome.result) {
        logError(outcome.reason ?? "Fee update aborted by mainnet guard.");
        process.exitCode = 1;
        return;
      }

      const result = outcome.result;
      if (opts.json) {
        emitJson(result);
      } else {
        if (result.feeConfig) {
          const cfg = result.feeConfig.config;
          logInfo(
            `Fee configuration updated (baseFee=${cfg.base_fee}, complexityMultiplier=${cfg.complexity_multiplier}, maxFee=${cfg.max_fee}, enabled=${cfg.enabled})` +
              (result.feeConfig.success
                ? ` (tx ${result.feeConfig.hash})`
                : ` (failed: ${result.feeConfig.hash})`)
          );
        }
        if (result.treasury) {
          logInfo(
            `Treasury set to ${result.treasury.address}` +
              (result.treasury.success
                ? ` (tx ${result.treasury.hash})`
                : ` (failed: ${result.treasury.hash})`)
          );
        }
      }

      const anyFailed =
        (result.feeConfig && !result.feeConfig.success) ||
        (result.treasury && !result.treasury.success);
      if (anyFailed) {
        process.exitCode = 1;
      }
    } catch (err: unknown) {
      logError(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

  return cmd;
}
