import { describe, expect, it } from 'vitest';
import { canDetectWallet, detectWalletOnClient } from './walletSafety';
import { isKnownRoute } from './NotFoundView';

describe('demo recovery (#1621, #1622)', () => {
  it('distinguishes the default route from unknown hash routes', () => {
    expect(isKnownRoute('#/')).toBe(true);
    expect(isKnownRoute('#/vaults')).toBe(true);
    expect(isKnownRoute('#/bogus')).toBe(false);
  });

  it('defers wallet detection to client paths', () => {
    expect(typeof canDetectWallet()).toBe('boolean');
    detectWalletOnClient(() => null, (wallet) => expect(wallet).toBeNull());
  });
});
