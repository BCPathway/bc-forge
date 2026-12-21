// SPDX-License-Identifier: MIT
import { Command } from 'commander';
import {
  addNetworkOptions,
  formatContractIdWithExplorer,
  getBlockExplorerBaseUrl,
  resolveNetworkConfig,
  mergeNetworkOptions,
} from '../network.js';
import logger from '../utils/logger.js';
import { writeJson } from '../utils/output.js';
import {
  DEFAULT_REGISTRY_PATH,
  readDeploymentsDocument,
  networksFromDocument,
  mergeNetworkAliases,
  registerDeploymentAlias,
  resolveContractReference,
} from '../utils/registry.js';

function selectedNetwork(command: Command): string {
  return resolveNetworkConfig(mergeNetworkOptions(command)).name;
}

/**
 * `deployments register` persists an alias for one network.
 * `deployments resolve` prints the contract id for the selected network.
 */
export function createDeploymentsCommand(): Command {
  const root = new Command('deployments')
    .description('Store contract ids per network and resolve aliases');

  const register = new Command('register')
    .description('Save an alias for a contract id on the selected network')
    .argument('<alias>', 'Short name used in later commands, such as "token"')
    .argument('<id>', 'Deployed contract id (C...)')
    .option('-f, --file <path>', 'Registry JSON path', DEFAULT_REGISTRY_PATH)
    .option('--json', 'Print the registered contract id as JSON');

  addNetworkOptions(register);

  register.action(async (alias: string, id: string, opts: { file: string; json?: boolean }, command: Command) => {
    try {
      const result = registerDeploymentAlias({
        alias,
        contractId: id,
        network: selectedNetwork(command),
        filePath: opts.file,
      });
      if (opts.json) {
        writeJson({
          alias: result.alias,
          contractId: result.contractId,
          network: result.network,
          filePath: result.filePath,
        });
      } else {
        logger.success(
          `Registered alias "${result.alias}" on ${result.network} → ${formatContractIdWithExplorer(result.contractId, result.network)}`,
        );
        logger.info(`Saved ${result.filePath}`);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(message);
      process.exitCode = 1;
    }
  });

  const resolve = new Command('resolve')
    .description('Print the contract id for an alias on the selected network')
    .argument('<alias>', 'Alias or contract id')
    .option('-f, --file <path>', 'Registry JSON path', DEFAULT_REGISTRY_PATH)
    .option('--json', 'Print the contract id as JSON without an explorer link');

  addNetworkOptions(resolve);

  resolve.action(async (alias: string, opts: { file: string; json?: boolean }, command: Command) => {
    try {
      const network = selectedNetwork(command);
      const contractId = resolveContractReference(alias, {
        network,
        filePath: opts.file,
      });
      if (opts.json) {
        writeJson({ contractId, network });
      } else {
        process.stdout.write(
          `${formatContractIdWithExplorer(contractId, network, getBlockExplorerBaseUrl(network))}\n`,
        );
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(message);
      process.exitCode = 1;
    }
  });

  const list = new Command('list')
    .description('List all registered aliases in the registry')
    .option('-f, --file <path>', 'Registry JSON path', DEFAULT_REGISTRY_PATH)
    .option('--json', 'Print the listed data as JSON')
    .option('--sort', 'Sort the output by alias name');

  addNetworkOptions(list);

  list.action(async (opts: { file: string; json?: boolean; sort?: boolean }, command: Command) => {
    try {
      const network = selectedNetwork(command);
      const filePath = opts.file;

      // Read the existing deployments document
      const existing = readDeploymentsDocument(filePath, { strict: true }) ?? {};
      const docNetworks = networksFromDocument(existing);

      // Get the current network's aliases
      const aliases = docNetworks[network] || {};

      // Convert to array for sorting and listing
      const entries = Object.entries(aliases).map(([alias, contractId]) => ({
        alias,
        contractId,
      }));

      // Sort by alias name if requested
      if (opts.sort) {
        entries.sort((a, b) => a.alias.localeCompare(b.alias));
      }

      // Handle empty registry
      if (entries.length === 0) {
        if (opts.json) {
          writeJson({ network, entries: [], message: "Empty registry" });
        } else {
          logger.success(`The registry for ${network} is empty.`);
          logger.info(`No deployments registered yet. Use "bc-forge deployments register <alias> <id>" to add entries.`);
        }
        return;
      }

      if (opts.json) {
        writeJson({
          network,
          entries,
          total: entries.length,
        });
      } else {
        logger.success(`Deployments for ${network}:`);
        logger.info(`Total: ${entries.length} entry${entries.length !== 1 ? "s" : ""}`);
        entries.forEach((entry) => {
          logger.info(`  ${entry.alias} → ${formatContractIdWithExplorer(entry.contractId, network, getBlockExplorerBaseUrl(network))}`);
        });
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(message);
      process.exitCode = 1;
    }
  });

  root.addCommand(register);
  root.addCommand(resolve);
  root.addCommand(list);
  return root;
}
