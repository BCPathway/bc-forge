import { useState, useEffect, useCallback } from 'react';
import {
  BcForgeProvider,
  useBcForgeClient,
  useBalance,
  useBcForgeToken,
} from '@bc-forge/react';
import {
  FreighterAdapter,
  type WalletAdapter,
} from '@bc-forge/sdk';
import { StrKey } from '@stellar/stellar-sdk';

// Type for mint data from indexer
interface MintData {
  id: string;
  to: string;
  amount: string;
  ledger: number;
  txHash: string;
  createdAt: string;
}

function validateEndpointUrl(value: string, opts: { required: boolean; label: string }): string | null {
  const trimmed = value.trim();
  if (!trimmed) return opts.required ? `${opts.label} is required` : null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return `${opts.label} must be a valid absolute URL`;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return `${opts.label} must use http or https`;
  }
  if (url.username || url.password) {
    return `${opts.label} must not include credentials`;
  }
  return null;
}

type PublicSettings = Pick<AppConfig, 'contractId' | 'rpcUrl' | 'networkPassphrase' | 'indexerUrl'>;

function validateEndpointUrl(value: string, opts: { required: boolean; label: string }): string | null {
  const trimmed = value.trim();
  if (!trimmed) return opts.required ? `${opts.label} is required` : null;
  let url: URL;
  try { url = new URL(trimmed); } catch { return `${opts.label} must be a valid absolute URL`; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return `${opts.label} must use http or https`;
  if (url.username || url.password) return `${opts.label} must not include credentials`;
  return null;
}

function parseImportedSettings(text: string): { settings?: PublicSettings; error?: string } {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return { error: 'Invalid JSON file' }; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: 'Settings file must be a JSON object' };
  const obj = parsed as Record<string, unknown>;
  const allowed = ['version', 'contractId', 'rpcUrl', 'networkPassphrase', 'indexerUrl'];
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) return { error: `Unsupported field: ${key}` };
  }
  if (obj.version !== 1) return { error: 'Unsupported settings version' };
  const candidate = {
    contractId: typeof obj.contractId === 'string' ? obj.contractId : '',
    rpcUrl: typeof obj.rpcUrl === 'string' ? obj.rpcUrl : '',
    networkPassphrase: typeof obj.networkPassphrase === 'string' ? obj.networkPassphrase : '',
    indexerUrl: typeof obj.indexerUrl === 'string' ? obj.indexerUrl : '',
  };
  const rpcErr = validateEndpointUrl(candidate.rpcUrl, { required: true, label: 'RPC URL' });
  if (rpcErr) return { error: rpcErr };
  const idxErr = validateEndpointUrl(candidate.indexerUrl, { required: false, label: 'Indexer URL' });
  if (idxErr) return { error: idxErr };
  if (candidate.contractId && !StrKey.isValidContract(candidate.contractId)) return { error: 'Contract ID is invalid' };
  return { settings: candidate };
}

