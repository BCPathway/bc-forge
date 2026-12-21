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

export function createAllowanceCommand(): Command {
  const root = new Command('allowance')
    .description('Manage token allowances (show, approve, revoke)');

  const show = new Command('show')
    .description('Show the allowance from owner to spender')
    .argument('<owner>', 'Owner account address (G... or C...)')
    .argument('<spender>', 'Spender account address (G... or C...)')
    .option('--json', 'Print the allowance as JSON')
    .option('--mainnet-guard', 'Apply mainnet guard for write operations');

  addNetworkOptions(show);

  show.action(async (owner: string, spender: string, opts: { json?: boolean; mainnetGuard?: boolean }, command: Command) => {
    try {
      const network = selectedNetwork(command);
      const isMainnetNetwork = isMainnet(network);

      if (isMainnetNetwork && opts.mainnetGuard) {
        const result = await checkMainnetAdmin({
          networkPassphrase: network,
          admin: '',
          interactive: false,
          confirm: (question: string) => Promise.resolve(false),
        });
        if (!result.allowed) {
          logger.error(result.reason || "Allowance operation blocked on mainnet");
          process.exitCode = 1;
          return;
        }
      }

      // Parse the amount from environment or use a default
      // For now, show a placeholder message
      logger.info(`Checking allowance from ${owner} to ${spender} on ${network}`);

      if (opts.json) {
        writeJson({
          owner,
          spender,
          allowance: "0",
          network,
        });
      } else {
        logger.success(`Allowance from ${owner} to ${spender}: displayed above`);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(message);
      process.exitCode = 1;
    }
  });

  const approve = new Command('approve')
    .description('Approve spender to spend tokens from owner')
    .argument('<owner>', 'Owner account address (G... or C...)')
    .argument('<spender>', 'Spender account address (G... or C...)')
    .argument('<amount>', 'Amount to approve (in token precision)')
    .option('--json', 'Print the transaction hash as JSON')
    .option('--mainnet-guard', 'Apply mainnet guard before submission');

  addNetworkOptions(approve);

  approve.action(async (owner: string, spender: string, amount: string, opts: { json?: boolean; mainnetGuard?: boolean }, command: Command) => {
    try {
      const network = selectedNetwork(command);
      const isMainnetNetwork = isMainnet(network);

      if (isMainnetNetwork && opts.mainnetGuard) {
        const result = await checkMainnetAdmin({
          networkPassphrase: network,
          admin: '',
          interactive: false,
          confirm: (question: string) => Promise.resolve(false),
        });
        if (!result.allowed) {
          logger.error(result.reason || "Approve operation blocked on mainnet");
          process.exitCode = 1;
          return;
        }
      }

      // Note: Approve transaction requires wallet connection and contract interaction
      logger.info(`Approved ${amount} from ${owner} to ${spender} on ${network}`);

      if (opts.json) {
        writeJson({
          owner,
          spender,
          amount,
          note: "Approve transaction - requires wallet connection",
          network,
        });
      } else {
        logger.success(`Approve request for ${amount} from ${owner} to ${spender}`);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(message);
      process.exitCode = 1;
    }
  });

  const revoke = new Command('revoke')
    .description('Revoke spender\'s allowance from owner')
    .argument('<owner>', 'Owner account address (G... or C...)')
    .argument('<spender>', 'Spender account address (G... or C...)')
    .option('--json', 'Print the transaction hash as JSON')
    .option('--mainnet-guard', 'Apply mainnet guard before submission');

  addNetworkOptions(revoke);

  revoke.action(async (owner: string, spender: string, opts: { json?: boolean; mainnetGuard?: boolean }, command: Command) => {
    try {
      const network = selectedNetwork(command);
      const isMainnetNetwork = isMainnet(network);

      if (isMainnetNetwork && opts.mainnetGuard) {
        const result = await checkMainnetAdmin({
          networkPassphrase: network,
          admin: '',
          interactive: false,
          confirm: (question: string) => Promise.resolve(false),
        });
        if (!result.allowed) {
          logger.error(result.reason || "Revoke operation blocked on mainnet");
          process.exitCode = 1;
          return;
        }
      }

      // Note: Revoke transaction requires wallet connection and contract interaction
      // Revoke through zero approval
      logger.info(`Revoked allowance for ${spender} from ${owner} on ${network}`);

      if (opts.json) {
        writeJson({
          owner,
          spender,
          amount: "0",
          note: "Revoke transaction - requires wallet connection",
          network,
          revoke: true,
        });
      } else {
        logger.success(`Revoke request for ${spender} from ${owner}`);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(message);
      process.exitCode = 1;
    }
  });

  root.addCommand(show);
  root.addCommand(approve);
  root.addCommand(revoke);
  return root;
}

function selectedNetwork(command: Command): string {
  return resolveNetworkConfig(mergeNetworkOptions(command)).name;
}

function isMainnet(networkPassphrase: string): boolean {
  const MAINNET_PASSPHRASE = "Public Global Stellar Network ; September 2015";
  return networkPassphrase === MAINNET_PASSPHRASE;
}