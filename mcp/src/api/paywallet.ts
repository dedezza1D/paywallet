import { ApiError, NoResponseError, type Http, type HttpResponse } from './http.js'
import type { Session } from './session.js'

export type Balance = { userId: number; balance: number }
export type Limits = { dailyLimit: number; usedToday: number; remainingToday: number }
export type StatementEntry = {
  transactionId: string
  type: string
  direction: 'DEBIT' | 'CREDIT'
  value: number
  balanceAfter: number
  createdAt: string
}
export type Page<T> = { content: T[]; number: number; totalPages: number; totalElements: number }
export type KeyOwner = { keyType: string; name: string; document: string; institution: string }
export type DemoContact = { id: number; name: string; pixKey: string }
export type PixPayment = {
  endToEndId: string
  status: 'PENDING' | 'COMPLETED' | 'FAILED'
  value: number
  counterpartyName: string
  failureReason: string | null
  createdAt: string
  settledAt: string | null
}
export type Transfer = { transactionId: string; payer: number; payee: number; value: number; createdAt: string }
export type Paid<T> = { body: T; replayed: boolean }

export class PayWalletApi {
  private loseNextPaymentResponse: boolean

  constructor(
    private readonly http: Http,
    private readonly session: Session,
    options: { simulateLostResponse?: boolean } = {},
  ) {
    this.loseNextPaymentResponse = options.simulateLostResponse ?? false
  }

  async balance(): Promise<Balance> {
    return (await this.authorized<Balance>('GET', `/users/${await this.session.userId()}/balance`)).body
  }

  async limits(): Promise<Limits> {
    return (await this.authorized<Limits>('GET', `/users/${await this.session.userId()}/limits`)).body
  }

  async statement(page: number, size: number): Promise<Page<StatementEntry>> {
    const path = `/users/${await this.session.userId()}/statement?page=${page}&size=${size}`
    return (await this.authorized<Page<StatementEntry>>('GET', path)).body
  }

  async lookupPixKey(key: string): Promise<KeyOwner> {
    return (await this.authorized<KeyOwner>('GET', `/pix/keys/lookup?key=${encodeURIComponent(key)}`)).body
  }

  async pixPayment(endToEndId: string): Promise<PixPayment> {
    return (await this.authorized<PixPayment>('GET', `/pix/payments/${encodeURIComponent(endToEndId)}`)).body
  }

  async demoContacts(): Promise<DemoContact[]> {
    return (await this.http.get<{ contacts: DemoContact[] }>('/auth/demo')).contacts
  }

  async sendPix(key: string, value: number, description: string | undefined, idempotencyKey: string) {
    return this.pay<PixPayment>('/pix/payments', { key, value, description }, idempotencyKey)
  }

  async transfer(payee: number, value: number, message: string | undefined, idempotencyKey: string) {
    return this.pay<Transfer>('/transfer', { payee, value, message }, idempotencyKey)
  }

  private async pay<T>(path: string, body: unknown, idempotencyKey: string): Promise<Paid<T>> {
    const headers = { 'Idempotency-Key': idempotencyKey, 'X-Transaction-Pin': await this.session.transactionPin() }
    const response = await this.authorized<T>('POST', path, { body, headers })
    if (this.loseNextPaymentResponse) {
      this.loseNextPaymentResponse = false
      throw new NoResponseError('Simulated lost response after the API answered (PAYWALLET_MCP_SIMULATE_LOST_RESPONSE)')
    }
    return { body: response.body, replayed: response.headers.get('Idempotent-Replayed') === 'true' }
  }

  private async authorized<T>(
    method: string,
    path: string,
    init: { body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<HttpResponse<T>> {
    const token = await this.session.accessToken()
    try {
      return await this.http.request<T>(method, path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } })
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) {
        throw error
      }
      await this.session.renew(token)
      const renewed = await this.session.accessToken()
      return this.http.request<T>(method, path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${renewed}` } })
    }
  }
}
