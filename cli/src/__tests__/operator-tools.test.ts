// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Account,
  Asset,
  Contract,
  Keypair,
  nativeToScVal,
  Operation,
  StrKey,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { bumpTtl, formatTtlTable, inspectTtl } from "../commands/ttl.js";
import { describeTransaction } from "../commands/sign.js";
import { tailEvents, type ContractEvent } from "../commands/events.js";
import { buildProgram } from "../parseArgs.js";
import { getClientConfig } from "../utils/config.js";
import {
  loadConfigFile,
  saveConfigFile,
  setActiveProfile,
} from "../utils/config-parser.js";

const passphrase = "Test SDF Network ; September 2015";
const contractId = StrKey.encodeContract(Buffer.alloc(32, 1));
const signer = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7));
const other = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8));

const startCwd = process.cwd();

afterEach(() => {
  process.chdir(startCwd);
  process.exitCode = 0;
  setActiveProfile(undefined);
  vi.restoreAllMocks();
});

function build(operation: xdr.Operation) {
  return new TransactionBuilder(new Account(signer.publicKey(), "41"), {
    fee: "100",
    networkPassphrase: passphrase,
  })
    .addOperation(operation)
    .setTimeout(0)
    .build();
}

const instanceData = xdr.LedgerEntryData.contractData(
  new xdr.ContractDataEntry({
    ext: xdr.ExtensionPoint.v0(),
    contract: new Contract(contractId).address().toScAddress(),
    key: xdr.ScVal.scvLedgerKeyContractInstance(),
    durability: xdr.ContractDataDurability.persistent,
    val: xdr.ScVal.scvContractInstance(
      new xdr.ScContractInstance({
        executable: xdr.ContractExecutable.contractExecutableWasm(
          Buffer.alloc(32, 9),
        ),
        storage: null,
      }),
    ),
  }),
);

const ledgerServer = {
  getLedgerEntries: vi.fn(async (key: xdr.LedgerKey) => ({
    latestLedger: 1000,
    entries: [
      {
        key,
        val: instanceData,
        liveUntilLedgerSeq:
          key.type === "contractCode" ? 1500 : 4000,
      },
    ],
  })),
};

describe("ttl (#1503)", () => {
  it("reports remaining ledgers for the instance and the Wasm code", async () => {
    const entries = await inspectTtl(ledgerServer as any, contractId);
    expect(entries.map((e) => [e.entry, e.remainingLedgers])).toEqual([
      ["instance", 3000],
      ["wasm", 500],
    ]);
    expect(formatTtlTable(entries)).toMatch(/wasm\s+500\s+1500/);
  });

  it("submits an extendFootprintTtl transaction over both keys", async () => {
    const entries = await inspectTtl(ledgerServer as any, contractId);
    let submitted: any;
    const server = {
      getAccount: async () => new Account(signer.publicKey(), "1"),
      prepareTransaction: async (tx: any) => tx,
      sendTransaction: async (tx: any) => {
        submitted = tx;
        return { status: "PENDING", hash: "abc" };
      },
      getTransaction: async () => ({ status: "SUCCESS" }),
    };
    await expect(
      bumpTtl(server as any, entries, 500000, signer, passphrase, 0),
    ).resolves.toBe("abc");
    expect(submitted.operations[0]).toMatchObject({
      type: "extendFootprintTtl",
      extendTo: 500000,
    });
    const data = submitted.toEnvelope().v1.tx.ext.sorobanData;
    expect(data.resources.footprint.readOnly).toHaveLength(2);
    expect(submitted.signatures).toHaveLength(1);
  });
});

