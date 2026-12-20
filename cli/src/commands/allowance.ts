export interface AllowanceMutationOptions {
  owner: string;
  spender: string;
  amount: bigint;
  expirationLedger: number;
  isMainnet?: boolean;
  confirmed?: boolean;
}

export async function runAllowanceShow(
  owner: string,
  spender: string,
  readFn: (owner: string, spender: string) => Promise<bigint>,
) {
  const amount = await readFn(owner, spender);
  return { owner, spender, amount: amount.toString(), mutates: false };
}

export async function runAllowanceApprove(
  options: AllowanceMutationOptions,
  submitFn: (opts: { owner: string; spender: string; amount: bigint; expirationLedger: number }) => Promise<{ txHash: string }>,
) {
  if (options.amount < 0n) {
    throw new Error("Allowance amount must be non-negative.");
  }
  if (options.isMainnet && !options.confirmed) {
    return { submitted: false, reason: "mainnet_confirmation_declined" };
  }
  const res = await submitFn({
    owner: options.owner,
    spender: options.spender,
    amount: options.amount,
    expirationLedger: options.expirationLedger,
  });
  return {
    submitted: true,
    owner: options.owner,
    spender: options.spender,
    amount: options.amount.toString(),
    expirationLedger: options.expirationLedger,
    txHash: res.txHash,
  };
}

export async function runAllowanceRevoke(
  owner: string,
  spender: string,
  expirationLedger: number,
  options: { isMainnet?: boolean; confirmed?: boolean },
  submitFn: (opts: { owner: string; spender: string; amount: bigint; expirationLedger: number }) => Promise<{ txHash: string }>,
) {
  return runAllowanceApprove(
    { owner, spender, amount: 0n, expirationLedger, ...options },
    submitFn,
  );
}
