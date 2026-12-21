// SPDX-License-Identifier: MIT
import "@testing-library/jest-dom";
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BatchMintModal, parseBatchMintCsv } from "./BatchMintModal";

const mockBatchMint = jest.fn();

jest.mock("@stellar/stellar-sdk", () => ({
  StrKey: jest.requireActual<{ StrKey: unknown }>(
    "../../../node_modules/@stellar/stellar-sdk/lib/cjs/base/strkey.js",
  ).StrKey,
}));

jest.mock("../context", () => ({
  useBcForgeClient: () => ({ batchMint: mockBatchMint }),
}));
jest.mock("../hooks", () => ({
  BALANCE_UPDATED_EVENT: "bc-forge:balance-updated",
  useWallet: () => ({ connected: true }),
}));

const A = "GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR";
const B = "GCATS5YOVB6ROX2WUNKGNQ2MP3GMXDMKSG2O4N5CLX3A6W4PZGZZI55U";

const upload = (text: string) =>
  fireEvent.change(screen.getByLabelText("Recipient CSV"), {
    target: { files: [new File([text], "list.csv", { type: "text/csv" })] },
  });

beforeEach(() => mockBatchMint.mockReset());

describe("parseBatchMintCsv", () => {
  it("skips the header and flags bad, duplicate and malformed rows", () => {
    const rows = parseBatchMintCsv(
      `address,amount\n${A},5\n${A},6\nGBAD,1\n${B},1.5\n${B}`,
    );
    expect(rows.map((row) => row.error)).toEqual([
      undefined,
      "Duplicate address",
      "Invalid Stellar address",
      "Amount must be a positive integer",
      "Expected address,amount",
    ]);
  });
});

describe("BatchMintModal", () => {
  it("shows the total and mints every row once", async () => {
    mockBatchMint.mockResolvedValue({ success: true, hash: "abc123" });
    const onSuccess = jest.fn();
    render(
      <BatchMintModal open onClose={() => {}} onSuccess={onSuccess} />,
    );
    upload(`${A},5\n${B},7`);

    await waitFor(() =>
      expect(screen.getByTestId("batch-mint-summary")).toHaveTextContent(
        "2 recipients, total 12",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Mint all" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());

    expect(mockBatchMint).toHaveBeenCalledWith(
      [
        { to: A, amount: 5n },
        { to: B, amount: 7n },
      ],
      undefined,
    );
    expect(screen.getByRole("button", { name: "Mint all" })).toBeDisabled();
  });

  it("blocks submission while a row is invalid", async () => {
    render(<BatchMintModal open onClose={() => {}} />);
    upload(`${A},0`);
    await screen.findByText("Amount must be a positive integer");
    expect(screen.getByRole("button", { name: "Mint all" })).toBeDisabled();
    expect(mockBatchMint).not.toHaveBeenCalled();
  });

  it("surfaces a rejected transaction", async () => {
    mockBatchMint.mockRejectedValue(new Error("not a minter"));
    const onError = jest.fn();
    render(<BatchMintModal open onClose={() => {}} onError={onError} />);
    upload(`${A},5`);
    await screen.findByTestId("batch-mint-summary");
    fireEvent.click(screen.getByRole("button", { name: "Mint all" }));
    await screen.findByText("not a minter");
    expect(onError).toHaveBeenCalled();
  });
});
