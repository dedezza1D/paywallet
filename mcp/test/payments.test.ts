import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FakeApi } from './fake-api.js'
import { connect, type Harness } from './harness.js'

const CAIO = 'caio@contacts.demo.invalid'

let api: FakeApi
let mcp: Harness

beforeEach(async () => {
  api = await new FakeApi().start()
  mcp = await connect(api)
})

afterEach(async () => {
  await mcp.close()
  await api.stop()
})

describe('the same intent', () => {
  it('moves money once when the agent proposes and confirms it twice', async () => {
    const first = await mcp.call('propose_pix', { pixKey: CAIO, amount: '25.00', description: 'pizza' })
    const again = await mcp.call('propose_pix', { pixKey: ' Caio@Contacts.Demo.Invalid ', amount: '25', description: 'Pizza 🍕' })
    expect(first.outcome).toBe('PROPOSED')
    expect(first.payment.recipient).toMatchObject({ name: 'Caio Ramos', verified: true, maskedDocument: '***.456.789-**' })
    expect(again).toMatchObject({ outcome: 'ALREADY_PROPOSED', intentId: first.intentId })

    const paid = await mcp.call('confirm_payment', { intentId: first.intentId })
    const repeated = await mcp.call('confirm_payment', { intentId: first.intentId })

    expect(paid).toMatchObject({ outcome: 'EXECUTED', moneyMoved: 'yes', replayed: false })
    expect(repeated).toMatchObject({ outcome: 'EXECUTED', replayed: true, replayedBy: 'mcp-server' })
    expect(repeated.receipt.endToEndId).toBe(paid.receipt.endToEndId)
    expect(mcp.state.prompts).toHaveLength(1)
    expect(api.movements).toHaveLength(1)
    expect(api.paymentPosts).toBe(1)
    expect((await mcp.call('get_balance')).balance).toBe('975.00')
  })

  it('reports an identical payment made moments ago instead of proposing a second one', async () => {
    const first = await mcp.call('propose_pix', { pixKey: CAIO, amount: '25.00' })
    await mcp.call('confirm_payment', { intentId: first.intentId })

    const retry = await mcp.call('propose_pix', { pixKey: CAIO, amount: '25.00' })

    expect(retry).toMatchObject({ outcome: 'ALREADY_EXECUTED', intentId: first.intentId, status: 'EXECUTED' })
    expect(api.movements).toHaveLength(1)
  })

  it('moves money once when the response is lost after the API committed', async () => {
    api.dropNextPaymentAfterCommit = true
    const proposal = await mcp.call('propose_pix', { pixKey: CAIO, amount: '40.00' })

    const lost = await mcp.call('confirm_payment', { intentId: proposal.intentId })
    expect(lost).toMatchObject({ outcome: 'UNKNOWN', moneyMoved: 'unknown', safeToRetry: true })

    // A model that thinks it failed proposes again: it gets the same intent back, not a new key.
    const reproposed = await mcp.call('propose_pix', { pixKey: CAIO, amount: '40.00' })
    expect(reproposed).toMatchObject({ outcome: 'ALREADY_PROPOSED', intentId: proposal.intentId, status: 'IN_FLIGHT' })

    const retried = await mcp.call('confirm_payment', { intentId: proposal.intentId })
    expect(retried).toMatchObject({ outcome: 'EXECUTED', replayed: true, replayedBy: 'paywallet-api' })
    expect(mcp.state.prompts).toHaveLength(1)
    expect(api.paymentPosts).toBe(2)
    expect(api.movements).toHaveLength(1)
    expect(api.balanceCents).toBe(96_000)
  })

  it('resumes an unanswered payment after the server restarts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paywallet-mcp-'))
    const stateFile = join(dir, 'state.json')
    try {
      const before = await connect(api, { config: { stateFile } })
      api.dropNextPaymentAfterCommit = true
      const proposal = await before.call('propose_pix', { pixKey: CAIO, amount: '15.00' })
      expect((await before.call('confirm_payment', { intentId: proposal.intentId })).outcome).toBe('UNKNOWN')
      await before.close()

      const after = await connect(api, { config: { stateFile } })
      const reproposed = await after.call('propose_pix', { pixKey: CAIO, amount: '15.00' })
      const retried = await after.call('confirm_payment', { intentId: reproposed.intentId })
      await after.close()

      expect(reproposed).toMatchObject({ outcome: 'ALREADY_PROPOSED', intentId: proposal.intentId })
      expect(retried).toMatchObject({ outcome: 'EXECUTED', replayedBy: 'paywallet-api' })
      expect(api.movements).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('moves money once when two confirmations of one intent run in parallel', async () => {
    const proposal = await mcp.call('propose_pix', { pixKey: CAIO, amount: '10.00' })

    const results = await Promise.all([
      mcp.call('confirm_payment', { intentId: proposal.intentId }),
      mcp.call('confirm_payment', { intentId: proposal.intentId }),
    ])

    expect(results.map((r) => r.outcome)).toEqual(['EXECUTED', 'EXECUTED'])
    expect(api.movements).toHaveLength(1)
  })

  it('retries with the same key after the API answers that the key is still in progress', async () => {
    api.conflictNextPayment = true
    const proposal = await mcp.call('propose_transfer', { payeeUserId: 2, amount: '12.34', message: 'lunch' })

    const busy = await mcp.call('confirm_payment', { intentId: proposal.intentId })
    const retried = await mcp.call('confirm_payment', { intentId: proposal.intentId })

    expect(busy).toMatchObject({ outcome: 'IN_PROGRESS', safeToRetry: true })
    expect(retried).toMatchObject({ outcome: 'EXECUTED', replayed: false })
    expect(api.movements).toEqual([expect.objectContaining({ kind: 'p2p', payee: '2', cents: 1234 })])
  })
})

