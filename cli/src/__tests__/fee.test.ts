// SPDX-License-Identifier: MIT
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Command } from "commander";
import { Keypair } from "@stellar/stellar-sdk";
import type { FeeConfig, TransactionResult } from "@bc-forge/sdk";
import { buildProgram } from "../parseArgs.js";
import {
  createFeeCommand,
  parseFeeSetInputs,
  runFeeSet,
  runFeeShow,
  type FeeCapableClient,
  type FeeCommandDeps,
} from "../commands/fee.js";
import {
  addNetworkOptions,
  attachNetworkResolution,
  NETWORK_PRESETS,
} from "../network.js";
import {
  checkMainnetAdmin,
  MAINNET_PASSPHRASE,
  type MainnetGuardOptions,
} from "../utils/mainnet-guard.js";

const VALID_CONTRACT_ID =
  "CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526";

function createProgramWithFee(deps: FeeCommandDeps): Command {
  const program = new Command().name("bc-forge");
  addNetworkOptions(program, { withDefault: true });
  attachNetworkResolution(program);
  program.addCommand(createFeeCommand(deps));
  program.exitOverride();
  return program;
}

function createMockFeeClient(overrides: Partial<FeeCapableClient> = {}) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const client: FeeCapableClient = {
    async getFeeConfig() {
      calls.push({ method: "getFeeConfig", args: [] });
      return null;
    },
    async setFeeConfig(config: FeeConfig, source?: Keypair): Promise<TransactionResult> {
      calls.push({ method: "setFeeConfig", args: [config, source?.publicKey()] });
      return { success: true, hash: "tx-fee-config" };
    },
    async getTreasury() {
      calls.push({ method: "getTreasury", args: [] });
      return null;
    },
    async setTreasury(treasury: string, source?: Keypair): Promise<TransactionResult> {
      calls.push({ method: "setTreasury", args: [treasury, source?.publicKey()] });
      return { success: true, hash: "tx-treasury" };
    },
    ...overrides,
  };
  return { client, calls };
}

