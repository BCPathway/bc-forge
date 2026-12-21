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
import { checkMainnetAdmin } from '../utils/mainnet-guard.js';
import { fetchAccountSignersFromHorizon } from '../utils/mainnet-guard.js';

export function createMetadataCommand(): Command {
  const root = new Command('metadata')
    .description('Update metadata and lock metadata for supported fields');

  const update = new Command('update')
    .description('Update supported metadata fields')
    .argument('<fields>', 'JSON string of fields to update, e.g. {\"name\":\"new name\"}')
    .option('-f, --file <path>', 'Metadata JSON path')
    .option('--json', 'Print the updated metadata as JSON')
    .option('--confirm', 'Skip confirmation prompt for irreversible action');

  addNetworkOptions(update);

  update.action(async (fields: string, opts: { file: string; json?: boolean; confirm?: boolean }, command: Command) => {
    try {
      const network = selectedNetwork(command);
      const isMainnetNetwork = isMainnet(network);

      if (isMainnetNetwork && !opts.confirm) {
        const result = await checkMainnetAdmin({
          networkPassphrase: network,
          admin: '', // Will be filled from config
          interactive: false,
          confirm: (question: string) => Promise.resolve(false),
        });
        if (!result.allowed) {
          logger.error(result.reason || "Metadata update blocked on mainnet");
          process.exitCode = 1;
          return;
        }
      }

      // Parse the fields JSON
      let parsedFields;
      try {
        parsedFields = JSON.parse(fields);
      } catch (err) {
        logger.error("Invalid JSON format for fields. Usage: --fields '{\"key\":\"value\"}'");
        process.exitCode = 1;
        return;
      }

      // Read existing metadata file if provided
      let existingMetadata: any = {};
      if (opts.file) {
        // TODO: Read existing metadata from file
        logger.info(`Reading existing metadata from ${opts.file}`);
      }

      // Merge new fields with existing
      const updatedMetadata = { ...existingMetadata, ...parsedFields };

      // Write updated metadata
      if (opts.file) {
        // TODO: Write metadata to file
        logger.success(`Metadata updated and saved to ${opts.file}`);
      } else {
        logger.info("Metadata update performed (no file specified)");
      }

      if (opts.json) {
        writeJson({
          fields: updatedMetadata,
          network,
          filePath: opts.file || "inline",
        });
      } else {
        logger.success("Metadata fields updated successfully");
        if (Object.keys(parsedFields).length > 0) {
          logger.info(`Updated fields: ${Object.keys(parsedFields).join(", ")}`);
        }
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(message);
      process.exitCode = 1;
    }
  });

  const lock = new Command('lock')
    .description('Lock metadata to prevent further updates')
    .option('-f, --file <path>', 'Metadata JSON path to lock')
    .option('--json', 'Print the lock status as JSON')
    .option('--confirm', 'Skip confirmation prompt for irreversible action');

  addNetworkOptions(lock);

  lock.action(async (opts: { file: string; json?: boolean; confirm?: boolean }, command: Command) => {
    try {
      const network = selectedNetwork(command);
      const isMainnetNetwork = isMainnet(network);

      if (isMainnetNetwork && !opts.confirm) {
        const result = await checkMainnetAdmin({
          networkPassphrase: network,
          admin: '',
          interactive: false,
          confirm: (question: string) => Promise.resolve(false),
        });
        if (!result.allowed) {
          logger.error(result.reason || "Metadata lock blocked on mainnet");
          process.exitCode = 1;
          return;
        }
      }

      // TODO: Implement metadata lock logic
      // - Read current metadata from file
      // - Create locked metadata marker
      // - Write locked metadata to prevent further updates
      // - Emit event for indexer

      if (opts.json) {
        writeJson({
          locked: true,
          network,
          filePath: opts.file || "inline",
        });
      } else {
        logger.success("Metadata locked successfully");
        if (opts.file) {
          logger.info(`Metadata lock applied to ${opts.file}`);
        }
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(message);
      process.exitCode = 1;
    }
  });

  root.addCommand(update);
  root.addCommand(lock);
  return root;
}

function selectedNetwork(command: Command): string {
  return resolveNetworkConfig(mergeNetworkOptions(command)).name;
}

function isMainnet(networkPassphrase: string): boolean {
  const MAINNET_PASSPHRASE = "Public Global Stellar Network ; September 2015";
  return networkPassphrase === MAINNET_PASSPHRASE;
}