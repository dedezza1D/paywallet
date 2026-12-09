import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { PaymentKind } from './fingerprint.js'

export type IntentStatus =
  | 'AWAITING_CONFIRMATION'
  | 'IN_FLIGHT'
  | 'EXECUTED'
  | 'PENDING_SETTLEMENT'
  | 'FAILED'
  | 'REJECTED'
  | 'DECLINED'
  | 'EXPIRED'

export type Recipient = {
  name: string
  verified: boolean
  maskedDocument?: string
  institution?: string
  pixKey?: string
  userId?: number
}

export type Receipt = {
  transactionId?: string
  endToEndId?: string
  value: string
  createdAt?: string
  settledAt?: string
}

export type Rejection = { code: string; message: string }

export type Intent = {
  intentId: string
  idempotencyKey: string
  fingerprint: string
  userId: number
  kind: PaymentKind
  amountCents: number
  recipient: Recipient
  description?: string
  duplicateOf?: string
  status: IntentStatus
  createdAt: number
  updatedAt: number
  approvedAt?: number
  executedAt?: number
  attempts: number
  // Set when an attempt got no definite answer: a later refusal before the idempotency check proves nothing.
  uncertain: boolean
  receipt?: Receipt
  rejection?: Rejection
}

export const PROPOSAL_TTL_MS = 10 * 60_000
const RETENTION_MS = 24 * 60 * 60_000

export class IntentStore {
  private readonly intents = new Map<string, Intent>()
  private readonly locks = new Map<string, Promise<unknown>>()

  constructor(
    private readonly file: string | null,
    private readonly now: () => number = Date.now,
  ) {
    this.load()
  }

  get(intentId: string): Intent | undefined {
    const intent = this.intents.get(intentId)
    return intent && this.expire(intent)
  }

  byFingerprint(fingerprint: string): Intent[] {
    return [...this.intents.values()]
      .filter((intent) => intent.fingerprint === fingerprint)
      .map((intent) => this.expire(intent))
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  all(): Intent[] {
    return [...this.intents.values()]
  }

  save(intent: Intent): void {
    intent.updatedAt = this.now()
    this.intents.set(intent.intentId, intent)
    this.persist()
  }

  // Serializes work on one key inside this process; across processes the API's own lock and UNIQUE key decide.
  async withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve()
    const run = previous.then(task)
    const tail = run.catch(() => undefined)
    this.locks.set(key, tail)
    try {
      return await run
    } finally {
      if (this.locks.get(key) === tail) {
        this.locks.delete(key)
      }
    }
  }

  private expire(intent: Intent): Intent {
    if (intent.status === 'AWAITING_CONFIRMATION' && this.now() - intent.createdAt > PROPOSAL_TTL_MS) {
      intent.status = 'EXPIRED'
      this.save(intent)
    }
    return intent
  }

  private load(): void {
    if (!this.file) {
      return
    }
    let saved: { intents?: Intent[] }
    try {
      saved = JSON.parse(readFileSync(this.file, 'utf8')) as { intents?: Intent[] }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error(`Ignoring unreadable state file ${this.file}: ${(error as Error).message}`)
      }
      return
    }
    const cutoff = this.now() - RETENTION_MS
    for (const intent of saved.intents ?? []) {
      if (intent.updatedAt >= cutoff) {
        this.intents.set(intent.intentId, intent)
      }
    }
  }

  private persist(): void {
    if (!this.file) {
      return
    }
    const cutoff = this.now() - RETENTION_MS
    const intents = [...this.intents.values()].filter((intent) => intent.updatedAt >= cutoff)
    mkdirSync(dirname(this.file), { recursive: true })
    const temporary = `${this.file}.${process.pid}.tmp`
    writeFileSync(temporary, JSON.stringify({ version: 1, intents }), { mode: 0o600 })
    renameSync(temporary, this.file)
  }
}
