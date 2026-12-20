// SPDX-License-Identifier: MIT
import fs from "node:fs";
import path from "node:path";
import {
  Keypair,
  Networks,
  StrKey,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";
import * as sdk from "@bc-forge/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseArgs } from "../parseArgs.js";

const source = Keypair.random();
const beneficiary = source.publicKey();
const recipient = Keypair.random().publicKey();
const id = (value: number) => StrKey.encodeContract(Buffer.alloc(32, value));
const admin = id(1),
  vesting = id(2),
  split = id(3),
  token = id(4),
  override = id(5);
const configPath = path.resolve(".bc-forge.json");
const recipientsPath = "operational-recipients.json";
const manifest = {
  name: "Test",
  symbol: "T",
  network: "futurenet",
  rpcUrl: "https://configured.example",
  contracts: {
    admin: { contractId: admin },
    vesting: { contractId: vesting },
    split: { contractId: split, tokenContractId: token },
  },
};
const tx = { success: true, hash: "transaction" };
const run = (...args: string[]) => parseArgs(["node", "bc-forge", ...args]);
let recipients: unknown;

beforeEach(() => {
  for (const key of [
    "NETWORK",
    "RPC_URL",
    "NETWORK_PASSPHRASE",
    "SECRET_KEY",
  ]) {
    vi.stubEnv(key, undefined);
  }
  vi.stubEnv("STELLAR_SECRET_KEY", source.secret());
  recipients = {
    recipients: [{ address: recipient, amount: "9007199254740993" }],
  };
  const exists = fs.existsSync;
  const read = fs.readFileSync;
  vi.spyOn(fs, "existsSync").mockImplementation(
    (p) => p === configPath || exists(p),
  );
  vi.spyOn(fs, "readFileSync").mockImplementation(
    (...args: Parameters<typeof read>) => {
      if (args[0] === configPath) return JSON.stringify(manifest);
      if (args[0] === recipientsPath) return JSON.stringify(recipients);
      return read(...args);
    },
  );
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function output() {
  return JSON.parse(String(vi.mocked(process.stdout.write).mock.lastCall?.[0]));
}

describe("operational CLI", () => {
  it.each(["grant", "revoke"])(
    "submits rbac %s using the role union and manifest admin ID",
    async (action) => {
      const build = vi
        .spyOn(sdk, "buildInvokeTransaction")
        .mockResolvedValue("envelope");
      const submit = vi.spyOn(sdk, "submitTransaction").mockResolvedValue({
        status: rpc.Api.GetTransactionStatus.SUCCESS,
        txHash: "role-tx",
      } as Awaited<ReturnType<typeof sdk.submitTransaction>>);
      await run("rbac", action, "mInTeR", recipient);
      const [url, passphrase, contract, method, args, signer] =
        build.mock.calls[0];
      expect([url, passphrase, contract, method]).toEqual([
        manifest.rpcUrl,
        Networks.FUTURENET,
        admin,
        `${action}_role`,
      ]);
      expect(args.map((arg) => scValToNative(arg))).toEqual([
        beneficiary,
        ["Minter"],
        recipient,
      ]);
      expect(signer.publicKey()).toBe(beneficiary);
      expect(submit).toHaveBeenCalledWith(url, "envelope", {
        networkPassphrase: passphrase,
        method,
      });
      expect(output()).toEqual({ hash: "role-tx" });
    },
  );

  it("checks and lists effective RBAC roles, but rejects unsupported roles", async () => {
    const hierarchy = {
      address: recipient,
      isAdmin: false,
      isSuperAdmin: false,
      isMinter: true,
      isPauser: false,
      isCompliance: true,
    };
    const read = vi
      .spyOn(sdk.BcForgeTokenClient.prototype, "has_role")
      .mockImplementation(async ({ role }) => ({
        result: role.tag === "Minter" || role.tag === "Compliance",
      }));
    await run("rbac", "has-role", "Pauser", recipient);
    expect(output()).toBe(false);
    await run("rbac", "list", recipient);
    expect(output()).toEqual(hierarchy);
    expect(read).toHaveBeenCalledWith({
      role: { tag: "Compliance", values: undefined },
      address: recipient,
    });
    await expect(
      run("rbac", "has-role", "FeeAdmin", recipient),
    ).rejects.toThrow("Unknown role");
    expect(read).toHaveBeenCalledTimes(6);
  });

  it("honors CLI contract, network and RPC overrides together", async () => {
    const build = vi
      .spyOn(sdk, "buildInvokeTransaction")
      .mockRejectedValue(new Error("simulation refused"));
    await expect(
      run(
        "--network",
        "local",
        "rbac",
        "grant",
        "Admin",
        recipient,
        "--rpc-url",
        "https://override.example",
        "--contract-id",
        override,
      ),
    ).rejects.toThrow("simulation refused");
    expect(build.mock.calls[0].slice(0, 3)).toEqual([
      "https://override.example",
      Networks.STANDALONE,
      override,
    ]);
    expect(process.stdout.write).not.toHaveBeenCalled();
  });

  it("creates, reads, claims and revokes vesting with exact numeric arguments", async () => {
    const client = sdk.VestingClient.prototype;
    const create = vi
      .spyOn(client, "createVesting")
      .mockResolvedValue({ ...tx, returnValue: 1n });
    const info = vi.spyOn(client, "getVestingInfo").mockResolvedValue([
      {
        scheduleId: 1n,
        beneficiary,
        totalAmount: 9007199254740993n,
        cliffLedger: 4,
        endLedger: 9,
        releasedAmount: 0n,
        revocable: true,
      },
    ]);
    const claim = vi.spyOn(client, "release").mockResolvedValue(tx);
    const revoke = vi.spyOn(client, "revoke").mockResolvedValue(tx);
    await run(
      "vesting",
      "create",
      "--beneficiary",
      beneficiary,
      "--amount",
      "9007199254740993",
      "--cliff",
      "4",
      "--duration",
      "9",
      "--revocable",
    );
    expect(create.mock.calls[0][0]).toEqual({
      beneficiary,
      totalAmount: 9007199254740993n,
      cliffLedgers: 4,
      durationLedgers: 9,
      revocable: true,
    });
    expect(output()).toEqual({ hash: "transaction", returnValue: "1" });
    await run("vesting", "info", "--beneficiary", beneficiary);
    expect(info).toHaveBeenCalledWith(beneficiary);
    expect(output()[0]).toMatchObject({
      scheduleId: "1",
      totalAmount: "9007199254740993",
    });
    await run("vesting", "claim", "--beneficiary", beneficiary);
    expect(
      claim.mock.calls[0].map((arg) =>
        arg instanceof Keypair ? arg.publicKey() : arg,
      ),
    ).toEqual([beneficiary, beneficiary]);
    await run("vesting", "revoke", "--schedule-id", "18446744073709551615");
    expect(revoke).toHaveBeenCalledWith(
      18446744073709551615n,
      expect.any(Keypair),
    );
  });

  it("rejects missing selectors, oversized ledger counts and a mismatched claim signer", async () => {
    const create = vi.spyOn(sdk.VestingClient.prototype, "createVesting");
    const claim = vi.spyOn(sdk.VestingClient.prototype, "release");
    await expect(run("vesting", "revoke")).rejects.toThrow("--schedule-id");
    await expect(
      run(
        "vesting",
        "create",
        "--beneficiary",
        beneficiary,
        "--amount",
        "5",
        "--cliff",
        "0",
        "--duration",
        "4294967296",
      ),
    ).rejects.toThrow("Duration must be");
    await expect(
      run("vesting", "claim", "--beneficiary", recipient),
    ).rejects.toThrow("beneficiary must sign");
    expect(create).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
  });

  it("submits split create, release and retry, and queries invoice data without losing precision", async () => {
    const client = sdk.SplitClient.prototype;
    const build = vi
      .spyOn(sdk, "buildInvokeTransaction")
      .mockResolvedValue("envelope");
    const submit = vi.spyOn(sdk, "submitTransaction").mockResolvedValue({
      status: rpc.Api.GetTransactionStatus.SUCCESS,
      txHash: "invoice-tx",
    } as Awaited<ReturnType<typeof sdk.submitTransaction>>);
    const release = vi.spyOn(client, "releasePayment").mockResolvedValue(tx);
    const retry = vi.spyOn(client, "retryFailedPayout").mockResolvedValue(tx);
    const info = vi
      .spyOn(sdk.bcForgeClient.prototype, "getSplitInvoice")
      .mockResolvedValue({
        total_amount: 9007199254740993n,
        status: ["Pending"],
      });
    await run("split", "create", "--recipients-file", recipientsPath);
    const [url, passphrase, contract, method, args, signer] =
      build.mock.calls[0];
    expect([url, passphrase, contract, method]).toEqual([
      manifest.rpcUrl,
      Networks.FUTURENET,
      split,
      "create_invoice",
    ]);
    const [from, invoiceId, total, payouts, tokenAddress] = args.map((arg) =>
      scValToNative(arg),
    );
    expect([from, total, payouts, tokenAddress]).toEqual([
      beneficiary,
      9007199254740993n,
      [{ amount: 9007199254740993n, to: recipient }],
      token,
    ]);
    expect(invoiceId).toBeGreaterThan(0n);
    expect(signer.publicKey()).toBe(beneficiary);
    expect(submit).toHaveBeenCalledWith(url, "envelope", {
      networkPassphrase: passphrase,
      method,
    });
    expect(output()).toEqual({
      invoiceId: String(invoiceId),
      hash: "invoice-tx",
    });
    await run("split", "release", "--invoice-id", "42");
    expect(release).toHaveBeenCalledWith(42n, expect.any(Keypair));
    await run(
      "split",
      "retry-failed",
      "--invoice-id",
      "42",
      "--recipient",
      recipient,
    );
    expect(retry).toHaveBeenCalledWith(42n, recipient, expect.any(Keypair));
    await run("split", "info", "--invoice-id", "42");
    expect(info).toHaveBeenCalledWith(42n);
    expect(output()).toEqual({
      total_amount: "9007199254740993",
      status: ["Pending"],
    });
  });

  it("rejects unsafe recipient amounts, invalid addresses and out-of-range invoice IDs before SDK calls", async () => {
    const create = vi.spyOn(sdk, "buildInvokeTransaction");
    const release = vi.spyOn(sdk.SplitClient.prototype, "releasePayment");
    recipients = [{ to: recipient, amount: Number.MAX_SAFE_INTEGER + 1 }];
    await expect(
      run("split", "create", "--recipients-file", recipientsPath),
    ).rejects.toThrow("safe JSON integer");
    await expect(
      run("split", "release", "--invoice-id", "18446744073709551616"),
    ).rejects.toThrow("Invoice ID");
    await expect(
      run("split", "retry-failed", "--invoice-id", "42", "--recipient", "bad"),
    ).rejects.toThrow("G-address");
    expect(create).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it("fails rather than printing success for a failed transaction or unavailable invoice", async () => {
    vi.spyOn(sdk.SplitClient.prototype, "releasePayment").mockResolvedValue({
      success: false,
      hash: "failed",
    });
    vi.spyOn(sdk.bcForgeClient.prototype, "getSplitInvoice").mockResolvedValue(
      null,
    );
    await expect(run("split", "release", "--invoice-id", "42")).rejects.toThrow(
      "Transaction failed (failed)",
    );
    await expect(run("split", "info", "--invoice-id", "42")).rejects.toThrow(
      "Unable to read invoice 42",
    );
    expect(process.stdout.write).not.toHaveBeenCalled();
  });
});
