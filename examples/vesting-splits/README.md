# Vesting & Split Invoices Example

Minimal Vite + React example demonstrating `VestingClient` and `SplitClient` from `@bc-forge/sdk`.

## Setup

1. Install workspace dependencies from repo root: `npm ci`
2. Build SDK/React packages if needed.
3. Run the app: `npm run dev` in this directory (after install).

## Configure

- RPC URL / network passphrase
- Deployed vesting contract ID
- Deployed split contract ID
- Beneficiary/recipient, token, amount, invoice ID

## Flows

### Vesting
- `createVesting`
- `setMilestones`
- `getVestingInfo`
- `release`

### Split Invoices
- `createInvoice`
- `getInvoice`
- `releasePayment`
- `retryFailedPayout`

Wallet signing uses `FreighterAdapter` by default; `PrivateKeyAdapter` can be used for trusted local development.
