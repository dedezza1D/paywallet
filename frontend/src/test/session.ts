import type { TokenResponse } from '@paywallet/core'

const encode = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '')

// The API is stubbed in these tests, so nothing checks the signature.
export function testTokens(userId = 1): TokenResponse {
  const claims = { sub: String(userId), user_type: 'COMMON', roles: [], exp: Math.floor(Date.now() / 1000) + 3600 }
  return {
    accessToken: `${encode({ alg: 'none' })}.${encode(claims)}.`,
    tokenType: 'Bearer',
    expiresIn: 3600,
    refreshToken: 'test-refresh',
    refreshExpiresIn: 2_592_000,
  }
}