// Configuration form component
function ConfigForm({
  config,
  onConfigChange,
  isConnected,
  walletPending = false,
  walletError,
  onConnect,
  onDisconnect,
}: {
  config: AppConfig;
  onConfigChange: (config: Partial<AppConfig>) => void;
  isConnected: boolean;
  walletPending?: boolean;
  walletError?: string | null;
  onConnect: () => void;
  onDisconnect: () => void;
}) {
  const rpcError = validateEndpointUrl(config.rpcUrl, { required: true, label: 'RPC URL' });
  const indexerError = validateEndpointUrl(config.indexerUrl, { required: false, label: 'Indexer URL' });
  const [settingsError, setSettingsError] = useState<string | null>(null);
  return (
    <div className="card config-section">
      <h2>Configuration</h2>
      
      <div className="config-field">
        <label>Contract ID</label>
        <input
          type="text"
          value={config.contractId}
          onChange={(e) => onConfigChange({ contractId: e.target.value })}
          placeholder="CABC...XYZ"
        />
      </div>
      
      <div className="config-field">
        <label>RPC URL</label>
        <input
          type="text"
          value={config.rpcUrl}
          onChange={(e) => onConfigChange({ rpcUrl: e.target.value })}
          placeholder="https://soroban-testnet.stellar.org"
        />
        {rpcError && <div className="error-message" role="alert" style={{ marginTop: 8 }}>{rpcError}</div>}
      </div>
      
      <div className="config-field">
        <label>Network Passphrase</label>
        <input
          type="text"
          value={config.networkPassphrase}
          onChange={(e) => onConfigChange({ networkPassphrase: e.target.value })}
          placeholder="Test SDF Network ; September 2015"
        />
      </div>
      
      <div className="config-field">
        <label>Indexer Base URL</label>
        <input
          type="text"
          value={config.indexerUrl}
          onChange={(e) => onConfigChange({ indexerUrl: e.target.value })}
          placeholder="https://indexer.example.com"
        />
        {indexerError && <div className="error-message" role="alert" style={{ marginTop: 8 }}>{indexerError}</div>}
      </div>

      <div className="config-field">
        <label>Indexer API Token (optional)</label>
        <input
          type="password"
          value={config.indexerToken}
          onChange={(e) => onConfigChange({ indexerToken: e.target.value })}
          placeholder="Bearer token for authenticated indexer"
        />
      </div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <button
          className="btn btn-primary"
          onClick={onConnect}
          disabled={isConnected || !StrKey.isValidContract(config.contractId) || !!validateEndpointUrl(config.rpcUrl, { required: true, label: 'RPC URL' })}
        >
          {isConnected ? 'Connected' : 'Connect Wallet'}
        </button>
        
        {isConnected && (
          <button className="btn btn-secondary" onClick={onDisconnect} disabled={walletPending}>
            Disconnect
          </button>
        )}
        <button
          className="btn btn-secondary"
          onClick={() => {
            const payload: PublicSettings & { version: 1 } = {
              version: 1,
              contractId: config.contractId,
              rpcUrl: config.rpcUrl,
              networkPassphrase: config.networkPassphrase,
              indexerUrl: config.indexerUrl,
            };
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'bc-forge-quickstart-settings.json';
            a.click();
            URL.revokeObjectURL(url);
          }}
        >
          Export Settings
        </button>
        <label className="btn btn-secondary" style={{ cursor: 'pointer' }}>
          Import Settings
          <input
            type="file"
            accept="application/json"
            style={{ display: 'none' }}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              const text = await file.text();
              const result = parseImportedSettings(text);
              if (result.error || !result.settings) {
                setSettingsError(result.error ?? 'Invalid settings file');
                return;
              }
              setSettingsError(null);
              onConfigChange(result.settings);
            }}
          />
        </label>
      </div>
      {settingsError && <div className="error-message" role="alert" style={{ marginTop: 8 }}>{settingsError}</div>}
    </div>
  );
}

// Wallet connection status component
function WalletStatus({ address, isConnected }: { address?: string; isConnected: boolean }) {
  return (
    <div className="card">
      <h2>Wallet Status</h2>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <span className={`status-badge ${isConnected ? 'status-connected' : 'status-disconnected'}`}>
          {isConnected ? '● Connected' : '○ Disconnected'}
        </span>
        {isConnected && address && (
          <span style={{ fontFamily: 'monospace', fontSize: 14, color: '#666' }}>
            {formatAddress(address)}
          </span>
        )}
      </div>
    </div>
  );
}

// Token info component
function TokenInfo({
  data,
  loading,
  error,
}: {
  data: { name: string; symbol: string; decimals: number } | null;
  loading: boolean;
  error: Error | null;
}) {

  if (loading) {
    return (
      <div className="card">
        <h2>Token Info</h2>
        <div className="loading">
          <div className="spinner"></div>
          Loading token info...
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="card">
        <h2>Token Info</h2>
        <div className="error-message">Error: {error.message}</div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="card">
        <h2>Token Info</h2>
        <p>No token data available</p>
      </div>
    );
  }

  return (
    <div className="card">
      <h2>Token Info</h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 16 }}>
        <div>
          <div style={{ fontSize: 12, color: '#666', textTransform: 'uppercase' }}>Name</div>
          <div style={{ fontWeight: 500 }}>{data.name}</div>
        </div>
        <div>
          <div style={{ fontSize: 12, color: '#666', textTransform: 'uppercase' }}>Symbol</div>
          <div style={{ fontWeight: 500 }}>{data.symbol}</div>
        </div>
        <div>
          <div style={{ fontSize: 12, color: '#666', textTransform: 'uppercase' }}>Decimals</div>
          <div style={{ fontWeight: 500 }}>{data.decimals}</div>
        </div>
      </div>
    </div>
  );
}

