import { randomBytes, randomUUID } from 'node:crypto'
import { ApiError, NoResponseError } from './api/http.js'
import type { Paid, PayWalletApi, PixPayment, Transfer } from './api/paywallet.js'
import type { Session } from './api/session.js'
import type { Config } from './config.js'
import { fingerprint, normalizePixKey, type PaymentKind } from './intents/fingerprint.js'
import { PROPOSAL_TTL_MS, type Intent, type IntentStore, type Recipient, type Rejection } from './intents/store.js'
import { centsFromApi, formatBrl, formatCents, toApiValue, toCents } from './money.js'
import type { PaymentResult, ProposeResult } from './schemas.js'

const DUPLICATE_WINDOW_MS = 10 * 60_000

export type Contact = { name: string; pixKey?: string; userId?: number }

export type PaymentDeps = {
  config: Config
  api: PayWalletApi
  session: Session
  store: IntentStore
  contacts: () => Promise<Contact[]>
  now?: () => number
}

export type ConfirmStep =
  | { kind: 'done'; result: PaymentResult }
  | { kind: 'needs-approval'; intent: Intent; message: string }
  | { kind: 'ready' }

type Proposal = {
  kind: PaymentKind
  amount: string
  recipientKey: string
  description?: string
  allowDuplicate?: boolean
  resolve: () => Promise<Recipient | ProposeResult>
}

export class Payments {
  private readonly startedAt: number

  constructor(private readonly deps: PaymentDeps) {
    this.startedAt = this.now()
  }

