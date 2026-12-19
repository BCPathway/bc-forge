# Yield Vaults Example

Minimal Vite + React example for `@bc-forge/sdk` vault and wrapper flows.

## Setup

1. Install workspace dependencies from repo root: `npm ci`
2. Build SDK/React packages if needed.
3. Run: `npm run dev -w examples/yield-vaults` (or from this directory after install).

## Configure

- Soroban RPC URL (testnet default provided)
- Network passphrase
- Deployed Vault contract ID
- Deployed Wrapper contract ID

## Flows

- **Vault deposit**: calls `VaultClient.deposit(amount)`
- **Withdraw / queue**: calls `VaultClient.withdraw(amount)`
- **Claim withdrawal**: calls `VaultClient.claimWithdrawal()`
- **Cooldown state**: reads queued withdrawal / claimable status when available
- **Wrap / Unwrap**: calls WrapperClient wrap/unwrap methods
- **APY / share price**: uses `calculateApy` and `calculateSharePrice` helpers
