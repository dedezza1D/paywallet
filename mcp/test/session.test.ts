import { afterEach, beforeEach, expect, it } from 'vitest'
import { DEMO, FakeApi } from './fake-api.js'
import { connect } from './harness.js'

let api: FakeApi

beforeEach(async () => {
  api = await new FakeApi().start()
})

afterEach(async () => {
  await api.stop()
})

it('refreshes an expired access token once for concurrent calls', async () => {
  const mcp = await connect(api)
  await mcp.call('get_balance')
  api.expireAccessTokens()

  const results = await Promise.all([mcp.call('get_balance'), mcp.call('list_statement', {}), mcp.call('get_balance')])
  await mcp.close()

  expect(results[0]!.balance).toBe('1000.00')
  expect(api.refreshCalls).toBe(1)
})

it('pays with a configured account, which has no demo contacts', async () => {
  const mcp = await connect(api, {
    config: { auth: { mode: 'account', email: DEMO.email, password: DEMO.password, pin: DEMO.pin } },
  })
  const proposal = await mcp.call('propose_pix', { pixKey: 'bia@contacts.demo.invalid', amount: '1.00' })

  const result = await mcp.call('confirm_payment', { intentId: proposal.intentId })
  const contacts = await mcp.call('list_contacts', {})
  await mcp.close()

  expect(result.outcome).toBe('EXECUTED')
  expect(contacts).toEqual({ source: 'none', contacts: [] })
})
