// SPDX-License-Identifier: MIT
import { describe, it, expect, vi, afterEach } from "vitest";
import { Command } from "commander";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import {
  createFreezeCommand,
  runFreezeCommand,
  validateTargetAddress,
  type FreezeCapableClient,
  type FreezeCommandDependencies,
} from "../commands/freeze.js";
import {
  addNetworkOptions,
  attachNetworkResolution,
  NETWORK_PRESETS,
} from "../network.js";
import { MAINNET_PASSPHRASE } from "../utils/mainnet-guard.js";
import { buildProgram } from "../parseArgs.js";

const CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 9));

function makeMockClient() {
  const calls: Array<{ method: "freeze" | "unfreeze"; account: string; signer: string }> = [];
  const client: FreezeCapableClient = {
    freeze: vi.fn(async (account: string, source?: Keypair) => {
      calls.push({ method: "freeze", account, signer: source?.publicKey() ?? "" });
      return { success: true, hash: "tx-freeze-hash" };
    }),
    unfreeze: vi.fn(async (account: string, source?: Keypair) => {
      calls.push({ method: "unfreeze", account, signer: source?.publicKey() ?? "" });
      return { success: true, hash: "tx-unfreeze-hash" };
    }),
  };
  return { client, calls };
}

function makeTestProgram(deps: FreezeCommandDependencies): Command {
  const program = new Command().name("bc-forge");
  addNetworkOptions(program, { withDefault: true });
  program.option("--profile <name>", "Apply profile");
  attachNetworkResolution(program);
  program.addCommand(createFreezeCommand("freeze", deps));
  program.addCommand(createFreezeCommand("unfreeze", deps));
  program.exitOverride();
  return program;
}

