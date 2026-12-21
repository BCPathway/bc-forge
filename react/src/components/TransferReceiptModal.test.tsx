// SPDX-License-Identifier: MIT
import "@testing-library/jest-dom";
import { render, screen, fireEvent, act } from "@testing-library/react";
import React from "react";
import { TransferReceiptModal } from "./TransferReceiptModal";

const baseReceipt = {
  from: "GABC1234ABCD1234ABCD1234ABCD1234ABCD1234ABCD1234ABCD1234ABCD",
  to: "GDEF5678EFGH5678EFGH5678EFGH5678EFGH5678EFGH5678EFGH5678EFGH",
  amount: 100000000n,
  hash: "abc123def456ghi789",
  timestamp: new Date("2026-01-15T12:34:56.789Z"),
};

describe("TransferReceiptModal", () => {
  it("renders null when receipt is null", () => {
    const { container } = render(
      <TransferReceiptModal receipt={null} onClose={jest.fn()} />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("renders transfer receipt details when receipt is provided", () => {
    render(
      <TransferReceiptModal
        receipt={baseReceipt}
        onClose={jest.fn()}
        explorerUrl="https://stellar.expert/explorer/testnet/tx"
      />,
    );

    const panel = screen.getByTestId("transfer-receipt");
    expect(panel).toBeInTheDocument();
    expect(screen.getByText("Transfer confirmed")).toBeInTheDocument();
    expect(screen.getByTestId("transfer-receipt-from")).toHaveTextContent(
      baseReceipt.from,
    );
    expect(screen.getByTestId("transfer-receipt-to")).toHaveTextContent(
      baseReceipt.to,
    );
    expect(screen.getByTestId("transfer-receipt-amount")).toHaveTextContent(
      baseReceipt.amount.toString(),
    );
    expect(screen.getByTestId("transfer-receipt-timestamp")).toBeInTheDocument();
    expect(screen.getByTestId("transfer-receipt-hash")).toHaveTextContent(
      baseReceipt.hash,
    );
  });

  it("renders explorer link when explorerUrl is provided", () => {
    render(
      <TransferReceiptModal
        receipt={baseReceipt}
        onClose={jest.fn()}
        explorerUrl="https://stellar.expert/explorer/testnet/tx"
      />,
    );

    const link = screen.getByTestId("transfer-receipt-explorer");
    expect(link).toBeInTheDocument();
    expect(link).toHaveAttribute("href", `https://stellar.expert/explorer/testnet/tx/${baseReceipt.hash}`);
    expect(link).toHaveTextContent("View on Explorer");
  });

  it("omits explorer link when explorerUrl is not provided", () => {
    render(
      <TransferReceiptModal
        receipt={baseReceipt}
        onClose={jest.fn()}
      />,
    );

    expect(screen.queryByTestId("transfer-receipt-explorer")).not.toBeInTheDocument();
  });

  it("calls onClose when Close button is clicked", () => {
    const onClose = jest.fn();
    render(
      <TransferReceiptModal
        receipt={baseReceipt}
        onClose={onClose}
      />,
    );

    const closeButton = screen.getByTestId("transfer-receipt-close");
    fireEvent.click(closeButton);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose when clicking the backdrop", () => {
    const onClose = jest.fn();
    render(
      <TransferReceiptModal
        receipt={baseReceipt}
        onClose={onClose}
      />,
    );

    const backdrop = screen.getByTestId("transfer-receipt-backdrop");
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("uses custom formatAmount when provided", () => {
    const formatAmount = (amount: bigint) => `✨${amount.toString()}✨`;
    render(
      <TransferReceiptModal
        receipt={baseReceipt}
        onClose={jest.fn()}
        formatAmount={formatAmount}
      />,
    );

    expect(screen.getByTestId("transfer-receipt-amount")).toHaveTextContent(
      `✨${baseReceipt.amount.toString()}✨`,
    );
  });
});
