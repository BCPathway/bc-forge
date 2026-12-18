// SPDX-License-Identifier: MIT
import type { NetworkName } from "../network.js";

/** Friendbot endpoints. Mainnet has none. */
export const FRIENDBOT_URLS: Partial<Record<NetworkName, string>> = {
  testnet: "https://friendbot.stellar.org",
  futurenet: "https://friendbot-futurenet.stellar.org",
  local: "http://localhost:8000/friendbot",
};

/** Ask Friendbot to create and fund an account. */
export async function requestFriendbot(
  url: string,
  address: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const response = await fetchImpl(
    `${url}?addr=${encodeURIComponent(address)}`,
  );
  if (!response.ok) {
    const body = (await response.text()).slice(0, 300);
    throw new Error(`Friendbot returned HTTP ${response.status}: ${body}`);
  }
}
