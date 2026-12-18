// SPDX-License-Identifier: MIT
import { Command, Option } from "commander";
import { Keypair, rpc, StrKey, type xdr } from "@stellar/stellar-sdk";
import {
  buildInvokeTransaction,
  submitTransaction,
  type TransactionResult,
} from "@bc-forge/sdk";
import { addNetworkOptions, explicitNetworkOverrides } from "../network.js";
import {
  getClientConfig,
  getFileConfig,
  resolveSourceSecret,
} from "./config.js";

type ContractName = "admin" | "vesting" | "split";

interface ClientConfig {
  rpcUrl: string;
  networkPassphrase: string;
  contractId: string;
}

interface OperationOptions {
  contractId?: string;
  source?: string;
  secretKey?: string;
}

export const MAX_I128 = (1n << 127n) - 1n;
export const MAX_U64 = (1n << 64n) - 1n;
export const MAX_U32 = (1n << 32n) - 1n;

export function operationalCommand(
  name: string,
  description: string,
  writes = false,
): Command {
  const command = new Command(name)
    .description(description)
    .exitOverride()
    .option(
      "--contract-id <id>",
      "Override the contract ID from .bc-forge.json",
    );
  if (writes) {
    command.addOption(
      new Option(
        "--source <secret>",
        "Signer secret (prefer STELLAR_SECRET_KEY)",
      ),
    );
  }
  return addNetworkOptions(command);
}

export async function operationalSigner(
  opts: OperationOptions,
): Promise<Keypair> {
  return Keypair.fromSecret(
    await resolveSourceSecret(opts.source ?? opts.secretKey),
  );
}

export function operationalConfig(
  name: ContractName,
  opts: OperationOptions,
  command: Command,
) {
  const file = getFileConfig();
  const value =
    opts.contractId ??
    file?.contracts?.[name]?.contractId ??
    (name === "admin" ? file?.contracts?.token?.contractId : undefined);
  if (!value) {
    throw new Error(
      `Set --contract-id or contracts.${name}.contractId in .bc-forge.json`,
    );
  }
  const contractId = contractAddress(value, "Contract ID");
  const { rpcUrl, networkPassphrase } = getClientConfig(
    explicitNetworkOverrides(command),
    file ?? null,
  );
  return {
    clientConfig: { rpcUrl, networkPassphrase, contractId },
    contracts: file?.contracts,
  };
}

export function accountAddress(value: string, label: string): string {
  if (!StrKey.isValidEd25519PublicKey(value)) {
    throw new Error(`${label} must be a valid Stellar G-address`);
  }
  return value;
}

export function contractAddress(value: string, label: string): string {
  if (!StrKey.isValidContract(value)) {
    throw new Error(`${label} must be a valid Stellar C-address`);
  }
  return value;
}

export function integer(
  value: string,
  label: string,
  max: bigint,
  min = 0n,
): bigint {
  if (!/^\d+$/.test(value) || BigInt(value) < min || BigInt(value) > max) {
    throw new Error(
      `${label} must be a decimal integer between ${min} and ${max}`,
    );
  }
  return BigInt(value);
}

export function writeJson(value: unknown): void {
  process.stdout.write(
    `${JSON.stringify(
      value,
      (_key, field) => (typeof field === "bigint" ? field.toString() : field),
      2,
    )}\n`,
  );
}

export function reportTransaction(result: TransactionResult): void {
  if (!result.success) {
    throw new Error(
      `Transaction failed${result.hash ? ` (${result.hash})` : ""}`,
    );
  }
  writeJson({ hash: result.hash, returnValue: result.returnValue });
}

export async function submitOperation(
  { rpcUrl, networkPassphrase, contractId }: ClientConfig,
  method: string,
  args: xdr.ScVal[],
  source: Keypair,
): Promise<TransactionResult> {
  const envelope = await buildInvokeTransaction(
    rpcUrl,
    networkPassphrase,
    contractId,
    method,
    args,
    source,
  );
  const result = await submitTransaction(rpcUrl, envelope, {
    networkPassphrase,
    method,
  });
  return {
    success: result.status === rpc.Api.GetTransactionStatus.SUCCESS,
    hash: result.txHash,
  };
}
