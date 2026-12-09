import { homedir } from 'node:os'
import { join } from 'node:path'
import * as z from 'zod/v4'
import { AMOUNT_PATTERN, toCents } from './money.js'

export type AuthConfig =
  | { mode: 'demo' }
  | { mode: 'account'; email: string; password: string; pin: string }

export type Config = {
  apiUrl: string
  auth: AuthConfig
  confirmation: 'elicitation' | 'client-approval'
  maxPerOperationCents: number
  maxPerSessionCents: number
  stateFile: string | null
  contactsFile: string | null
  simulateLostResponse: boolean
  requestTimeoutMs: number
}

const amount = z.string().regex(AMOUNT_PATTERN)

const Env = z.object({
  PAYWALLET_API_URL: z.url(),
  PAYWALLET_DEMO: z.enum(['true', 'false']).default('false'),
  PAYWALLET_EMAIL: z.string().optional(),
  PAYWALLET_PASSWORD: z.string().optional(),
  PAYWALLET_PIN: z.string().regex(/^\d{6}$/).optional(),
  PAYWALLET_CONTACTS_FILE: z.string().optional(),
  PAYWALLET_MCP_CONFIRMATION: z.enum(['elicitation', 'client-approval']).default('elicitation'),
  PAYWALLET_MCP_MAX_PER_OPERATION: amount.default('100.00'),
  PAYWALLET_MCP_MAX_PER_SESSION: amount.default('300.00'),
  PAYWALLET_MCP_STATE_FILE: z.string().default(join(homedir(), '.paywallet-mcp', 'state.json')),
  PAYWALLET_MCP_SIMULATE_LOST_RESPONSE: z.enum(['once', 'off']).default('off'),
  PAYWALLET_MCP_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15000),
})

export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = Env.safeParse(env)
  if (!parsed.success) {
    throw new Error(`Invalid configuration: ${z.prettifyError(parsed.error)}`)
  }
  const e = parsed.data
  let auth: AuthConfig
  if (e.PAYWALLET_DEMO === 'true') {
    auth = { mode: 'demo' }
  } else if (e.PAYWALLET_EMAIL && e.PAYWALLET_PASSWORD && e.PAYWALLET_PIN) {
    auth = { mode: 'account', email: e.PAYWALLET_EMAIL, password: e.PAYWALLET_PASSWORD, pin: e.PAYWALLET_PIN }
  } else {
    throw new Error('Set PAYWALLET_DEMO=true, or PAYWALLET_EMAIL, PAYWALLET_PASSWORD and PAYWALLET_PIN')
  }
  return {
    apiUrl: e.PAYWALLET_API_URL.replace(/\/+$/, ''),
    auth,
    confirmation: e.PAYWALLET_MCP_CONFIRMATION,
    maxPerOperationCents: toCents(e.PAYWALLET_MCP_MAX_PER_OPERATION),
    maxPerSessionCents: toCents(e.PAYWALLET_MCP_MAX_PER_SESSION),
    stateFile: e.PAYWALLET_MCP_STATE_FILE === 'off' ? null : e.PAYWALLET_MCP_STATE_FILE,
    contactsFile: e.PAYWALLET_CONTACTS_FILE ?? null,
    simulateLostResponse: e.PAYWALLET_MCP_SIMULATE_LOST_RESPONSE === 'once',
    requestTimeoutMs: e.PAYWALLET_MCP_TIMEOUT_MS,
  }
}
