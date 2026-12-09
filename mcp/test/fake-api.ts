import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

// Follows the API's idempotency contract: keys scoped per payer, 201 once, then 200 with Idempotent-Replayed,
// 422 for a key reused with another payload and 409 while the same key is in progress.

export const DEMO = {
  userId: 10,
  email: 'visitor-7f3a@demo.invalid',
  password: 'Fake-Password-9d2c41',
  pin: '482915',
}

const CONTACTS = [
  { id: 1, name: 'Bia Moreira', pixKey: 'bia@contacts.demo.invalid' },
  { id: 2, name: 'Caio Ramos', pixKey: 'caio@contacts.demo.invalid' },
  { id: 3, name: 'Café da Esquina', pixKey: 'cafe@contacts.demo.invalid' },
]

type Movement = { kind: 'pix' | 'p2p'; payee: string; cents: number; response: Record<string, unknown> }

export class FakeApi {
  balanceCents = 100_000
  readonly movements: Movement[] = []
  readonly issuedTokens: string[] = []
  paymentPosts = 0
  refreshCalls = 0
  dropNextPaymentAfterCommit = false
  conflictNextPayment = false
  failNextPayment: { status: number; detail: string } | null = null

  private readonly ledger = new Map<string, Movement>()
  private readonly pix = new Map<string, Record<string, unknown>>()
  private readonly accessTokens = new Set<string>()
  private readonly refreshTokens = new Set<string>()
  private server: Server | null = null
  private sequence = 0
  url = ''

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      void this.handle(req, res).catch((error: Error) => send(res, 500, { detail: error.message }))
    })
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve))
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
    return this
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections()
    await new Promise<void>((resolve) => this.server?.close(() => resolve()))
  }

  expireAccessTokens(): void {
    this.accessTokens.clear()
  }

  settlePix(endToEndId: string, status: 'COMPLETED' | 'FAILED'): void {
    const payment = this.pix.get(endToEndId)!
    payment.status = status
    payment.settledAt = new Date().toISOString()
    if (status === 'FAILED') {
      payment.failureReason = 'Receiver account closed'
      this.balanceCents += Math.round((payment.value as number) * 100)
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url!, 'http://fake')
    const route = `${req.method} ${url.pathname}`
    const body = await readJson(req)

    if (route === 'POST /auth/demo') {
      return send(res, 200, { tokens: this.issueTokens(), credentials: DEMO })
    }
    if (route === 'GET /auth/demo') {
      return send(res, 200, { initialBalance: 1000, contacts: CONTACTS })
    }
    if (route === 'POST /auth/login') {
      return body.email === DEMO.email && body.password === DEMO.password
        ? send(res, 200, this.issueTokens())
        : send(res, 401, { detail: 'Invalid email or password' })
    }
    if (route === 'POST /auth/refresh') {
      this.refreshCalls++
      if (!this.refreshTokens.delete(body.refreshToken as string)) {
        return send(res, 401, { detail: 'Invalid or expired session. Please log in again.' })
      }
      return send(res, 200, this.issueTokens())
    }

    const token = req.headers.authorization?.replace(/^Bearer /, '')
    if (!token || !this.accessTokens.has(token)) {
      return send(res, 401, { detail: 'Unauthorized' })
    }

    if (route === `GET /users/${DEMO.userId}/balance`) {
      return send(res, 200, { userId: DEMO.userId, accountId: 'acc-10', balance: this.balanceCents / 100 })
    }
    if (route === `GET /users/${DEMO.userId}/limits`) {
      const used = this.movements.reduce((sum, m) => sum + m.cents, 0)
      return send(res, 200, { dailyLimit: 5000, usedToday: used / 100, remainingToday: (500_000 - used) / 100 })
    }
    if (route === `GET /users/${DEMO.userId}/statement`) {
      const content = this.movements.map((m, i) => ({
        transactionId: `tx-${i}`,
        type: m.kind === 'pix' ? 'PIX_INTERNAL' : 'P2P_TRANSFER',
        direction: 'DEBIT',
        value: m.cents / 100,
        balanceAfter: 0,
        createdAt: new Date().toISOString(),
      }))
      return send(res, 200, { content: content.reverse(), number: 0, totalPages: 1, totalElements: content.length })
    }
    if (route === 'GET /pix/keys/lookup') {
      const key = url.searchParams.get('key') ?? ''
      const contact = CONTACTS.find((c) => c.pixKey === key)
      if (key.startsWith('ext')) {
        return send(res, 200, { keyType: 'EMAIL', name: 'External Receiver', document: '***.111.222-**', institution: 'Other Bank' })
      }
      return contact
        ? send(res, 200, { keyType: 'EMAIL', name: contact.name, document: '***.456.789-**', institution: 'PayWallet' })
        : send(res, 404, { detail: 'Pix key not found' })
    }
    if (route === 'POST /pix/payments') {
      return this.pay(req, res, 'pix', String(body.key), body)
    }
    if (route === 'POST /transfer') {
      return this.pay(req, res, 'p2p', String(body.payee), body)
    }
    if (req.method === 'GET' && url.pathname.startsWith('/pix/payments/')) {
      const payment = this.pix.get(decodeURIComponent(url.pathname.slice('/pix/payments/'.length)))
      return payment ? send(res, 200, payment) : send(res, 404, { detail: 'Not found' })
    }
    return send(res, 404, { detail: `No route ${route}` })
  }

  private pay(req: IncomingMessage, res: ServerResponse, kind: 'pix' | 'p2p', payee: string, body: Record<string, unknown>) {
    const pin = req.headers['x-transaction-pin']
    if (!pin) {
      return send(res, 428, { detail: 'Transaction PIN required' })
    }
    if (pin !== DEMO.pin) {
      return send(res, 403, { detail: 'Invalid transaction PIN' })
    }
    const key = req.headers['idempotency-key']
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(key)) {
      return send(res, 400, { detail: 'Invalid request' })
    }
    this.paymentPosts++
    if (this.failNextPayment) {
      const failure = this.failNextPayment
      this.failNextPayment = null
      return send(res, failure.status, { detail: failure.detail })
    }
    const cents = Math.round((body.value as number) * 100)
    const scoped = `${kind}:${DEMO.userId}:${key}`
    const previous = this.ledger.get(scoped)
    if (previous) {
      if (previous.payee !== payee || previous.cents !== cents) {
        return send(res, 422, { detail: 'Idempotency-Key already used for a different payment' })
      }
      return send(res, 200, previous.response, { 'Idempotent-Replayed': 'true' })
    }
    if (this.conflictNextPayment) {
      this.conflictNextPayment = false
      return send(res, 409, { detail: 'A payment with this Idempotency-Key is already in progress' })
    }
    if (cents > this.balanceCents) {
      return send(res, 422, { detail: 'Insufficient funds' })
    }
    this.balanceCents -= cents
    const now = new Date().toISOString()
    let response: Record<string, unknown>
    if (kind === 'pix') {
      const external = payee.startsWith('ext')
      const contact = CONTACTS.find((c) => c.pixKey === payee)
      response = {
        endToEndId: `E12345678${String(++this.sequence).padStart(23, '0')}`,
        direction: 'OUT',
        scope: external ? 'EXTERNAL' : 'INTERNAL',
        status: external ? 'PENDING' : 'COMPLETED',
        value: cents / 100,
        counterpartyName: contact?.name ?? 'External Receiver',
        description: body.description ?? null,
        failureReason: null,
        createdAt: now,
        settledAt: external ? null : now,
      }
      this.pix.set(response.endToEndId as string, response)
    } else {
      response = { transactionId: randomUUID(), payer: DEMO.userId, payee: Number(payee), value: cents / 100, createdAt: now }
    }
    const movement = { kind, payee, cents, response }
    this.ledger.set(scoped, movement)
    this.movements.push(movement)
    if (this.dropNextPaymentAfterCommit) {
      this.dropNextPaymentAfterCommit = false
      req.socket.destroy()
      return
    }
    return send(res, 201, response)
  }

  private issueTokens() {
    const n = ++this.sequence
    const claims = Buffer.from(JSON.stringify({ sub: String(DEMO.userId), n })).toString('base64url')
    const accessToken = `eyJhbGciOiJub25lIn0.${claims}.sig${n}`
    const refreshToken = `refresh-${randomUUID()}`
    this.accessTokens.add(accessToken)
    this.refreshTokens.add(refreshToken)
    this.issuedTokens.push(accessToken, refreshToken)
    return { accessToken, tokenType: 'Bearer', expiresIn: 900, refreshToken, refreshExpiresIn: 86400 }
  }
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(chunk as Buffer)
  }
  return chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>) : {}
}
