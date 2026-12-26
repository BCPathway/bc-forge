// SPDX-License-Identifier: MIT
import { Command } from "commander";
import { bcForgeClient } from "@bc-forge/sdk";
import {
  addNetworkOptions,
  explicitNetworkOverrides,
  formatContractIdWithExplorer,
  resolveNetworkConfig,
} from "../network.js";
import { getClientConfig, loadConfigFile } from "../utils/config.js";
import { resolveContractIdOption } from "../utils/registry.js";
import logger from "../utils/logger.js";
import { writeJson } from "../utils/output.js";

/** Narrow read-only SDK surface used by `bc-forge token info`. */
export interface TokenInfoClient {
  getName(): Promise<string>;
  getSymbol(): Promise<string>;
  getDecimals(): Promise<number>;
  getTotalSupply(): Promise<bigint>;
}

/** Structured token metadata returned by `bc-forge token info`. */
export interface TokenInfoResult {
  name: string;
  symbol: string;
  decimals: number;
  /** Exact total supply in base units as a decimal integer string. */
  totalSupply: string;
  contractId: string;
  network: string;
  rpcUrl: string;
}

export interface FetchTokenInfoMetadata {
  contractId: string;
  network: string;
  rpcUrl: string;
}

export type TokenInfoClientFactory = (config: {
  rpcUrl: string;
  networkPassphrase: string;
  contractId: string;
}) => TokenInfoClient;

/**
 * Query read-only token metadata (name, symbol, decimals, total supply) without
 * signing or prompting, preserving exact base-unit supply as a decimal string.
 */
export async function fetchTokenInfo(
  client: TokenInfoClient,
  meta: FetchTokenInfoMetadata,
): Promise<TokenInfoResult> {
  const [name, symbol, decimals, totalSupply] = await Promise.all([
    client.getName(),
    client.getSymbol(),
    client.getDecimals(),
    client.getTotalSupply(),
  ]);

  return {
    name,
    symbol,
    decimals,
    totalSupply: totalSupply.toString(),
    contractId: meta.contractId,
    network: meta.network,
    rpcUrl: meta.rpcUrl,
  };
}

export interface TokenCommandDependencies {
  createClient?: TokenInfoClientFactory;
}

/**
 * Builds the `token` command group (`bc-forge token info`).
 *
 * Uses the shared network presets (including mainnet) without prompting or
 * requiring a signer because token inspection is strictly read-only.
 */
export function createTokenCommand(deps: TokenCommandDependencies = {}): Command {
  const root = new Command("token").description("Inspect deployed bc-forge token contracts");

  const info = new Command("info")
    .description("Show token name, symbol, decimals, total supply, contract, and network")
    .option("--contract-id <id>", "Token contract ID, or a deployment alias for the selected network")
    .option("-c, --config <file>", "Path to a .bc-forge.json deployment configuration file")
    .option("--json", "Print token metadata as JSON");

  addNetworkOptions(info);

  info.action(
    async (
      options: {
        contractId?: string;
        config?: string;
        json?: boolean;
        network?: string;
        rpcUrl?: string;
        networkPassphrase?: string;
      },
      command: Command,
    ) => {
      try {
        let fileConfig: ReturnType<typeof loadConfigFile>["config"];
        if (options.config) {
          const parsed = loadConfigFile(options.config);
          if (!parsed.success || !parsed.config) {
            parsed.errors?.forEach((err) => logger.error(`  - ${err}`));
            throw new Error("Failed to load deployment configuration");
          }
          fileConfig = parsed.config;
        }

        const cliOverrides = explicitNetworkOverrides(command);
        const clientConfig = getClientConfig(cliOverrides);

        // If an explicit --config file was provided and CLI network flags weren't,
        // apply network settings from that file using the shared network policy.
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
          resolveContractIdOption(command, options.contractId) ??
          fileConfig?.contracts?.token?.contractId ??
          clientConfig.contractId;

        if (!contractId) {
          throw new Error(
            "No contract id: pass --contract-id <id>, configure contracts.token.contractId in .bc-forge.json, or set CONTRACT_ID.",
          );
        }

        const createClient: TokenInfoClientFactory =
          deps.createClient ?? ((cfg) => new bcForgeClient(cfg));

        const client = createClient({
          rpcUrl: resolvedNetwork.rpcUrl,
          networkPassphrase: resolvedNetwork.networkPassphrase,
          contractId,
        });

        const result = await fetchTokenInfo(client, {
          contractId,
          network: resolvedNetwork.name,
          rpcUrl: resolvedNetwork.rpcUrl,
        });

        if (options.json) {
          writeJson(result);
        } else {
          const target = formatContractIdWithExplorer(result.contractId, result.network);
          logger.info(`Name:         ${result.name}`);
          logger.info(`Symbol:       ${result.symbol}`);
          logger.info(`Decimals:     ${result.decimals}`);
          logger.info(`Total Supply: ${result.totalSupply}`);
          logger.info(`Contract:     ${target}`);
          logger.info(`Network:      ${result.network} (${result.rpcUrl})`);
        }
      } catch (err: unknown) {
        logger.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    },
  );

  root.addCommand(info);
  return root;
}
