// SPDX-License-Identifier: MIT
import { describe, it, expect, vi, afterEach } from "vitest";
import { Command } from "commander";
import { StrKey } from "@stellar/stellar-sdk";
import {
  createTokenCommand,
  fetchTokenInfo,
  type TokenInfoClient,
} from "../commands/token.js";
import { addNetworkOptions, attachNetworkResolution, NETWORK_PRESETS } from "../network.js";
import { buildProgram } from "../parseArgs.js";

const CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 7));

function makeTestProgram(createClient: (cfg: any) => TokenInfoClient): Command {
  const program = new Command().name("bc-forge");
  addNetworkOptions(program, { withDefault: true });
  program.option("--profile <name>", "Apply profile");
  attachNetworkResolution(program);
  program.addCommand(createTokenCommand({ createClient }));
  program.exitOverride();
  return program;
}

describe("CLI token info command (#1655)", () => {
  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it("is wired into the top-level bc-forge program", () => {
    const program = buildProgram();
    const tokenCmd = program.commands.find((c) => c.name() === "token");
    expect(tokenCmd).toBeDefined();
    const infoCmd = tokenCmd!.commands.find((c) => c.name() === "info");
    expect(infoCmd).toBeDefined();
    const help = infoCmd!.helpInformation();
    expect(help).toContain("--contract-id");
    expect(help).toContain("--json");
    expect(help).toContain("--network");
  });

  it("fetches name, symbol, decimals, totalSupply and preserves exact large integer supply", async () => {
    const exactSupply = 170141183460469231731687303715884105727n;
    const client: TokenInfoClient = {
      getName: vi.fn(async () => "Forge USD"),
      getSymbol: vi.fn(async () => "FUSD"),
      getDecimals: vi.fn(async () => 7),
      getTotalSupply: vi.fn(async () => exactSupply),
    };

    const info = await fetchTokenInfo(client, {
      contractId: CONTRACT_ID,
      network: "testnet",
      rpcUrl: NETWORK_PRESETS.testnet.rpcUrl,
    });

    expect(info).toEqual({
      name: "Forge USD",
      symbol: "FUSD",
      decimals: 7,
      totalSupply: "170141183460469231731687303715884105727",
      contractId: CONTRACT_ID,
      network: "testnet",
      rpcUrl: NETWORK_PRESETS.testnet.rpcUrl,
    });
  });

  it("reads testnet and mainnet without signing or prompting and emits stable --json output", async () => {
    const receivedConfigs: Array<{
      rpcUrl: string;
      networkPassphrase: string;
      contractId: string;
    }> = [];
    const exactSupply = 90071992547409931234567890n;

    const createClient = vi.fn((cfg: any): TokenInfoClient => {
      receivedConfigs.push(cfg);
      return {
        getName: async () => "Mainnet Token",
        getSymbol: async () => "MNT",
        getDecimals: async () => 7,
        getTotalSupply: async () => exactSupply,
      };
    });

    const stdoutChunks: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: any) => {
      stdoutChunks.push(String(chunk));
      return true;
    }) as any);

    // Ensure no secret keys are present in env
    const savedStellarSecret = process.env.STELLAR_SECRET_KEY;
    const savedSecret = process.env.SECRET_KEY;
    delete process.env.STELLAR_SECRET_KEY;
    delete process.env.SECRET_KEY;

    try {
      // Testnet --json
      const testnetProgram = makeTestProgram(createClient);
      await testnetProgram.parseAsync([
        "node",
        "bc-forge",
        "token",
        "info",
        "--network",
        "testnet",
        "--contract-id",
        CONTRACT_ID,
        "--json",
      ]);

      expect(process.exitCode).toBeUndefined();
      const testnetJson = JSON.parse(stdoutChunks.join(""));
      expect(testnetJson).toEqual({
        name: "Mainnet Token",
        symbol: "MNT",
        decimals: 7,
        totalSupply: "90071992547409931234567890",
        contractId: CONTRACT_ID,
        network: "testnet",
        rpcUrl: NETWORK_PRESETS.testnet.rpcUrl,
      });

      // Mainnet --json (read-only: no signing, no mainnet prompt!)
      stdoutChunks.length = 0;
      const mainnetProgram = makeTestProgram(createClient);
      await mainnetProgram.parseAsync([
        "node",
        "bc-forge",
        "token",
        "info",
        "--network",
        "mainnet",
        "--contract-id",
        CONTRACT_ID,
        "--json",
      ]);

      expect(process.exitCode).toBeUndefined();
      const mainnetJson = JSON.parse(stdoutChunks.join(""));
      expect(mainnetJson).toEqual({
        name: "Mainnet Token",
        symbol: "MNT",
        decimals: 7,
        totalSupply: "90071992547409931234567890",
        contractId: CONTRACT_ID,
        network: "mainnet",
        rpcUrl: NETWORK_PRESETS.mainnet.rpcUrl,
      });

      expect(receivedConfigs).toEqual([
        {
          rpcUrl: NETWORK_PRESETS.testnet.rpcUrl,
          networkPassphrase: NETWORK_PRESETS.testnet.networkPassphrase,
          contractId: CONTRACT_ID,
        },
        {
          rpcUrl: NETWORK_PRESETS.mainnet.rpcUrl,
          networkPassphrase: NETWORK_PRESETS.mainnet.networkPassphrase,
          contractId: CONTRACT_ID,
        },
      ]);
    } finally {
      if (savedStellarSecret !== undefined) process.env.STELLAR_SECRET_KEY = savedStellarSecret;
      if (savedSecret !== undefined) process.env.SECRET_KEY = savedSecret;
    }
  });

  it("sets non-zero exit code when no contract id can be resolved", async () => {
    const createClient = vi.fn();
    const program = makeTestProgram(createClient);
    const savedContractId = process.env.CONTRACT_ID;
    delete process.env.CONTRACT_ID;

    try {
      await program.parseAsync(["node", "bc-forge", "token", "info", "--network", "testnet"]);
      expect(process.exitCode).toBe(1);
      expect(createClient).not.toHaveBeenCalled();
    } finally {
      if (savedContractId !== undefined) process.env.CONTRACT_ID = savedContractId;
    }
  });
});
