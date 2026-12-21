import { useState } from 'react'
import { VaultClient, WrapperClient, calculateApy, calculateSharePrice } from '@bc-forge/sdk'

export default function App() {
  const [rpcUrl, setRpcUrl] = useState('https://soroban-testnet.stellar.org')
  const [networkPassphrase, setNetworkPassphrase] = useState('Test SDF Network ; September 2015')
  const [vaultContractId, setVaultContractId] = useState('')
  const [wrapperContractId, setWrapperContractId] = useState('')
  const [amount, setAmount] = useState('0')
  const [status, setStatus] = useState('Ready')
  const [apy, setApy] = useState<string>('n/a')
  const [cooldown, setCooldown] = useState<string>('unknown')

  async function refreshApy() {
    try {
      const client = new VaultClient({ rpcUrl, networkPassphrase, contractId: vaultContractId })
      const result = await calculateApy(client as any)
      setApy(result === null ? 'n/a' : String(result))
      const sharePrice = await calculateSharePrice(client as any)
      setStatus(`Share price: ${String(sharePrice)}`)
    } catch (e:any) { setStatus(e.message ?? String(e)) }
  }

  async function deposit() {
    try {
      const client = new VaultClient({ rpcUrl, networkPassphrase, contractId: vaultContractId })
      await client.deposit(BigInt(amount))
      setStatus('Deposit submitted')
    } catch (e:any) { setStatus(e.message ?? String(e)) }
  }

  async function withdraw() {
    try {
      const client = new VaultClient({ rpcUrl, networkPassphrase, contractId: vaultContractId })
      await client.withdraw(BigInt(amount))
      setStatus('Withdraw/queue submitted')
    } catch (e:any) { setStatus(e.message ?? String(e)) }
  }

  async function claimWithdrawal() {
    try {
      const client = new VaultClient({ rpcUrl, networkPassphrase, contractId: vaultContractId })
      await client.claimWithdrawal()
      setStatus('Claim withdrawal submitted')
    } catch (e:any) { setStatus(e.message ?? String(e)) }
  }

  async function checkCooldown() {
    try {
      const client = new VaultClient({ rpcUrl, networkPassphrase, contractId: vaultContractId })
      const queued = await (client as any).getQueuedWithdrawal?.()
      const claimable = await (client as any).isWithdrawalClaimable?.()
      setCooldown(`queued=${JSON.stringify(queued)} claimable=${String(claimable)}`)
    } catch (e:any) { setStatus(e.message ?? String(e)) }
  }

  async function wrap() {
    try {
      const client = new WrapperClient({ rpcUrl, networkPassphrase, contractId: wrapperContractId })
      await (client as any).wrap?.(BigInt(amount))
      setStatus('Wrap submitted')
    } catch (e:any) { setStatus(e.message ?? String(e)) }
  }

  async function unwrap() {
    try {
      const client = new WrapperClient({ rpcUrl, networkPassphrase, contractId: wrapperContractId })
      await (client as any).unwrap?.(BigInt(amount))
      setStatus('Unwrap submitted')
    } catch (e:any) { setStatus(e.message ?? String(e)) }
  }

  return (
    <main style={{ fontFamily: 'sans-serif', padding: 24, maxWidth: 900, margin: '0 auto' }}>
      <h1>Yield Vaults Example</h1>
      <p>Configure testnet contracts, then deposit/withdraw/claim and wrap/unwrap.</p>
      <label>RPC URL<input value={rpcUrl} onChange={e=>setRpcUrl(e.target.value)} style={{width:'100%'}}/></label>
      <label>Network Passphrase<input value={networkPassphrase} onChange={e=>setNetworkPassphrase(e.target.value)} style={{width:'100%'}}/></label>
      <label>Vault Contract ID<input value={vaultContractId} onChange={e=>setVaultContractId(e.target.value)} style={{width:'100%'}}/></label>
      <label>Wrapper Contract ID<input value={wrapperContractId} onChange={e=>setWrapperContractId(e.target.value)} style={{width:'100%'}}/></label>
      <label>Amount<input value={amount} onChange={e=>setAmount(e.target.value)} /></label>
      <div style={{display:'flex', gap:8, flexWrap:'wrap', marginTop:12}}>
        <button onClick={refreshApy}>Refresh APY / Share Price</button>
        <button onClick={deposit}>Vault Deposit</button>
        <button onClick={withdraw}>Vault Withdraw / Queue</button>
        <button onClick={claimWithdrawal}>Claim Withdrawal</button>
        <button onClick={checkCooldown}>Check Cooldown</button>
        <button onClick={wrap}>Wrap</button>
        <button onClick={unwrap}>Unwrap</button>
      </div>
      <p><strong>APY:</strong> {apy}</p>
      <p><strong>Cooldown:</strong> {cooldown}</p>
      <p role="status"><strong>Status:</strong> {status}</p>
    </main>
  )
}
