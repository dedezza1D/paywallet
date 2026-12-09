import { readFileSync } from 'node:fs'
import { acceptedContent, inputRequired, McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod/v4'
import { ApiError } from './api/http.js'
import type { PayWalletApi } from './api/paywallet.js'
import type { Session } from './api/session.js'
import type { Config } from './config.js'
import type { IntentStore } from './intents/store.js'
import { centsFromApi, formatCents } from './money.js'
import { Payments, type Contact } from './payments.js'
import {
  BalanceOutput,
  ContactsInput,
  ContactsOutput,
  IntentIdInput,
  LookupInput,
  LookupOutput,
  PaymentOutcome,
  ProposeOutput,
  ProposePixInput,
  ProposeTransferInput,
  StatementInput,
  StatementOutput,
} from './schemas.js'

export type ServerDeps = {
  config: Config
  api: PayWalletApi
  session: Session
  store: IntentStore
  now?: () => number
}

const INSTRUCTIONS = `Tools for a PayWallet digital wallet in Brazilian reais (BRL).
Moving money takes two steps: propose_pix or propose_transfer creates a payment intent, and confirm_payment executes it
after the user approves it. Each intent carries its own idempotency key, so calling confirm_payment again with the same
intentId never pays twice.
- If confirm_payment returns UNKNOWN or IN_PROGRESS, call confirm_payment again with the same intentId. Never propose a
  new payment to retry one.
- If a proposal returns ALREADY_EXECUTED, tell the user the payment already went through. Set allowDuplicate only when
  the user explicitly asks for a second, separate payment.
- Amounts are decimal strings such as "25.50".`

const Approval = z.object({ approve: z.boolean() })

const approvalSchema = {
  type: 'object' as const,
  properties: {
    approve: { type: 'boolean' as const, title: 'Approve this payment', default: false },
  },
  required: ['approve'],
}

const money = (value: number) => formatCents(centsFromApi(value))

export function createServer(deps: ServerDeps): McpServer {
  const { config, api } = deps
  const server = new McpServer({ name: 'paywallet', version: '0.1.0' }, { instructions: INSTRUCTIONS })
  const contacts = contactSource(config, api)
  const payments = new Payments({ ...deps, contacts: async () => (await contacts()).list })

  server.registerTool(
    'get_balance',
    {
      title: 'Get balance',
      description: 'Wallet balance, daily limit and what this agent may still move.',
      outputSchema: BalanceOutput,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async () => {
      const [balance, limits] = await Promise.all([api.balance(), api.limits()])
      const spent = payments.spentThisSession(balance.userId)
      return {
        structuredContent: {
          balance: money(balance.balance),
          dailyLimit: money(limits.dailyLimit),
          usedToday: money(limits.usedToday),
          remainingToday: money(limits.remainingToday),
          agentCaps: {
            perOperation: formatCents(config.maxPerOperationCents),
            sessionRemaining: formatCents(Math.max(0, config.maxPerSessionCents - spent)),
          },
        },
      }
    },
  )

  server.registerTool(
    'list_statement',
    {
      title: 'List statement',
      description: 'Ledger entries of the wallet, newest first.',
      inputSchema: StatementInput,
      outputSchema: StatementOutput,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ page, size }) => {
      const statement = await api.statement(page ?? 0, size ?? 10)
      return {
        structuredContent: {
          entries: statement.content.map((e) => ({
            transactionId: e.transactionId,
            type: e.type,
            direction: e.direction,
            value: money(e.value),
            balanceAfter: money(e.balanceAfter),
            createdAt: e.createdAt,
          })),
          page: statement.number,
          totalPages: statement.totalPages,
        },
      }
    },
  )

  server.registerTool(
    'list_contacts',
    {
      title: 'List contacts',
      description: 'People the user pays, with their Pix key or PayWallet user id. Use it to resolve a name before proposing.',
      inputSchema: ContactsInput,
      outputSchema: ContactsOutput,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ query }) => {
      const { list, source } = await contacts()
      const wanted = query ? fold(query) : ''
      return {
        structuredContent: {
          source,
          contacts: list
            .filter((c) => fold(c.name).includes(wanted))
            .map((c) => ({ name: c.name, pixKey: c.pixKey, userId: c.userId })),
        },
      }
    },
  )

  server.registerTool(
    'lookup_pix_key',
    {
      title: 'Look up a Pix key',
      description: 'Who holds a Pix key, as the Pix directory reports it: name, masked document and institution.',
      inputSchema: LookupInput,
      outputSchema: LookupOutput,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ pixKey }) => {
      try {
        const owner = await api.lookupPixKey(pixKey)
        return {
          structuredContent: {
            found: true,
            keyType: owner.keyType,
            holderName: owner.name,
            maskedDocument: owner.document,
            institution: owner.institution,
          },
        }
      } catch (error) {
        if (error instanceof ApiError && [400, 404, 422].includes(error.status)) {
          return { structuredContent: { found: false, problem: error.detail } }
        }
        throw error
      }
    },
  )

  server.registerTool(
    'propose_pix',
    {
      title: 'Propose a Pix payment',
      description:
        'Prepares a Pix payment and returns an intentId. Moves no money. Proposing the same recipient and amount again ' +
        'returns the same intent instead of a new one.',
      inputSchema: ProposePixInput,
      outputSchema: ProposeOutput,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (input) => ({ structuredContent: await payments.proposePix(input) }),
  )

  server.registerTool(
    'propose_transfer',
    {
      title: 'Propose a transfer',
      description:
        'Prepares a transfer to another PayWallet user by user id and returns an intentId. Moves no money. Prefer ' +
        'propose_pix when the contact has a Pix key, because the Pix directory confirms the receiver name.',
      inputSchema: ProposeTransferInput,
      outputSchema: ProposeOutput,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (input) => ({ structuredContent: await payments.proposeTransfer(input) }),
  )

  server.registerTool(
    'confirm_payment',
    {
      title: 'Confirm a payment',
      description:
        'Asks the user to approve a proposed payment and executes it. Safe to call again with the same intentId: it ' +
        'reuses the intent idempotency key, so a retry returns the original result instead of paying twice.',
      inputSchema: IntentIdInput,
      outputSchema: PaymentOutcome,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async ({ intentId }, ctx) => {
      const step = payments.prepare(intentId)
      if (step.kind === 'done') {
        return { structuredContent: step.result }
      }
      if (step.kind === 'ready') {
        return { structuredContent: await payments.execute(intentId, config.confirmation === 'client-approval') }
      }
      // Keyed by intent, so an answer given for one payment can never approve another.
      const key = `approve_${intentId}`
      const responses = ctx.mcpReq.inputResponses
      if (!responses || !(key in responses)) {
        if (!clientMayElicit(server)) {
          return { structuredContent: payments.confirmationUnavailable(step.intent) }
        }
        return inputRequired({
          inputRequests: { [key]: inputRequired.elicit({ mode: 'form', message: step.message, requestedSchema: approvalSchema }) },
        })
      }
      if (acceptedContent(responses, key, Approval)?.approve !== true) {
        return { structuredContent: await payments.decline(intentId) }
      }
      return { structuredContent: await payments.execute(intentId, true) }
    },
  )

  server.registerTool(
    'get_payment_status',
    {
      title: 'Get payment status',
      description: 'Current state of a payment intent. Refreshes Pix payments still settling at another institution.',
      inputSchema: IntentIdInput,
      outputSchema: PaymentOutcome,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ intentId }) => ({ structuredContent: await payments.status(intentId) }),
  )

  return server
}

// Connections on protocol 2026-07-28 declare capabilities per request, and there the SDK refuses on its own.
function clientMayElicit(server: McpServer): boolean {
  const capabilities = server.server.getClientCapabilities()
  if (!capabilities) {
    return true
  }
  const elicitation = capabilities.elicitation as { form?: object; url?: object } | undefined
  return elicitation !== undefined && (elicitation.form !== undefined || elicitation.url === undefined)
}

type ContactList = { list: Contact[]; source: 'demo' | 'file' | 'none' }

const ContactFile = z.array(z.object({ name: z.string(), pixKey: z.string().optional(), userId: z.number().int().optional() }))

function contactSource(config: Config, api: PayWalletApi): () => Promise<ContactList> {
  let cached: Promise<ContactList> | null = null
  return () => {
    cached ??= (async (): Promise<ContactList> => {
      if (config.auth.mode === 'demo') {
        const list = await api.demoContacts()
        return { list: list.map((c) => ({ name: c.name, pixKey: c.pixKey, userId: c.id })), source: 'demo' }
      }
      if (config.contactsFile) {
        return { list: ContactFile.parse(JSON.parse(readFileSync(config.contactsFile, 'utf8'))), source: 'file' }
      }
      return { list: [], source: 'none' }
    })()
    cached.catch(() => {
      cached = null
    })
    return cached
  }
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
}
