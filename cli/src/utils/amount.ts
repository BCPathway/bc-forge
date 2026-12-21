// SPDX-License-Identifier: MIT
/**
 * Exact token amount parsing helpers shared by CLI commands.
 *
 * Amounts are parsed with BigInt arithmetic only — no JavaScript `number`
 * round-trip — so large caps and balances keep every base unit.
 */

/** Largest value representable by the contract's `i128` amounts. */
export const I128_MAX = (1n << 127n) - 1n;

/**
 * Parse a human token amount (for example `"12.5"`) into exact base units.
 *
 * Rejects signs, exponents, separators, empty input, zero values, values above
 * `i128::MAX`, and fractional precision finer than the token's `decimals`.
 */
export function parseTokenAmount(input: string, decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 0) {
    throw new Error(`Invalid token decimals: ${decimals}`);
  }
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new Error("Amount is required.");
  }
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(
      `Invalid amount "${input}". Expected a positive decimal number without sign or separators.`
    );
  }

  const [wholePart, fractionPart = ""] = trimmed.split(".");
  if (fractionPart.length > decimals) {
    throw new Error(
      `Amount "${input}" has ${fractionPart.length} decimal places, but token precision supports at most ${decimals}.`
    );
  }
  if (decimals === 0 && fractionPart.length > 0) {
    throw new Error(
      `Amount "${input}" is not supported: token precision is 0 decimal places.`
    );
  }

  const paddedFraction = fractionPart.padEnd(decimals, "0");
  const baseUnits =
    BigInt(wholePart) * 10n ** BigInt(decimals) +
    (paddedFraction.length > 0 ? BigInt(paddedFraction) : 0n);
  if (baseUnits <= 0n) {
    throw new Error(`Amount "${input}" must be greater than zero.`);
  }
  if (baseUnits > I128_MAX) {
    throw new Error(`Amount "${input}" exceeds the maximum supported token amount.`);
  }
  return baseUnits;
}

/**
 * Parse an exact base-unit integer amount (digits only). Used by supply-cap
 * commands where the operator supplies an already-scaled integer and the
 * output of `max-supply show` can be passed back without rounding.
 */
export function parseBaseUnitsAmount(input: string): bigint {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new Error("Amount is required.");
  }
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid amount "${input}". Expected a non-negative whole integer in base units.`
    );
  }
  const value = BigInt(trimmed);
  if (value > I128_MAX) {
    throw new Error(`Amount "${input}" exceeds the maximum supported i128 value.`);
  }
  return value;
}
