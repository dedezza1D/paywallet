import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { Http } from '../src/api/http.js'
import { PayWalletApi } from '../src/api/paywallet.js'
import { Session } from '../src/api/session.js'
import type { Config } from '../src/config.js'
import { IntentStore } from '../src/intents/store.js'
import { createServer } from '../src/server.js'
import type { FakeApi } from './fake-api.js'

type Answer = 'accept' | 'decline' | 'accept-unticked'

export type Harness = Awaited<ReturnType<typeof connect>>

// A real MCP client talks to the server over the in-memory transport, as Claude Code or the Inspector would.
export async function connect(
  api: FakeApi,
  options: { config?: Partial<Config>; elicitation?: boolean; now?: () => number; simulateLostResponse?: boolean } = {},
) {
  const config: Config = {
    apiUrl: api.url,
    auth: { mode: 'demo' },
    confirmation: 'elicitation',
    maxPerOperationCents: 10_000,
    maxPerSessionCents: 30_000,
    stateFile: null,
    contactsFile: null,
    simulateLostResponse: false,
    requestTimeoutMs: 2_000,
    ...options.config,
  }
  const http = new Http(config.apiUrl, config.requestTimeoutMs)
  const session = new Session(http, config.auth)
  const server = createServer({
    config,
    session,
    api: new PayWalletApi(http, session, { simulateLostResponse: options.simulateLostResponse }),
    store: new IntentStore(config.stateFile, options.now),
    now: options.now,
  })

  const elicitation = options.elicitation ?? true
  const client = new Client({ name: 'test-host', version: '1.0.0' }, elicitation ? { capabilities: { elicitation: { form: {} } } } : {})
  const state = { answer: 'accept' as Answer, prompts: [] as string[], texts: [] as string[] }
  if (elicitation) {
    client.setRequestHandler('elicitation/create', async (request) => {
      const message = (request.params as { message: string }).message
      state.prompts.push(message)
      if (state.answer === 'decline') {
        return { action: 'decline' }
      }
      return { action: 'accept', content: { approve: state.answer === 'accept' } }
    })
  }

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)

  async function raw(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args })
    for (const block of (result.content ?? []) as { type: string; text?: string }[]) {
      if (block.text) {
        state.texts.push(block.text)
      }
    }
    if (result.structuredContent) {
      state.texts.push(JSON.stringify(result.structuredContent))
    }
    return result
  }

  // Returns structuredContent, typed loosely on purpose: tests read fields as a model would.
  async function call(name: string, args: Record<string, unknown> = {}): Promise<Record<string, any>> {
    const result = await raw(name, args)
    if (result.isError) {
      throw new Error(`${name} failed: ${JSON.stringify(result.content)}`)
    }
    return result.structuredContent as Record<string, any>
  }

  return {
    client,
    call,
    raw,
    state,
    close: async () => {
      await client.close()
      await server.close()
    },
  }
}