describe("CLI fee command group (#1659)", () => {
  beforeEach(() => {
    process.exitCode = undefined;
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it("registers fee show and fee set in the top-level program", () => {
    const program = buildProgram();
    const feeCmd = program.commands.find((c) => c.name() === "fee");
    expect(feeCmd).toBeDefined();

    const subcommands = feeCmd!.commands.map((c) => c.name());
    expect(subcommands).toEqual(expect.arrayContaining(["show", "set"]));

    const showCmd = feeCmd!.commands.find((c) => c.name() === "show")!;
    const setCmd = feeCmd!.commands.find((c) => c.name() === "set")!;
    expect(showCmd.options.map((o) => o.long)).toContain("--json");
    expect(setCmd.options.map((o) => o.long)).toEqual(
      expect.arrayContaining([
        "--base-fee",
        "--complexity-multiplier",
        "--max-fee",
        "--enabled",
        "--disabled",
        "--treasury",
        "--json",
        "--force-single-signer-unsecure",
      ])
    );
  });

  describe("fee show", () => {
    it("reports missing fee configuration and treasury explicitly in human and JSON output", async () => {
      const { client } = createMockFeeClient({
        getFeeConfig: async () => null,
        getTreasury: async () => null,
      });
      const guardSpy = vi.fn();
      const infos: string[] = [];
      const jsonOut: unknown[] = [];

      const program = createProgramWithFee({
        createClient: () => client,
        checkMainnetAdmin: guardSpy,
        logInfo: (m) => infos.push(m),
        writeJson: (v) => jsonOut.push(v),
      });

      await program.parseAsync([
        "node",
        "bc-forge",
        "fee",
        "show",
        "--contract-id",
        VALID_CONTRACT_ID,
        "--network",
        "mainnet",
      ]);

      expect(guardSpy).not.toHaveBeenCalled();
      expect(infos.some((line) => /fee configuration: not configured/i.test(line))).toBe(true);
      expect(infos.some((line) => /treasury: not configured/i.test(line))).toBe(true);
      expect(process.exitCode).toBeUndefined();

      await program.parseAsync([
        "node",
        "bc-forge",
        "fee",
        "show",
        "--contract-id",
        VALID_CONTRACT_ID,
        "--network",
        "mainnet",
        "--json",
      ]);

      expect(guardSpy).not.toHaveBeenCalled();
      expect(jsonOut).toEqual([
        {
          contractId: VALID_CONTRACT_ID,
          configured: false,
          feeConfig: null,
          treasury: null,
        },
      ]);
    });

    it("displays configured fee parameters and treasury in human and JSON modes", async () => {
      const treasuryAddr = Keypair.random().publicKey();
      const feeConfig: FeeConfig = {
        base_fee: 250n,
        complexity_multiplier: 3,
        max_fee: 10_000n,
        enabled: true,
      };
      const { client } = createMockFeeClient({
        getFeeConfig: async () => feeConfig,
        getTreasury: async () => treasuryAddr,
      });

      const infos: string[] = [];
      const stdoutChunks: string[] = [];
      vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
        stdoutChunks.push(String(chunk));
        return true;
      }) as typeof process.stdout.write);

      const program = createProgramWithFee({
        createClient: () => client,
        logInfo: (m) => infos.push(m),
      });

      await program.parseAsync([
        "node",
        "bc-forge",
        "fee",
        "show",
        "--contract-id",
        VALID_CONTRACT_ID,
      ]);

      expect(infos.join("\n")).toContain("Base fee: 250");
      expect(infos.join("\n")).toContain("Complexity multiplier: 3");
      expect(infos.join("\n")).toContain("Max fee: 10000");
      expect(infos.join("\n")).toContain("Enabled: true");
      expect(infos.join("\n")).toContain(`Treasury: ${treasuryAddr}`);

      await program.parseAsync([
        "node",
        "bc-forge",
        "fee",
        "show",
        "--contract-id",
        VALID_CONTRACT_ID,
        "--json",
      ]);

      const parsed = JSON.parse(stdoutChunks.join(""));
      expect(parsed).toEqual({
        contractId: VALID_CONTRACT_ID,
        configured: true,
        feeConfig: {
          base_fee: "250",
          complexity_multiplier: 3,
          max_fee: "10000",
          enabled: true,
        },
        treasury: treasuryAddr,
      });
    });

    it("runFeeShow does not require signing and returns exact state", async () => {
      const { client } = createMockFeeClient({
        getFeeConfig: async () => null,
        getTreasury: async () => null,
      });
      const res = await runFeeShow({ client, contractId: VALID_CONTRACT_ID });
      expect(res).toEqual({
        contractId: VALID_CONTRACT_ID,
        configured: false,
        feeConfig: null,
        treasury: null,
      });
    });
  });

  describe("fee set", () => {
    it("submits exact fee config and treasury on testnet and emits JSON output", async () => {
      const admin = Keypair.random();
      const treasury = Keypair.random().publicKey();
      const { client, calls } = createMockFeeClient();
      const guardCalls: MainnetGuardOptions[] = [];
      const stdoutChunks: string[] = [];
      vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
        stdoutChunks.push(String(chunk));
        return true;
      }) as typeof process.stdout.write);

      const program = createProgramWithFee({
        createClient: () => client,
        resolveSecret: async () => admin.secret(),
        checkMainnetAdmin: async (opts) => {
          guardCalls.push(opts);
          return { allowed: true };
        },
      });

      await program.parseAsync([
        "node",
        "bc-forge",
        "fee",
        "set",
        "--contract-id",
        VALID_CONTRACT_ID,
        "--base-fee",
        "100",
        "--complexity-multiplier",
        "2",
        "--max-fee",
        "5000",
        "--enabled",
        "--treasury",
        treasury,
        "--json",
      ]);

      expect(process.exitCode).toBeUndefined();
      expect(guardCalls).toHaveLength(1);
      expect(guardCalls[0].admin).toBe(admin.publicKey());
      expect(guardCalls[0].networkPassphrase).toBe(
        NETWORK_PRESETS.testnet.networkPassphrase
      );

      expect(calls).toEqual([
        {
          method: "setFeeConfig",
          args: [
            {
              base_fee: 100n,
              complexity_multiplier: 2,
              max_fee: 5000n,
              enabled: true,
            },
            admin.publicKey(),
          ],
        },
        {
          method: "setTreasury",
          args: [treasury, admin.publicKey()],
        },
      ]);

      const parsed = JSON.parse(stdoutChunks.join(""));
      expect(parsed).toEqual({
        contractId: VALID_CONTRACT_ID,
        submitted: true,
        feeConfig: {
          config: {
            base_fee: "100",
            complexity_multiplier: 2,
            max_fee: "5000",
            enabled: true,
          },
          success: true,
          hash: "tx-fee-config",
        },
        treasury: {
          address: treasury,
          success: true,
          hash: "tx-treasury",
        },
      });
    });

    it("supports --disabled when updating fee configuration", async () => {
      const admin = Keypair.random();
      const { client, calls } = createMockFeeClient();

      const program = createProgramWithFee({
        createClient: () => client,
        resolveSecret: async () => admin.secret(),
        checkMainnetAdmin: async () => ({ allowed: true }),
        logInfo: () => {},
      });

      await program.parseAsync([
        "node",
        "bc-forge",
        "fee",
        "set",
        "--contract-id",
        VALID_CONTRACT_ID,
        "--base-fee",
        "0",
        "--complexity-multiplier",
        "0",
        "--max-fee",
        "0",
        "--disabled",
      ]);

      expect(calls).toEqual([
        {
          method: "setFeeConfig",
          args: [
            {
              base_fee: 0n,
              complexity_multiplier: 0,
              max_fee: 0n,
              enabled: false,
            },
            admin.publicKey(),
          ],
        },
      ]);
    });

    it("accepts a Soroban contract ID (C...) as --treasury without fee rate params", async () => {
      const admin = Keypair.random();
      const { client, calls } = createMockFeeClient();

      const program = createProgramWithFee({
        createClient: () => client,
        resolveSecret: async () => admin.secret(),
        checkMainnetAdmin: async () => ({ allowed: true }),
        logInfo: () => {},
      });

      await program.parseAsync([
        "node",
        "bc-forge",
        "fee",
        "set",
        "--contract-id",
        VALID_CONTRACT_ID,
        "--treasury",
        VALID_CONTRACT_ID,
      ]);

      expect(calls).toEqual([
        {
          method: "setTreasury",
          args: [VALID_CONTRACT_ID, admin.publicKey()],
        },
      ]);
    });

    it("does NOT submit when mainnet guard declines the change", async () => {
      const admin = Keypair.random();
      const treasury = Keypair.random().publicKey();
      const { client, calls } = createMockFeeClient();
      const errors: string[] = [];

      const program = createProgramWithFee({
        createClient: () => client,
        resolveSecret: async () => admin.secret(),
        checkMainnetAdmin: async (opts) =>
          checkMainnetAdmin({
            ...opts,
            interactive: true,
            fetchAccount: async () => ({ signerCount: 1, medThreshold: 1 }),
            confirm: async () => false,
            warn: () => {},
          }),
        logError: (m) => errors.push(m),
      });

      await program.parseAsync([
        "node",
        "bc-forge",
        "fee",
        "set",
        "--network",
        "mainnet",
        "--contract-id",
        VALID_CONTRACT_ID,
        "--base-fee",
        "100",
        "--complexity-multiplier",
        "2",
        "--max-fee",
        "5000",
        "--treasury",
        treasury,
      ]);

      expect(calls).toHaveLength(0);
      expect(process.exitCode).toBe(1);
      expect(errors.join("\n")).toMatch(/aborted/i);
    });

    it("submits on mainnet when --force-single-signer-unsecure is supplied", async () => {
      const admin = Keypair.random();
      const { client, calls } = createMockFeeClient();

      const outcome = await runFeeSet({
        client,
        contractId: VALID_CONTRACT_ID,
        networkPassphrase: MAINNET_PASSPHRASE,
        sourceKeypair: admin,
        feeConfig: {
          base_fee: 50n,
          complexity_multiplier: 1,
          max_fee: 500n,
          enabled: true,
        },
        forceSingleSigner: true,
        mainnetGuard: (opts) =>
          checkMainnetAdmin({
            ...opts,
            interactive: false,
            fetchAccount: async () => ({ signerCount: 1, medThreshold: 1 }),
            warn: () => {},
          }),
      });

      expect(outcome.allowed).toBe(true);
      expect(calls).toHaveLength(1);
      expect(calls[0].method).toBe("setFeeConfig");
    });

    it("validates inputs before calling mainnet guard or SDK", async () => {
      const treasury = Keypair.random().publicKey();

      expect(() => parseFeeSetInputs({})).toThrow(/nothing to update/i);
      expect(() =>
        parseFeeSetInputs({ baseFee: "100", maxFee: "200" })
      ).toThrow(/complexity-multiplier/i);
      expect(() =>
        parseFeeSetInputs({
          baseFee: "-5",
          complexityMultiplier: "1",
          maxFee: "100",
        })
      ).toThrow(/--base-fee/i);
      expect(() =>
        parseFeeSetInputs({
          baseFee: "10",
          complexityMultiplier: "4294967296",
          maxFee: "100",
        })
      ).toThrow(/--complexity-multiplier/i);
      expect(() =>
        parseFeeSetInputs({
          baseFee: "10",
          complexityMultiplier: "1",
          maxFee: "100",
          enabled: true,
          disabled: true,
        })
      ).toThrow(/both --enabled and --disabled/i);
      expect(() =>
        parseFeeSetInputs({ treasury: "NOT_A_VALID_ADDRESS" })
      ).toThrow(/invalid treasury address/i);
      expect(parseFeeSetInputs({ treasury })).toEqual({
        feeConfig: undefined,
        treasury,
      });
    });
  });
});
