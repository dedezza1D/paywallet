import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DEMO, FakeApi } from './fake-api.js'
import { connect } from './harness.js'

let api: FakeApi
let dir: string

beforeEach(async () => {
  api = await new FakeApi().start()
  dir = mkdtempSync(join(tmpdir(), 'paywallet-mcp-'))
})

afterEach(async () => {
  await api.stop()
  rmSync(dir, { recursive: true, force: true })
})

it('never shows the password, PIN, email or session tokens to the model or writes them to disk', async () => {
  const stateFile = join(dir, 'state.json')
  const mcp = await connect(api, { config: { stateFile } })
  const tools = await mcp.client.listTools()

  await mcp.call('get_balance')
  await mcp.call('list_statement', {})
  await mcp.call('list_contacts', {})
  await mcp.call('lookup_pix_key', { pixKey: 'bia@contacts.demo.invalid' })
  const proposal = await mcp.call('propose_pix', { pixKey: 'bia@contacts.demo.invalid', amount: '3.00' })
  await mcp.call('confirm_payment', { intentId: proposal.intentId })
  await mcp.call('get_payment_status', { intentId: proposal.intentId })
  api.expireAccessTokens()
  await mcp.call('get_balance')
  await mcp.close()

  const seenByModel = [JSON.stringify(tools), ...mcp.state.texts, ...mcp.state.prompts].join('\n')
  const onDisk = readFileSync(stateFile, 'utf8')
  const secrets = [DEMO.password, DEMO.pin, DEMO.email, ...api.issuedTokens]
  expect(api.issuedTokens.length).toBeGreaterThanOrEqual(4)
  for (const secret of secrets) {
    expect(seenByModel).not.toContain(secret)
    expect(onDisk).not.toContain(secret)
  }
})
