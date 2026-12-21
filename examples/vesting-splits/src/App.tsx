import { useState } from 'react'
import { VestingClient, SplitClient, FreighterAdapter, PrivateKeyAdapter } from '@bc-forge/sdk'

export default function App() {
  const [rpcUrl, setRpcUrl] = useState('https://soroban-testnet.stellar.org')
  const [networkPassphrase, setNetworkPassphrase] = useState('Test SDF Network ; September 2015')
  const [vestingId, setVestingId] = useState('')
  const [splitId, setSplitId] = useState('')
  const [beneficiary, setBeneficiary] = useState('')
  const [token, setToken] = useState('')
  const [amount, setAmount] = useState('0')
  const [invoiceId, setInvoiceId] = useState('1')
  const [status, setStatus] = useState('Ready')
  const [output, setOutput] = useState('')

  function getAdapter() {
    // Default to Freighter for browser use; PrivateKeyAdapter can be used in trusted local setups.
    return new FreighterAdapter()
  }

  async function createVesting() {
    try {
      const client = new VestingClient({ rpcUrl, networkPassphrase, contractId: vestingId })
      client.setWalletAdapter(getAdapter() as any)
      await (client as any).createVesting?.({ beneficiary, token, amount: BigInt(amount) })
      setStatus('Vesting created/submitted')
    } catch (e:any) { setStatus(e.message ?? String(e)) }
  }
  async function setMilestones() {
    try {
      const client = new VestingClient({ rpcUrl, networkPassphrase, contractId: vestingId })
      client.setWalletAdapter(getAdapter() as any)
      await (client as any).setMilestones?.([])
      setStatus('Milestones submitted (configure in code)')
    } catch (e:any) { setStatus(e.message ?? String(e)) }
  }
  async function getVestingInfo() {
    try {
      const client = new VestingClient({ rpcUrl, networkPassphrase, contractId: vestingId })
      const info = await (client as any).getVestingInfo?.(beneficiary)
      setOutput(JSON.stringify(info, null, 2))
      setStatus('Loaded vesting info')
    } catch (e:any) { setStatus(e.message ?? String(e)) }
  }
  async function releaseVesting() {
    try {
      const client = new VestingClient({ rpcUrl, networkPassphrase, contractId: vestingId })
      client.setWalletAdapter(getAdapter() as any)
      await (client as any).release?.()
      setStatus('Release submitted')
    } catch (e:any) { setStatus(e.message ?? String(e)) }
  }

  async function createInvoice() {
    try {
      const client = new SplitClient({ rpcUrl, networkPassphrase, contractId: splitId })
      client.setWalletAdapter(getAdapter() as any)
      await (client as any).createInvoice?.({ invoiceId: BigInt(invoiceId), token, amount: BigInt(amount) })
      setStatus('Invoice created/submitted')
    } catch (e:any) { setStatus(e.message ?? String(e)) }
  }
  async function getInvoice() {
    try {
      const client = new SplitClient({ rpcUrl, networkPassphrase, contractId: splitId })
      const info = await (client as any).getInvoice?.(BigInt(invoiceId))
      setOutput(JSON.stringify(info, null, 2))
      setStatus('Loaded invoice')
    } catch (e:any) { setStatus(e.message ?? String(e)) }
  }
  async function releasePayment() {
    try {
      const client = new SplitClient({ rpcUrl, networkPassphrase, contractId: splitId })
      client.setWalletAdapter(getAdapter() as any)
      await (client as any).releasePayment?.(BigInt(invoiceId))
      setStatus('Release payment submitted')
    } catch (e:any) { setStatus(e.message ?? String(e)) }
  }
  async function retryFailedPayout() {
    try {
      const client = new SplitClient({ rpcUrl, networkPassphrase, contractId: splitId })
      client.setWalletAdapter(getAdapter() as any)
      await (client as any).retryFailedPayout?.(BigInt(invoiceId), beneficiary)
      setStatus('Retry failed payout submitted')
    } catch (e:any) { setStatus(e.message ?? String(e)) }
  }

  return (
    <main style={{ fontFamily: 'sans-serif', padding: 24, maxWidth: 900, margin: '0 auto' }}>
      <h1>Vesting & Split Invoices Example</h1>
      <p>Demonstrates VestingClient and SplitClient flows against deployed Soroban contracts.</p>
      <label>RPC URL<input value={rpcUrl} onChange={e=>setRpcUrl(e.target.value)} style={{width:'100%'}}/></label>
      <label>Network Passphrase<input value={networkPassphrase} onChange={e=>setNetworkPassphrase(e.target.value)} style={{width:'100%'}}/></label>
      <label>Vesting Contract ID<input value={vestingId} onChange={e=>setVestingId(e.target.value)} style={{width:'100%'}}/></label>
      <label>Split Contract ID<input value={splitId} onChange={e=>setSplitId(e.target.value)} style={{width:'100%'}}/></label>
      <label>Beneficiary / Recipient<input value={beneficiary} onChange={e=>setBeneficiary(e.target.value)} style={{width:'100%'}}/></label>
      <label>Token Address<input value={token} onChange={e=>setToken(e.target.value)} style={{width:'100%'}}/></label>
      <label>Amount<input value={amount} onChange={e=>setAmount(e.target.value)} /></label>
      <label>Invoice ID<input value={invoiceId} onChange={e=>setInvoiceId(e.target.value)} /></label>
      <h2>Vesting</h2>
      <div style={{display:'flex', gap:8, flexWrap:'wrap'}}>
        <button onClick={createVesting}>Create Vesting</button>
        <button onClick={setMilestones}>Set Milestones</button>
        <button onClick={getVestingInfo}>Get Vesting Info</button>
        <button onClick={releaseVesting}>Release</button>
      </div>
      <h2>Split Invoices</h2>
      <div style={{display:'flex', gap:8, flexWrap:'wrap'}}>
        <button onClick={createInvoice}>Create Invoice</button>
        <button onClick={getInvoice}>Get Invoice</button>
        <button onClick={releasePayment}>Release Payment</button>
        <button onClick={retryFailedPayout}>Retry Failed Payout</button>
      </div>
      <p role="status"><strong>Status:</strong> {status}</p>
      <pre>{output}</pre>
      <p style={{fontSize:12,color:'#666'}}>For trusted local signing you can swap FreighterAdapter with PrivateKeyAdapter from @bc-forge/sdk.</p>
    </main>
  )
}
