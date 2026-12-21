// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  nativeToScVal,
  scValToNative,
  SorobanDataBuilder,
  StrKey,
} from "@stellar/stellar-sdk";
import { diffState } from "../commands/diff.js";
import {
  estimateGas,
  formatEstimate,
  parseContractArg,
  stroopsToXlm,
} from "../commands/estimate-gas.js";
import {
  readContractState,
  renderMockFixture,
} from "../commands/generate-mock.js";
import { buildProgram } from "../parseArgs.js";

const target = {
  rpcUrl: "http://localhost:8000",
  networkPassphrase: "Test SDF Network ; September 2015",
  contractId: StrKey.encodeContract(Buffer.alloc(32, 1)),
};
const holder = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 2));

afterEach(() => {
  process.exitCode = 0;
  vi.restoreAllMocks();
});

describe("diff (#1507)", () => {
  it("reports added, removed and changed paths", () => {
    expect(
      diffState(
        { supply: "10", gone: 1, balances: { a: "1" }, list: [1] },
        { supply: "12", balances: { a: "1", b: "2" }, list: [1, 2] },
      ),
    ).toEqual([
      { path: "balances.b", kind: "added", after: "2" },
      { path: "gone", kind: "removed", before: 1 },
      { path: "list[1]", kind: "added", after: 2 },
      { path: "supply", kind: "changed", before: "10", after: "12" },
    ]);
  });

  it("sets exit status 1 only with --exit-code and a difference", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bcf-diff-"));
    const a = join(dir, "a.json");
    const b = join(dir, "b.json");
    writeFileSync(a, '{"x":1}');
    writeFileSync(b, '{"x":2}');
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await buildProgram().parseAsync(["node", "bc-forge", "diff", a, b]);
    expect(process.exitCode).toBe(0);
    await buildProgram().parseAsync([
      "node",
      "bc-forge",
      "diff",
      a,
      b,
      "--exit-code",
    ]);
    expect(process.exitCode).toBe(1);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("estimate-gas (#1509)", () => {
  it("parses typed arguments and rejects untyped ones", () => {
    expect(parseContractArg("i128:100").type).toBe("scvI128");
    expect(parseContractArg(`address:${holder}`).type).toBe(
      "scvAddress",
    );
    expect(scValToNative(parseContractArg("bool:false"))).toBe(false);
    expect(() => parseContractArg("100")).toThrow(/<type>:<value>/);
    expect(() => parseContractArg("bytes:zz")).toThrow(/hex/);
  });

  it("reads resources and fees from the simulation", async () => {
    const server = {
      simulateTransaction: vi.fn(async () => ({
        transactionData: new SorobanDataBuilder().setResources(5000, 100, 200),
        minResourceFee: "900",
      })),
    };
    const estimate = await estimateGas(server as any, target, "mint", []);
    expect(estimate).toMatchObject({
      cpuInstructions: 5000,
      diskReadBytes: 100,
      writeBytes: 200,
      totalFeeStroops: "1000",
    });
    expect(formatEstimate(estimate)).toContain("not reported by Soroban RPC");
    expect(stroopsToXlm("10000001")).toBe("1.0000001");
  });

  it("surfaces a simulation error", async () => {
    const server = {
      simulateTransaction: async () => ({ error: "boom" }),
    };
    await expect(
      estimateGas(server as any, target, "mint", []),
    ).rejects.toThrow(/boom/);
  });
});

describe("generate-mock (#1508)", () => {
  it("renders a fixture from the values read on chain", async () => {
    const values = [
      nativeToScVal(500n, { type: "i128" }),
      nativeToScVal("Forge"),
      nativeToScVal("FRG"),
      nativeToScVal(7, { type: "u32" }),
      nativeToScVal(900n, { type: "i128" }),
      nativeToScVal(holder),
    ];
    const server = {
      simulateTransaction: async () => ({
        transactionData: new SorobanDataBuilder(),
        result: { retval: values.shift() },
      }),
    };
    const state = await readContractState(server as any, target, [holder]);
    expect(state).toMatchObject({
      name: "Forge",
      symbol: "FRG",
      decimals: 7,
      totalSupply: "900",
      balances: { [holder]: "500" },
    });
    const source = renderMockFixture(state);
    expect(source).toContain('from "@bc-forge/sdk"');
    expect(source).toContain(`"${holder}": "500"`);
  });
});
