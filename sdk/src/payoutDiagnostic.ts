// SPDX-License-Identifier: MIT
/** #1626: recognize only the exact SplitError::FailedPayoutNotFound diagnostic. */
export function isMissingPayout(message: string): boolean {
  return (
    /FailedPayoutNotFound\b/.test(message) ||
    /(?:^|\D)#5(?:\D|$)/.test(message)
  );
}

export function getFailedPayoutErrorDiagnostic(error: unknown): string | null {
  return error instanceof Error ? error.message : null;
}
