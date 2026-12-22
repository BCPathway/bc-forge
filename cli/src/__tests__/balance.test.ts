// SPDX-License-Identifier: MIT
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Command } from "commander";
import { Keypair } from "@stellar/stellar-sdk";
import { buildProgram } from "../parseArgs.js";
import {
  createBalanceCommand,
  validateBalanceAddress,
  type BalanceCapableClient,
  type BalanceCommandDeps,
} from "../commands/balance.js";
import {
  addNetworkOptions,
  attachNetworkResolution,
  NETWORK_PRESETS,
} from "../network.js";

const VALID_CONTRACT_ID =
  "CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526";

function createProgramWithBalance(deps: BalanceCommandDeps): Command {
  const program = new Command().name("bc-forge");
  addNetworkOptions(program, { withDefault: true });
  attachNetworkResolution(program);
  program.addCommand(createBalanceCommand(deps));
  program.exitOverride();
  return program;
}

describe("CLI balance command (#1656)", () => {
  beforeEach(() => {
    process.exitCode = undefined;
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it("registers balance in the top-level program with --json and --contract-id", () => {
    const program = buildProgram();
    const balanceCmd = program.commands.find((c) => c.name() === "balance");
    expect(balanceCmd).toBeDefined();
    expect(balanceCmd!.options.map((o) => o.long)).toEqual(
      expect.arrayContaining(["--contract-id", "--json", "--network", "--rpc-url"])
    );
  });

  it("fails before RPC when given an invalid Stellar address", async () => {
    const createClient = vi.fn();
    const errors: string[] = [];

    const program = createProgramWithBalance({
      createClient,
      logError: (msg) => errors.push(msg),
    });

    await program.parseAsync([
      "node",
      "bc-forge",
      "balance",
      "NOT_A_VALID_STELLAR_ADDRESS",
      "--contract-id",
      VALID_CONTRACT_ID,
    ]);

    expect(createClient).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(errors.join("\n")).toMatch(/invalid stellar address/i);
  });

  it("represents zero balance correctly in human and --json output", async () => {
    const account = Keypair.random().publicKey();
    const getBalance = vi.fn(async () => 0n);
    const client: BalanceCapableClient = { getBalance };
    const infos: string[] = [];
    const stdoutChunks: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
      stdoutChunks.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);

    const program = createProgramWithBalance({
      createClient: () => client,
      logInfo: (msg) => infos.push(msg),
    });

    await program.parseAsync([
      "node",
      "bc-forge",
      "balance",
      account,
      "--contract-id",
      VALID_CONTRACT_ID,
    ]);

    expect(process.exitCode).toBeUndefined();
    expect(getBalance).toHaveBeenCalledWith(account);
    expect(infos.join("\n")).toContain("Balance:  0 (base units)");
    expect(infos.join("\n")).toContain(`Address:  ${account}`);

    await program.parseAsync([
      "node",
      "bc-forge",
      "balance",
      account,
      "--contract-id",
      VALID_CONTRACT_ID,
      "--json",
    ]);

    const parsed = JSON.parse(stdoutChunks.join(""));
    expect(parsed).toEqual({
      network: "testnet",
      rpcUrl: NETWORK_PRESETS.testnet.rpcUrl,
      contractId: VALID_CONTRACT_ID,
      address: account,
      balance: "0",
    });
    expect(typeof parsed.balance).toBe("string");
  });

  it("serializes large balances beyond MAX_SAFE_INTEGER as an exact string in --json", async () => {
    const account = Keypair.random().publicKey();
    const hugeBalance = 12345678901234567890123456789n;
    const client: BalanceCapableClient = {
      getBalance: async () => hugeBalance,
    };
    const stdoutChunks: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
      stdoutChunks.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);

    const program = createProgramWithBalance({
      createClient: () => client,
    });

    await program.parseAsync([
      "node",
      "bc-forge",
      "balance",
      account,
      "--contract-id",
      VALID_CONTRACT_ID,
      "--json",
    ]);

    const parsed = JSON.parse(stdoutChunks.join(""));
    expect(parsed.balance).toBe("12345678901234567890123456789");
    expect(typeof parsed.balance).toBe("string");
  });

  it("applies mainnet policy as a read-only operation without requiring a signer", async () => {
    const account = Keypair.random().publicKey();
    const createdConfigs: Array<{
      rpcUrl: string;
      networkPassphrase: string;
      contractId: string;
    }> = [];
    const client: BalanceCapableClient = {
      getBalance: async () => 42_000_000n,
    };
    const jsonOut: unknown[] = [];

    const program = createProgramWithBalance({
      createClient: (cfg) => {
        createdConfigs.push(cfg);
        return client;
      },
      writeJson: (val) => jsonOut.push(val),
    });

    await program.parseAsync([
      "node",
      "bc-forge",
      "balance",
      account,
      "--network",
      "mainnet",
      "--contract-id",
      VALID_CONTRACT_ID,
      "--json",
    ]);

    expect(process.exitCode).toBeUndefined();
    expect(createdConfigs).toEqual([
      {
        rpcUrl: NETWORK_PRESETS.mainnet.rpcUrl,
        networkPassphrase: NETWORK_PRESETS.mainnet.networkPassphrase,
        contractId: VALID_CONTRACT_ID,
      },
    ]);
    expect(jsonOut).toEqual([
      {
        network: "mainnet",
        rpcUrl: NETWORK_PRESETS.mainnet.rpcUrl,
        contractId: VALID_CONTRACT_ID,
        address: account,
        balance: "42000000",
      },
    ]);
  });

  it("accepts Soroban contract IDs (C...) and rejects empty addresses", () => {
    expect(validateBalanceAddress(VALID_CONTRACT_ID)).toBe(VALID_CONTRACT_ID);
    expect(() => validateBalanceAddress("   ")).toThrow(/address is required/i);
  });
});
