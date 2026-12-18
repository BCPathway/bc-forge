// SPDX-License-Identifier: MIT
import fs from "node:fs";
import path from "node:path";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { Keypair } from "@stellar/stellar-sdk";
import { Command } from "commander";
import { NETWORK_PRESETS, parseNetworkName } from "../network.js";
import {
  DEFAULT_CONFIG_FILENAME,
  saveConfigFile,
} from "../utils/config-parser.js";
import { FRIENDBOT_URLS, requestFriendbot } from "../utils/friendbot.js";
import logger from "../utils/logger.js";

export type Ask = (
  question: string,
  options?: { secret?: boolean },
) => Promise<string>;

/** Prompt on the terminal. Secret answers are not echoed. */
async function askTerminal(
  question: string,
  options: { secret?: boolean } = {},
): Promise<string> {
  let muted = false;
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!muted) stdout.write(chunk);
      done();
    },
  });
  const terminal = createInterface({ input: stdin, output, terminal: true });
  try {
    const answer = terminal.question(question);
    muted = Boolean(options.secret);
    return (await answer).trim();
  } finally {
    if (muted) stdout.write("\n");
    terminal.close();
  }
}

/** Keep `.env` out of git, then add or replace the secret in it. */
function storeSecret(cwd: string, secret: string): void {
  const ignore = path.join(cwd, ".gitignore");
  const ignored = fs.existsSync(ignore) ? fs.readFileSync(ignore, "utf-8") : "";
  if (!ignored.split(/\r?\n/).includes(".env")) {
    const gap = ignored && !ignored.endsWith("\n") ? "\n" : "";
    fs.appendFileSync(ignore, `${gap}.env\n`);
  }

  const env = path.join(cwd, ".env");
  const current = fs.existsSync(env) ? fs.readFileSync(env, "utf-8") : "";
  const kept = current
    .split(/\r?\n/)
    .filter((line) => line && !line.startsWith("STELLAR_SECRET_KEY="));
  fs.writeFileSync(
    env,
    `${[...kept, `STELLAR_SECRET_KEY=${secret}`].join("\n")}\n`,
    { mode: 0o600 },
  );
  fs.chmodSync(env, 0o600);
}

export interface WizardResult {
  configPath: string;
  publicKey: string;
  funded: boolean;
}

/**
 * Ask for the project settings, create or import a key, write `.bc-forge.json`
 * and fund the account on test networks.
 */
export async function runWizard(
  ask: Ask,
  options: { cwd?: string; force?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<WizardResult> {
  const cwd = options.cwd ?? process.cwd();
  const configPath = path.join(cwd, DEFAULT_CONFIG_FILENAME);
  if (fs.existsSync(configPath) && !options.force) {
    throw new Error(`${configPath} already exists. Use --force to replace it.`);
  }

  const network = parseNetworkName(
    (await ask("Network (standalone, testnet, mainnet) [testnet]: ")) ||
      "testnet",
  );
  const name = await ask("Token name: ");
  const symbol = await ask("Token symbol: ");
  if (!name || !symbol) throw new Error("Token name and symbol are required");

  const choice =
    (await ask("Secret key: (g)enerate or (i)mport [g]: ")).toLowerCase() ||
    "g";
  if (choice !== "g" && choice !== "i") {
    throw new Error(`Expected g or i, got "${choice}"`);
  }
  let keypair: Keypair;
  if (choice === "g") {
    keypair = Keypair.random();
  } else {
    try {
      keypair = Keypair.fromSecret(
        await ask("Secret key (hidden): ", { secret: true }),
      );
    } catch {
      // The SDK message can quote the input, so replace it.
      throw new Error("That is not a valid Stellar secret key");
    }
  }

  // The secret goes to .env only; the config holds the public key.
  const saved = saveConfigFile(
    {
      name,
      symbol,
      network: network === "local" ? "standalone" : network,
      rpcUrl: NETWORK_PRESETS[network].rpcUrl,
      networkPassphrase: NETWORK_PRESETS[network].networkPassphrase,
      admin: keypair.publicKey(),
    },
    configPath,
  );
  if (!saved.success) {
    throw new Error(saved.errors?.join("; ") ?? "Could not write the config");
  }
  storeSecret(cwd, keypair.secret());

  let funded = false;
  const friendbot = FRIENDBOT_URLS[network];
  if (friendbot) {
    try {
      await requestFriendbot(friendbot, keypair.publicKey(), options.fetchImpl);
      funded = true;
    } catch (err) {
      logger.warn(
        `Funding failed (${err instanceof Error ? err.message : String(err)}). Run bc-forge fund later.`,
      );
    }
  }

  return { configPath, publicKey: keypair.publicKey(), funded };
}

export function createWizardCommand(): Command {
  return new Command("wizard")
    .description("Interactively set up .bc-forge.json and a signing key")
    .option("--force", "Replace an existing .bc-forge.json")
    .action(async (options) => {
      try {
        if (!stdin.isTTY) {
          throw new Error("The wizard needs an interactive terminal");
        }
        const result = await runWizard(askTerminal, { force: options.force });
        logger.success(`Wrote ${result.configPath}`);
        logger.info(`Account: ${result.publicKey}`);
        logger.info("Secret key saved to .env as STELLAR_SECRET_KEY");
        if (result.funded) logger.success("Funded by Friendbot");
      } catch (err) {
        logger.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    });
}
