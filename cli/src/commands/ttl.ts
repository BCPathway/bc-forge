// SPDX-License-Identifier: MIT
import {
  BASE_FEE,
  Contract,
  Keypair,
  Operation,
  rpc,
  SorobanDataBuilder,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { Command } from "commander";
import { addNetworkOptions, explicitNetworkOverrides } from "../network.js";
import { getClientConfig, resolveSourceSecret } from "../utils/config.js";
import logger from "../utils/logger.js";
import { writeJson } from "../utils/output.js";
import {
  prepareSignAndSubmit,
  type SorobanSubmitServer,
} from "../utils/soroban-tx.js";

export interface TtlEntry {
  entry: "instance" | "wasm";
  key: xdr.LedgerKey;
  liveUntilLedger: number;
  remainingLedgers: number;
}

export type EntryReader = Pick<rpc.Server, "getLedgerEntries">;

/**
 * Read the TTL of a contract's instance entry and, for Wasm contracts, of its
 * code entry. Persistent data keys cannot be listed through RPC.
 */
export async function inspectTtl(
  server: EntryReader,
  contractId: string,
): Promise<TtlEntry[]> {
  const read = async (entry: TtlEntry["entry"], key: xdr.LedgerKey) => {
    const response = await server.getLedgerEntries(key);
    const found = response.entries[0];
    if (!found || found.liveUntilLedgerSeq === undefined) {
      throw new Error(
        `No live ${entry} entry for ${contractId} (not deployed, or archived)`,
      );
    }
    return {
      data: found.val,
      row: {
        entry,
        key,
        liveUntilLedger: found.liveUntilLedgerSeq,
        remainingLedgers: found.liveUntilLedgerSeq - response.latestLedger,
      },
    };
  };

  const instance = await read(
    "instance",
    new Contract(contractId).getFootprint(),
  );
  const value =
    instance.data.type === "contractData" ? instance.data.contractData.val : null;
  if (value?.type !== "scvContractInstance") {
    throw new Error(`Unexpected instance entry for ${contractId}`);
  }
  const { executable } = value.instance;
  if (executable.type !== "contractExecutableWasm") {
    return [instance.row];
  }
  const code = await read(
    "wasm",
    xdr.LedgerKey.contractCode(
      new xdr.LedgerKeyContractCode({ hash: executable.wasmHash }),
    ),
  );
  return [instance.row, code.row];
}

/** Extend every listed entry so that it lives for at least `ledgers` more. */
export async function bumpTtl(
  server: SorobanSubmitServer & Pick<rpc.Server, "getAccount">,
  entries: TtlEntry[],
  ledgers: number,
  signer: Keypair,
  networkPassphrase: string,
  pollIntervalMs?: number,
): Promise<string> {
  const account = await server.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(Operation.extendFootprintTtl({ extendTo: ledgers }))
    .setSorobanData(
      new SorobanDataBuilder()
        .setReadOnly(entries.map((entry) => entry.key))
        .build(),
    )
    .setTimeout(60)
    .build();

  const result = await prepareSignAndSubmit(server, tx, signer, {
    deadline: Date.now() + 60_000,
    pollIntervalMs,
  });
  if (result.outcome === "confirmed") return result.hash;
  const detail = "error" in result ? result.error : result.hash;
  throw new Error(`TTL bump ${result.outcome}: ${detail}`);
}

export function formatTtlTable(entries: TtlEntry[]): string {
  const rows = [
    ["ENTRY", "REMAINING LEDGERS", "LIVE UNTIL"],
    ...entries.map((e) => [
      e.entry,
      String(e.remainingLedgers),
      String(e.liveUntilLedger),
    ]),
  ];
  return rows
    .map((r) => `${r[0]!.padEnd(10)}${r[1]!.padEnd(20)}${r[2]!}`)
    .join("\n");
}

function parseLedgers(value: string): number {
  const ledgers = Number(value);
  if (!/^\d+$/.test(value) || ledgers < 1 || ledgers > 0xffffffff) {
    throw new Error(`Invalid --ledgers "${value}": expected a positive integer`);
  }
  return ledgers;
}

export function createTtlCommand(): Command {
  const root = new Command("ttl").description(
    "Inspect and extend contract storage TTL",
  );

  const run = async (
    contractId: string,
    command: Command,
    action: (
      server: rpc.Server,
      entries: TtlEntry[],
      networkPassphrase: string,
    ) => Promise<void>,
  ) => {
    try {
      const config = getClientConfig(explicitNetworkOverrides(command));
      const server = new rpc.Server(config.rpcUrl, {
        allowHttp: config.rpcUrl.startsWith("http://"),
      });
      await action(
        server,
        await inspectTtl(server, contractId),
        config.networkPassphrase,
      );
    } catch (err) {
      logger.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  };
  const summary = (entries: TtlEntry[]) =>
    entries.map(({ key: _key, ...rest }) => rest);

  const inspect = new Command("inspect")
    .description("Show remaining TTL of the contract instance and Wasm code")
    .argument("<contract>", "Contract ID")
    .option("--json", "Print the result as JSON");
  addNetworkOptions(inspect);
  inspect.action((contractId: string, options, command: Command) =>
    run(contractId, command, async (_server, entries) => {
      if (options.json) {
        writeJson({ contractId, entries: summary(entries) });
      } else {
        process.stdout.write(`${formatTtlTable(entries)}\n`);
      }
    }),
  );

  const bump = new Command("bump")
    .description("Extend the TTL of the contract instance and Wasm code")
    .argument("<contract>", "Contract ID")
    .requiredOption(
      "--ledgers <count>",
      "Minimum remaining ledgers after the bump",
      parseLedgers,
    )
    .option(
      "--source <secret>",
      "Fee-paying secret key (prefer STELLAR_SECRET_KEY)",
    )
    .option("--json", "Print the result as JSON");
  addNetworkOptions(bump);
  bump.action((contractId: string, options, command: Command) =>
    run(contractId, command, async (server, entries, passphrase) => {
      const signer = Keypair.fromSecret(
        await resolveSourceSecret(options.source),
      );
      const hash = await bumpTtl(
        server,
        entries,
        options.ledgers,
        signer,
        passphrase,
      );
      const after = await inspectTtl(server, contractId);
      if (options.json) {
        writeJson({ contractId, hash, entries: summary(after) });
      } else {
        logger.success(`TTL bump confirmed (tx ${hash})`);
        process.stdout.write(`${formatTtlTable(after)}\n`);
      }
    }),
  );

  root.addCommand(inspect);
  root.addCommand(bump);
  return root;
}