describe("sign (#1504)", () => {
  const payment = build(
    Operation.payment({
      destination: other.publicKey(),
      asset: Asset.native(),
      amount: "12.5",
    }),
  );

  it("summarizes a contract call for review", () => {
    const tx = build(
      new Contract(contractId).call(
        "mint",
        nativeToScVal(5n, { type: "i128" }),
      ),
    );
    const summary = describeTransaction(tx, passphrase);
    expect(summary).toContain(`Source account: ${signer.publicKey()}`);
    expect(summary).toContain(`contract: ${contractId}`);
    expect(summary).toContain("function: mint");
    expect(summary).toContain('arg 0: "5"');
    expect(describeTransaction(payment, passphrase)).toContain('amount: "12.5');
  });

  it("writes a signed envelope with --yes and refuses without a terminal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bcf-sign-"));
    const input = join(dir, "tx.xdr");
    const out = join(dir, "signed.xdr");
    writeFileSync(input, payment.toXDR());
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const args = [
      "node",
      "bc-forge",
      "sign",
      "--envelope",
      `@${input}`,
      "--secret-key",
      signer.secret(),
      "--out",
      out,
    ];

    await buildProgram().parseAsync(args);
    expect(process.exitCode).toBe(1);

    process.exitCode = 0;
    await buildProgram().parseAsync([...args, "--yes"]);
    const signed = TransactionBuilder.fromXDR(
      readFileSync(out, "utf-8").trim(),
      passphrase,
    );
    expect(signed.signatures).toHaveLength(1);
    expect(
      signer.verify(signed.hash(), signed.signatures[0]!.signature),
    ).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("events (#1505)", () => {
  const event = (name: string) => ({
    ledger: 5,
    ledgerClosedAt: "2026-01-01T00:00:00Z",
    txHash: name,
    topic: [nativeToScVal(name, { type: "symbol" })],
    value: nativeToScVal(1, { type: "u32" }),
  });

  it("follows the cursor, filters by topic and survives a failed poll", async () => {
    const controller = new AbortController();
    const seen: ContractEvent[] = [];
    const errors: unknown[] = [];
    const getEvents = vi
      .fn()
      .mockResolvedValueOnce({
        events: [event("mint"), event("burn")],
        cursor: "c1",
      })
      .mockRejectedValueOnce(new Error("blip"))
      .mockImplementationOnce(async () => {
        controller.abort();
        return { events: [event("mint")], cursor: "c2" };
      });

    await tailEvents({ getEvents } as any, {
      contractId,
      topic: "mint",
      fromLedger: 3,
      follow: true,
      intervalMs: 1,
      signal: controller.signal,
      onEvent: (e) => seen.push(e),
      onError: (e) => errors.push(e),
    });

    expect(seen).toHaveLength(2);
    expect(errors).toHaveLength(1);
    expect(getEvents.mock.calls[0]![0].startLedger).toBe(3);
    expect(getEvents.mock.calls[2]![0].cursor).toBe("c1");
  });
});

describe("config profiles (#1506)", () => {
  function project() {
    const dir = mkdtempSync(join(tmpdir(), "bcf-profile-"));
    const file = join(dir, ".bc-forge.json");
    writeFileSync(
      file,
      JSON.stringify({
        name: "Forge",
        symbol: "FRG",
        network: "testnet",
        profiles: {
          prod: { network: "mainnet", rpcUrl: "https://rpc.example.test" },
        },
      }),
    );
    return { dir, file };
  }

  it("overrides base keys only for the selected profile", () => {
    const { dir, file } = project();
    expect(loadConfigFile(file).config?.network).toBe("testnet");
    setActiveProfile("prod");
    expect(loadConfigFile(file).config).toMatchObject({
      name: "Forge",
      network: "mainnet",
    });
    process.chdir(dir);
    expect(getClientConfig().rpcUrl).toBe("https://rpc.example.test");
    setActiveProfile("nope");
    expect(loadConfigFile(file).errors?.[0]).toMatch(/Unknown profile "nope"/);
    process.chdir(startCwd);
    rmSync(dir, { recursive: true, force: true });
  });

  it("saves changes into the profile and leaves the base alone", () => {
    const { dir, file } = project();
    setActiveProfile("prod");
    const config = loadConfigFile(file).config!;
    saveConfigFile(
      { ...config, contracts: { token: { contractId } } },
      file,
    );
    const raw = JSON.parse(readFileSync(file, "utf-8"));
    expect(raw.network).toBe("testnet");
    expect(raw.contracts).toBeUndefined();
    expect(raw.profiles.prod.contracts.token.contractId).toBe(contractId);
    rmSync(dir, { recursive: true, force: true });
  });

  it("applies --profile to a command's network options", async () => {
    const { dir } = project();
    process.chdir(dir);
    const program = buildProgram();
    let seen: any;
    program
      .commands.find((c) => c.name() === "events")!
      .action((options) => {
        seen = options;
      });
    await program.parseAsync([
      "node",
      "bc-forge",
      "events",
      "--contract",
      contractId,
      "--profile",
      "prod",
    ]);
    expect(seen).toMatchObject({
      network: "mainnet",
      rpcUrl: "https://rpc.example.test",
    });
    process.chdir(startCwd);
    rmSync(dir, { recursive: true, force: true });
  });
});
