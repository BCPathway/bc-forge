export interface MetadataUpdateOptions {
  name?: string;
  symbol?: string;
  uri?: string;
  json?: boolean;
  isMainnet?: boolean;
  confirmed?: boolean;
}

export function buildMetadataUpdatePayload(options: MetadataUpdateOptions) {
  const patch: Record<string, string> = {};
  if (options.name !== undefined) patch.name = options.name;
  if (options.symbol !== undefined) patch.symbol = options.symbol;
  if (options.uri !== undefined) patch.uri = options.uri;
  return patch;
}

export async function runMetadataUpdate(
  options: MetadataUpdateOptions,
  submitFn: (patch: Record<string, string>) => Promise<{ txHash: string }>,
) {
  if (options.isMainnet && !options.confirmed) {
    return { submitted: false, reason: "mainnet_confirmation_declined" };
  }
  const patch = buildMetadataUpdatePayload(options);
  const res = await submitFn(patch);
  return { submitted: true, patch, txHash: res.txHash };
}

export async function runMetadataLock(
  options: { irreversibleConfirmed: boolean; isMainnet?: boolean; confirmed?: boolean },
  submitFn: () => Promise<{ txHash: string }>,
) {
  if (!options.irreversibleConfirmed) {
    return { submitted: false, reason: "lock_confirmation_declined" };
  }
  if (options.isMainnet && !options.confirmed) {
    return { submitted: false, reason: "mainnet_confirmation_declined" };
  }
  const res = await submitFn();
  return { submitted: true, locked: true, txHash: res.txHash };
}
