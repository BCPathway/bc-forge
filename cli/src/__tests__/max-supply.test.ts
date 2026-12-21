// SPDX-License-Identifier: MIT
import { describe, it, expect, vi } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { parseBaseUnitsAmount } from "../utils/amount.js";
import {
  runMaxSupplyShow,
  runMaxSupplySet,
  type SupplyCapWriteClient,
} from "../commands/max-supply.js";

function mockClient(initialCap: bigint | null = 42_000_000_000n) {
  const writes: bigint[] = [];
  const client: SupplyCapWriteClient = {
    async getMaxSupply() {
      return initialCap;
    },
    async setMaxSupply(maxSupply) {
      writes.push(maxSupply);
      return { success: true, hash: "tx-set-cap" };
    },
  };
  return { client, writes };
}

describe("parseBaseUnitsAmount", () => {
  it("round-trips large caps exactly without rounding", () => {
    const large = "170141183460469231731687303715884105727";
    expect(parseBaseUnitsAmount(large)).toBe(
      170141183460469231731687303715884105727n
    );
  });

  it("accepts zero and whole integers only", () => {
    expect(parseBaseUnitsAmount("0")).toBe(0n);
    expect(() => parseBaseUnitsAmount("1.5")).toThrow(/whole integer/i);
    expect(() => parseBaseUnitsAmount("-1")).toThrow(/whole integer/i);
    expect(() => parseBaseUnitsAmount("1e6")).toThrow(/whole integer/i);
  });
});

describe("max-supply show", () => {
  it("reads the cap without signing or requiring a secret", async () => {
    const { client, writes } = mockClient(9_007_199_254_740_993n);
    const result = await runMaxSupplyShow({ client });
    expect(result.maxSupply).toBe(9_007_199_254_740_993n);
    expect(writes).toEqual([]);
  });

  it("preserves unbounded (null) instead of reporting zero", async () => {
    const { client } = mockClient(null);
    await expect(runMaxSupplyShow({ client })).resolves.toEqual({
      maxSupply: null,
    });
  });
});

describe("max-supply set", () => {
  it("submits the exact bigint cap", async () => {
    const admin = Keypair.random();
    const { client, writes } = mockClient();
    const large = "123456789012345678901234567890";

    const result = await runMaxSupplySet({
      client,
      amount: large,
      networkPassphrase: "Test SDF Network ; September 2015",
      secretKey: admin.secret(),
    });

    expect(writes).toEqual([123456789012345678901234567890n]);
    expect(result.maxSupply).toBe(123456789012345678901234567890n);
    expect(result.hash).toBe("tx-set-cap");
  });

  it("does not submit when the mainnet mutation is declined", async () => {
    const admin = Keypair.random();
    const { client, writes } = mockClient();
    const guard = vi.fn(async () => ({
      allowed: false,
      reason: "Mutation rejected.",
    }));

    await expect(
      runMaxSupplySet({
        client,
        amount: "100",
        networkPassphrase: "Public Global Stellar Network ; September 2015",
        secretKey: admin.secret(),
        guard,
      })
    ).rejects.toThrow(/rejected/i);

    expect(guard).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([]);
  });

  it("rejects malformed amounts before calling the guard", async () => {
    const admin = Keypair.random();
    const { client, writes } = mockClient();
    const guard = vi.fn(async () => ({ allowed: true }));

    await expect(
      runMaxSupplySet({
        client,
        amount: "12.5",
        networkPassphrase: "Test SDF Network ; September 2015",
        secretKey: admin.secret(),
        guard,
      })
    ).rejects.toThrow(/whole integer/i);

    expect(guard).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });
});
