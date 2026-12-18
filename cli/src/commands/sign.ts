// SPDX-License-Identifier: MIT
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import {
  Address,
  FeeBumpTransaction,
  Keypair,
  scValToNative,
  Transaction,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { Command } from "commander";
import { addNetworkOptions, resolveNetworkConfig } from "../network.js";
import { resolveSourceSecret } from "../utils/config.js";
import logger from "../utils/logger.js";

/** Accept the XDR itself, or `@file` to read it from a file. */
export function readEnvelope(value: string): string {
  return value.startsWith("@")
    ? readFileSync(value.slice(1), "utf-8").trim()
    : value.trim();
}

function show(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (typeof item === "bigint") return item.toString();
    if (item?.type === "Buffer") return Buffer.from(item.data).toString("hex");
    return item;
  });
}

function describeOperation(operation: any): string[] {
  const { type, func, auth, source, ...fields } = operation;
  const lines: string[] = [];
  if (source) lines.push(`source: ${source}`);
  if (type === "invokeHostFunction") {
    if (func.type === "hostFunctionTypeInvokeContract") {
      const call = func.invokeContract;
      lines.push(
        `contract: ${Address.fromScAddress(call.contractAddress).toString()}`,
        `function: ${call.functionName.toString()}`,
        ...call.args.map(
          (arg: any, i: number) => `arg ${i}: ${show(scValToNative(arg))}`,
        ),
      );
    } else {
      lines.push(`host function: ${func.type}`);
    }
    lines.push(`authorization entries: ${auth?.length ?? 0}`);
  } else {
    for (const [key, value] of Object.entries(fields)) {
      const asset = (value as any)?.code;
      lines.push(`${key}: ${asset ? String(value) : show(value)}`);
    }
  }
  return lines;
}

/** Human-readable review of everything that is about to be signed. */
export function describeTransaction(
  tx: Transaction | FeeBumpTransaction,
  networkPassphrase: string,
): string {
  const lines = [`Network passphrase: ${networkPassphrase}`];
  let inner: Transaction;
  if (tx instanceof FeeBumpTransaction) {
    lines.push(
      `Fee bump paid by ${tx.feeSource}, max fee ${tx.fee} stroops`,
    );
    inner = tx.innerTransaction;
  } else {
    inner = tx;
  }
  lines.push(
    `Source account: ${inner.source}`,
    `Sequence: ${inner.sequence}`,
    `Max fee: ${inner.fee} stroops`,
  );
  const bounds = inner.timeBounds;
  lines.push(
    bounds && bounds.maxTime !== "0"
      ? `Expires: ${new Date(Number(bounds.maxTime) * 1000).toISOString()}`
      : "Expires: never",
  );
  if (inner.memo.type !== "none") {
    lines.push(`Memo (${inner.memo.type}): ${String(inner.memo.value)}`);
  }
  inner.operations.forEach((operation, i) => {
    lines.push(`Operation ${i + 1}: ${operation.type}`);
    lines.push(...describeOperation(operation).map((line) => `  ${line}`));
  });
  return lines.join("\n");
}

async function confirmOnTerminal(): Promise<boolean> {
  if (!process.stdin.isTTY) {
    throw new Error("Not an interactive terminal: review and pass --yes");
  }
  const terminal = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    const answer = await terminal.question("Sign this transaction? [y/N] ");
    return answer.trim().toLowerCase() === "y";
  } finally {
    terminal.close();
  }
}

export function createSignCommand(): Command {
  const cmd = new Command("sign")
    .description("Review and sign a transaction envelope without any network access")
    .requiredOption("--envelope <xdr>", "Base64 XDR, or @file to read it")
    .option(
      "--secret-key <key>",
      "Signing secret key (prefer STELLAR_SECRET_KEY)",
    )
    .option("--yes", "Sign without the confirmation prompt")
    .option("--out <file>", "Write the signed XDR to a file instead of stdout");

  addNetworkOptions(cmd);

  cmd.action(async (options) => {
    try {
      const { networkPassphrase } = resolveNetworkConfig(options);
      const tx = TransactionBuilder.fromXDR(
        readEnvelope(options.envelope),
        networkPassphrase,
      );
      // Review and prompt go to stderr so stdout carries only the signed XDR.
      process.stderr.write(`${describeTransaction(tx, networkPassphrase)}\n`);
      const signer = Keypair.fromSecret(
        await resolveSourceSecret(options.secretKey),
      );
      process.stderr.write(`Signer: ${signer.publicKey()}\n`);
      if (!options.yes && !(await confirmOnTerminal())) {
        throw new Error("Signing cancelled");
      }
      tx.sign(signer);
      const signed = tx.toXDR();
      if (options.out) {
        writeFileSync(options.out, `${signed}\n`, "utf-8");
        logger.success(`Signed envelope written to ${options.out}`);
      } else {
        process.stdout.write(`${signed}\n`);
      }
    } catch (err) {
      logger.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

  return cmd;
}