describe('a second, separate payment', () => {
  it('needs allowDuplicate and warns the user that it is a second payment', async () => {
    const first = await mcp.call('propose_pix', { pixKey: CAIO, amount: '20.00' })
    await mcp.call('confirm_payment', { intentId: first.intentId })

    const second = await mcp.call('propose_pix', { pixKey: CAIO, amount: '20.00', allowDuplicate: true })
    const paid = await mcp.call('confirm_payment', { intentId: second.intentId })

    expect(second.intentId).not.toBe(first.intentId)
    expect(second.duplicateOf.intentId).toBe(first.intentId)
    expect(paid.outcome).toBe('EXECUTED')
    expect(mcp.state.prompts[1]).toContain('SECOND payment')
    expect(api.movements).toHaveLength(2)
  })
})

describe('human approval', () => {
  it('moves no money when the user declines', async () => {
    mcp.state.answer = 'decline'
    const proposal = await mcp.call('propose_pix', { pixKey: CAIO, amount: '30.00' })

    const result = await mcp.call('confirm_payment', { intentId: proposal.intentId })

    expect(result).toMatchObject({ outcome: 'DECLINED_BY_USER', moneyMoved: 'no' })
    expect(mcp.state.prompts[0]).toContain('Caio Ramos')
    expect(mcp.state.prompts[0]).toContain('***.456.789-**')
    expect(api.paymentPosts).toBe(0)
  })

  it('treats a submitted form without the approval box ticked as a refusal', async () => {
    mcp.state.answer = 'accept-unticked'
    const proposal = await mcp.call('propose_pix', { pixKey: CAIO, amount: '30.00' })

    expect((await mcp.call('confirm_payment', { intentId: proposal.intentId })).outcome).toBe('DECLINED_BY_USER')
    expect(api.paymentPosts).toBe(0)
  })

  it('refuses to pay when the client cannot ask the user', async () => {
    const blind = await connect(api, { elicitation: false })
    const proposal = await blind.call('propose_pix', { pixKey: CAIO, amount: '30.00' })

    const result = await blind.call('confirm_payment', { intentId: proposal.intentId })
    await blind.close()

    expect(result).toMatchObject({ outcome: 'CONFIRMATION_UNAVAILABLE', moneyMoved: 'no' })
    expect(api.paymentPosts).toBe(0)
  })

  it('relies on the client tool approval when configured for it', async () => {
    const approving = await connect(api, { elicitation: false, config: { confirmation: 'client-approval' } })
    const proposal = await approving.call('propose_pix', { pixKey: CAIO, amount: '30.00' })

    const result = await approving.call('confirm_payment', { intentId: proposal.intentId })
    await approving.close()

    expect(result.outcome).toBe('EXECUTED')
    expect(api.movements).toHaveLength(1)
  })
})

