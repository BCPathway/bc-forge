// SPDX-License-Identifier: MIT
import { describe, it, expect, vi } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { parseTokenAmount } from "../utils/amount.js";
import { runTransfer, type TransferCapableClient } from "../commands/transfer.js";

const RECIPIENT = "GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR";

function mockClient(decimals = 7) {
  const calls: Array<{ from: string; to: string; amount: bigint }> = [];
  const client: TransferCapableClient = {
    async getDecimals() {
      return decimals;
    },
    async transfer(from, to, amount) {
      calls.push({ from, to, amount });
      return { success: true, hash: "tx-transfer-hash" };
    },
  };
  return { client, calls };
}

describe("parseTokenAmount", () => {
  it("parses exact base units for a 7-decimal token", () => {
    expect(parseTokenAmount("1", 7)).toBe(10_000_000n);
    expect(parseTokenAmount("12.5", 7)).toBe(125_000_000n);
    expect(parseTokenAmount("0.0000001", 7)).toBe(1n);
    expect(parseTokenAmount("123456789012345678901234.1234567", 7)).toBe(
      1234567890123456789012341234567n
    );
  });

  it("rejects precision finer than the token supports", () => {
    expect(() => parseTokenAmount("1.12345678", 7)).toThrow(/precision/i);
    expect(() => parseTokenAmount("1.5", 0)).toThrow(/precision/i);
  });

  it("rejects zero, negative, scientific, and malformed amounts", () => {
    expect(() => parseTokenAmount("0", 7)).toThrow(/greater than zero/i);
    expect(() => parseTokenAmount("-1", 7)).toThrow(/Invalid amount/i);
    expect(() => parseTokenAmount("1e3", 7)).toThrow(/Invalid amount/i);
    expect(() => parseTokenAmount("", 7)).toThrow(/required/i);
  });
});

describe("runTransfer", () => {
  it("encodes the correct base-unit amount and submits with the sender keypair", async () => {
    const sender = Keypair.random();
    const { client, calls } = mockClient(7);

    const result = await runTransfer({
      client,
      recipient: RECIPIENT,
      amount: "1.5",
      networkPassphrase: "Test SDF Network ; September 2015",
      secretKey: sender.secret(),
    });

    expect(calls).toEqual([
      { from: sender.publicKey(), to: RECIPIENT, amount: 15_000_000n },
    ]);
    expect(result.amount).toBe(15_000_000n);
    expect(result.hash).toBe("tx-transfer-hash");
  });

  it("fails unsupported precision before calling the guard or submitting", async () => {
    const sender = Keypair.random();
    const { client, calls } = mockClient(7);
    const guard = vi.fn(async () => ({ allowed: true }));

    await expect(
      runTransfer({
        client,
        recipient: RECIPIENT,
        amount: "1.12345678",
        networkPassphrase: "Test SDF Network ; September 2015",
        secretKey: sender.secret(),
        guard,
      })
    ).rejects.toThrow(/precision/i);

    expect(guard).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("does not submit when the mainnet confirmation is declined", async () => {
    const sender = Keypair.random();
    const { client, calls } = mockClient(7);
    const guard = vi.fn(async () => ({
      allowed: false,
      reason: "Transfer aborted by operator.",
    }));

    await expect(
      runTransfer({
        client,
        recipient: RECIPIENT,
        amount: "2",
        networkPassphrase: "Public Global Stellar Network ; September 2015",
        secretKey: sender.secret(),
        guard,
      })
    ).rejects.toThrow(/aborted by operator/i);

    expect(guard).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]);
  });

  it("rejects an invalid recipient before signing", async () => {
    const sender = Keypair.random();
    const { client, calls } = mockClient(7);

    await expect(
      runTransfer({
        client,
        recipient: "not-a-real-address",
        amount: "1",
        networkPassphrase: "Test SDF Network ; September 2015",
        secretKey: sender.secret(),
      })
    ).rejects.toThrow();

    expect(calls).toEqual([]);
  });
});
