import { describe, expect, it } from 'vitest'
import { loadConfig } from '../src/config.js'
import { normalizePixKey } from '../src/intents/fingerprint.js'
import { centsFromApi, formatCents, toApiValue, toCents } from '../src/money.js'

describe('money', () => {
  it.each([
    ['0.1', 10],
    ['25', 2500],
    ['25.5', 2550],
    ['25.05', 2505],
    ['999999999.99', 99_999_999_999],
  ])('reads %s as %d cents', (amount, cents) => {
    expect(toCents(amount)).toBe(cents)
  })

  it('formats cents and sends the same decimal to the API', () => {
    expect(formatCents(2505)).toBe('25.05')
    expect(toApiValue(1999)).toBe(19.99)
    expect(centsFromApi(0.29)).toBe(29)
  })
})

describe('Pix keys', () => {
  it.each([
    [' Caio@Contacts.Demo.Invalid ', 'caio@contacts.demo.invalid'],
    ['123.456.789-01', '12345678901'],
    ['12.ABC.345/01DE-35', '12ABC34501DE35'],
    ['+55 (11) 98765-4321', '+5511987654321'],
    ['3F2504E0-4F89-11D3-9A0C-0305E82C3301', '3f2504e0-4f89-11d3-9a0c-0305e82c3301'],
  ])('normalizes %s like the API', (raw, normalized) => {
    expect(normalizePixKey(raw)).toBe(normalized)
  })

  it.each([['1198765432'], ['not a key'], ['']])('rejects %s', (raw) => {
    expect(normalizePixKey(raw)).toBeNull()
  })
})

describe('configuration', () => {
  it('needs either the demo or a full set of credentials', () => {
    expect(() => loadConfig({ PAYWALLET_API_URL: 'http://localhost:8080' })).toThrow(/PAYWALLET_DEMO/)
    expect(loadConfig({ PAYWALLET_API_URL: 'http://localhost:8080/', PAYWALLET_DEMO: 'true' })).toMatchObject({
      apiUrl: 'http://localhost:8080',
      auth: { mode: 'demo' },
      maxPerOperationCents: 10_000,
      maxPerSessionCents: 30_000,
    })
  })
})
