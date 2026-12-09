import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, expect, it, vi } from 'vitest'
import { AuthProvider } from '../auth/AuthContext'
import { LoginPage } from './auth'

const { startDemo } = vi.hoisted(() => ({ startDemo: vi.fn() }))

vi.mock('../api/session', () => ({
  accessToken: async () => null,
  refreshToken: () => null,
  refresh: async () => false,
  end: () => {},
  onEnd: () => () => {},
  claims: () => ({ userId: 1, type: 'COMMON', roles: [], expiresAt: Date.now() + 3_600_000 }),
  deviceId: () => 'test-device',
  startDemo,
}))

const demoSession = {
  tokens: { accessToken: 'a', tokenType: 'Bearer', expiresIn: 900, refreshToken: 'r', refreshExpiresIn: 2_592_000 },
  credentials: { email: 'visitor-0a1b2c3d@demo.invalid', password: 'generated-password', pin: '482915' },
}

let demoEnabled: boolean

beforeEach(() => {
  startDemo.mockClear()
  demoEnabled = true
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/auth/demo')) {
      if (!demoEnabled) return new Response(null, { status: 404 })
      return json(init?.method === 'POST' ? demoSession : { initialBalance: 1000, contacts: [] })
    }
    return json({})
  }))
})

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })

function renderLogin() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider>
        <MemoryRouter initialEntries={['/login']}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/" element={<p>Home page</p>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  )
  return userEvent.setup()
}

it('opens a demo account in one click', async () => {
  const user = renderLogin()

  await user.click(await screen.findByRole('button', { name: 'Try the demo, no sign-up' }))

  expect(await screen.findByText('Home page')).toBeInTheDocument()
  expect(startDemo).toHaveBeenCalledWith(demoSession)
})

it('shows no demo button outside the demo', async () => {
  demoEnabled = false
  renderLogin()

  await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/auth/demo', expect.anything()))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(screen.queryByRole('button', { name: 'Try the demo, no sign-up' })).not.toBeInTheDocument()
})

it('offers the demo before the email sign-in', async () => {
  renderLogin()

  const demo = await screen.findByRole('button', { name: 'Try the demo, no sign-up' })
  const signIn = screen.getByRole('button', { name: 'Sign in' })
  expect(demo.compareDocumentPosition(signIn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})
