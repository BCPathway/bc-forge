// SPDX-License-Identifier: MIT
import { writeFileSync } from "node:fs";
import {
  Address,
  Contract,
  rpc,
  scValToNative,
  StrKey,
  xdr,
} from "@stellar/stellar-sdk";
import { Command } from "commander";
import { addNetworkOptions, explicitNetworkOverrides } from "../network.js";
import { getClientConfig } from "../utils/config.js";
import logger from "../utils/logger.js";

/** Turn a contract value into something `JSON.stringify` keeps intact. */
export function decodeValue(value: xdr.ScVal): unknown {
  const convert = (item: any): unknown => {
    if (typeof item === "bigint") return item.toString();
    if (item instanceof Uint8Array) return Buffer.from(item).toString("hex");
    if (Array.isArray(item)) return item.map(convert);
    if (item && typeof item === "object") {
      return Object.fromEntries(
        Object.entries(item).map(([key, child]) => [key, convert(child)]),
      );
    }
    return item;
  };
  try {
    return convert(scValToNative(value));
  } catch {
    // Keep types the SDK cannot decode as raw XDR.
    return { xdr: value.toXdr("base64") };
  }
}

/** The bc-forge token's `DataKey::Balance(address)` storage key. */
export function balanceKey(address: string): xdr.ScVal {
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("Balance"),
    new Address(address).toScVal(),
  ]);
}

function keyLabel(key: xdr.ScVal): string {
  const decoded = decodeValue(key);
  if (typeof decoded === "string") return decoded;
  return Array.isArray(decoded) ? decoded.join(":") : JSON.stringify(decoded);
}

export interface Snapshot {
  contractId: string;
  ledger: number;
  wasmHash: string | null;
  instance: Record<string, unknown>;
  entries: Record<string, unknown>;
  missing: string[];
}

/**
 * Read a contract's instance storage and the requested persistent keys. RPC
 * cannot list persistent keys, so only the named ones are included.
 */
export async function takeSnapshot(
  server: Pick<rpc.Server, "getLedgerEntries">,
  contractId: string,
  keys: xdr.ScVal[] = [],
): Promise<Snapshot> {
  const contract = new Contract(contractId);
  const found = await server.getLedgerEntries(contract.getFootprint());
  const entry = found.entries[0];
  if (!entry) {
    throw new Error(`Contract ${contractId} has no live instance entry`);
  }
  const value =
    entry.val.type === "contractData" ? entry.val.contractData.val : null;
  if (value?.type !== "scvContractInstance") {
    throw new Error(`Unexpected instance entry for ${contractId}`);
  }
  const { executable, storage } = value.instance;
  const snapshot: Snapshot = {
    contractId,
    ledger: found.latestLedger,
    wasmHash:
      executable.type === "contractExecutableWasm"
        ? Buffer.from(executable.wasmHash.value).toString("hex")
        : null,
    instance: Object.fromEntries(
      (storage ?? []).map((item) => [
        keyLabel(item.key),
        decodeValue(item.val),
      ]),
    ),
    entries: {},
    missing: [],
  };

  for (const key of keys) {
    const ledgerKey = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: contract.address().toScAddress(),
        key,
        durability: xdr.ContractDataDurability.persistent,
      }),
    );
    const response = await server.getLedgerEntries(ledgerKey);
    const stored = response.entries[0]?.val;
    if (stored?.type === "contractData") {
      snapshot.entries[keyLabel(key)] = decodeValue(stored.contractData.val);
    } else {
      snapshot.missing.push(keyLabel(key));
    }
  }

  return snapshot;
}

export function createSnapshotCommand(): Command {
  const cmd = new Command("snapshot")
    .description("Export a contract's storage to JSON")
    .requiredOption("--contract <id>", "Contract ID")
    .option(
      "--balance <address>",
      "Include the token balance of this address (repeatable)",
      (value: string, previous: string[]) => {
        if (
          !StrKey.isValidEd25519PublicKey(value) &&
          !StrKey.isValidContract(value)
        ) {
          throw new Error(`Invalid address "${value}"`);
        }
        return [...previous, value];
      },
      [],
    )
    .option(
      "--key <xdr>",
      "Include a persistent key given as base64 ScVal XDR (repeatable)",
      (value: string, previous: xdr.ScVal[]) => [
        ...previous,
        xdr.ScVal.fromXdr(value, "base64"),
      ],
      [],
    )
    .option("-o, --output <file>", "Write to a file instead of stdout");

  addNetworkOptions(cmd);

  cmd.action(async (options, command: Command) => {
    try {
      const config = getClientConfig(explicitNetworkOverrides(command));
      const server = new rpc.Server(config.rpcUrl, {
        allowHttp: config.rpcUrl.startsWith("http://"),
      });
      const snapshot = await takeSnapshot(server, options.contract, [
        ...options.balance.map(balanceKey),
        ...options.key,
      ]);
      const json = `${JSON.stringify(
        { network: config.network, ...snapshot },
        null,
        2,
      )}\n`;
      if (options.output) {
        writeFileSync(options.output, json, "utf-8");
        logger.success(`Snapshot written to ${options.output}`);
      } else {
        process.stdout.write(json);
      }
    } catch (err) {
      logger.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

  return cmd;
}