describe("CLI freeze and unfreeze commands (#1658)", () => {
  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it("wires freeze and unfreeze into the top-level bc-forge program", () => {
    const program = buildProgram();
    const freezeCmd = program.commands.find((c) => c.name() === "freeze");
    const unfreezeCmd = program.commands.find((c) => c.name() === "unfreeze");
    expect(freezeCmd).toBeDefined();
    expect(unfreezeCmd).toBeDefined();
    expect(freezeCmd!.helpInformation()).toContain("<address>");
    expect(freezeCmd!.helpInformation()).toContain("--json");
    expect(freezeCmd!.helpInformation()).toContain("--force-single-signer-unsecure");
    expect(unfreezeCmd!.helpInformation()).toContain("<address>");
  });

  it("validates Stellar public keys and contract addresses and rejects invalid addresses", () => {
    const validAccount = Keypair.random().publicKey();
    expect(validateTargetAddress(validAccount)).toBe(validAccount);
    expect(validateTargetAddress(CONTRACT_ID)).toBe(CONTRACT_ID);
    expect(() => validateTargetAddress("NOT-AN-ADDRESS")).toThrow(/Invalid address/);
    expect(() => validateTargetAddress("   ")).toThrow(/Target address is required/);
  });

  it("calls client.freeze and client.unfreeze with the target address and signer keypair", async () => {
    const signer = Keypair.random();
    const target = Keypair.random().publicKey();
    const { client, calls } = makeMockClient();

    const freezeResult = await runFreezeCommand({
      action: "freeze",
      address: target,
      contractId: CONTRACT_ID,
      network: "testnet",
      networkPassphrase: NETWORK_PRESETS.testnet.networkPassphrase,
      secretKey: signer.secret(),
      client,
    });

    expect(freezeResult).toEqual({
      action: "freeze",
      address: target,
      contractId: CONTRACT_ID,
      network: "testnet",
      success: true,
      hash: "tx-freeze-hash",
    });

    const unfreezeResult = await runFreezeCommand({
      action: "unfreeze",
      address: target,
      contractId: CONTRACT_ID,
      network: "testnet",
      networkPassphrase: NETWORK_PRESETS.testnet.networkPassphrase,
      secretKey: signer.secret(),
      client,
    });

    expect(unfreezeResult).toEqual({
      action: "unfreeze",
      address: target,
      contractId: CONTRACT_ID,
      network: "testnet",
      success: true,
      hash: "tx-unfreeze-hash",
    });

    expect(calls).toEqual([
      { method: "freeze", account: target, signer: signer.publicKey() },
      { method: "unfreeze", account: target, signer: signer.publicKey() },
    ]);
  });

  it("blocks a rejected mainnet action before signing/submitting and never calls the SDK", async () => {
    const signer = Keypair.random();
    const target = Keypair.random().publicKey();
    const { client, calls } = makeMockClient();
    const fetchAccount = vi.fn(async () => ({ signerCount: 1, medThreshold: 1 }));
    const confirm = vi.fn(async () => false);
    const warn = vi.fn();

    await expect(
      runFreezeCommand({
        action: "freeze",
        address: target,
        contractId: CONTRACT_ID,
        network: "mainnet",
        networkPassphrase: MAINNET_PASSPHRASE,
        secretKey: signer.secret(),
        client,
        mainnetGuard: {
          interactive: true,
          fetchAccount,
          confirm,
          warn,
        },
      }),
    ).rejects.toThrow(/aborted/i);

    expect(fetchAccount).toHaveBeenCalledWith(signer.publicKey());
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]);
    expect(client.freeze).not.toHaveBeenCalled();

    // Non-interactive single-signer on mainnet is also rejected without submitting
    await expect(
      runFreezeCommand({
        action: "unfreeze",
        address: target,
        contractId: CONTRACT_ID,
        network: "mainnet",
        networkPassphrase: MAINNET_PASSPHRASE,
        secretKey: signer.secret(),
        client,
        mainnetGuard: {
          interactive: false,
          fetchAccount,
          warn,
        },
      }),
    ).rejects.toThrow(/single-signer/i);

    expect(client.unfreeze).not.toHaveBeenCalled();
  });

  it("allows mainnet freeze when multisig or explicitly bypassed with --force-single-signer-unsecure", async () => {
    const signer = Keypair.random();
    const target = Keypair.random().publicKey();
    const { client } = makeMockClient();

    const multisigResult = await runFreezeCommand({
      action: "freeze",
      address: target,
      contractId: CONTRACT_ID,
      network: "mainnet",
      networkPassphrase: MAINNET_PASSPHRASE,
      secretKey: signer.secret(),
      client,
      mainnetGuard: {
        fetchAccount: async () => ({ signerCount: 3, medThreshold: 2 }),
        warn: () => {},
      },
    });
    expect(multisigResult.success).toBe(true);

    const forcedResult = await runFreezeCommand({
      action: "unfreeze",
      address: target,
      contractId: CONTRACT_ID,
      network: "mainnet",
      networkPassphrase: MAINNET_PASSPHRASE,
      secretKey: signer.secret(),
      client,
      forceSingleSigner: true,
      mainnetGuard: {
        interactive: false,
        fetchAccount: async () => ({ signerCount: 1, medThreshold: 1 }),
        warn: () => {},
      },
    });
    expect(forcedResult.success).toBe(true);
  });

  it("propagates contract errors from the SDK", async () => {
    const signer = Keypair.random();
    const target = Keypair.random().publicKey();
    const contractError = new Error("[TOKEN_UNAUTHORIZED] Caller lacks required role");
    const client: FreezeCapableClient = {
      freeze: vi.fn(async () => {
        throw contractError;
      }),
      unfreeze: vi.fn(async () => {
        throw contractError;
      }),
    };

    await expect(
      runFreezeCommand({
        action: "freeze",
        address: target,
        contractId: CONTRACT_ID,
        network: "testnet",
        networkPassphrase: NETWORK_PRESETS.testnet.networkPassphrase,
        secretKey: signer.secret(),
        client,
      }),
    ).rejects.toBe(contractError);
  });

  it("emits structured --json output via Commander action and sets exitCode on failure", async () => {
    const signer = Keypair.random();
    const target = Keypair.random().publicKey();
    const { client } = makeMockClient();

    const stdoutChunks: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: any) => {
      stdoutChunks.push(String(chunk));
      return true;
    }) as any);

    const program = makeTestProgram({
      createClient: () => client,
      resolveSecret: async () => signer.secret(),
    });

    await program.parseAsync([
      "node",
      "bc-forge",
      "freeze",
      target,
      "--network",
      "testnet",
      "--contract-id",
      CONTRACT_ID,
      "--json",
    ]);

    expect(process.exitCode).toBeUndefined();
    expect(JSON.parse(stdoutChunks.join(""))).toEqual({
      action: "freeze",
      address: target,
      contractId: CONTRACT_ID,
      network: "testnet",
      success: true,
      hash: "tx-freeze-hash",
    });

    // Invalid address fails before calling client
    const badProgram = makeTestProgram({
      createClient: () => client,
      resolveSecret: async () => signer.secret(),
    });
    await badProgram.parseAsync([
      "node",
      "bc-forge",
      "unfreeze",
      "BAD_ADDRESS",
      "--contract-id",
      CONTRACT_ID,
    ]);
    expect(process.exitCode).toBe(1);
    expect(client.unfreeze).not.toHaveBeenCalled();
  });
});
