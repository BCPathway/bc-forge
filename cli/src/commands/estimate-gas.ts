// SPDX-License-Identifier: MIT
import { BASE_FEE, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { Command } from "commander";
import { addNetworkOptions, explicitNetworkOverrides } from "../network.js";
import { getClientConfig } from "../utils/config.js";
import logger from "../utils/logger.js";
import { writeJson } from "../utils/output.js";
import {
  createSimulator,
  simulateCall,
  type SimulationTarget,
  type Simulator,
} from "../utils/simulate.js";

const ARG_TYPES = [
  "address",
  "symbol",
  "string",
  "bool",
  "bytes",
  "u32",
  "i32",
  "u64",
  "i64",
  "u128",
  "i128",
] as const;

type ArgType = (typeof ARG_TYPES)[number];

function isArgType(type: string): type is ArgType {
  return (ARG_TYPES as readonly string[]).includes(type);
}

/** Parse one `type:value` contract argument, such as `i128:100`. */
export function parseContractArg(spec: string): xdr.ScVal {
  const separator = spec.indexOf(":");
  const type = spec.slice(0, separator);
  const value = spec.slice(separator + 1);
  if (separator < 1 || !isArgType(type)) {
    throw new Error(
      `Invalid argument "${spec}". Use <type>:<value> with one of: ${ARG_TYPES.join(", ")}.`,
    );
  }
  if (type === "bool") {
    if (value !== "true" && value !== "false") {
      throw new Error(`Invalid bool "${value}": expected true or false.`);
    }
    return nativeToScVal(value === "true");
  }
  if (type === "bytes") {
    if (!/^([0-9a-fA-F]{2})*$/.test(value)) {
      throw new Error(`Invalid bytes "${value}": expected hex.`);
    }
    return nativeToScVal(Buffer.from(value, "hex"), { type: "bytes" });
  }
  return nativeToScVal(value, { type });
}

export interface GasEstimate {
  method: string;
  cpuInstructions: number;
  /** Soroban RPC does not report memory use, so this is always `null`. */
  memoryBytes: null;
  diskReadBytes: number;
  writeBytes: number;
  readOnlyEntries: number;
  readWriteEntries: number;
  resourceFeeStroops: string;
  inclusionFeeStroops: string;
  totalFeeStroops: string;
}

export async function estimateGas(
  server: Simulator,
  target: SimulationTarget,
  method: string,
  args: xdr.ScVal[],
  source?: string,
): Promise<GasEstimate> {
  const response = await simulateCall(server, target, method, args, source);
  const data = response.transactionData.build();
  const { resources } = data;
  const { footprint } = resources;
  return {
    method,
    cpuInstructions: resources.instructions,
    memoryBytes: null,
    diskReadBytes: resources.diskReadBytes,
    writeBytes: resources.writeBytes,
    readOnlyEntries: footprint.readOnly.length,
    readWriteEntries: footprint.readWrite.length,
    resourceFeeStroops: response.minResourceFee,
    inclusionFeeStroops: BASE_FEE,
    totalFeeStroops: String(BigInt(response.minResourceFee) + BigInt(BASE_FEE)),
  };
}

export function stroopsToXlm(stroops: string): string {
  const value = BigInt(stroops);
  const fraction = (value % 10_000_000n).toString().padStart(7, "0");
  return `${value / 10_000_000n}.${fraction}`;
}

export function formatEstimate(estimate: GasEstimate): string {
  const fee = (stroops: string) =>
    `${stroops} stroops (${stroopsToXlm(stroops)} XLM)`;
  const rows: Array<[string, string]> = [
    ["CPU instructions", String(estimate.cpuInstructions)],
    ["Memory (RAM) bytes", "not reported by Soroban RPC"],
    ["Disk read bytes", String(estimate.diskReadBytes)],
    ["Write bytes", String(estimate.writeBytes)],
    ["Read-only entries", String(estimate.readOnlyEntries)],
    ["Read-write entries", String(estimate.readWriteEntries)],
    ["Resource fee", fee(estimate.resourceFeeStroops)],
    ["Base inclusion fee", fee(estimate.inclusionFeeStroops)],
    ["Estimated total", fee(estimate.totalFeeStroops)],
  ];
  const width = Math.max(...rows.map(([label]) => label.length));
  return rows
    .map(([label, value]) => `${label.padEnd(width)}  ${value}`)
    .join("\n");
}

export function createEstimateGasCommand(): Command {
  const cmd = new Command("estimate-gas")
    .description("Simulate a contract call and print its resources and fees")
    .argument("<method>", "Contract method to simulate")
    .argument("[args...]", "Arguments as <type>:<value>, such as i128:100")
    .requiredOption("--contract <id>", "Contract ID to invoke")
    .option(
      "--source <publicKey>",
      "Public key of the caller, needed when the method requires its authorization",
    )
    .option("--json", "Print the estimate as JSON");

  addNetworkOptions(cmd);

  cmd.action(
    async (method: string, args: string[], options, command: Command) => {
      try {
        const config = getClientConfig(explicitNetworkOverrides(command));
        const estimate = await estimateGas(
          createSimulator(config.rpcUrl),
          {
            rpcUrl: config.rpcUrl,
            networkPassphrase: config.networkPassphrase,
            contractId: options.contract,
          },
          method,
          args.map(parseContractArg),
          options.source,
        );
        if (options.json) {
          writeJson(estimate);
        } else {
          process.stdout.write(`${formatEstimate(estimate)}\n`);
        }
      } catch (err) {
        logger.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    },
  );

  return cmd;
}
