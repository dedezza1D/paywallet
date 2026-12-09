import type { AuthConfig } from '../config.js'
import { ApiError, type Http } from './http.js'

type Tokens = { accessToken: string; refreshToken: string }
type Secrets = { email: string; password: string; pin: string }
type DemoSession = { tokens: Tokens; credentials: Secrets }

// Credentials and tokens stay in this object: no tool receives or returns them.
export class Session {
  private tokens: Tokens | null = null
  private secrets: Secrets | null = null
  private pending: Promise<void> | null = null

  constructor(
    private readonly http: Http,
    private readonly auth: AuthConfig,
  ) {}

  async accessToken(): Promise<string> {
    if (!this.tokens) {
      await this.once(() => this.signIn())
    }
    return this.tokens!.accessToken
  }

  async transactionPin(): Promise<string> {
    await this.accessToken()
    return this.secrets!.pin
  }

  async userId(): Promise<number> {
    return subjectOf(await this.accessToken())
  }

  // The API revokes the whole session when a refresh token is reused, so concurrent 401s share one refresh.
  async renew(refusedToken: string): Promise<void> {
    await this.once(async () => {
      if (this.tokens && this.tokens.accessToken !== refusedToken) {
        return
      }
      try {
        this.tokens = await this.http.post<Tokens>('/auth/refresh', { refreshToken: this.tokens?.refreshToken })
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 401) {
          throw error
        }
        await this.logIn()
      }
    })
  }

  private async once(task: () => Promise<void>): Promise<void> {
    while (this.pending) {
      await this.pending
    }
    this.pending = task().finally(() => {
      this.pending = null
    })
    await this.pending
  }

  private async signIn(): Promise<void> {
    if (this.tokens) {
      return
    }
    if (this.auth.mode === 'demo') {
      const demo = await this.http.post<DemoSession>('/auth/demo', {})
      this.secrets = demo.credentials
      this.tokens = demo.tokens
      return
    }
    this.secrets = { email: this.auth.email, password: this.auth.password, pin: this.auth.pin }
    await this.logIn()
  }

  private async logIn(): Promise<void> {
    const { email, password } = this.secrets!
    const response = await this.http.post<Partial<Tokens>>('/auth/login', { email, password })
    if (!response.accessToken || !response.refreshToken) {
      throw new Error('This account has two-factor authentication on, which the MCP server does not support')
    }
    this.tokens = { accessToken: response.accessToken, refreshToken: response.refreshToken }
  }
}

function subjectOf(jwt: string): number {
  const payload = jwt.split('.')[1] ?? ''
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { sub?: string }
  return Number(claims.sub)
}
