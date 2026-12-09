import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useIdempotencyKey } from '@paywallet/core'

const transfer = { payee: 42, value: 10 }

describe('useIdempotencyKey', () => {
  beforeEach(() => window.sessionStorage.clear())
  afterEach(() => vi.useRealTimers())

  it('keeps the key while the intent is retried', () => {
    const { result } = renderHook(() => useIdempotencyKey('transfer'))

    expect(result.current.keyFor(transfer)).toBe(result.current.keyFor({ ...transfer }))
  })

  it('gives a changed intent a new key', () => {
    const { result } = renderHook(() => useIdempotencyKey('transfer'))
    const first = result.current.keyFor(transfer)

    expect(result.current.keyFor({ ...transfer, value: 11 })).not.toBe(first)
  })

  it('gives the same intent a new key once the previous one succeeded', () => {
    const { result } = renderHook(() => useIdempotencyKey('transfer'))
    const first = result.current.keyFor(transfer)

    result.current.settle()

    expect(result.current.keyFor(transfer)).not.toBe(first)
  })

  it('keeps the key across a page reload', () => {
    const before = renderHook(() => useIdempotencyKey('transfer'))
    const first = before.result.current.keyFor(transfer)
    before.unmount()

    const after = renderHook(() => useIdempotencyKey('transfer'))

    expect(after.result.current.keyFor(transfer)).toBe(first)
  })

  it('does not share keys between scopes', () => {
    const { result } = renderHook(() => useIdempotencyKey('transfer'))
    const other = renderHook(() => useIdempotencyKey('pix-payment'))

    expect(other.result.current.keyFor(transfer)).not.toBe(result.current.keyFor(transfer))
  })

  it('stops reusing a pending key after an hour', () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => useIdempotencyKey('transfer'))
    const first = result.current.keyFor(transfer)

    vi.advanceTimersByTime(60 * 60 * 1000)

    expect(result.current.keyFor(transfer)).not.toBe(first)
  })

  it('stores a hash of the intent, not the intent', () => {
    const { result } = renderHook(() => useIdempotencyKey('pix-payment'))

    result.current.keyFor({ key: 'carol@mail.com', value: 10 })

    expect(window.sessionStorage.getItem('pw.idempotency.pix-payment')).not.toContain('carol')
  })
})
