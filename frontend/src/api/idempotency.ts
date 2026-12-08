import { useCallback, useRef } from 'react'
import { newIdempotencyKey } from './client'

const PREFIX = 'pw.idempotency.'
// Retries of an uncertain payment happen within minutes; an older pending key is more likely stale.
const TTL_MS = 60 * 60 * 1000

type Entry = { intent: string; key: string; createdAt: number }

/**
 * Keeps one Idempotency-Key per payment intent until the server accepts it, so a retry after a lost response or a
 * reload is replayed instead of paid twice. Only a hash of the intent is stored.
 */
export function useIdempotencyKey(scope: string) {
  const memory = useRef<Entry | null>(null)
  const slot = PREFIX + scope

  const keyFor = useCallback((intent: unknown): string => {
    const fingerprint = hash(JSON.stringify(intent))
    const current = read(slot) ?? memory.current
    if (current && current.intent === fingerprint && Date.now() - current.createdAt < TTL_MS) {
      memory.current = current
      return current.key
    }
    const entry = { intent: fingerprint, key: newIdempotencyKey(), createdAt: Date.now() }
    memory.current = entry
    write(slot, entry)
    return entry.key
  }, [slot])

  const settle = useCallback(() => {
    memory.current = null
    remove(slot)
  }, [slot])

  return { keyFor, settle }
}

function read(slot: string): Entry | null {
  try {
    const raw = window.sessionStorage.getItem(slot)
    return raw ? (JSON.parse(raw) as Entry) : null
  } catch {
    return null
  }
}

// Without storage the key still lives in memory for as long as the page is open.
function write(slot: string, entry: Entry) {
  try {
    window.sessionStorage.setItem(slot, JSON.stringify(entry))
  } catch {}
}

function remove(slot: string) {
  try {
    window.sessionStorage.removeItem(slot)
  } catch {}
}

// cyrb53: non-cryptographic, it only has to tell two intents apart.
function hash(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}
