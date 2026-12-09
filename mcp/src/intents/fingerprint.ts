import { createHash } from 'node:crypto'

export type PaymentKind = 'PIX' | 'TRANSFER'

// The description is left out on purpose: a model retrying "pizza" as "Pizza 🍕" is still the same payment.
export function fingerprint(userId: number, kind: PaymentKind, recipient: string, amountCents: number): string {
  return createHash('sha256').update([userId, kind, recipient, amountCents].join('|')).digest('hex')
}

const FORMATS = {
  CPF: /^\d{11}$/,
  CNPJ: /^[0-9A-Z]{12}\d{2}$/,
  EMAIL: /^[^@\s]+@[^@\s]+\.[^@\s]+$/,
  PHONE: /^\+55\d{10,11}$/,
  EVP: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
}

// Mirrors PixKeyType.detect and normalize in the API, so two spellings of one key share a fingerprint.
export function normalizePixKey(raw: string): string | null {
  const value = raw.trim()
  let normalized: string
  let format: RegExp
  if (value.startsWith('+')) {
    normalized = value.replace(/[\s()-]/g, '')
    format = FORMATS.PHONE
  } else if (value.includes('@')) {
    normalized = value.toLowerCase()
    format = FORMATS.EMAIL
  } else if (FORMATS.EVP.test(value.toLowerCase())) {
    normalized = value.toLowerCase()
    format = FORMATS.EVP
  } else {
    normalized = value.replace(/[.\-/\s]/g, '').toUpperCase()
    format = FORMATS.CPF.test(normalized) ? FORMATS.CPF : FORMATS.CNPJ
  }
  return normalized.length <= 77 && format.test(normalized) ? normalized : null
}
