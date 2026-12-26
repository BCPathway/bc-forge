// SPDX-License-Identifier: MIT
import { WalletAdapter } from '../walletAdapter';

type WalletConnectSignClientLike = {
  connect: (args: any) => Promise<{ uri?: string; approval: () => Promise<any> }>;
  request: (args: any) => Promise<any>;
  disconnect: (args: any) => Promise<void>;
  session?: any;
};

export interface WalletConnectAdapterOptions {
  projectId?: string;
  metadata?: { name: string; description: string; url: string; icons: string[] };
  network?: 'pubnet' | 'testnet';
  client?: WalletConnectSignClientLike;
}

/**
 * WalletConnect adapter for Stellar/Soroban signing.
 *
 * A SignClient can be injected for tests or custom runtimes. When not injected,
 * the adapter lazily imports `@walletconnect/sign-client` at connect time.
 */
export class WalletConnectAdapter implements WalletAdapter {
  name = 'walletconnect';
  connected = false;
  publicKey?: string;
  private client?: WalletConnectSignClientLike;
  private topic?: string;
  private options: WalletConnectAdapterOptions;

  constructor(options: WalletConnectAdapterOptions = {}) {
    this.options = options;
    this.client = options.client;
  }

  private getChain() {
    return this.options.network === 'pubnet' ? 'stellar:pubnet' : 'stellar:testnet';
  }

  async connect(): Promise<void> {
    let client = this.client;
    if (!client) {
      // Lazy import to avoid hard dependency at bundle time.
      const pkg = '@walletconnect/sign-client';
      const mod: any = await import(pkg);
      const SignClient = mod.SignClient ?? mod.default;
      if (!SignClient?.init) {
        throw new Error('WalletConnect SignClient is not available');
      }
      client = (await SignClient.init({
        projectId: this.options.projectId,
        metadata: this.options.metadata,
      })) as WalletConnectSignClientLike;
      this.client = client;
    }

    const { uri, approval } = await client.connect({
      requiredNamespaces: {
        stellar: {
          chains: [this.getChain()],
          methods: ['stellar_signXDR', 'stellar_signAndSubmitXDR'],
          events: [],
        },
      },
    });

    // Consumer may display URI via their own modal/QR flow.
    if (uri && typeof (globalThis as any).dispatchEvent === 'function' && typeof (globalThis as any).CustomEvent === 'function') {
      (globalThis as any).dispatchEvent(new (globalThis as any).CustomEvent('walletconnect_uri', { detail: { uri } }));
    }

    const session = await approval();
    this.topic = session?.topic;
    const accounts: string[] = session?.namespaces?.stellar?.accounts ?? [];
    const first = accounts[0];
    this.publicKey = first ? first.split(':').pop() : undefined;
    this.connected = !!this.publicKey;
    if (!this.connected) throw new Error('WalletConnect session did not return a Stellar account');
  }

  async disconnect(): Promise<void> {
    if (this.client && this.topic) {
      try {
        await this.client.disconnect({ topic: this.topic, reason: { code: 6000, message: 'User disconnected' } });
      } catch {
        // ignore disconnect errors
      }
    }
    this.connected = false;
    this.publicKey = undefined;
    this.topic = undefined;
  }

  async signTransaction(unsignedTxXdr: string): Promise<string> {
    if (!this.client || !this.topic || !this.publicKey) {
      throw new Error('WalletConnectAdapter is not connected');
    }
    const result: any = await this.client.request({
      topic: this.topic,
      chainId: this.getChain(),
      request: {
        method: 'stellar_signXDR',
        params: { xdr: unsignedTxXdr, publicKey: this.publicKey },
      },
    });
    if (typeof result === 'string') return result;
    if (result?.signedXDR) return result.signedXDR;
    if (result?.result) return result.result;
    throw new Error('WalletConnect signer did not return a signed XDR');
  }
}

export default WalletConnectAdapter;
