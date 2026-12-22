// SPDX-License-Identifier: MIT
import { Command } from "commander";
import { StrKey } from "@stellar/stellar-sdk";
import { bcForgeClient } from "@bc-forge/sdk";
import {
  addNetworkOptions,
  formatContractIdWithExplorer,
  mergeNetworkOptions,
  resolveNetworkConfig,
} from "../network.js";
import { getClientConfig } from "../utils/config.js";
import { resolveContractIdOption } from "../utils/registry.js";
import { resolveAccountReference } from "../utils/address-book.js";
import logger from "../utils/logger.js";
import { addJsonOption, writeJson } from "../utils/output.js";

export interface BalanceCapableClient {
  getBalance(address: string): Promise<bigint>;
}

export interface BalanceCommandDeps {
  createClient?: (config: {
    rpcUrl: string;
    networkPassphrase: string;
    contractId: string;
  }) => BalanceCapableClient;
  writeJson?: (value: unknown) => void;
  logInfo?: (message: string) => void;
  logError?: (message: string) => void;
}

export interface BalanceLookupResult {
  network: string;
  rpcUrl: string;
  contractId: string;
  address: string;
  /** Exact balance in base units as a decimal string (never loses precision). */
  balance: string;
}

/**
 * Validate and normalize a Stellar address (G... public key, C... contract ID,
 * or saved address-book name) before any RPC call is made.
 */
export function validateBalanceAddress(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error("Address is required.");
  }
  const resolved = resolveAccountReference(trimmed).trim();
  if (
    StrKey.isValidEd25519PublicKey(resolved) ||
    StrKey.isValidContract(resolved)
  ) {
    return resolved;
  }
  throw new Error(
    `Invalid Stellar address "${raw}". Expected a valid G... public key, C... contract ID, or address-book name.`
  );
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

/**
 * Execute a read-only balance lookup. No signer or mainnet mutation guard is required.
 */
export async function runBalanceLookup(params: {
  client: BalanceCapableClient;
  contractId: string;
  address: string;
  network: string;
  rpcUrl: string;
}): Promise<BalanceLookupResult> {
  const balance = await params.client.getBalance(params.address);
  return {
    network: params.network,
    rpcUrl: params.rpcUrl,
    contractId: params.contractId,
    address: params.address,
    balance: balance.toString(),
  };
}

/**
 * `balance <address>` — public read-only token balance lookup in exact base units.
 *
 * Applies mainnet policy as a read-only operation (no signer, no mutation guard).
 */
export function createBalanceCommand(deps: BalanceCommandDeps = {}): Command {
  const cmd = new Command("balance")
    .description("Look up the token balance for a Stellar address (read-only)")
    .argument(
      "<address>",
      "Stellar public key (G...), contract ID (C...), or address-book name"
    )
    .option(
      "--contract-id <id>",
      "Token contract ID, or a deployment alias for the selected network"
    );

  addJsonOption(cmd, "Print the balance result as JSON on stdout");
  addNetworkOptions(cmd);

  cmd.action(
    async (
      rawAddress: string,
      opts: { contractId?: string; json?: boolean },
      command: Command
    ) => {
      const emitJson = deps.writeJson ?? writeJson;
      const logInfo = deps.logInfo ?? ((msg: string) => logger.info(msg));
      const logError = deps.logError ?? ((msg: string) => logger.error(msg));

      try {
        // Validate address before resolving RPC or constructing a client.
        const address = validateBalanceAddress(rawAddress);
        const contractId = resolveContractId(command, opts.contractId);
        const network = resolveNetworkConfig(mergeNetworkOptions(command));

        const createClient =
          deps.createClient ?? ((cfg) => new bcForgeClient(cfg));
        const client = createClient({
          rpcUrl: network.rpcUrl,
          networkPassphrase: network.networkPassphrase,
          contractId,
        });

        const result = await runBalanceLookup({
          client,
          contractId,
          address,
          network: network.name,
          rpcUrl: network.rpcUrl,
        });

        if (opts.json) {
          emitJson(result);
        } else {
          logInfo(
            `Contract: ${formatContractIdWithExplorer(result.contractId, result.network)}`
          );
          logInfo(`Network:  ${result.network}`);
          logInfo(`Address:  ${result.address}`);
          logInfo(`Balance:  ${result.balance} (base units)`);
        }
      } catch (err: unknown) {
        logError(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    }
  );

  return cmd;
}
