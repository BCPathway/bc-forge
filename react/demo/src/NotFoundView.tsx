import type { ReactNode } from 'react';

/** #1621: distinguishes the demo's default hash route from an unknown one. */
export function isKnownRoute(hash: string): boolean {
  const path = hash.replace(/^#\/?/, '').split('?')[0].replace(/\/$/, '');
  return path === '' || ['vaults', 'portfolio', 'settings', 'docs'].includes(path);
}

export function NotFoundView({ onHome }: { onHome: () => void }) {
  return (
    <main role="alert" className="not-found">
      <h1>Page not found</h1>
      <p>That demo page does not exist.</p>
      <button type="button" onClick={onHome}>Back to demo home</button>
    </main>
  ) as ReactNode;
}
