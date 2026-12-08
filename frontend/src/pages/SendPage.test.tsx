import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { FeedbackProvider } from '../components/feedback'
import SendPage from './SendPage'

vi.mock('../api/session', () => ({
  accessToken: async () => 'test-token',
  refreshToken: () => null,
  refresh: async () => false,
  end: () => {},
  claims: () => ({ userId: 1, type: 'COMMON', roles: [], expiresAt: Date.now() + 3_600_000 }),
  deviceId: () => 'test-device',
}))

beforeAll(() => {
  // jsdom does not open <dialog> elements on its own.
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
})

let keys: string[]
let failNext: boolean
let demoInfo: unknown

beforeEach(() => {
  window.sessionStorage.clear()
  keys = []
  failNext = false
  demoInfo = undefined
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/transfer')) {
      keys.push(new Headers(init?.headers).get('Idempotency-Key') ?? '')
      if (failNext) {
        failNext = false
        throw new TypeError('Failed to fetch')
      }
      return json({ transactionId: `tx-${keys.length}`, payer: 1, payee: 42, value: 10, createdAt: new Date().toISOString() }, 201)
    }
    if (url.includes('/limits')) return json({ dailyLimit: 5000, usedToday: 0, remainingToday: 5000 })
    if (url.endsWith('/auth/demo')) return demoInfo ? json(demoInfo) : new Response(null, { status: 404 })
    return json({})
  }))
})

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function renderPage() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <FeedbackProvider>
          <SendPage />
        </FeedbackProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return userEvent.setup()
}

async function confirm(user: UserEvent) {
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await user.type(await screen.findByLabelText(/Transaction PIN/), '482915')
  await user.click(screen.getByRole('button', { name: 'Confirm' }))
}

it('retries a transfer whose response was lost with the same Idempotency-Key', async () => {
  const user = renderPage()
  await user.type(screen.getByLabelText("Recipient's PayWallet ID"), '42')
  await user.type(screen.getByLabelText('Amount'), '10')
  failNext = true

  await confirm(user)
  await screen.findByText(/it will not be processed twice/)
  await confirm(user)

  await screen.findByText('Transfer sent')
  expect(keys).toHaveLength(2)
  expect(keys[1]).toBe(keys[0])
})

it('sends a new transfer with a new key after the previous one succeeded', async () => {
  const user = renderPage()
  await user.type(screen.getByLabelText("Recipient's PayWallet ID"), '42')
  await user.type(screen.getByLabelText('Amount'), '10')
  await confirm(user)
  await user.click(await screen.findByRole('button', { name: 'New transfer' }))

  await user.type(screen.getByLabelText('Amount'), '10')
  await confirm(user)

  await screen.findByText('Transfer sent')
  expect(keys).toHaveLength(2)
  expect(keys[1]).not.toBe(keys[0])
})

it('sends a changed transfer with a new key', async () => {
  const user = renderPage()
  await user.type(screen.getByLabelText("Recipient's PayWallet ID"), '42')
  await user.type(screen.getByLabelText('Amount'), '10')
  failNext = true
  await confirm(user)
  await screen.findByText(/it will not be processed twice/)

  await user.clear(screen.getByLabelText('Amount'))
  await user.type(screen.getByLabelText('Amount'), '12')
  await confirm(user)

  await screen.findByText('Transfer sent')
  expect(keys[1]).not.toBe(keys[0])
})

it('offers the demo contacts as recipients', async () => {
  demoInfo = { initialBalance: 1000, contacts: [{ id: 7, name: 'Bia Moreira', pixKey: 'bia@contacts.demo.invalid' }] }
  const user = renderPage()

  await user.click(await screen.findByRole('button', { name: 'Bia Moreira #7' }))

  expect(screen.getByLabelText("Recipient's PayWallet ID")).toHaveValue('7')
})