// Balance display component
function BalanceDisplay({
  address,
  decimals,
  precisionLoading,
  precisionError,
}: {
  address?: string;
  decimals?: number;
  precisionLoading: boolean;
  precisionError: Error | null;
}) {
  const { data, loading, error, refetch } = useBalance(address);

  if (loading) {
    return (
      <div className="card">
        <h2>Balance</h2>
        <div className="loading">
          <div className="spinner"></div>
          Loading balance...
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="card">
        <h2>Balance</h2>
        <div className="error-message">Error: {error.message}</div>
        <button className="btn btn-secondary" onClick={refetch}>
          Retry
        </button>
      </div>
    );
  }

  if (data === null) {
    return (
      <div className="card">
        <h2>Balance</h2>
        <p style={{ color: '#888' }}>Connect wallet to see balance</p>
      </div>
    );
  }

  if (decimals === undefined) {
    return (
      <div className="card">
        <h2>Balance</h2>
        <div className={precisionError ? 'error-message' : 'loading'}>
          {precisionLoading
            ? 'Loading token precision...'
            : `Token precision unavailable${precisionError ? `: ${precisionError.message}` : ''}`}
        </div>
      </div>
    );
  }

  const formattedBalance = formatBalance(data, decimals);

  return (
    <div className="card">
      <h2>Balance</h2>
      <div className="balance-display">{formattedBalance}</div>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <button className="btn btn-secondary" onClick={refetch}>
          Refresh
        </button>
        <span style={{ fontSize: 14, color: '#666' }}>
          {data.toString()} raw units
        </span>
      </div>
    </div>
  );
}

