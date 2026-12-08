import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, expect, it, vi } from 'vitest'
import { SignupPage } from './auth'

vi.mock('../api/session', () => ({
  accessToken: async () => null,
  refreshToken: () => null,
  refresh: async () => false,
  end: () => {},
  claims: () => null,
  deviceId: () => 'test-device',
}))

let signups: Record<string, unknown>[]

beforeEach(() => {
  signups = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/users')) signups.push(JSON.parse(String(init?.body)))
    return new Response(JSON.stringify({ id: 1 }), { status: 201, headers: { 'Content-Type': 'application/json' } })
  }))
})

it('sends the sign-up only after the terms are accepted', async () => {
  render(<MemoryRouter><SignupPage /></MemoryRouter>)
  const user = userEvent.setup()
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
