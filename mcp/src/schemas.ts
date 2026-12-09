import * as z from 'zod/v4'
import { AMOUNT_PATTERN } from './money.js'

export const Amount = z
  .string()
  .regex(AMOUNT_PATTERN)
  .describe('Amount in BRL as a decimal string with at most two decimals, e.g. "25.50". Never a number.')

const Money = z.string().describe('Amount in BRL as a decimal string, e.g. "975.00"')

export const BalanceOutput = z.object({
  balance: Money,
  dailyLimit: Money,
  usedToday: Money,
  remainingToday: Money,
  agentCaps: z.object({
    perOperation: Money,
    sessionRemaining: Money,
  }),
})

export const StatementInput = z.object({
  page: z.number().int().min(0).optional().describe('Zero-based page, newest first. Default 0.'),
  size: z.number().int().min(1).max(50).optional().describe('Entries per page, 1 to 50. Default 10.'),
})

export const StatementOutput = z.object({
  entries: z.array(
    z.object({
      transactionId: z.string(),
      type: z.string(),
      direction: z.enum(['DEBIT', 'CREDIT']),
      value: Money,
      balanceAfter: Money,
      createdAt: z.string(),
    }),
  ),
  page: z.number().int(),
  totalPages: z.number().int(),
})

export const ContactsInput = z.object({
  query: z.string().max(100).optional().describe('Part of the contact name; omit to list every contact.'),
})

export const ContactsOutput = z.object({
  contacts: z.array(z.object({ name: z.string(), pixKey: z.string().optional(), userId: z.number().int().optional() })),
  source: z.enum(['demo', 'file', 'none']),
})

export const LookupInput = z.object({ pixKey: z.string().min(1).max(100) })

export const LookupOutput = z.object({
  found: z.boolean(),
  keyType: z.string().optional(),
  holderName: z.string().optional(),
  maskedDocument: z.string().optional(),
  institution: z.string().optional(),
  problem: z.string().optional(),
})

export const ProposePixInput = z.object({
  pixKey: z.string().min(1).max(100).describe('Pix key: CPF, CNPJ, email, +55 phone or random key'),
  amount: Amount,
  description: z.string().max(140).optional(),
  allowDuplicate: z
    .boolean()
    .optional()
    .describe('Only when the user explicitly asks for a second, separate payment identical to a recent one.'),
})

export const ProposeTransferInput = z.object({
  payeeUserId: z.number().int().positive().describe('PayWallet user id of the payee, from list_contacts'),
  amount: Amount,
  message: z.string().max(140).optional(),
  allowDuplicate: z
    .boolean()
    .optional()
    .describe('Only when the user explicitly asks for a second, separate payment identical to a recent one.'),
})

export const IntentIdInput = z.object({ intentId: z.string().min(1).max(64) })

const Payment = z.object({
  kind: z.enum(['PIX', 'TRANSFER']),
  amount: Money,
  recipient: z.object({
    name: z.string(),
    verified: z.boolean().describe('Whether PayWallet confirmed the name, rather than a local contact list'),
    maskedDocument: z.string().optional(),
    institution: z.string().optional(),
    pixKey: z.string().optional(),
    userId: z.number().int().optional(),
  }),
  description: z.string().optional(),
})

const IntentStatus = z.enum([
  'AWAITING_CONFIRMATION',
  'IN_FLIGHT',
  'EXECUTED',
  'PENDING_SETTLEMENT',
  'FAILED',
  'REJECTED',
  'DECLINED',
  'EXPIRED',
])

export const ProposeOutput = z.object({
  outcome: z.enum(['PROPOSED', 'ALREADY_PROPOSED', 'ALREADY_EXECUTED', 'CAP_EXCEEDED', 'RECIPIENT_NOT_FOUND', 'INVALID']),
  intentId: z.string().optional(),
  status: IntentStatus.optional(),
  payment: Payment.optional(),
  duplicateOf: z.object({ intentId: z.string(), executedAt: z.string() }).optional(),
  expiresAt: z.string().optional(),
  problem: z.string().optional(),
  nextStep: z.string(),
})

export const PaymentOutcome = z.object({
  intentId: z.string(),
  outcome: z.enum([
    'AWAITING_CONFIRMATION',
    'EXECUTED',
    'PENDING_SETTLEMENT',
    'FAILED',
    'IN_PROGRESS',
    'UNKNOWN',
    'DECLINED_BY_USER',
    'CONFIRMATION_UNAVAILABLE',
    'CAP_EXCEEDED',
    'REJECTED',
    'EXPIRED',
    'NOT_FOUND',
  ]),
  moneyMoved: z.enum(['yes', 'no', 'unknown']),
  replayed: z.boolean().describe('True when this call returned an earlier result and moved no money'),
  replayedBy: z.enum(['mcp-server', 'paywallet-api']).optional(),
  safeToRetry: z.boolean().describe('Calling confirm_payment again with the same intentId cannot pay twice'),
  payment: Payment.optional(),
  receipt: z
    .object({
      transactionId: z.string().optional(),
      endToEndId: z.string().optional(),
      value: Money,
      createdAt: z.string().optional(),
      settledAt: z.string().optional(),
    })
    .optional(),
  rejection: z.object({ code: z.string(), message: z.string() }).optional(),
  nextStep: z.string(),
})

export type ProposeResult = z.infer<typeof ProposeOutput>
export type PaymentResult = z.infer<typeof PaymentOutcome>