// Recent mints component
function RecentMints({
  indexerUrl,
  indexerToken,
  decimals,
  precisionLoading,
  precisionError,
}: {
  indexerUrl: string;
  indexerToken: string;
  decimals?: number;
  precisionLoading: boolean;
  precisionError: Error | null;
}) {
  const [mints, setMints] = useState<MintData[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchMints = useCallback(async (signal?: AbortSignal) => {
    if (!indexerUrl) {
      setMints([]);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };

      if (indexerToken) {
        headers['Authorization'] = `Bearer ${indexerToken}`;
      }

      const response = await fetch(`${indexerUrl}/api/v1/mints?limit=10`, {
        headers,
        signal,
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data = await response.json();
      if (signal?.aborted) return;
      setMints(data.data || []);
    } catch (err) {
      if (signal?.aborted) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'Failed to fetch mints');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [indexerUrl, indexerToken]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchMints(controller.signal);
    return () => controller.abort();
  }, [fetchMints]);

  if (loading) {
    return (
      <div className="card">
        <h2>Recent Mints</h2>
        <div className="loading">
          <div className="spinner"></div>
          Loading mints...
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="card">
        <h2>Recent Mints</h2>
        <div className="error-message">Error: {error}</div>
        <button className="btn btn-secondary" onClick={fetchMints}>
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <h2 style={{ margin: 0 }}>Recent Mints</h2>
        <button className="btn btn-secondary" onClick={fetchMints} style={{ padding: '6px 12px', fontSize: 12 }}>
          Refresh
        </button>
      </div>
      
      {mints.length === 0 ? (
        <p style={{ color: '#888', textAlign: 'center', padding: '24px 0' }}>
          No mint events found
        </p>
      ) : (
        <ul className="mint-list">
          {mints.map((mint) => (
            <li key={mint.id} className="mint-item">
              <div className="mint-info">
                <span className="mint-address">
                  Recipient: {formatAddress(mint.to)}
                </span>
                <span className="mint-time">
                  {new Date(mint.createdAt).toLocaleString()}
                </span>
                <span className="mint-time">
                  Ledger {mint.ledger} · Tx {formatAddress(mint.txHash)}
                </span>
              </div>
              <span className="mint-amount">
                {decimals !== undefined
                  ? formatAmount(mint.amount, decimals)
                  : precisionLoading
                    ? 'Loading token precision...'
                    : `Token precision unavailable${precisionError ? `: ${precisionError.message}` : ''}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Main app content component
function AppContent({ 
  config,
  onConfigChange 
}: { 
  config: AppConfig;
  onConfigChange: (partial: Partial<AppConfig>) => void 
}) {
  const client = useBcForgeClient();
  const tokenMetadata = useBcForgeToken();
  
  // We need to access the wallet adapter from the client
  // Since the client is created in the provider, we'll manage wallet state here
  const [walletAddress, setWalletAddress] = useState<string | undefined>();
  const [walletAdapter, setWalletAdapter] = useState<WalletAdapter | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);

  const connectWallet = useCallback(async () => {
    setWalletError(null);
    if (!walletAdapter) {
      const adapter = new FreighterAdapter();
      setWalletAdapter(adapter);
      client.setWalletAdapter(adapter);
    }

    try {
      const adapter = walletAdapter ?? new FreighterAdapter();
      client.setWalletAdapter(adapter);
      setWalletAdapter(adapter);
      const address = await client.connectWallet();
      if (address) {
        setWalletAddress(address);
        setWalletError(null);
      }
    } catch (err) {
      console.error('Failed to connect wallet:', err);
      setWalletError(err instanceof Error ? err.message : String(err));
    }
  }, [client, walletAdapter]);

  const disconnectWallet = useCallback(async () => {
    setWalletError(null);
    setWalletPending(true);
    try {
      await client.disconnectWallet();
      setWalletAddress(undefined);
      setWalletError(null);
    } catch (err) {
      console.error('Failed to disconnect wallet:', err);
      setWalletError(err instanceof Error ? err.message : String(err));
    }
  }, [client]);

  return (
    <>
      <ConfigForm
        config={config}
        onConfigChange={onConfigChange}
        isConnected={!!walletAddress}
        walletPending={walletPending}
        walletError={walletError}
        onConnect={connectWallet}
        onDisconnect={disconnectWallet}
      />
      {walletError && (
        <div className="card" role="status" aria-live="polite">
          <div className="error-message">Wallet connection failed: {walletError}</div>
        </div>
      )}

      <WalletStatus address={walletAddress} isConnected={!!walletAddress} />

      <TokenInfo {...tokenMetadata} />

      <BalanceDisplay
        address={walletAddress}
        decimals={tokenMetadata.data?.decimals}
        precisionLoading={tokenMetadata.loading}
        precisionError={tokenMetadata.error}
      />

      <RecentMints
        indexerUrl={config.indexerUrl}
        indexerToken={config.indexerToken}
        decimals={tokenMetadata.data?.decimals}
        precisionLoading={tokenMetadata.loading}
        precisionError={tokenMetadata.error}
      />
    </>
  );
}

// App configuration type and default
interface AppConfig {
  contractId: string;
  rpcUrl: string;
  networkPassphrase: string;
  indexerUrl: string;
  indexerToken: string;
}

// Main App component with provider
function App() {
  const [config, setConfig] = useState<AppConfig>({
    contractId: import.meta.env.VITE_CONTRACT_ID ?? '',
    rpcUrl: import.meta.env.VITE_RPC_URL ?? 'https://soroban-testnet.stellar.org',
    networkPassphrase: import.meta.env.VITE_NETWORK_PASSPHRASE ?? 'Test SDF Network ; September 2015',
    indexerUrl: import.meta.env.VITE_INDEXER_URL ?? '',
    indexerToken: '',
  });

  const handleConfigChange = useCallback((partial: Partial<AppConfig>) => {
    setConfig(prev => ({ ...prev, ...partial }));
  }, []);

  const contractReady = StrKey.isValidContract(config.contractId);

  return (
    <div className="container">
      <header style={{ marginBottom: '24px' }}>
        <h1 style={{ margin: 0, fontSize: '1.75rem' }}>bc-forge Quickstart</h1>
        <p style={{ margin: '8px 0 0', color: '#666' }}>
          Testnet dApp using SDK, React hooks, and Indexer
        </p>
      </header>

      {contractReady ? (
        <BcForgeProvider key={config.contractId} config={{
          rpcUrl: config.rpcUrl,
          networkPassphrase: config.networkPassphrase,
          contractId: config.contractId,
        }}>
          <AppContent config={config} onConfigChange={handleConfigChange} />
        </BcForgeProvider>
      ) : (
        <>
          <ConfigForm
            config={config}
            onConfigChange={handleConfigChange}
            isConnected={false}
            onConnect={() => {}}
            onDisconnect={() => {}}
          />
          <div className="card">
            <p style={{ color: '#888', margin: 0 }}>
              Enter a valid contract ID (C…) to load token info, balance, and recent mints.
            </p>
          </div>
        </>
      )}
    </div>
  );
}

// Helper functions
function formatAddress(address: string): string {
  if (address.length <= 12) return address;
  const start = address.slice(0, 6);
  const end = address.slice(-4);
  return `${start}...${end}`;
}

function formatBalance(balance: bigint, decimals: number): string {
  const divisor = 10n ** BigInt(decimals);
  const whole = balance / divisor;
  const fractional = balance % divisor;
  
  if (fractional === 0n) {
    return whole.toString();
  }
  
  const fractionalStr = fractional.toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${whole}.${fractionalStr}`;
}

function formatAmount(amount: string, decimals: number): string {
  const bigAmount = BigInt(amount);
  return formatBalance(bigAmount, decimals);
}

export default App;
