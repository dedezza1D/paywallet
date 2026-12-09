import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, expect, it, vi } from 'vitest'
import { AuthProvider } from '../auth/AuthContext'
import { SignupPage } from './auth'

vi.mock('../api/session', () => ({
  accessToken: async () => null,
  refreshToken: () => null,
  refresh: async () => false,
  end: () => {},
  onEnd: () => () => {},
  claims: () => null,
  deviceId: () => 'test-device',
  startDemo: vi.fn(),
}))

let signups: Record<string, unknown>[]
let demoEnabled: boolean
let emailsLeft: boolean

beforeEach(() => {
  signups = []
  demoEnabled = false
  emailsLeft = true
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/auth/demo')) {
      if (!demoEnabled) return new Response(null, { status: 404 })
      return new Response(JSON.stringify({ initialBalance: 1000, contacts: [] }), { headers: { 'Content-Type': 'application/json' } })
    }
    if (url.endsWith('/users')) {
      if (!emailsLeft) {
        return new Response(
          JSON.stringify({ status: 429, detail: "Today's email limit has been reached, so no code can be sent. Please try again tomorrow." }),
          { status: 429, headers: { 'Content-Type': 'application/problem+json' } },
        )
      }
      signups.push(JSON.parse(String(init?.body)))
    }
    return new Response(null, { status: 202 })
  }))
})

function renderSignup() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider>
        <MemoryRouter><SignupPage /></MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  )
  return userEvent.setup()
}

async function fillIn(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Full name'), 'Maria Silva')
  await user.type(screen.getByLabelText('CPF'), '52998224725')
  await user.type(screen.getByLabelText('Email'), 'maria@example.com')
  await user.type(screen.getByLabelText('Password'), 'a long passphrase')
  await user.type(screen.getByLabelText('Confirm password'), 'a long passphrase')
}

it('sends the sign-up only after the terms are accepted', async () => {
  const user = renderSignup()
  await user.type(screen.getByLabelText('Full name'), 'Maria Silva')
  await user.type(screen.getByLabelText('CPF'), '52998224725')
  await user.type(screen.getByLabelText('Email'), 'maria@example.com')
  await user.type(screen.getByLabelText('Password'), 'a long passphrase')
  await user.type(screen.getByLabelText('Confirm password'), 'a long passphrase')

  await user.click(screen.getByRole('button', { name: 'Create account' }))
  expect(await screen.findByText('Accept the terms to continue.')).toBeInTheDocument()
  expect(signups).toHaveLength(0)

  await user.click(screen.getByRole('checkbox'))
  await user.click(screen.getByRole('button', { name: 'Create account' }))
  await vi.waitFor(() => expect(signups).toHaveLength(1))
  expect(signups[0]).toMatchObject({ document: '52998224725', type: 'COMMON', acceptedTerms: true })
})

it('points to the demo account when today\'s emails are spent', async () => {
  demoEnabled = true
  emailsLeft = false
  const user = renderSignup()
  await fillIn(user)
  await user.click(screen.getByRole('checkbox'))

  await user.click(screen.getByRole('button', { name: 'Create account' }))

  expect(await screen.findByText(/Today's email limit has been reached.*The demo account above needs no email\./)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Try the demo, no sign-up' })).toBeInTheDocument()
})
