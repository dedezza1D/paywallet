// Runs the built server against a real PayWallet API with a throwaway demo account:
// one Pix of R$ 1.00, confirmed twice, must lower the balance by exactly R$ 1.00.
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'

const apiUrl = process.env.PAYWALLET_API_URL
if (!apiUrl) {
  console.error('Set PAYWALLET_API_URL, e.g. https://paywallet-demo.duckdns.org/api')
  process.exit(1)
}

const client = new Client({ name: 'paywallet-smoke', version: '1.0.0' }, { capabilities: { elicitation: { form: {} } } })
client.setRequestHandler('elicitation/create', async (request) => {
  console.log(`approval asked:\n${(request.params as { message: string }).message}`)
  return { action: 'accept', content: { approve: true } }
})
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: ['dist/index.js'],
    env: { ...process.env, PAYWALLET_API_URL: apiUrl, PAYWALLET_DEMO: 'true', PAYWALLET_MCP_STATE_FILE: 'off' } as Record<string, string>,
  }),
)

async function call(name: string, args: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const result = await client.callTool({ name, arguments: args })
  if (result.isError) {
    throw new Error(`${name} failed: ${JSON.stringify(result.content)}`)
  }
  return result.structuredContent as Record<string, any>
}

const before = await call('get_balance')
const { contacts } = await call('list_contacts')
const contact = contacts.find((c: { pixKey?: string }) => c.pixKey)
const proposal = await call('propose_pix', { pixKey: contact.pixKey, amount: '1.00', description: 'smoke test' })
const first = await call('confirm_payment', { intentId: proposal.intentId })
const second = await call('confirm_payment', { intentId: proposal.intentId })
const after = await call('get_balance')
await client.close()

console.log({ before: before.balance, first: first.outcome, second: second.outcome, replayed: second.replayed, after: after.balance })
const moved = Math.round(Number(before.balance) * 100) - Math.round(Number(after.balance) * 100)
if (first.outcome !== 'EXECUTED' || !second.replayed || moved !== 100) {
  console.error(`Expected exactly R$ 1.00 to leave the wallet, but ${moved} cents did`)
  process.exit(1)
}
console.log('OK: the payment was confirmed twice and money moved once')
