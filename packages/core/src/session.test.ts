import { beforeEach, expect, it, vi } from 'vitest'
import type { Platform } from './session'
import type { TokenResponse } from './types'

const saved = new Map<string, string>()
const platform: Platform = {
  baseUrl: '/api',
  store: {
    get: async (key) => saved.get(key) ?? null,
    set: async (key, value) => void saved.set(key, value),
    remove: async (key) => void saved.delete(key),
  },
  pendingKeys: null,
  deviceId: async () => 'test-device',
}

const encode = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
const tokens: TokenResponse = {
  accessToken: `${encode({ alg: 'RS256' })}.${encode({ sub: '7', user_type: 'COMMON', exp: Date.now() / 1000 + 900 })}.sig`,
  tokenType: 'Bearer',
  expiresIn: 900,
  refreshToken: 'refresh-1',
  refreshExpiresIn: 2_592_000,
}
const credentials = { email: 'visitor@demo.invalid', password: 'generated-password', pin: '482915' }

// A fresh module stands for the app starting again with only what the store kept.
async function launch() {
  vi.resetModules()
  const session = await import('./session')
  session.configure(platform)
  return session
}

beforeEach(() => saved.clear())

it('keeps a demo session across a restart', async () => {
  const before = await launch()
  before.startDemo({ tokens, credentials })
  expect(before.claims()?.userId).toBe(7)

  const after = await launch()
  expect(await after.restore()).toBe(true)
  expect(after.currentRefreshToken()).toBe('refresh-1')
  expect(after.demoCredentials()).toEqual(credentials)
})

it('forgets the session and the demo credentials once it ends', async () => {
  const before = await launch()
  before.startDemo({ tokens, credentials })
  before.end()

  const after = await launch()
  expect(await after.restore()).toBe(false)
  expect(after.demoCredentials()).toBeNull()
})
