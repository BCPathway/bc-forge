// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Account,
  Contract,
  Keypair,
  nativeToScVal,
  StrKey,
  xdr,
} from "@stellar/stellar-sdk";
import { ensureFunded, readBalance } from "../commands/fund.js";
import {
  balanceKey,
  decodeValue,
  takeSnapshot,
} from "../commands/snapshot.js";
import { runWizard } from "../commands/wizard.js";
import { buildProgram } from "../parseArgs.js";

const contractId = StrKey.encodeContract(Buffer.alloc(32, 1));
const holder = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 4)).publicKey();
const passphrase = "Test SDF Network ; September 2015";

function accounts(balances: Array<string | null>) {
  return vi.fn(async () => {
    const balance = balances.shift() ?? null;
    return {
      latestLedger: 1,
      entries: balance
        ? [{ val: { type: "account", account: { balance: BigInt(balance) } } }]
        : [],
    };
  });
}

const friendbot = () =>
  vi.fn(async (_url: string) => new Response("{}", { status: 200 }));

describe("command registration", () => {
  it("adds wizard, snapshot and fund", () => {
    const names = buildProgram().commands.map((c) => c.name());
    expect(names).toEqual(
      expect.arrayContaining(["wizard", "snapshot", "fund"]),
    );
  });
});

describe("fund (#1502)", () => {
  const base = {
    address: holder,
    friendbotUrl: "https://bot.test",
    networkPassphrase: passphrase,
    minBalance: 100n,
    pollIntervalMs: 0,
  };

  it("leaves a sufficiently funded account alone", async () => {
    const fetchImpl = friendbot();
    const result = await ensureFunded({
      ...base,
      server: { getLedgerEntries: accounts(["500"]) } as any,
      fetchImpl: fetchImpl as any,
    });
    expect(result).toEqual({ funded: false, balance: 500n });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("creates a missing account through Friendbot", async () => {
    const fetchImpl = friendbot();
    const result = await ensureFunded({
      ...base,
      server: { getLedgerEntries: accounts([null, "900"]) } as any,
      fetchImpl: fetchImpl as any,
    });
    expect(result).toEqual({ funded: true, balance: 900n });
    expect(fetchImpl.mock.calls[0]![0]).toBe(
      `https://bot.test?addr=${holder}`,
    );
  });

  it("tops up an existing account by merging a new one into it", async () => {
    let sent: any;
    const server = {
      getLedgerEntries: accounts(["50", "1000"]),
      getAccount: async (key: string) => new Account(key, "1"),
      sendTransaction: async (tx: any) => {
        sent = tx;
        return { status: "PENDING", hash: "h" };
      },
      getTransaction: async () => ({ status: "SUCCESS" }),
    };
    const fetchImpl = friendbot();
    const result = await ensureFunded({
      ...base,
      server: server as any,
      fetchImpl: fetchImpl as any,
    });
    expect(result.balance).toBe(1000n);
    expect(sent.operations[0]).toMatchObject({
      type: "accountMerge",
      destination: holder,
    });
    expect(sent.source).not.toBe(holder);
    expect(sent.signatures).toHaveLength(1);
  });

  it("reports a Friendbot failure and a missing account", async () => {
    const server = { getLedgerEntries: accounts([null, null]) } as any;
    await expect(readBalance(server, holder)).resolves.toBeNull();
    await expect(
      ensureFunded({
        ...base,
        server,
        fetchImpl: (async () =>
          new Response("limited", { status: 429 })) as any,
      }),
    ).rejects.toThrow(/HTTP 429/);
  });
});

describe("snapshot (#1501)", () => {
  const contract = new Contract(contractId).address().toScAddress();
  const entry = (key: xdr.ScVal, val: xdr.ScVal) => ({
    val: xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: xdr.ExtensionPoint.v0(),
        contract,
        key,
        durability: xdr.ContractDataDurability.persistent,
        val,
      }),
    ),
  });

  it("decodes instance storage and requested balances", async () => {
    const instance = xdr.ScVal.scvContractInstance(
      new xdr.ScContractInstance({
        executable: xdr.ContractExecutable.contractExecutableWasm(
          Buffer.alloc(32, 9),
        ),
        storage: [
          new xdr.ScMapEntry({
            key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Supply")]),
            val: nativeToScVal(900n, { type: "i128" }),
          }),
        ],
      }),
    );
    const replies = [
      [entry(xdr.ScVal.scvLedgerKeyContractInstance(), instance)],
      [entry(balanceKey(holder), nativeToScVal(5n, { type: "i128" }))],
      [],
    ];
    const server = {
      getLedgerEntries: async () => ({
        latestLedger: 77,
        entries: replies.shift(),
      }),
    };
    const other = StrKey.encodeContract(Buffer.alloc(32, 2));

    const snapshot = await takeSnapshot(server as any, contractId, [
      balanceKey(holder),
      balanceKey(other),
    ]);

    expect(snapshot).toEqual({
      contractId,
      ledger: 77,
      wasmHash: "09".repeat(32),
      instance: { Supply: "900" },
      entries: { [`Balance:${holder}`]: "5" },
      missing: [`Balance:${other}`],
    });
  });

  it("renders bytes as hex", () => {
    expect(decodeValue(xdr.ScVal.scvBytes(Buffer.from([1, 255])))).toBe(
      "01ff",
    );
  });
});

describe("wizard (#1500)", () => {
  it("writes the config without the secret and funds the new key", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bcf-wizard-"));
    const answers = ["", "Forge", "FRG", ""];
    const fetchImpl = friendbot();
    const result = await runWizard(async () => answers.shift()!, {
      cwd: dir,
      fetchImpl: fetchImpl as any,
    });

    const config = readFileSync(join(dir, ".bc-forge.json"), "utf-8");
    const env = readFileSync(join(dir, ".env"), "utf-8");
    const secret = env.trim().split("=")[1]!;
    expect(JSON.parse(config)).toMatchObject({
      network: "testnet",
      admin: result.publicKey,
    });
    expect(config).not.toContain(secret);
    expect(Keypair.fromSecret(secret).publicKey()).toBe(result.publicKey);
    expect(readFileSync(join(dir, ".gitignore"), "utf-8")).toContain(".env");
    if (process.platform !== "win32") {
      expect(statSync(join(dir, ".env")).mode & 0o777).toBe(0o600);
    }
    expect(result.funded).toBe(true);

    await expect(
      runWizard(async () => "", { cwd: dir }),
    ).rejects.toThrow(/already exists/);
    rmSync(dir, { recursive: true, force: true });
  });

  it("does not echo an invalid imported key and skips mainnet funding", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bcf-wizard-"));
    const bad = ["testnet", "Forge", "FRG", "i", "SNOTAKEY"];
    await expect(
      runWizard(async () => bad.shift()!, { cwd: dir }),
    ).rejects.toThrow("That is not a valid Stellar secret key");

    const answers = ["mainnet", "Forge", "FRG", "g"];
    const fetchImpl = friendbot();
    const result = await runWizard(async () => answers.shift()!, {
      cwd: dir,
      fetchImpl: fetchImpl as any,
    });
    expect(result.funded).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    rmSync(dir, { recursive: true, force: true });
  });
});
