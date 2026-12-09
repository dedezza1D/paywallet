export const AMOUNT_PATTERN = /^\d{1,9}(\.\d{1,2})?$/

export function toCents(amount: string): number {
  if (!AMOUNT_PATTERN.test(amount)) {
    throw new Error(`Invalid amount: ${amount}`)
  }
  const [units = '0', fraction = ''] = amount.split('.')
  return Number(units) * 100 + Number(fraction.padEnd(2, '0'))
}

export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents)
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}

// The API serializes BigDecimal as a JSON number; wallet amounts stay far below 2^53 cents.
export function centsFromApi(value: number): number {
  return Math.round(value * 100)
}

// Two-decimal values round-trip exactly through a JS number, so the API receives the same decimal.
export function toApiValue(cents: number): number {
  return Number(formatCents(cents))
}

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })

export function formatBrl(cents: number): string {
  return brl.format(cents / 100)
}