  async proposePix(input: { pixKey: string; amount: string; description?: string; allowDuplicate?: boolean }) {
    const pixKey = normalizePixKey(input.pixKey)
    if (!pixKey) {
      return invalid('Unrecognized Pix key. Use a CPF, CNPJ, email, +55 phone or random key.')
    }
    return this.propose({
      kind: 'PIX',
      amount: input.amount,
      recipientKey: pixKey,
      description: input.description,
      allowDuplicate: input.allowDuplicate,
      resolve: async () => {
        try {
          const owner = await this.deps.api.lookupPixKey(pixKey)
          return {
            name: owner.name,
            verified: true,
            maskedDocument: owner.document,
            institution: owner.institution,
            pixKey,
          }
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) {
            return notFound('No account holds this Pix key. Check the key with the user.')
          }
          if (error instanceof ApiError && (error.status === 400 || error.status === 422)) {
            return invalid(error.detail)
          }
          throw error
        }
      },
    })
  }

  async proposeTransfer(input: { payeeUserId: number; amount: string; message?: string; allowDuplicate?: boolean }) {
    return this.propose({
      kind: 'TRANSFER',
      amount: input.amount,
      recipientKey: String(input.payeeUserId),
      description: input.message,
      allowDuplicate: input.allowDuplicate,
      resolve: async () => {
        if (input.payeeUserId === (await this.deps.session.userId())) {
          return invalid('The payee is the account holder; a transfer to yourself is not allowed.')
        }
        const contact = (await this.deps.contacts()).find((c) => c.userId === input.payeeUserId)
        return { name: contact?.name ?? `PayWallet user #${input.payeeUserId}`, verified: false, userId: input.payeeUserId }
      },
    })
  }

  prepare(intentId: string): ConfirmStep {
    const intent = this.deps.store.get(intentId)
    if (!intent) {
      return { kind: 'done', result: missing(intentId) }
    }
    if (intent.status === 'IN_FLIGHT') {
      return { kind: 'ready' }
    }
    if (intent.status !== 'AWAITING_CONFIRMATION') {
      return { kind: 'done', result: this.previous(intent) }
    }
    if (this.deps.config.confirmation === 'client-approval') {
      return { kind: 'ready' }
    }
    return { kind: 'needs-approval', intent, message: this.approvalMessage(intent) }
  }

  confirmationUnavailable(intent: Intent): PaymentResult {
    return {
      ...this.describe(intent),
      outcome: 'CONFIRMATION_UNAVAILABLE',
      safeToRetry: false,
      nextStep:
        'This client cannot ask the user to approve payments, so no money was moved. Tell the user to approve it ' +
        'in a client that supports MCP elicitation, or to start the server with PAYWALLET_MCP_CONFIRMATION=client-approval.',
    }
  }

  async decline(intentId: string): Promise<PaymentResult> {
    return this.deps.store.withLock(intentId, async () => {
      const intent = this.deps.store.get(intentId)
      if (!intent) {
        return missing(intentId)
      }
      if (intent.status !== 'AWAITING_CONFIRMATION') {
        return this.previous(intent)
      }
      intent.status = 'DECLINED'
      this.deps.store.save(intent)
      return this.describe(intent)
    })
  }

  // approved: the user accepted this intent in this call, through elicitation or the client's own tool approval.
  async execute(intentId: string, approved: boolean): Promise<PaymentResult> {
    return this.deps.store.withLock(intentId, async () => {
      const intent = this.deps.store.get(intentId)
      if (!intent) {
        return missing(intentId)
      }
      if (intent.status === 'AWAITING_CONFIRMATION') {
        if (!approved) {
          throw new Error(`Payment ${intentId} has not been approved by the user`)
        }
        const spent = this.spentThisSession(intent.userId)
        if (spent + intent.amountCents > this.deps.config.maxPerSessionCents) {
          return {
            ...this.describe(intent),
            outcome: 'CAP_EXCEEDED',
            safeToRetry: false,
            nextStep: `Approving this would exceed the session cap of ${formatBrl(this.deps.config.maxPerSessionCents)}. No money was moved.`,
          }
        }
        intent.status = 'IN_FLIGHT'
        intent.approvedAt = this.now()
        this.deps.store.save(intent)
      } else if (intent.status !== 'IN_FLIGHT') {
        return this.previous(intent)
      }
      return this.send(intent)
    })
  }

  async status(intentId: string): Promise<PaymentResult> {
    return this.deps.store.withLock(intentId, async () => {
      const intent = this.deps.store.get(intentId)
      if (!intent) {
        return missing(intentId)
      }
      if (intent.status === 'PENDING_SETTLEMENT' && intent.receipt?.endToEndId) {
        this.applyPix(intent, await this.deps.api.pixPayment(intent.receipt.endToEndId))
      }
      return this.describe(intent)
    })
  }

  spentThisSession(userId: number): number {
    return this.deps.store
      .all()
      .filter((i) => i.userId === userId && (i.approvedAt ?? 0) >= this.startedAt)
      .filter((i) => i.status === 'IN_FLIGHT' || i.status === 'EXECUTED' || i.status === 'PENDING_SETTLEMENT')
      .reduce((sum, i) => sum + i.amountCents, 0)
  }

  private async propose(p: Proposal): Promise<ProposeResult> {
    const cents = toCents(p.amount)
    if (cents <= 0) {
      return invalid('The amount must be at least 0.01.')
    }
    if (cents > this.deps.config.maxPerOperationCents) {
      return capExceeded(`${formatBrl(cents)} is above the per-payment cap of ${formatBrl(this.deps.config.maxPerOperationCents)} set for this agent.`)
    }
    const userId = await this.deps.session.userId()
    const print = fingerprint(userId, p.kind, p.recipientKey, cents)
    return this.deps.store.withLock(print, async () => {
      const existing = this.deps.store.byFingerprint(print)
      const open = existing.find((i) => i.status === 'AWAITING_CONFIRMATION' || i.status === 'IN_FLIGHT')
      if (open) {
        return this.proposal(open, 'ALREADY_PROPOSED')
      }
      const done = existing.find(
        (i) =>
          (i.status === 'EXECUTED' || i.status === 'PENDING_SETTLEMENT') &&
          this.now() - (i.executedAt ?? 0) < DUPLICATE_WINDOW_MS,
      )
      if (done && !p.allowDuplicate) {
        return this.proposal(done, 'ALREADY_EXECUTED')
      }
      if (this.spentThisSession(userId) + cents > this.deps.config.maxPerSessionCents) {
        return capExceeded(`This payment would exceed the session cap of ${formatBrl(this.deps.config.maxPerSessionCents)}.`)
      }
      const recipient = await p.resolve()
      if ('outcome' in recipient) {
        return recipient
      }
      const now = this.now()
      const intent: Intent = {
        intentId: `pi_${randomBytes(12).toString('hex')}`,
        idempotencyKey: `mcp-${randomUUID()}`,
        fingerprint: print,
        userId,
        kind: p.kind,
        amountCents: cents,
        recipient,
        description: p.description,
        duplicateOf: done?.intentId,
        status: 'AWAITING_CONFIRMATION',
        createdAt: now,
        updatedAt: now,
        attempts: 0,
        uncertain: false,
      }
      this.deps.store.save(intent)
      return this.proposal(intent, 'PROPOSED')
    })
  }

  private async send(intent: Intent): Promise<PaymentResult> {
    intent.attempts += 1
    this.deps.store.save(intent)
    const value = toApiValue(intent.amountCents)
    let replayed: boolean
    try {
      if (intent.kind === 'PIX') {
        const paid: Paid<PixPayment> = await this.deps.api.sendPix(intent.recipient.pixKey!, value, intent.description, intent.idempotencyKey)
        this.applyPix(intent, paid.body)
        replayed = paid.replayed
      } else {
        const paid: Paid<Transfer> = await this.deps.api.transfer(intent.recipient.userId!, value, intent.description, intent.idempotencyKey)
        this.applyTransfer(intent, paid.body)
        replayed = paid.replayed
      }
    } catch (error) {
      if (error instanceof NoResponseError || (error instanceof ApiError && (error.status >= 500 || error.status === 409))) {
        intent.uncertain = true
        this.deps.store.save(intent)
        return this.describe(intent, { outcome: error instanceof ApiError && error.status === 409 ? 'IN_PROGRESS' : 'UNKNOWN' })
      }
      if (!(error instanceof ApiError) || error.status === 401) {
        throw error
      }
      const rejection = classify(error)
      if (rejection.beforeIdempotencyCheck && intent.uncertain) {
        return {
          ...this.describe(intent),
          rejection: { code: rejection.code, message: rejection.message },
          nextStep:
            'An earlier attempt got no answer and may have gone through; this refusal does not prove otherwise. ' +
            'Check list_statement before telling the user, and call confirm_payment again with the same intentId once the problem is fixed.',
        }
      }
      intent.status = 'REJECTED'
      intent.rejection = { code: rejection.code, message: rejection.message }
      this.deps.store.save(intent)
      return this.describe(intent)
    }
    return this.describe(intent, replayed ? { replayed: true, replayedBy: 'paywallet-api' } : {})
  }

  private applyPix(intent: Intent, pix: PixPayment): void {
    intent.receipt = {
      endToEndId: pix.endToEndId,
      value: formatCents(centsFromApi(pix.value)),
      createdAt: pix.createdAt,
      settledAt: pix.settledAt ?? undefined,
    }
    if (pix.status === 'FAILED') {
      intent.status = 'FAILED'
      intent.rejection = { code: 'SETTLEMENT_FAILED', message: pix.failureReason ?? 'Refused by the receiving institution' }
    } else {
      intent.status = pix.status === 'PENDING' ? 'PENDING_SETTLEMENT' : 'EXECUTED'
    }
    intent.executedAt ??= this.now()
    this.deps.store.save(intent)
  }

  private applyTransfer(intent: Intent, transfer: Transfer): void {
    intent.receipt = {
      transactionId: transfer.transactionId,
      value: formatCents(centsFromApi(transfer.value)),
      createdAt: transfer.createdAt,
    }
    intent.status = 'EXECUTED'
    intent.executedAt ??= this.now()
    this.deps.store.save(intent)
  }

  private previous(intent: Intent): PaymentResult {
    const moved = intent.status === 'EXECUTED' || intent.status === 'PENDING_SETTLEMENT' || intent.status === 'FAILED'
    return this.describe(intent, moved ? { replayed: true, replayedBy: 'mcp-server' } : {})
  }

  private describe(intent: Intent, extra: Partial<PaymentResult> = {}): PaymentResult {
    const base = {
      intentId: intent.intentId,
      replayed: false,
      payment: paymentOf(intent),
      receipt: intent.receipt,
      rejection: intent.rejection,
    }
    const byStatus: Record<Intent['status'], Omit<PaymentResult, keyof typeof base | 'intentId'>> = {
      AWAITING_CONFIRMATION: {
        outcome: 'AWAITING_CONFIRMATION',
        moneyMoved: 'no',
        safeToRetry: true,
        nextStep: 'Call confirm_payment with this intentId to ask the user for approval.',
      },
      IN_FLIGHT: {
        outcome: 'UNKNOWN',
        moneyMoved: 'unknown',
        safeToRetry: true,
        nextStep:
          'The payment was sent but no definite answer came back. Call confirm_payment again with the same intentId: ' +
          'it reuses the same idempotency key and cannot pay twice. Never propose a new payment to retry.',
      },
      EXECUTED: {
        outcome: 'EXECUTED',
        moneyMoved: 'yes',
        safeToRetry: true,
        nextStep: 'Done. Tell the user the payment went through and share the receipt.',
      },
      PENDING_SETTLEMENT: {
        outcome: 'PENDING_SETTLEMENT',
        moneyMoved: 'yes',
        safeToRetry: true,
        nextStep: 'The money left the wallet and the receiving institution is settling it. Check later with get_payment_status.',
      },
      FAILED: {
        outcome: 'FAILED',
        moneyMoved: 'no',
        safeToRetry: false,
        nextStep: 'The receiving institution refused the Pix and the money was returned to the wallet.',
      },
      REJECTED: {
        outcome: 'REJECTED',
        moneyMoved: 'no',
        safeToRetry: false,
        nextStep: 'PayWallet refused the payment and no money was moved. Explain the reason to the user.',
      },
      DECLINED: {
        outcome: 'DECLINED_BY_USER',
        moneyMoved: 'no',
        safeToRetry: false,
        nextStep: 'The user declined this payment. Do not retry it unless the user asks again.',
      },
      EXPIRED: {
        outcome: 'EXPIRED',
        moneyMoved: 'no',
        safeToRetry: false,
        nextStep: 'This proposal expired before it was confirmed. Propose it again if the user still wants it.',
      },
    }
    if (extra.replayed && intent.status === 'EXECUTED') {
      extra = { ...extra, nextStep: 'This payment had already gone through; nothing was paid again. Share the receipt.' }
    }
    return { ...base, ...byStatus[intent.status], ...extra }
  }

  private proposal(intent: Intent, outcome: ProposeResult['outcome']): ProposeResult {
    const nextStep = {
      PROPOSED:
        'Tell the user who receives the money and how much, then call confirm_payment with this intentId. ' +
        'The user approves it there; do not ask them to repeat it in chat.',
      ALREADY_PROPOSED:
        intent.status === 'IN_FLIGHT'
          ? 'This exact payment was already approved and sent, but its outcome is not confirmed yet. Call confirm_payment ' +
            'with this intentId to finish it. Do not propose it again.'
          : 'This exact payment is already waiting for confirmation. Call confirm_payment with this intentId.',
      ALREADY_EXECUTED:
        'An identical payment was made moments ago. Tell the user it already went through instead of paying again. ' +
        'Only if the user explicitly asks for a second, separate payment, propose it again with allowDuplicate: true.',
    }[outcome as 'PROPOSED' | 'ALREADY_PROPOSED' | 'ALREADY_EXECUTED']
    const duplicate = intent.duplicateOf ? this.deps.store.get(intent.duplicateOf) : undefined
    return {
      outcome,
      intentId: intent.intentId,
      status: intent.status,
      payment: paymentOf(intent),
      duplicateOf:
        duplicate?.executedAt !== undefined
          ? { intentId: duplicate.intentId, executedAt: new Date(duplicate.executedAt).toISOString() }
          : undefined,
      expiresAt:
        intent.status === 'AWAITING_CONFIRMATION' ? new Date(intent.createdAt + PROPOSAL_TTL_MS).toISOString() : undefined,
      nextStep,
    }
  }

  private approvalMessage(intent: Intent): string {
    const r = intent.recipient
    const who =
      intent.kind === 'PIX'
        ? `Pix of ${formatBrl(intent.amountCents)} to ${r.name} (${r.maskedDocument}, ${r.institution}), key ${r.pixKey}.`
        : `Transfer of ${formatBrl(intent.amountCents)} to ${r.name}, PayWallet user #${r.userId}. ` +
          'PayWallet has not verified this name.'
    const lines = ['Approve this payment requested by the AI assistant?', who]
    if (intent.description) {
      lines.push(`Description: ${intent.description}`)
    }
    const duplicate = intent.duplicateOf ? this.deps.store.get(intent.duplicateOf) : undefined
    if (duplicate?.executedAt !== undefined) {
      const minutes = Math.max(1, Math.round((this.now() - duplicate.executedAt) / 60_000))
      lines.push(`Warning: an identical payment was made ${minutes} min ago. This would be a SECOND payment.`)
    }
    return lines.join('\n')
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }
}