describe('caps', () => {
  it('refuses a payment above the per-operation cap without calling the API', async () => {
    const result = await mcp.call('propose_pix', { pixKey: CAIO, amount: '100.01' })

    expect(result.outcome).toBe('CAP_EXCEEDED')
    expect(api.paymentPosts).toBe(0)
  })

  it('stops at the session cap and does not count replays against it', async () => {
    for (const amount of ['100.00', '100.00', '99.99']) {
      const proposal = await mcp.call('propose_pix', { pixKey: CAIO, amount, allowDuplicate: true })
      await mcp.call('confirm_payment', { intentId: proposal.intentId })
      await mcp.call('confirm_payment', { intentId: proposal.intentId })
    }

    const over = await mcp.call('propose_pix', { pixKey: CAIO, amount: '0.02' })

    expect(over.outcome).toBe('CAP_EXCEEDED')
    expect(api.movements).toHaveLength(3)
    expect((await mcp.call('get_balance')).agentCaps.sessionRemaining).toBe('0.01')
  })
})

describe('refusals', () => {
  it('reports insufficient funds and lets a new proposal start over', async () => {
    api.balanceCents = 500
    const proposal = await mcp.call('propose_pix', { pixKey: CAIO, amount: '50.00' })

    const result = await mcp.call('confirm_payment', { intentId: proposal.intentId })
    const again = await mcp.call('propose_pix', { pixKey: CAIO, amount: '50.00' })

    expect(result).toMatchObject({ outcome: 'REJECTED', moneyMoved: 'no', rejection: { code: 'INSUFFICIENT_FUNDS' } })
    expect(again.outcome).toBe('PROPOSED')
    expect(again.intentId).not.toBe(proposal.intentId)
  })

  it('does not call a refused PIN a failure after an attempt that got no answer', async () => {
    api.dropNextPaymentAfterCommit = true
    const proposal = await mcp.call('propose_pix', { pixKey: CAIO, amount: '18.00' })
    await mcp.call('confirm_payment', { intentId: proposal.intentId })
    api.failNextPayment = { status: 403, detail: 'Invalid transaction PIN' }

    const result = await mcp.call('confirm_payment', { intentId: proposal.intentId })

    expect(result).toMatchObject({ outcome: 'UNKNOWN', moneyMoved: 'unknown', rejection: { code: 'PIN_REJECTED' } })
    expect((await mcp.call('confirm_payment', { intentId: proposal.intentId })).outcome).toBe('EXECUTED')
    expect(api.movements).toHaveLength(1)
  })

  it('reports a Pix key nobody holds', async () => {
    const result = await mcp.call('propose_pix', { pixKey: 'nobody@demo.invalid', amount: '5.00' })

    expect(result.outcome).toBe('RECIPIENT_NOT_FOUND')
  })
})

describe('pending Pix', () => {
  it('follows a Pix to another institution until it settles', async () => {
    const proposal = await mcp.call('propose_pix', { pixKey: 'ext.receiver@bank.invalid', amount: '7.00' })
    const sent = await mcp.call('confirm_payment', { intentId: proposal.intentId })
    expect(sent).toMatchObject({ outcome: 'PENDING_SETTLEMENT', moneyMoved: 'yes' })

    api.settlePix(sent.receipt.endToEndId, 'COMPLETED')

    expect((await mcp.call('get_payment_status', { intentId: proposal.intentId })).outcome).toBe('EXECUTED')
  })
})

describe('expiry', () => {
  it('expires a proposal that was not confirmed in ten minutes', async () => {
    let now = Date.now()
    const clocked = await connect(api, { now: () => now })
    const proposal = await clocked.call('propose_pix', { pixKey: CAIO, amount: '9.00' })
    now += 11 * 60_000

    const result = await clocked.call('confirm_payment', { intentId: proposal.intentId })
    await clocked.close()

    expect(result.outcome).toBe('EXPIRED')
    expect(api.paymentPosts).toBe(0)
  })
})

describe('input schema', () => {
  it.each([['25.499'], ['-5'], ['1e3'], [25]])('rejects the amount %s before the tool runs', async (amount) => {
    const result = await mcp.raw('propose_pix', { pixKey: CAIO, amount })

    expect(result.isError).toBe(true)
    expect(api.paymentPosts).toBe(0)
  })
})
