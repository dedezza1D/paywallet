export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string,
  ) {
    super(`PayWallet API answered ${status}: ${detail}`)
  }
}

// The request may or may not have reached the API: a timeout, a dropped connection or a body cut short.
export class NoResponseError extends Error {}

export type HttpResponse<T> = { status: number; headers: Headers; body: T }

type RequestInit = { body?: unknown; headers?: Record<string, string> }

export class Http {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs: number,
  ) {}

  async request<T>(method: string, path: string, init: RequestInit = {}): Promise<HttpResponse<T>> {
    const headers: Record<string, string> = { Accept: 'application/json', ...init.headers }
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }
    let text: string
    let response: Response
    try {
      response = await fetch(this.baseUrl + path, {
        method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      text = await response.text()
    } catch (error) {
      throw new NoResponseError(`No response from the PayWallet API: ${(error as Error).message}`)
    }
    if (!response.ok) {
      throw new ApiError(response.status, detailOf(text))
    }
    return { status: response.status, headers: response.headers, body: (text ? JSON.parse(text) : undefined) as T }
  }

  async post<T>(path: string, body: unknown): Promise<T> {
    return (await this.request<T>('POST', path, { body })).body
  }

  async get<T>(path: string): Promise<T> {
    return (await this.request<T>('GET', path)).body
  }
}

function detailOf(text: string): string {
  try {
    const problem = JSON.parse(text) as { detail?: string; title?: string }
    return problem.detail ?? problem.title ?? text.slice(0, 200)
  } catch {
    return text.slice(0, 200)
  }
}
