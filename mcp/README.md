# PayWallet MCP server

An [MCP](https://modelcontextprotocol.io) server that lets an AI agent check a PayWallet balance and statement and
send Pix payments and transfers through the public REST API. It is a plain API client: no database access, and every
money rule still lives in the API.

The hard part of letting a model move money is retries. A model that loses a response, hits a timeout or simply
believes a payment failed calls the tool again. The API already refuses to pay twice for the same `Idempotency-Key`,
but a model does not keep keys between calls. This server keeps them for it, the same way the web app keeps one key
per payment intent.

## How a payment works

1. `propose_pix` or `propose_transfer` creates a **payment intent** with its own idempotency key and returns an
   `intentId`. No money moves. The receiver name comes from the Pix directory, not from the model.
2. `confirm_payment` asks the user to approve the intent through MCP elicitation, then sends it with the intent's key.

Calling either step again is safe:

- Proposing the same recipient and amount again returns the existing intent (`ALREADY_PROPOSED`), even if the model
  rewrote the description. If an identical payment went through in the last 10 minutes, the answer is
  `ALREADY_EXECUTED`; a second payment needs `allowDuplicate: true`, and the approval form warns the user.
- Confirming again returns the original receipt with `replayed: true`. When the first attempt got no answer
  (`UNKNOWN`), the retry resends the same key and the API replays its original result instead of paying again. A
  retry of an approved intent does not ask the user twice.
- Intents are kept in a state file (24 hours), so this also holds when the server restarts in the middle of a
  payment. The file holds intents and keys, never credentials.

Every tool declares an output schema. Results carry a typed `outcome`, `moneyMoved` (`yes`, `no` or `unknown`) and
`safeToRetry`, so the agent decides from fields rather than from prose.

## Tools

| Tool | Moves money | What it does |
|---|---|---|
| `get_balance` | no | Balance, daily limit and the agent caps left |
| `list_statement` | no | Ledger entries, newest first |
| `list_contacts` | no | Contacts with Pix key or user id (the demo's contacts, or `PAYWALLET_CONTACTS_FILE`) |
| `lookup_pix_key` | no | Holder name, masked document and institution of a Pix key |
| `propose_pix` | no | Payment intent for a Pix by key |
| `propose_transfer` | no | Payment intent for a transfer to a PayWallet user id |
| `confirm_payment` | yes | Asks the user to approve, then executes; idempotent |
| `get_payment_status` | no | State of an intent; refreshes a Pix still settling |

## Credentials and limits

The server signs in and attaches the access token and the transaction PIN itself. No tool accepts or returns a
password, PIN or token. Those values stay in the server's memory. The caps below come on top of the API's daily limit
and risk analysis. They protect against the model, not against someone who controls the machine running the server.

| Variable | Default | Meaning |
|---|---|---|
| `PAYWALLET_API_URL` | required | API root, e.g. `https://paywallet-demo.duckdns.org/api` or `http://localhost:8080` |
| `PAYWALLET_DEMO` | `false` | `true` opens a throwaway demo account on start (only where the demo is enabled) |
| `PAYWALLET_EMAIL`, `PAYWALLET_PASSWORD`, `PAYWALLET_PIN` | | Account to use when not in demo mode. Accounts with 2FA are not supported |
| `PAYWALLET_CONTACTS_FILE` | | JSON list of `{ "name", "pixKey" or "userId" }` for `list_contacts` outside the demo |
| `PAYWALLET_MCP_CONFIRMATION` | `elicitation` | `client-approval` skips elicitation and relies on the client asking before each tool call |
| `PAYWALLET_MCP_MAX_PER_OPERATION` | `100.00` | Largest single payment the agent may propose |
| `PAYWALLET_MCP_MAX_PER_SESSION` | `300.00` | Total the agent may move while the server runs |
| `PAYWALLET_MCP_STATE_FILE` | `~/.paywallet-mcp/state.json` | Where intents are kept; `off` keeps them in memory only |
| `PAYWALLET_MCP_SIMULATE_LOST_RESPONSE` | `off` | `once` drops the first payment response after the API answers, to demonstrate a retry |
| `PAYWALLET_MCP_TIMEOUT_MS` | `15000` | Timeout of each API call |

Without elicitation support in the client, `confirm_payment` answers `CONFIRMATION_UNAVAILABLE` and moves nothing. With
`client-approval`, keep the client asking for `confirm_payment` every time instead of allowing it permanently.

A demo account is new on every start, so an intent left unanswered by a restart can only be resumed with a fixed
account (`PAYWALLET_EMAIL`).

## Build and test

Node.js 22.18 or later.

```bash
cd mcp
npm ci
npm run build
npm test          # MCP client and server in memory, against a fake API that follows the idempotency contract
npm run smoke     # against a real API: PAYWALLET_API_URL=... npm run smoke (one Pix of R$ 1.00 on a demo account)
```

## Walkthrough

### MCP Inspector, against the live demo

```bash
npx @modelcontextprotocol/inspector -e PAYWALLET_API_URL=https://paywallet-demo.duckdns.org/api -e PAYWALLET_DEMO=true node dist/index.js
```

1. List the tools and open the input and output schemas.
2. `get_balance` shows `1000.00`. `list_contacts` lists Bia, Caio and Café da Esquina.
3. `propose_pix` with Caio's key and `"25.00"` returns an `intentId` and the receiver as the Pix directory knows it.
4. `confirm_payment` opens the approval form. Tick the box and submit: the outcome is `EXECUTED` with the end-to-end id.
5. `confirm_payment` again: `replayed: true`, and `get_balance` stays at `975.00`.
6. `propose_pix` with the same arguments: `ALREADY_EXECUTED`, pointing to the payment just made.
7. Restart with `-e PAYWALLET_MCP_SIMULATE_LOST_RESPONSE=once` and send a new Pix: the outcome is `UNKNOWN`. Confirm
   again: the API answers with the original result (`replayedBy: paywallet-api`) and the balance drops only once.

### Claude Code

```bash
claude mcp add paywallet -e PAYWALLET_API_URL=https://paywallet-demo.duckdns.org/api -e PAYWALLET_DEMO=true -- node /path/to/paywallet/mcp/dist/index.js
```

Ask "send R$ 25 to Caio by Pix", approve the form, then say "I don't think it went through, send it again". The agent
gets `ALREADY_EXECUTED` back and answers that the payment was already made, with the receipt.

Clients that do not render elicitation need `PAYWALLET_MCP_CONFIRMATION=client-approval`.
