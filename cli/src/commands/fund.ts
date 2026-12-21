// SPDX-License-Identifier: MIT
import {
  BASE_FEE,
  Keypair,
  Operation,
  rpc,
  StrKey,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { Command } from "commander";
import { addNetworkOptions, explicitNetworkOverrides } from "../network.js";
import { getClientConfig, getSecretKey } from "../utils/config.js";
import { FRIENDBOT_URLS, requestFriendbot } from "../utils/friendbot.js";
import logger from "../utils/logger.js";
import { pollForConfirmation } from "../utils/soroban-tx.js";

const STROOPS_PER_XLM = 10_000_000n;

export type FundServer = Pick<
  rpc.Server,
  "getLedgerEntries" | "getAccount" | "sendTransaction" | "getTransaction"
>;

/** Native balance in stroops, or `null` when the account does not exist. */
export async function readBalance(
  server: Pick<FundServer, "getLedgerEntries">,
  address: string,
): Promise<bigint | null> {
  const key = xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({
      accountId: Keypair.fromPublicKey(address).xdrAccountId(),
    }),
  );
  const { entries } = await server.getLedgerEntries(key);
  const data = entries[0]?.val;
  return data?.type === "account" ? BigInt(data.account.balance) : null;
}

export function formatXlm(stroops: bigint): string {
  const fraction = (stroops % STROOPS_PER_XLM).toString().padStart(7, "0");
  return `${stroops / STROOPS_PER_XLM}.${fraction} XLM`;
}

export interface FundOptions {
  server: FundServer;
  address: string;
  friendbotUrl: string;
  networkPassphrase: string;
  minBalance: bigint;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
}

export interface FundResult {
  funded: boolean;
  balance: bigint | null;
}

/**
 * Fund `address` when its balance is below `minBalance`. Friendbot only
 * creates accounts, so an existing account is topped up by funding a throwaway
 * account and merging it into the target.
 */
export async function ensureFunded(options: FundOptions): Promise<FundResult> {
  const { server, address, friendbotUrl, fetchImpl } = options;
  const balance = await readBalance(server, address);
  if (balance !== null && balance >= options.minBalance) {
    return { funded: false, balance };
  }

  if (balance === null) {
    await requestFriendbot(friendbotUrl, address, fetchImpl);
  } else {
    const helper = Keypair.random();
    await requestFriendbot(friendbotUrl, helper.publicKey(), fetchImpl);
    const tx = new TransactionBuilder(
      await server.getAccount(helper.publicKey()),
      { fee: BASE_FEE, networkPassphrase: options.networkPassphrase },
    )
      .addOperation(Operation.accountMerge({ destination: address }))
      .setTimeout(60)
      .build();
    tx.sign(helper);
    const sent = await server.sendTransaction(tx);
    if (sent.status === "ERROR") {
      throw new Error(`Top-up transaction ${sent.hash} was rejected`);
    }
    const result = await pollForConfirmation(server, sent.hash, {
      deadline: Date.now() + 60_000,
      pollIntervalMs: options.pollIntervalMs,
    });
    if (result.outcome !== "confirmed") {
      throw new Error(`Top-up transaction ${sent.hash}: ${result.outcome}`);
    }
  }

  return { funded: true, balance: await readBalance(server, address) };
}

function parseXlm(value: string): bigint {
  if (!/^\d+(\.\d{1,7})?$/.test(value)) {
    throw new Error(`Invalid XLM amount "${value}"`);
  }
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole!) * STROOPS_PER_XLM + BigInt(fraction.padEnd(7, "0"));
}

export function createFundCommand(): Command {
  const cmd = new Command("fund")
    .description("Check an account balance and top it up from Friendbot")
    .option(
      "--address <address>",
      "Account to fund. Defaults to the account of the configured secret key",
    )
    .option(
      "--min-balance <xlm>",
      "Fund when the balance is below this",
      parseXlm,
      10n * STROOPS_PER_XLM,
    )
    .option(
      "--watch <seconds>",
      "Keep checking at this interval",
      (value: string) => {
        if (!/^[1-9]\d*$/.test(value)) {
          throw new Error(`Invalid --watch "${value}"`);
        }
        return Number(value);
      },
    )
    .option("--friendbot-url <url>", "Override the Friendbot endpoint");

  addNetworkOptions(cmd);

  cmd.action(async (options, command: Command) => {
    try {
      const config = getClientConfig(explicitNetworkOverrides(command));
      const friendbotUrl =
        options.friendbotUrl ?? FRIENDBOT_URLS[config.network];
      if (config.network === "mainnet" || !friendbotUrl) {
        throw new Error("Friendbot funding is only available on test networks");
      }
      const secret = getSecretKey();
      const address =
        options.address ??
        (secret ? Keypair.fromSecret(secret).publicKey() : undefined);
      if (!address || !StrKey.isValidEd25519PublicKey(address)) {
        throw new Error(
          "Pass --address <G...> or set STELLAR_SECRET_KEY to choose the account",
        );
      }
      const server = new rpc.Server(config.rpcUrl, {
        allowHttp: config.rpcUrl.startsWith("http://"),
      });

      const check = async () => {
        const result = await ensureFunded({
          server,
          address,
          friendbotUrl,
          networkPassphrase: config.networkPassphrase,
          minBalance: options.minBalance,
        });
        const balance =
          result.balance === null ? "unknown" : formatXlm(result.balance);
        logger.info(
          `${address}: ${balance}${result.funded ? " (funded)" : ""}`,
        );
      };

      await check();
      while (options.watch) {
        await new Promise((r) => setTimeout(r, options.watch * 1000));
        // A monitor keeps running through a failed check.
        await check().catch((err) => logger.warn(err.message));
      }
    } catch (err) {
      logger.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

  return cmd;
}
