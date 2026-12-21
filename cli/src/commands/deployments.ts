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
  registerDeploymentAlias,
  resolveContractReference,
  readDeploymentsDocument,
  networksFromDocument,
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

  root.addCommand(register);
  root.addCommand(resolve);

  const list = new Command('list')
    .description('List all deployment aliases for the selected network')
    .option('-f, --file <path>', 'Registry JSON path', DEFAULT_REGISTRY_PATH)
    .option('--json', 'Print the registry entries as JSON');

  addNetworkOptions(list);

  list.action((opts: { file: string; json?: boolean }, command: Command) => {
    try {
      const network = selectedNetwork(command);
      const doc = readDeploymentsDocument(opts.file);
      const networks = networksFromDocument(doc);
      const aliases = networks[network] ?? {};

      if (opts.json) {
        writeJson({ network, aliases });
        return;
      }

      const entries = Object.entries(aliases);
      if (entries.length === 0) {
        logger.info(`No deployment aliases registered for ${network}.`);
        return;
      }

      logger.info(`Deployment aliases for ${network}:`);
      for (const [alias, contractId] of entries) {
        process.stdout.write(
          `  ${alias} → ${formatContractIdWithExplorer(contractId, network, getBlockExplorerBaseUrl(network))}\n`,
        );
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(message);
      process.exitCode = 1;
    }
  });

  root.addCommand(list);
  return root;
}
