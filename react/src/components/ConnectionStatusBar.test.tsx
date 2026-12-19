
// SPDX-License-Identifier: MIT

import "@testing-library/jest-dom";
import React from "react";
import {
  render,
  screen,
  waitFor,
} from "@testing-library/react";

import {
  ConnectionStatusBar,
  getNetworkName,
  getLatencyTier,
} from "./ConnectionStatusBar";

import {
  useOptionalBcForgeClient,
  useWallet,
} from "../context";

// Mock external SDK dependency.
jest.mock("@bc-forge/sdk", () => ({}));

// Mock BC Forge context.
jest.mock("../context", () => ({
  useWallet: jest.fn(),
  useOptionalBcForgeClient: jest.fn(),
  truncatePublicKey: (key: string, chars = 4) =>
    key.length <= chars * 2 + 3
      ? key
      : `${key.slice(0, chars)}…${key.slice(-chars)}`,
}));

const SAMPLE_PUBLIC_KEY =
  "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

describe("ConnectionStatusBar", () => {
  const mockUseWallet = useWallet as jest.Mock;
  const mockUseOptionalBcForgeClient =
    useOptionalBcForgeClient as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();

    mockUseOptionalBcForgeClient.mockReturnValue(null);

    mockUseWallet.mockReturnValue({
      status: "disconnected",
      connected: false,
      publicKey: null,
      name: null,
      error: null,
      isHardwareWallet: false,
      connect: jest.fn(),
      disconnect: jest.fn(),
    });
  });

  // --------------------------------------------------
  // Helper function tests
  // --------------------------------------------------

  describe("helper functions", () => {
    describe("getNetworkName", () => {
      it.each([
        [
          "Public Global Stellar Network ; September 2015",
          "Mainnet",
        ],
        [
          "Test SDF Network ; September 2015",
          "Testnet",
        ],
        [
          "Future SDF Network ; September 2015",
          "Futurenet",
        ],
        [
          "Standalone Network ; February 2017",
          "Localnet",
        ],
        [
          "Some custom passphrase",
          "Custom",
        ],
        [null, "No Network"],
      ])(
        "maps %j to %s",
        (passphrase, expected) => {
          expect(getNetworkName(passphrase)).toBe(expected);
        },
      );
    });

    describe("getLatencyTier", () => {
      it.each([
        [0, "good", "#16a34a"],
        [120, "good", "#16a34a"],
        [499, "good", "#16a34a"],
        [500, "medium", "#ca8a04"],
        [1500, "medium", "#ca8a04"],
        [1501, "slow", "#dc2626"],
        [null, "offline", "#dc2626"],
      ])(
        "classifies %s ms as %s",
        (latencyMs, tier, color) => {
          expect(getLatencyTier(latencyMs)).toMatchObject({
            tier,
            color,
          });
        },
      );
    });
  });

  // --------------------------------------------------
  // Wallet connection state
  // --------------------------------------------------

  describe("wallet connection state", () => {
    it("renders disconnected state by default", () => {
      render(
        <ConnectionStatusBar pingIntervalMs={0} />,
      );

      expect(
        screen.getByTestId("connection-status-bar"),
      ).toBeInTheDocument();

      expect(
        screen.getByText("Wallet Disconnected"),
      ).toBeInTheDocument();
    });

    it("renders connected wallet name, truncated address, and network pill", () => {
      mockUseWallet.mockReturnValue({
        status: "connected",
        connected: true,
        publicKey: SAMPLE_PUBLIC_KEY,
        name: "freighter",
        error: null,
        isHardwareWallet: true,
        connect: jest.fn(),
        disconnect: jest.fn(),
      });

      render(
        <ConnectionStatusBar pingIntervalMs={0} />,
      );

      expect(
        screen.getByTestId("wallet-name"),
      ).toHaveTextContent("freighter");

      expect(
        screen.getByTestId("wallet-address"),
      ).toHaveTextContent("GA5Z…KZVN");

      expect(
        screen.getByTestId("network-pill"),
      ).toBeInTheDocument();
    });

    it("displays a badge for the wrong-network error state", () => {
      mockUseWallet.mockReturnValue({
        status: "wrong-network",
        connected: false,
        publicKey: null,
        name: "freighter",
        error: new Error(
          "Wallet connected to different network",
        ),
        isHardwareWallet: false,
        connect: jest.fn(),
        disconnect: jest.fn(),
      });

      render(
        <ConnectionStatusBar pingIntervalMs={0} />,
      );

      expect(
        screen.getByTestId("wallet-error-badge"),
      ).toHaveTextContent("Network Mismatch");
    });
  });

  // --------------------------------------------------
  // RPC latency monitoring
  // --------------------------------------------------

  describe("RPC latency monitoring", () => {
    it.each([
      {
        latencyMs: 180,
        tier: "good",
        color: "#16a34a",
        label: "180ms",
      },
      {
        latencyMs: 750,
        tier: "medium",
        color: "#ca8a04",
        label: "750ms",
      },
      {
        latencyMs: 2200,
        tier: "slow",
        color: "#dc2626",
        label: "2200ms",
      },
    ])(
      "displays $tier latency indicator for $latencyMs ms RPC response",
      async ({ latencyMs, tier, color, label }) => {
        const pingRpc = jest
          .fn()
          .mockResolvedValue(latencyMs);

        render(
          <ConnectionStatusBar
            pingRpc={pingRpc}
            pingIntervalMs={0}
          />,
        );

        const metric = await screen.findByTestId(
          "latency-metric",
        );

        expect(metric).toHaveTextContent(label);

        const dot = screen.getByTestId("latency-dot");

        expect(dot).toHaveAttribute("data-tier", tier);

        expect(dot).toHaveStyle({
          backgroundColor: color,
        });

        expect(pingRpc).toHaveBeenCalledTimes(1);
      },
    );

    it("gracefully handles RPC timeout and network errors", async () => {
      const pingRpc = jest
        .fn()
        .mockRejectedValue(
          new Error("RPC Gateway Timeout"),
        );

      render(
        <ConnectionStatusBar
          pingRpc={pingRpc}
          pingIntervalMs={0}
        />,
      );

      await waitFor(() => {
        expect(
          screen.getByTestId("latency-metric"),
        ).toHaveTextContent("Offline");
      });

      const dot = screen.getByTestId("latency-dot");

      expect(dot).toHaveAttribute(
        "data-tier",
        "offline",
      );

      expect(dot).toHaveStyle({
        backgroundColor: "#dc2626",
      });

      expect(
        screen.getByTestId("latency-container"),
      ).toHaveAttribute(
        "title",
        expect.stringContaining("RPC Gateway Timeout"),
      );
    });

    it("handles non-Error rejection values without throwing", async () => {
      const pingRpc = jest
        .fn()
        .mockRejectedValue("socket hang up");

      render(
        <ConnectionStatusBar
          pingRpc={pingRpc}
          pingIntervalMs={0}
        />,
      );

      await waitFor(() => {
        expect(
          screen.getByTestId("latency-metric"),
        ).toHaveTextContent("Offline");
      });

      expect(
        screen.getByTestId("latency-dot"),
      ).toHaveAttribute("data-tier", "offline");

      expect(pingRpc).toHaveBeenCalledTimes(1);
    });
  });
});