function paymentOf(intent: Intent) {
  return {
    kind: intent.kind,
    amount: formatCents(intent.amountCents),
    recipient: intent.recipient,
    description: intent.description,
  }
}

function missing(intentId: string): PaymentResult {
  return {
    intentId,
    outcome: 'NOT_FOUND',
    moneyMoved: 'no',
    replayed: false,
    safeToRetry: false,
    nextStep: 'No payment has this intentId. Propose the payment first.',
  }
}

function invalid(problem: string): ProposeResult {
  return { outcome: 'INVALID', problem, nextStep: 'Fix the request with the user and propose again.' }
}

function notFound(problem: string): ProposeResult {
  return { outcome: 'RECIPIENT_NOT_FOUND', problem, nextStep: 'Ask the user to check who should receive the money.' }
}

function capExceeded(problem: string): ProposeResult {
  return {
    outcome: 'CAP_EXCEEDED',
    problem,
    nextStep: 'Tell the user this agent cannot move that much; they can pay it in the PayWallet app.',
  }
}

// Refusals raised before the API looks up the Idempotency-Key say nothing about an earlier attempt with the same key.
function classify(error: ApiError): Rejection & { beforeIdempotencyCheck: boolean } {
  const { status, detail } = error
  if (status === 428 || (status === 403 && /PIN/i.test(detail))) {
    return { code: 'PIN_REJECTED', message: detail, beforeIdempotencyCheck: true }
  }
  if (status === 429) {
    return { code: 'PIN_LOCKED', message: detail, beforeIdempotencyCheck: true }
  }
  if (status === 403 && /risk analysis/i.test(detail)) {
    return { code: 'FRAUD_DECLINED', message: detail, beforeIdempotencyCheck: false }
  }
  if (status === 403 && /authorization service/i.test(detail)) {
    return { code: 'AUTHORIZER_DENIED', message: detail, beforeIdempotencyCheck: false }
  }
  if (status === 404) {
    return { code: 'RECIPIENT_NOT_FOUND', message: detail, beforeIdempotencyCheck: false }
  }
  if (status === 422 && /insufficient funds/i.test(detail)) {
    return { code: 'INSUFFICIENT_FUNDS', message: detail, beforeIdempotencyCheck: false }
  }
  if (status === 422 && /daily/i.test(detail)) {
    return { code: 'DAILY_LIMIT', message: detail, beforeIdempotencyCheck: false }
  }
  return { code: 'OTHER', message: detail, beforeIdempotencyCheck: status === 400 || status === 403 }
}
