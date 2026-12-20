// SPDX-License-Identifier: MIT
import "@testing-library/jest-dom";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  TransferReceiptModal,
  buildExplorerTxUrl,
  type TransferReceipt,
} from "./TransferReceiptModal";

const SAMPLE_RECEIPT: TransferReceipt = {
  from: "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFTGWEBUSAVCBCY42YOXT",
  to: "GAVTHAJHFEHX4PZ7GR6O5V2DSJ6G6J4U5XQZ4XK7X5XQZ4XK7X5XQZ4X",
  amount: 250000000n,
  hash: "a1b2c3d4e5f67890abcdef1234567890abcdef1234567890abcdef1234567890",
  timestamp: new Date("2026-12-20T12:34:56.000Z"),
};

describe("buildExplorerTxUrl", () => {
  it("returns undefined when explorerUrl is omitted", () => {
    expect(buildExplorerTxUrl(undefined, SAMPLE_RECEIPT.hash)).toBeUndefined();
  });

  it("joins explorerUrl and encoded hash without double slashes", () => {
    expect(
      buildExplorerTxUrl(
        "https://stellar.expert/explorer/testnet/tx/",
        "abc/123?x=1",
      ),
    ).toBe("https://stellar.expert/explorer/testnet/tx/abc%2F123%3Fx%3D1");
    expect(
      buildExplorerTxUrl(
        "https://stellar.expert/explorer/testnet/tx",
        SAMPLE_RECEIPT.hash,
      ),
    ).toBe(`https://stellar.expert/explorer/testnet/tx/${SAMPLE_RECEIPT.hash}`);
  });
});

describe("TransferReceiptModal", () => {
  it("renders nothing when receipt is null", () => {
    const onClose = jest.fn();
    render(<TransferReceiptModal receipt={null} onClose={onClose} />);
    expect(screen.queryByTestId("transfer-receipt")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders sender, recipient, amount, timestamp, hash, and copy action when open", () => {
    const onClose = jest.fn();
    render(<TransferReceiptModal receipt={SAMPLE_RECEIPT} onClose={onClose} />);

    const dialog = screen.getByRole("dialog", { name: "Transfer confirmed" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByTestId("transfer-receipt-from")).toHaveTextContent(
      SAMPLE_RECEIPT.from,
    );
    expect(screen.getByTestId("transfer-receipt-to")).toHaveTextContent(
      SAMPLE_RECEIPT.to,
    );
    expect(screen.getByTestId("transfer-receipt-amount")).toHaveTextContent(
      "250000000",
    );
    expect(screen.getByTestId("transfer-receipt-hash")).toHaveTextContent(
      SAMPLE_RECEIPT.hash,
    );
    expect(screen.getByTestId("transfer-receipt-timestamp")).toHaveTextContent(
      SAMPLE_RECEIPT.timestamp.toLocaleString(),
    );
    expect(
      screen.getByRole("button", { name: "Copy Tx Hash" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("transfer-receipt-close")).toHaveFocus();
  });

  it("formats amount with custom formatAmount callback", () => {
    render(
      <TransferReceiptModal
        receipt={SAMPLE_RECEIPT}
        onClose={jest.fn()}
        formatAmount={(raw) => `${Number(raw) / 1e7} XLM`}
      />,
    );
    expect(screen.getByTestId("transfer-receipt-amount")).toHaveTextContent(
      "25 XLM",
    );
  });

  it("renders explorer link when explorerUrl is provided and omits it otherwise", () => {
    const { rerender } = render(
      <TransferReceiptModal receipt={SAMPLE_RECEIPT} onClose={jest.fn()} />,
    );
    expect(
      screen.queryByTestId("transfer-receipt-explorer"),
    ).not.toBeInTheDocument();

    rerender(
      <TransferReceiptModal
        receipt={SAMPLE_RECEIPT}
        onClose={jest.fn()}
        explorerUrl="https://stellar.expert/explorer/testnet/tx/"
      />,
    );
    const link = screen.getByTestId("transfer-receipt-explorer");
    expect(link).toHaveTextContent("View on Explorer");
    expect(link).toHaveAttribute(
      "href",
      `https://stellar.expert/explorer/testnet/tx/${SAMPLE_RECEIPT.hash}`,
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("calls onClose on Close button click, backdrop click, and Escape key, but not panel click", () => {
    const onClose = jest.fn();
    render(<TransferReceiptModal receipt={SAMPLE_RECEIPT} onClose={onClose} />);

    fireEvent.click(screen.getByTestId("transfer-receipt"));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("transfer-receipt-close"));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("transfer-receipt-backdrop"));
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(document, { key: "Enter" });
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("renders into a custom portalContainer when provided", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    try {
      render(
        <TransferReceiptModal
          receipt={SAMPLE_RECEIPT}
          onClose={jest.fn()}
          portalContainer={host}
        />,
      );
      expect(host.querySelector('[data-testid="transfer-receipt"]')).not.toBeNull();
    } finally {
      host.remove();
    }
  });
});
