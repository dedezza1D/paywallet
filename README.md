# PayWallet

Digital wallet payments platform built with **Java 21 and Spring Boot 4.0**, using polyglot persistence:
each kind of data lives in the store that best fits it. A **React** web app (`frontend/`) and a **React Native**
app for Android and iOS (`mobile/`) cover the customer experience, sharing the API client and session handling in
`packages/core`.

**Live demo:** https://paywallet-demo.duckdns.org. Open a throwaway account with fake money from the sign-in
page, or sign up with your own email to get the confirmation code; the data is wiped every night.

https://github.com/user-attachments/assets/a5c46f74-d820-4531-bc78-14a1b5bd86cc

```
  POST /transfer
       │
       ▼
  ┌──────────── one PostgreSQL transaction ────────────┐        ┌───────── Kafka ─────────┐
  │ ledger postings  +  outbox_events row              │─relay─▶│ transfers.completed     │
  └────────────────────────────────────────────────────┘        └───┬─────────────────┬───┘
                                                                     ▼                 ▼
                                                           group "feed"       group "notifications"
                                                           → MongoDB feed     → notification service
                                                                     └── failures ──▶ transfers.completed-dlt

  Redis: idempotency locks, daily limits, balance cache, login throttling
  S3 (LocalStack in dev): private KYC bucket served through presigned URLs
```

## Business rules

- Two user types: **individuals** (CPF) send and receive money; **merchants** (CNPJ, numeric or alphanumeric) only
  receive.
- A transfer requires enough funds, stays within the daily limit and is checked by an external authorizer.
- Money movements are atomic: any failure rolls back both debit and credit.
- Every committed transfer produces exactly one event, from which the payee is notified and the social feed
  is updated asynchronously.

## Authentication

- `POST /auth/login` returns a short-lived **access token** (JWT, RS256, 15 min) and an opaque **refresh token**.
- Access tokens are signed with an asymmetric key. Other services can validate them with the public key
  at `GET /.well-known/jwks.json`, without sharing a secret.
- Refresh tokens are stored only as SHA-256 hashes and **rotate** on every use. Presenting an already-rotated
  token is treated as theft and revokes the whole session family.
- After 5 consecutive failed logins for an email, further attempts get **429** for 15 minutes. Unknown emails
  still run BCrypt, so response time does not reveal whether an account exists.
- Authorization: users can only access `/users/{their id}/**`. The payer of a transfer is always the token owner.
  Listing users, the ledger audit and deposits into other users' wallets require the `ADMIN` role, which can
  only be granted directly in the database.
- **Email confirmation**: a new account gets a 6-digit code by email and cannot log in (403) until it confirms
  it (`POST /auth/email/verify`). Codes last 15 minutes, allow 5 wrong guesses and work once; asking for a new one
  voids the previous. They are stored as HMAC-SHA256 under a server secret (`AUTH_CODE_PEPPER`), since a plain
  hash of 6 digits is reversed instantly. Wrong guesses are recorded in their own transaction, so a failed request
  cannot undo the count.
- **Password recovery**: `POST /auth/password/forgot` emails a code and `POST /auth/password/reset` sets the new
  password, signs out every session (all refresh tokens) and sends a notice. Logged-in users change it with
  `POST /auth/password/change`, which requires the current password. Endpoints that take an email answer the same
  whether or not the account exists, and codes go out at most once a minute per purpose and 5 times an hour per
  address. Sign-up does too: it answers 202 whether or not the email or document is taken, and in that case the
  owner of the existing account gets a notice instead of a code.
- **Password policy**: 12 to 72 characters (BCrypt reads 72 bytes), not containing the email name or the document;
  length beats composition rules.
- **Transaction PIN**: every endpoint that moves money out (transfers, Pix and Pix returns, charge payments and
  refunds, bills, marketplace, card statements, loan installments and prepayments) requires the user's 6-digit PIN
  in `X-Transaction-Pin`, so a stolen session or password alone cannot move money. It is set or changed with the
  account password (`POST /auth/pin`), stored as an HMAC under the KMS-protected index key, and refuses repeated
  digits and sequences. Without it the answer is 428; five wrong PINs lock outflows for 30 minutes (429), even when
  the guesses arrive in parallel.
- **Two-factor authentication** (TOTP, RFC 6238, any authenticator app): `POST /auth/mfa/setup` returns the secret
  and an `otpauth://` URI for the QR code, `POST /auth/mfa/enable` confirms it with a first code and returns 8
  single-use recovery codes (stored hashed). From then on `POST /auth/login` answers `mfaRequired` with a 5-minute
  `mfaToken`, and `POST /auth/login/mfa` finishes with a code from the app or a recovery code. Each code works
  once, and a challenge allows 5 wrong codes. The secret is encrypted like other sensitive fields.
- **New device alerts**: the first sign-in from a device the account has not used before (identified by the app's
  `X-Device-Id`, or by the user agent) sends an email with the time, IP address and device.
- **Per-IP limits**: sign-up, login, codes and password reset accept 30 requests per minute from one address
  (`AUTH_IP_RATE_LIMIT`), against password spraying and guessing across accounts.
- **Terms and account closure**: sign-up requires `acceptedTerms` and records the accepted version
  (`TERMS_VERSION`). `POST /auth/account/closure` closes the account with the password (and a 2FA code when it is
  on) once there is no balance, active loan, card debt, pending payment or Pix return, open charge, card dispute or
  Pix fraud claim left. Records are kept;
  Pix keys are released, cards cancelled and sessions revoked, and access tokens already issued are refused until
  they expire.
- **CORS** stays off unless `CORS_ALLOWED_ORIGINS` lists the browser origins allowed to call the API directly. The
  web app goes through its own proxy and mobile apps are not subject to CORS.

Configure `JWT_PRIVATE_KEY` (RSA PKCS#8 PEM) outside development. Without it an ephemeral key is generated at
startup, so tokens die on restart and do not work across instances.

To rotate the key without signing anyone out, first add the new public key to `JWT_ACCEPTED_PUBLIC_KEYS` and deploy.
Then move the new key to `JWT_PRIVATE_KEY`, set `JWT_ACCEPTED_PUBLIC_KEYS` to the old public key
(`openssl pkey -in old.pem -pubout`), and clear it after one access token lifetime (15 minutes). Refresh tokens are
opaque and are not affected.

## Data layer

### Ledger (PostgreSQL): the source of truth for money

Double-entry bookkeeping. Balances are never overwritten: every movement is a `ledger_transaction` with two or
more `postings` that sum to zero.

| Table | Role |
|---|---|
| `accounts` | Ledger account (user wallet or system account). `balance` is a snapshot updated in the same transaction as the postings |
| `ledger_transactions` | Groups the legs of a movement. `idempotency_key` is unique |
| `postings` | A debit or credit on one account, with `balance_after`. Immutable |

Guarantees enforced **by the database itself**:

- Amounts in **cents (`BIGINT`)**, never floating point.
- `postings` and `ledger_transactions` reject `UPDATE` and `DELETE`; corrections are new reversing transactions.
- A deferred constraint trigger rejects, at `COMMIT`, any transaction whose debits and credits differ.
- `CHECK (allow_negative OR balance >= 0)`: user wallets never go negative.

System accounts: `SYSTEM_CASH_IN` (manual cash-in), `SYSTEM_PIX_SETTLEMENT` (Pix exchanged with other
institutions), `SYSTEM_BILL_SETTLEMENT` (bill payments awaiting settlement), `SYSTEM_YIELD` (source of the yield
paid on balances), `SYSTEM_LOAN_PRINCIPAL` (principal owed by borrowers), `SYSTEM_INTEREST_INCOME` (interest and
late charges earned), `SYSTEM_TAX_PAYABLE` (IOF and income tax withheld), `SYSTEM_CARD_HOLDS` (debit card
purchases awaiting clearing), `SYSTEM_CARD_SETTLEMENT` (owed to the card network), `SYSTEM_CARD_RECEIVABLES` (owed
by credit card holders), `SYSTEM_MARKETPLACE_SETTLEMENT` (owed to product providers), `SYSTEM_CASHBACK` (cashback
paid out), `SYSTEM_PIX_MED_HOLDS` (money frozen by Pix fraud claims) and `SYSTEM_FEES` (revenue). Settlement,
cash-in, yield, loan principal, card receivable and cashback accounts may go negative because they offset money
held for, lent or given to customers.
**All balances always sum to zero**, which `GET /ledger/reconciliation` verifies along with each snapshot
against its postings.

Accounts involved in a movement are locked with `SELECT ... FOR UPDATE` in a fixed order, so crossing
transfers cannot deadlock.

### Redis: hot data

| Use | How |
|---|---|
| Idempotency | Clients send an `Idempotency-Key` per payment intent. `SET NX` (30 s) blocks concurrent duplicates with 409. The unique constraint in Postgres is the final guarantee: repeating a key returns the original result (200 + `Idempotent-Replayed: true`) without moving money again, and reusing it with a different payload returns 422 |
| Daily limit | Atomic Lua reservation per user and day (`America/Sao_Paulo`), released if the transfer fails |
| Balance cache | Cache-aside, 30 s TTL, evicted after every movement. Display only; the funds check always runs in Postgres under lock |
| Login throttling | Failed-attempt counter per email with expiry |

If Redis is down the balance cache falls back to the database, while transfers and logins return **503**.

### MongoDB: social feed

Feed entries hold the message, visibility (`PUBLIC`/`PRIVATE`) and participants, with a unique index on
`transactionId` so reprocessing an event never duplicates it. The public feed never exposes amounts.

### Events: transactional outbox and Kafka

- The transfer writes its `TransferCompleted` event to `outbox_events` **in the same transaction** as the ledger
  postings, so money never moves without its event and no event exists for a rolled-back transfer.
- A relay polls pending rows with `FOR UPDATE SKIP LOCKED` (safe with several instances), publishes them to
  `paywallet.transfers.completed` in creation order and marks them published. If Kafka is down, rows wait and
  are retried; `attempts` and `last_error` show why. Published rows are deleted after 7 days.
- Messages are keyed by payer, so each user's events stay ordered within a partition.
- Delivery is **at least once**, so every consumer is idempotent: the feed relies on its unique index and
  notifications on a Redis marker per `event-id` header.
- Each consumer has its own group (`feed`, `notifications`). A record that keeps failing is retried 3 times and
  then parked in `paywallet.transfers.completed-dlt`; malformed payloads go there immediately.

### Object storage (S3): KYC documents

- Private bucket. Metadata (object key, SHA-256, review status) lives in Postgres and the file in the bucket.
- File type is validated by **content** (JPEG/PNG/PDF magic bytes), not by the declared `Content-Type`.
- Object keys are generated server-side (`kyc/{userId}/{uuid}.ext`) and contain nothing supplied by the client.
- Files are read only through **presigned URLs** that expire after 5 minutes.
- On AWS, set `S3_SSE=aws:kms` and `S3_KMS_KEY_ID` for KMS encryption.

## Transfer flow

1. The payer is taken from the access token; the payload and `Idempotency-Key` are validated. A key that was
   already processed returns the original result.
2. Idempotency lock in Redis.
3. Business rules (merchants cannot send; unlocked funds pre-check).
4. Daily limit reservation (Redis, atomic).
5. External authorizer, called outside any database transaction so no lock waits on HTTP.
6. One Postgres transaction: lock both accounts, debit and credit, write postings and the outbox event.
7. After commit: evict the balance cache. The relay then publishes the event to Kafka, where the feed and
   notification consumers pick it up.
8. Any failure in steps 5 and 6 releases the limit reservation.

## Pix

Talking to the central bank directly (SPI settlement and DICT directory, over the RSFN private network with
ICP-Brasil certificates) requires being a Pix participant or going through a PSP. That boundary is the
`PixGateway` interface; everything else is implemented here. Locally, `SimulatedPixGateway` stands in for the PSP:
keys starting with `unknown` are not found and payments to keys starting with `reject` are refused.

**Keys.** CPF/CNPJ keys must be the holder's own document and email keys the account email. Phone keys are
accepted without the SMS confirmation a production system needs. Random keys (EVP) are generated. Limits follow
the BCB rules: 5 keys for individuals, 20 for merchants. Before paying, `GET /pix/keys/lookup` shows the
receiver's name, CPF masked as `***.456.789-**` and institution; it is limited to 30 lookups per user per
minute to prevent harvesting the directory.

**Sending.** Every Pix gets a BCB end-to-end id (`E` + ISPB + timestamp + 11 characters) and uses the same
idempotency, daily limit and authorizer as transfers.

- Key of a user of this institution: settled immediately in the ledger (`PIX_INTERNAL`), response `201 COMPLETED`.
- Key at another institution: the payer is debited against the `SYSTEM_PIX_SETTLEMENT` account (`PIX_OUT`) and the
  payment is `202 PENDING`. A worker submits pending payments to the gateway with `SKIP LOCKED`. Accepted payments
  become `COMPLETED`; rejected ones are reversed in the ledger (`PIX_OUT_REVERSAL`), become `FAILED` with the reason
  and release the daily limit. If the network is unreachable, the payment stays pending and is retried.

**Receiving.** The PSP calls `POST /pix/webhooks/incoming`, authenticated by
`X-Pix-Signature = hex(HMAC-SHA256(secret, X-Pix-Timestamp + "." + body))` instead of a user token. Timestamps
older than 5 minutes are refused, the comparison is constant-time, and the end-to-end id makes redelivery
harmless. The credit (`PIX_IN`) and a `PixReceived` outbox event, which notifies the payee through Kafka, are
written in one transaction.

**QR codes.** `POST /pix/qr-codes` returns a static BR Code ("Pix copy and paste"): an EMV payload with the key,
optional amount, description and txid, closed by a CRC16. Payers can pay with the BR Code instead of the key;
when the code carries an amount, it is enforced.

## Merchants

Merchants (CNPJ users) create **charges** under `/merchant/**`, an area restricted to them through the
`user_type` token claim. A charge has an amount, optional description, an optional order `reference` (repeating
it returns the existing charge instead of creating another) and a validity of 30 minutes by default, 24 hours at
most. The response carries:

- a **payment link** (`/pay/{token}`) with an unguessable token. Anyone can open it to see the merchant, amount and
  status; a logged-in user pays it with their wallet balance;
- a **BR Code** with the fixed amount and the charge `txid`, when the merchant has a Pix key. A Pix carrying that
  txid, from a user of this institution or from another bank through the webhook, settles the charge.

**MDR.** The payer pays the full amount; one ledger movement with three legs credits the merchant's net amount
and the platform fee to `SYSTEM_FEES`. Defaults are 1.99% for wallet balance and 0.99% for Pix
(`app.merchant.*-fee-bps`), rounded half up to the cent, and the rate applied is stored on each charge for auditing.

**Guarantees.** A charge is paid at most once: its row is locked during payment and its id is the ledger
idempotency key, so concurrent payers produce exactly one payment. The same payer retrying gets the original
receipt; anyone else gets 409. Expired and cancelled charges are refused; a job marks overdue charges as expired
every minute. A Pix from another bank that carries the txid of a charge that can no longer be paid is still
credited (the money has already moved), as a plain Pix without fee.

**Dashboard.** `GET /merchant/dashboard?from=&to=` returns count, gross, fees and net for paid charges, split by
payment method and by day in the `America/Sao_Paulo` time zone. Merchants are notified of each payment through
the outbox and Kafka.

## Bill payments

Users pay boletos with their wallet balance. The code can be typed in any form: the 47-digit digitable line of
bank boletos, the 48-digit line of utility and tax bills (starting with 8) or the 44-digit barcode. Every check
digit is validated (modulo 10 per field or block, modulo 11 for the general digit), so typos are caught locally.
Bank boletos carry their due date as a day factor, which restarted at 1000 on 2025-02-22; the parser picks the
reading closest to today.

Beneficiary data, the amount due with interest, fines or discounts, the allowed amount range and the payment
deadline come from the clearing registry (CIP/NPC), which requires a banking partner. That boundary is the
`BillGateway` interface; `SimulatedBillGateway` stands in locally (payments whose amount ends in 99 cents are
refused, to exercise reversals).

- `POST /bills/lookup` shows what will be paid, and whether the bill is still payable.
- `POST /bills/payments` debits the wallet against `SYSTEM_BILL_SETTLEMENT` (`BILL_PAYMENT`) and returns
  `202 PENDING`, with the same idempotency, daily limit and authorizer as other outgoing payments. Open-amount bills
  take a `value` within the registry range; otherwise the amount due is paid.
- A worker submits pending payments to the partner with `SKIP LOCKED`. Accepted payments are `CONFIRMED` with the
  bank authentication code for the receipt. A refusal is first checked with the partner (`BillGateway.settlementOf`),
  because resubmitting after a lost answer is refused as a duplicate even when the bill was settled: a settled
  payment is confirmed, and only one the partner rejected or never received is reversed (`BILL_PAYMENT_REVERSAL`),
  marked `FAILED` and releases the daily limit. When the partner is unreachable or the outcome is still unclear, the
  payment stays pending and is retried; one still pending after `app.bill.unresolved-after` logs an error and is
  counted by `paywallet_bill_unresolved` for a manual check.
- A partial unique index allows only one pending or confirmed payment per barcode, so a bill is never paid twice
  on this platform; a failed attempt does not block paying it again.

## Balance yield

Individuals' wallet balances earn a share of the CDI every business day (`app.yield.cdi-percentage`, 100% by
default). Merchant wallets do not earn.

- **Rate and calendar**: the daily CDI comes from the central bank's public SGS series 12. It is published for
  business days only, so weekends and holidays need no calendar of their own: a day without a rate earns nothing.
  `CDI_SOURCE=fixed` uses a constant rate on weekdays for offline development.
- **Calculation**: for each business day, the balance at the end of that day (`America/Sao_Paulo`) is taken from the
  ledger postings and credited with `balance × daily CDI × share`. The next day's balance includes that credit,
  so yield compounds. Amounts are computed to 10 decimal places of a cent; whole cents are credited and the rest
  is carried to the next day, so even small balances eventually earn.
- **Ledger**: credits come from `SYSTEM_YIELD` (the return on the assets backing customer balances) as
  `YIELD_CREDIT` movements. Each account and day is credited in its own transaction keyed by account and date, so
  runs can be interrupted and repeated without crediting twice.
- **Job**: runs daily at 08:00 (`America/Sao_Paulo`) and processes every business day since the last completed run, up to
  yesterday, catching up to 30 days after downtime. Admins can (re)process a single day with
  `POST /admin/yield/runs?date=`.
- **Taxes**: yield is credited net, as in wallets backed by daily-liquidity CDBs. The balance is tracked in lots by
  the date each part came in, and outflows consume the oldest lots first. Each day's gross yield is split over
  the lots and taxed by their age: IOF from 96% of the gain on the first day down to zero on the 30th, then
  income tax on the rest at 22.5% up to 180 days, 20% up to 360, 17.5% up to 720 and 15% after that. Taxes go to
  `SYSTEM_TAX_PAYABLE` in the same `YIELD_CREDIT` movement; fractions of a cent are dropped in the customer's
  favor. Credited yield enters as a new lot, which slightly overstates taxes on yield earned by yield.
- `GET /users/{id}/yield` shows the share of the CDI, the latest daily rate, its annualized equivalent over 252
  business days before taxes, net totals, taxes withheld and the last 30 days with gross, IOF, income tax and net.

## Personal loans

Individuals can borrow up to a credit limit and repay in monthly installments debited from their wallet. Lending
to the public requires an authorized institution (e.g. an SCD) or a partner bank; the credit bureau is behind the
`CreditBureau` interface with a simulated implementation.

- **Credit analysis** (`GET /credit/analysis`): the score combines the bureau (60%) with behavior on the platform
  (40%): account age, inflows over the last 90 days, balance and repayment history. Bureau restrictions or overdue
  installments reject the request. Risk bands set the monthly rate and the maximum limit (A: 1.99%, up to
  R$ 20,000; B: 3.49%, up to R$ 8,000; C: 5.99%, up to R$ 3,000); within the band the limit is three times the
  average monthly inflow, never below R$ 500. Every decision is stored with the reasons that shaped it, so it can
  be explained to the customer, and it is reused for 30 days instead of querying the bureau again.
- **Simulation** (`POST /loans/simulations`): Price table (constant installments), 3 to 24 months. IOF for
  individuals (0.38% plus 0.0082% per day on each installment's principal, up to 365 days) is financed with the
  loan. The response shows the CET (total effective cost) that regulation requires alongside the nominal rate:
  the annual rate that discounts every installment, at days/365, to the amount actually received.
- **Contract** (`POST /loans`, `Idempotency-Key`): disburses into the wallet in one ledger movement. The financed
  principal goes to `SYSTEM_LOAN_PRINCIPAL`, the amount to the wallet and the IOF to `SYSTEM_TAX_PAYABLE`.
  Contracts of one customer are serialized, so concurrent requests cannot exceed the limit together.
- **Collection**: a daily job (06:00) debits every installment due, oldest first. Principal returns to
  `SYSTEM_LOAN_PRINCIPAL` and interest goes to `SYSTEM_INTEREST_INCOME`. Without enough balance the installment
  becomes `OVERDUE` and the customer is notified once through the outbox; when it is finally paid, a 2% fine and
  1% a month of default interest (pro rata per day) are charged. Customers can also pay the oldest installment
  themselves (`POST /loans/{id}/installments/{n}/payment`); admins can run a collection with
  `POST /admin/loans/collections?date=`.
- **Early repayment** (`GET` and `POST /loans/{id}/prepayment`, `Idempotency-Key`): pays the next N installments
  now, or all of them to pay off the loan. As the consumer protection code (CDC art. 52) requires, installments not
  yet due are discounted to present value at the contract rate over days/30 months, never by more than their own
  interest, so the principal is always settled; overdue installments carry their late charges instead. Principal
  returns to `SYSTEM_LOAN_PRINCIPAL` and the rest goes to `SYSTEM_INTEREST_INCOME`.

## Cards

Virtual debit and credit cards. Issuing requires a card processor (e.g. Dock, Pismo) and a network license through
an issuing partner; the processor sits behind the `CardProcessor` interface with a simulated implementation.

- **PCI-DSS scope**: card numbers and CVVs never reach the platform. The processor keeps them and returns a token;
  only the token, last four digits, brand and expiry are stored.
- **Issuing** (`POST /cards`): one active card of each type per account. Credit cards are for individuals with an
  approved credit analysis (see Personal loans); the limit comes from the risk band (A: R$ 5,000, B: R$ 2,000,
  C: R$ 800), and the customer picks a closing day from 1 to 28 (default 5). Cards can be blocked, unblocked and
  cancelled; a credit card can only be cancelled once nothing is owed on it.
- **Processor webhooks**, authenticated by `X-Card-Timestamp` and `X-Card-Signature` (the same HMAC scheme as the
  Pix webhook, with its own secret):
  - `POST /cards/webhooks/authorizations`: decides the purchase in real time and answers with an ISO 8583
    response code: `00` approved, `51` insufficient balance or limit, `54` expired, `57` blocked card or
    installments on debit, `14` unknown or cancelled card, `59` suspected fraud (see Antifraud). Declines are
    recorded too. A repeated authorization id gets the same answer. Each card is locked while deciding, so
    concurrent purchases cannot overspend.
  - `POST /cards/webhooks/clearings`: the final amount, at most the authorized one.
  - `POST /cards/webhooks/reversals`: cancels an approved purchase that was not cleared.
- **Debit**: the authorization moves the amount from the wallet to `SYSTEM_CARD_HOLDS`; clearing moves it to
  `SYSTEM_CARD_SETTLEMENT` and returns any difference to the wallet; a reversal returns it all.
- **Credit**: the authorization only consumes the limit. Clearing debits `SYSTEM_CARD_RECEIVABLES` against
  `SYSTEM_CARD_SETTLEMENT` and splits the purchase into up to 12 monthly installments. The available limit is the
  limit minus pending authorizations, unbilled installments (including future ones) and what is still owed on open
  statements.
- **Statements**: a daily job (03:30) closes the cards whose closing day is today, gathering every charge billed up
  to that date; the minimum payment is 15% and the due date 10 days later. If the previous statement is past due
  and not fully paid, its remainder moves to the new one as "Previous balance" plus 9.99% of revolving interest,
  booked in `SYSTEM_INTEREST_INCOME`, and the old statement becomes `CARRIED`. Customers pay all or part of an
  open statement from the wallet (`Idempotency-Key`); admins can close statements for a date with
  `POST /admin/cards/statements/close?date=`.
- **Statement installments** (`GET /cards/{id}/statements/{sid}/installment-options`, then
  `POST .../installment-plan`): an open statement can be split into 2 to 12 equal monthly installments (Price table
  at 8.99% a month, `app.cards.installment-monthly-percent`). The statement becomes `FINANCED`, the installments
  are billed from the next statement on and consume the limit, and the plan's interest is booked as income when it
  is agreed.

## Marketplace and cashback

Individuals buy gift cards (Netflix, Spotify, Uber, iFood, Google Play) and prepaid mobile recharges (Vivo, Claro,
TIM) with their balance. Products come from an aggregator behind the `MarketplaceProvider` interface, with a
simulated implementation; the platform sells at face value and earns a commission per sale, part of which returns
to the customer as cashback.

- **Catalog** (`GET /marketplace/products?category=`): fixed face values per product, with the cashback percentage.
  Commission and cashback rates live in `marketplace_products`; a check constraint keeps cashback within commission.
- **Purchase** (`POST /marketplace/orders`, `Idempotency-Key`): same safeguards as other outflows (balance, daily
  limit, external authorizer). The amount moves from the wallet to `SYSTEM_MARKETPLACE_SETTLEMENT` and the order is
  `PENDING` (202).
- **Fulfillment**: a worker (every second, `SKIP LOCKED`) asks the provider for the product. On delivery the
  commission moves to `SYSTEM_FEES`, the rest stays owed to the provider, the cashback is credited to the wallet
  from `SYSTEM_CASHBACK` and the customer is notified through the outbox. Refused orders are refunded in full and
  their daily limit released; while the provider is unreachable the order stays pending and is retried.
- **Gift card codes** work like cash, so they are encrypted at rest with AES-256-GCM (`VOUCHER_KEY`) and shown only
  in `GET /marketplace/orders/{id}` to the buyer, never in lists, events or notifications.
- **Cashback** (`GET /cashback`): total earned and this month's total.

## Antifraud

Every outflow (P2P, Pix, charge payments, bills, marketplace and card authorizations) is screened by a rule engine
before any money moves or any limit is reserved. Each triggered rule adds points; 50 or more opens an alert for an
analyst while the payment goes through (`REVIEW`), 80 or more refuses it (`DECLINE`, 403 or card code `59`).

| Rule | Points | Triggers when |
|---|---|---|
| `ACCOUNT_BLOCKED` | 100 | An analyst froze the account's outflows |
| `WATCHLISTED_COUNTERPARTY` | 100 | The receiver is on the watchlist (`user:`, `pix:`, `doc:` or `merchant:` identifier) |
| `CARD_TESTING` | 50 | 3 or more declined card authorizations in 10 minutes |
| `VELOCITY` | 40 | More than 5 outflow attempts in 10 minutes (sliding window in Redis, declined attempts included) |
| `AMOUNT_ANOMALY` | 30 | At least R$ 500 and over 5 times the average of the last 90 days (with 3 or more payments) |
| `NEW_COUNTERPARTY` | 25 | R$ 1,000 or more to someone never paid before |
| `NEW_ACCOUNT` | 20 | R$ 500 or more from an account opened less than 7 days ago |
| `NIGHTTIME` | 15 | R$ 1,000 or more between 10 p.m. and 6 a.m. |

Thresholds live in `app.fraud`. Customers only see a generic message, so the rules cannot be probed. Analysts work
the alert queue in `/admin/fraud`: dismissing an alert, or confirming fraud, which freezes the customer's outflows
(money can still come in) and can add the receiver to the watchlist. The velocity rule fails open if Redis is down.

## Refunds, returns and chargebacks

- **Pix returns** (`POST /pix/payments/{endToEndId}/returns`, `Idempotency-Key`): the receiver sends back part or
  all of a Pix within 90 days, never more than was received. Between customers of this institution the return
  settles at once; to another institution the wallet is debited into `SYSTEM_PIX_SETTLEMENT`, a worker submits the
  return through the PSP and a refused return gives the money back. Return ids follow the end-to-end format with a
  `D` prefix and carry a BCB reason code (`MD06` customer request by default, `BE08`, `FR01`, `SL02`). Returns are
  not screened by the antifraud engine: sending money back to its origin is how fraud is undone, even from a
  frozen account.
- **Pix fraud claims (MED)**: the payer of a Pix between customers of this institution reports it as fraud within
  80 days (`POST /pix/payments/{endToEndId}/fraud-claims`). Whatever is still in the receiver's wallet, up to the
  amount not yet returned, is frozen in `SYSTEM_PIX_MED_HOLDS` and the receiver cannot return that Pix meanwhile.
  An analyst accepts the claim, returning the frozen money to the payer as an `FR01` return and freezing the
  receiver's outflows unless told otherwise, or rejects it, releasing the money
  (`POST /admin/pix/fraud-claims/{id}/resolution`).
- **Charge refunds** (`POST /merchant/charges/{id}/refunds`, `Idempotency-Key`): total or partial, from the
  merchant's wallet. The MDR is kept, as card acquirers do. Charges paid by wallet go straight back to the payer;
  charges paid by Pix become a Pix return, which also reaches payers at other institutions. The charge shows the
  refunded total.
- **Card refunds and chargebacks**: the processor reports merchant refunds of cleared purchases
  (`POST /cards/webhooks/refunds`, idempotent by refund id). Card holders dispute cleared purchases
  (`POST /cards/{id}/transactions/{authorizationId}/disputes`); the network's decision arrives on
  `POST /cards/webhooks/disputes` and a won dispute is paid as a chargeback. Debit card money returns to the
  wallet from `SYSTEM_CARD_SETTLEMENT`; on credit cards it becomes a negative charge that lowers the next statement
  (a statement is not closed while credits exceed charges). Refunds and chargebacks together never exceed the
  cleared amount.

## Observability

- **Metrics** (Micrometer, Prometheus format on `/actuator/prometheus`): besides HTTP, JVM, connection pool and
  Kafka client metrics, the application publishes
  - `paywallet_ledger_transactions_total` and `paywallet_ledger_amount_brl_total` by movement type, counted after
    commit, so every product's volume comes from the single place money moves;
  - `paywallet_fraud_assessments_total` by channel and decision, and `paywallet_fraud_rules_total` by rule;
  - `paywallet_queue_pending` and `paywallet_queue_oldest_age_seconds` for the outbox, pending Pix, returns, bills
    and marketplace orders, card purchases awaiting clearing, open fraud alerts and Pix fraud claims;
  - `paywallet_accounts_closed_with_balance`, closed accounts that received a refund or chargeback after closing
    and must be paid out;
  - `paywallet_outbox_published_total`, `paywallet_outbox_failures_total` and `paywallet_kafka_dead_letters_total`;
  - `paywallet_partner_requests_seconds` for every call to the PSP, banking partner, credit bureau, CDI source,
    marketplace provider and card processor, tagged by partner, operation and error.
- **Tracing** (OpenTelemetry through Micrometer Tracing, exported over OTLP): HTTP requests, scheduled workers,
  outgoing HTTP calls, partner calls and Kafka producers and consumers become spans. The outbox stores the
  `traceparent` of the request that wrote each event, so the relay publishes it as part of that request's trace and
  the consumers continue it: one trace shows a transfer from the API call to the notification. Every response
  carries the trace id in `X-Trace-Id`, and every log line carries it too (structured ECS JSON in Docker Compose).
- **Management port**: actuator endpoints are served on port 8081 (`MANAGEMENT_PORT`), not on the API port, because
  metrics reveal business volumes; keep it private outside local development.
- **Local stack** (Docker Compose): Prometheus scrapes the application and evaluates the alert rules in
  `observability/prometheus/alerts.yml` (application down, 5xx rate, outbox backlog, payments stuck at a partner,
  dead letters, failing partners, unusual decline rate, analysts' queues, money in closed accounts). Tempo stores traces and Grafana comes
  provisioned with both data sources and the *PayWallet overview* dashboard, where metric exemplars link to traces.

## Security

- **TLS**: in Docker Compose the API is only reachable through **Caddy**, which terminates HTTPS on
  https://localhost with a certificate from its local CA, redirects HTTP to HTTPS and adds HSTS and hardening
  headers. With `FORWARD_HEADERS_STRATEGY=native` the application takes the client address and scheme from
  `X-Forwarded-For` and `X-Forwarded-Proto`, only when the request comes from a private-network proxy; the RFC 7239
  `Forwarded` header, which Caddy passes through untouched, is ignored so clients cannot pick their own address.
  In production the load balancer or ingress plays Caddy's role; connections to PostgreSQL (`sslmode=verify-full`
  in `DB_URL`), Redis (`spring.data.redis.ssl.enabled`), Kafka (`security.protocol=SSL`) and AWS use TLS through
  standard configuration.
- **Personal data at rest**: CPF/CNPJ, Pix key values and phone numbers are encrypted per field with AES-256-GCM
  (`enc:v1:<key id>:...`, the key id also authenticated). Lookups and unique constraints use a **blind index**, the
  HMAC-SHA256 of the value under a separate key, so resolving a Pix key or checking a duplicate CPF never decrypts
  anything. Gift card codes are encrypted too (see Marketplace).
- **Key management**: envelope encryption with AWS KMS (LocalStack in development). Data keys are generated by
  KMS, kept in memory and stored only encrypted under the master key (`KMS_MASTER_KEY_ALIAS`), so a database dump
  alone reveals nothing. `POST /admin/crypto/keys/rotation` activates a new data key and re-encrypts existing data;
  old ciphertexts stay readable meanwhile. On startup the application encrypts any value still in plaintext.
- Passwords use BCrypt; refresh tokens and one-time codes are stored hashed; webhooks from the PSP and the card
  processor are authenticated by HMAC with a timestamp; the risk engine screens every outflow (see Antifraud).

## Running

```bash
docker compose up --build
```

| URL | What |
|---|---|
| https://localhost | Web app (sign up, confirm the email with the code from Mailpit, and add test money on the home screen) |
| https://localhost/swagger-ui.html | Swagger UI (use **Authorize** with the access token); the API itself is under https://localhost/api |
| http://localhost:8025 | Mailpit: every email the application sends (confirmation and reset codes) |
| http://localhost:8081/actuator/health | Health and metrics (management port) |
| http://localhost:3000 | Grafana, *PayWallet overview* dashboard (anonymous viewer) |
| http://localhost:9090 | Prometheus, including alert rules and their state |
| http://localhost:3200 | Tempo (traces, queried through Grafana) |
| http://localhost:4566 | Local AWS: S3 and KMS (LocalStack) |

The certificate comes from Caddy's local CA. To trust it, export the root with
`docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt .` and add it to the system or browser
trust store. Running the application outside Docker (`mvn spring-boot:run`) serves plain HTTP on port 8080.

Infrastructure only, with the application running locally (JDK 21 and Maven):

```bash
docker compose up -d postgres redis mongo s3 kafka mailpit
mvn spring-boot:run
```

Integration tests use **Testcontainers** (Postgres, Redis, MongoDB, Kafka, and S3 and KMS via LocalStack), so Docker
must be running:

```bash
mvn test
```

## Web app

`frontend/` is a single-page app in **React 19, TypeScript and Vite**, with TanStack Query for server state and
Tailwind CSS. It covers the customer side of every feature: sign-up with email confirmation, sign-in with two-factor
authentication, password reset, transaction PIN, balance and statement, transfers, Pix (keys, QR codes, sending by key
or copy-and-paste code, history, returns and fraud reports), bill payments, debit and credit cards (bills, installment
plans, disputes), loans (credit analysis, simulation with IOF and CET, early payoff), the store with cashback, earnings,
documents and merchant payment links (`/pay/{token}`). Merchant and back-office screens are not part of it yet.

- Payments go through one PIN dialog. Each payment intent keeps its `Idempotency-Key` until the server accepts it,
  in `sessionStorage` for up to an hour, so a retry after a wrong PIN, a lost response or a page reload is replayed
  instead of paid twice. Pending Pix, bills and orders refresh until they settle.
- The access token lives only in memory and the refresh token in `sessionStorage` (per tab, gone when the tab
  closes). Token rotation runs one at a time, because the API revokes the session when a refresh token is reused.
- The Docker image is Caddy serving the build and proxying `/api` to the application, with a strict
  Content-Security-Policy. In Docker Compose it is also the HTTPS edge; in Kubernetes it sits behind the ingress.

Development server with hot reload, against the Compose stack (API through `https://localhost`):

```bash
npm install                            # at the repository root: npm workspaces for packages/core, frontend and mobile
npm run dev --workspace frontend       # http://localhost:5173
npm test --workspace frontend          # unit tests (Vitest)
npm test --workspace @paywallet/core
```

## Mobile app

`mobile/` is the Android and iOS app in **React Native with Expo** (SDK 58, Expo Router). It shares the API client,
session handling, queries, formatting and validation with the web app through `packages/core`, and covers sign-up
with the terms, email confirmation, sign-in with two-factor authentication, password reset, balance and activity,
Pix (send by key or copy-and-paste code, receive with a key and QR code, history), transfers, bill payments, the
transaction PIN, account closure and the demo account.

- The refresh token and a random device id live in the OS keychain (Keychain on iOS, Keystore on Android) through
  `expo-secure-store`, readable only while the device is unlocked and never included in backups
  (`android.allowBackup` is off).
- Payments keep the same `Idempotency-Key` across retries of the same intent until the API accepts it, as in the web
  app, with the pending key in the keychain.
- Optional biometrics: unlock the app with Face ID or a fingerprint after it stays in the background for a minute,
  and confirm payments with biometrics instead of typing the PIN. The PIN is then kept in the keychain behind
  biometric authentication, and a wrong stored PIN turns the feature off.
- `EXPO_PUBLIC_API_URL` sets the API root at build time (default `https://localhost/api`) and `EXPO_PUBLIC_WEB_URL`
  the site that serves the legal pages. Store identifiers come from `APP_ID` (default `br.com.paywallet.app`).

Against the Compose stack, from a phone with Expo Go on the same network or in the browser preview. A phone reaches
the API at the computer's address and must trust Caddy's root certificate (see Running):

```bash
npm install
echo "EXPO_PUBLIC_API_URL=https://192.168.0.10/api" > mobile/.env.local
npm run start --workspace mobile -- --port 8082   # QR code for Expo Go; press w for the browser preview
npm run typecheck --workspace mobile
```

Port 8082 avoids the management port. The browser preview runs on another origin, so it needs
`CORS_ALLOWED_ORIGINS=http://localhost:8082` in the application. Store builds use EAS (`mobile/eas.json`):
`npx eas-cli build --profile production` once the Expo, Apple and Google accounts are set up.

## AI agent (MCP server)

`mcp/` is an [MCP](https://modelcontextprotocol.io) server in TypeScript that exposes the API as tools for an AI
agent: balance, statement, contacts, Pix key lookup, Pix payments and transfers. It only calls the public API.

- Paying is two steps: the agent proposes a payment intent, and `confirm_payment` executes it after the user approves
  it in the client (MCP elicitation). Password, PIN and tokens stay inside the server and never reach the model.
- Each intent keeps one `Idempotency-Key`, so an agent that retries after a timeout, or proposes the same payment
  again, gets the original result back instead of paying twice.
- Per-payment and per-session caps for the agent, on top of the API's daily limit and risk analysis.

Setup, tools and a walkthrough with the MCP Inspector and Claude Code against the live demo are in
[`mcp/README.md`](mcp/README.md).

## Kubernetes

The Helm chart in `deploy/helm/paywallet` runs the application as a stateless Deployment:

- Rolling updates that never drop below the desired replicas, a PodDisruptionBudget, CPU autoscaling and pods
  spread across nodes.
- Startup, liveness and readiness probes on the management port. Readiness turns false as soon as shutdown
  starts, and in-flight requests get 20 s to finish.
- Non-root, read-only root filesystem, no Linux capabilities, no service account token.
- A NetworkPolicy that exposes the management port (health and metrics) only to the monitoring namespace, plus an
  optional Ingress and Prometheus Operator ServiceMonitor.
- The web app as a second Deployment (`web`), which the ingress routes to; it proxies `/api` to the API Service.
- Configuration from `values.yaml` (`config`) and secrets from an existing Secret (`existingSecret`, e.g. synced by
  External Secrets) or from `secrets`.

Local cluster with [kind](https://kind.sigs.k8s.io/) (requires docker, kind, kubectl and helm):

```bash
./deploy/kind/up.sh
kubectl -n paywallet port-forward svc/paywallet-web 8080:80   # then open http://localhost:8080
```

The script builds both images, loads them into the cluster, starts single-instance data stores
(`deploy/kind/dependencies.yaml`), installs the chart with `deploy/kind/values-kind.yaml`, and runs `helm test`.
It also generates the JWT signing key once and keeps it in the release Secret, so every replica accepts the
tokens issued by the others, and tags the images by content so running it again after a change rolls out the new
build. Remove everything with `kind delete cluster --name paywallet`.

The *Container and chart* workflow lints the chart and validates the rendered manifests against the Kubernetes
schemas, builds both images for amd64 and arm64 on native runners and fails on fixable critical vulnerabilities
(Trivy), and deploys them to a kind cluster. On `main`, the images are published to `ghcr.io/dedezza1d/paywallet` and
`ghcr.io/dedezza1d/paywallet-web` under one multi-architecture tag per commit.

## Demo on a single VM

`deploy/vm` runs the whole stack on one VM with Docker Compose, sized for a free arm64 instance with 6 GB. Caddy is
the only published service and gets the HTTPS certificate for the demo's domain. A KMS emulator keeps the master key
from a seed file outside the repository, so a restart never orphans the encrypted fields; KYC documents go to an
S3-compatible file store on the VM's own disk; and the external authorizer and notifier are replaced by a stub that
always approves. Visitors can open a throwaway account with fake money from the sign-in page; the `DEMO_ENABLED` flag
behind it is off everywhere else, and a nightly job wipes the demo's data. The *Deploy demo* workflow rolls out a
commit of `main` over SSH with a key that can only run the deploy script, and *Uptime* checks the site every three
hours. Setup and deploy steps are in [`deploy/vm/README.md`](deploy/vm/README.md).

## API

Paths are relative to the API root: `https://localhost/api` behind the web app, or `http://localhost:8080` when the
application runs directly.

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/users` | public | Sign up and open the ledger wallet; 202 even if the email or document is taken |
| POST | `/auth/login` | public | Email and password to access and refresh tokens |
| POST | `/auth/refresh` | public | Rotates the refresh token and issues a new access token |
| POST | `/auth/logout` | public | Revokes the refresh token's session |
| POST | `/auth/email/verify` | public | Confirm the email with the 6-digit code |
| POST | `/auth/email/verification-code` | public | Send a new confirmation code |
| POST | `/auth/password/forgot` | public | Email a password reset code |
| POST | `/auth/password/reset` | public | Set a new password with the code; signs out every session |
| POST | `/auth/password/change` | user | Change the password with the current one |
| POST | `/auth/pin` | user | Set or change the transaction PIN (`password`, `pin`) |
| POST | `/auth/mfa/setup` | user | Start TOTP enrollment: secret and `otpauth://` URI |
| POST | `/auth/mfa/enable` | user | Confirm TOTP with a code; returns the recovery codes once |
| POST | `/auth/mfa/disable` | user | Turn TOTP off (`password` and a code or recovery code) |
| POST | `/auth/login/mfa` | public | Finish a login that answered `mfaRequired` (`mfaToken`, `code`) |
| GET | `/auth/account/closure` | user | Whether the account can be closed, and what is left to settle |
| POST | `/auth/account/closure` | user | Close the account for good (`password`, and `code` with 2FA) |
| GET | `/.well-known/jwks.json` | public | Public key to validate access tokens |
| GET | `/feed` | public | Public feed, without amounts |
| GET | `/users/{id}` | owner | User profile |
| POST | `/transfer` | user | P2P transfer from the token owner. Requires `Idempotency-Key` |
| GET | `/users/{id}/balance` | owner | Balance (cached) |
| GET | `/users/{id}/statement` | owner | Paged statement from the ledger |
| GET | `/users/{id}/limits` | owner | Daily limit used and remaining |
| GET | `/users/{id}/feed` | owner | User feed, with amounts |
| POST | `/users/{id}/kyc-documents` | owner | Upload a document (multipart: `type`, `file`) |
| GET | `/users/{id}/kyc-documents` | owner | List documents |
| GET | `/users/{id}/kyc-documents/{doc}/download-url` | owner | Presigned URL (5 min) |
| POST | `/pix/keys` | user | Register a Pix key (`CPF`, `CNPJ`, `EMAIL`, `PHONE`, `EVP`) |
| GET | `/pix/keys` | user | List own keys |
| DELETE | `/pix/keys/{keyId}` | user | Delete an own key |
| GET | `/pix/keys/lookup?key=` | user | Receiver name (masked document) before paying. Rate limited |
| POST | `/pix/qr-codes` | user | Static BR Code for an own key |
| POST | `/pix/payments` | user | Send a Pix by key or BR Code. Requires `Idempotency-Key`. 201 settled, 202 pending |
| GET | `/pix/payments` | user | Own Pix, sent and received, newest first (paged) |
| GET | `/pix/payments/{endToEndId}` | payer or payee | Pix status |
| POST | `/pix/webhooks/incoming` | HMAC | Incoming Pix notification from the PSP |
| POST | `/merchant/charges` | merchant | Create a charge. 201 new, 200 when the `reference` already exists |
| GET | `/merchant/charges?status=` | merchant | List own charges |
| GET | `/merchant/charges/{id}` | merchant | Charge details, including fee and net once paid |
| POST | `/merchant/charges/{id}/cancel` | merchant | Cancel a pending charge |
| GET | `/merchant/dashboard?from=&to=` | merchant | Sales totals by payment method and by day |
| GET | `/pay/{token}` | public | What the payment link shows |
| POST | `/pay/{token}` | user | Pay the charge with wallet balance. 201 paid, 200 replay, 409 paid by someone else |
| POST | `/bills/lookup` | user | Decode a boleto and fetch beneficiary, amount due and deadline |
| POST | `/bills/payments` | user | Pay a boleto with wallet balance. Requires `Idempotency-Key`. 202 pending |
| GET | `/bills/payments` | user | Own bill payments |
| GET | `/bills/payments/{id}` | user | Payment status and bank authentication code |
| GET | `/credit/analysis` | user | Credit decision: score, band, limit, available, rate and reasons |
| POST | `/loans/simulations` | user | Installments, IOF, CET and full schedule for an amount and term |
| POST | `/loans` | user | Contract and disburse a loan. Requires `Idempotency-Key` |
| GET | `/loans` | user | Own loans with their schedules |
| GET | `/loans/{id}` | user | Loan details and installment status |
| POST | `/loans/{id}/installments/{n}/payment` | user | Pay the oldest unpaid installment now |
| GET | `/loans/{id}/prepayment?installments=` | user | Discounted amount to pay the next N installments (all by default) |
| POST | `/loans/{id}/prepayment` | user | Pay the next N installments now, or pay off the loan (`installments`). Requires `Idempotency-Key` |
| POST | `/admin/loans/collections?date=` | admin | Run the installment collection for a date |
| POST | `/cards` | user | Issue a virtual `DEBIT` or `CREDIT` card (`closingDay` for credit) |
| GET | `/cards` | user | Own cards, with limit and available limit for credit cards |
| GET | `/cards/{id}` | user | Card details |
| POST | `/cards/{id}/block` | user | Temporarily block the card (`/unblock` reverts) |
| POST | `/cards/{id}/cancel` | user | Cancel the card permanently |
| GET | `/cards/{id}/transactions` | user | Paged purchase attempts, including declines |
| GET | `/cards/{id}/statements` | user | Closed statements with their charges |
| POST | `/cards/{id}/statements/{sid}/payment` | user | Pay all or part (`value`) of an open statement. Requires `Idempotency-Key` |
| GET | `/cards/{id}/statements/{sid}/installment-options` | user | 2 to 12 installment options for an open statement |
| POST | `/cards/{id}/statements/{sid}/installment-plan` | user | Split an open statement into installments (`installments`) |
| POST | `/cards/webhooks/{authorizations,clearings,reversals}` | HMAC | Card processor events |
| POST | `/admin/cards/statements/close?date=` | admin | Close the statements of cards whose closing day is `date` |
| GET | `/marketplace/products?category=` | user | Gift cards and mobile recharges with values and cashback |
| POST | `/marketplace/orders` | user | Buy a product with balance (`phoneNumber` for recharges). Requires `Idempotency-Key` |
| GET | `/marketplace/orders` | user | Own orders, paged |
| GET | `/marketplace/orders/{id}` | user | Order status; includes the gift card code once delivered |
| GET | `/cashback` | user | Cashback earned in total and this month |
| GET | `/admin/fraud/alerts?status=&userId=` | admin | Risk alerts, newest first |
| POST | `/admin/fraud/alerts/{id}/resolution` | admin | Dismiss or confirm fraud (`blockUser`, `watchlistCounterparty`) |
| POST | `/admin/fraud/blocked-users/{userId}` | admin | Freeze a customer's outflows (`DELETE` unfreezes, `GET` shows the block) |
| GET | `/admin/fraud/watchlist` | admin | Watchlisted receivers (`POST` adds, `DELETE ?value=` removes) |
| POST | `/pix/payments/{endToEndId}/returns` | receiver | Return part or all of a received Pix (`value`, `reason`). Requires `Idempotency-Key` |
| GET | `/pix/payments/{endToEndId}/returns` | payer or receiver | Returns of a Pix |
| POST | `/pix/payments/{endToEndId}/fraud-claims` | payer | Report a Pix as fraud (MED), freezing the money still with the receiver |
| GET | `/pix/fraud-claims` | user | Own fraud claims |
| GET | `/admin/pix/fraud-claims?status=` | admin | Fraud claims to analyze |
| POST | `/admin/pix/fraud-claims/{id}/resolution` | admin | Accept (return the money) or reject (release it) a claim |
| POST | `/merchant/charges/{id}/refunds` | merchant | Refund part or all of a paid charge (`value`). Requires `Idempotency-Key` |
| POST | `/cards/{id}/transactions/{authorizationId}/disputes` | user | Dispute a cleared purchase (`reason`, `description`) |
| GET | `/cards/{id}/disputes` | user | Disputes of a card and their outcome |
| POST | `/cards/webhooks/{refunds,disputes}` | HMAC | Merchant refunds and dispute outcomes from the processor |
| GET | `/users/{id}/yield` | owner | Share of the CDI, current rate, totals and daily yield history |
| POST | `/admin/yield/runs?date=` | admin | Process the yield of one business day. Safe to repeat |
| POST | `/users/{id}/deposit` | admin | Manual cash-in for testing. Requires `Idempotency-Key`. Owner allowed when `ALLOW_SELF_DEPOSIT=true` (dev) |
| GET | `/users` | admin | List users |
| GET | `/ledger/reconciliation` | admin | Ledger audit |

### Example

```bash
API=https://localhost/api   # -k below: Caddy's local CA is not trusted by default

curl -k -X POST $API/users -H "Content-Type: application/json" -d '{
  "fullName": "Mary Smith", "document": "12345678901", "email": "mary@mail.com",
  "password": "password1234", "type": "COMMON" }'

# The 6-digit code arrives at Mailpit (http://localhost:8025)
curl -k -X POST $API/auth/email/verify -H "Content-Type: application/json" \
  -d '{ "email": "mary@mail.com", "code": "123456" }'

TOKEN=$(curl -sk -X POST $API/auth/login -H "Content-Type: application/json" \
  -d '{ "email": "mary@mail.com", "password": "password1234" }' | jq -r .accessToken)

curl -k -X POST $API/users/1/deposit -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -H "Idempotency-Key: 6f1c2a10-deposit-1" -d '{ "value": 100.00 }'

curl -k -X POST $API/transfer -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -H "Idempotency-Key: 0b7e9f52-friday-pizza" -d '{
  "value": 25.50, "payee": 2, "message": "pizza", "visibility": "PUBLIC" }'
```

### Status codes

| Status | When |
|---|---|
| 201 | Transfer or sign-up completed |
| 200 + `Idempotent-Replayed` | Same `Idempotency-Key` repeated: original result, no money moved |
| 400 | Invalid payload or missing/invalid `Idempotency-Key` |
| 401 | Missing, invalid or expired token; wrong credentials; invalid refresh token |
| 403 | Another user's resources, missing role, email not confirmed, wrong transaction PIN, or payment denied by the authorizer or the risk analysis |
| 428 | Transaction PIN missing or not set yet |
| 404 | User or document not found |
| 409 | Same `Idempotency-Key` still in progress, or duplicate record |
| 422 | Business rule violated (funds, daily limit, merchant sending, key reused with another payload...) |
| 429 | Too many failed logins (see `Retry-After`) |
| 503 | Authorizer, Redis or storage unavailable |

## Troubleshooting

- **`Could not find a valid Docker environment` / `Status 400`** in tests: Docker Engine 29+ requires API 1.44 or
  later. Already handled by `src/test/resources/docker-java.properties`.
- **`Unable to establish loopback connection`** on Windows: the JDK creates a Unix domain socket in the temp
  folder, which fails in some restricted environments. Point it elsewhere with
  `mvn test "-DargLine=-Djdk.net.unixdomain.tmpdir=C:\short\path"` (and the same `-D` when running the app).
- **`docker compose up --build` hangs with no output**: Compose delegates the build to `docker buildx bake`, which
  has been seen to stall intermittently on Docker Desktop before printing anything. Stop it and run the command
  again; if it keeps hanging, restart Docker Desktop, or build directly and start without building:
  `docker build -t paywallet-app .` then `docker compose up -d --no-build`.
- **`minio/minio` image not found**: MinIO stopped publishing images to Docker Hub, which is why local S3 uses LocalStack.
- **Flyway checksum mismatch** after pulling changes to existing migrations: this project is pre-release and
  migrations may still be edited. Reset local data with `docker compose down -v`.
- LocalStack validates presigned URL signatures but does not block anonymous reads of the bucket. On real S3,
  Block Public Access is on by default and must stay on.

## Known limitations and next steps

- The mobile app still uses placeholder icons.
- Records in the DLT are not replayed automatically; they need inspection and a manual re-publish.
- The outbox is polled; at very high volume, change data capture (e.g. Debezium) on `outbox_events` avoids polling.
- Access tokens cannot be revoked before they expire (15 min); refresh tokens can, including by a password reset.
- Five wrong passwords lock an email for 15 minutes, so someone who knows a customer's email can keep them out; the
  per-IP limit slows one source down but not a distributed attempt.
- The cached balance may be up to 30 s stale in a rare read/write race; it never affects decisions.
- The daily limit lives only in Redis; if Redis loses data, the day's counter resets.
- Merchants still missing: MDR negotiated per merchant, webhooks notifying the merchant's own systems
  (e-commerce), receivables settlement schedules and anticipation, card acquiring and POS terminals. Charge QR codes
  are static BR Codes with a txid; true dynamic Pix QR codes point to a signed payload hosted by the PSP.
- Loans still missing: a real bureau adapter, prepaying the last installments to shorten the term, renegotiation,
  payroll-deductible loans and FGTS anticipation, reporting to the central bank credit registry (SCR), paying the
  withheld IOF to the government, and due dates moved to business days.
- Cards still missing: a real processor adapter, provisional credit while a dispute is open, late fees and IOF on
  revolving credit and statement installments, limit changes, physical cards, wallet tokenization (Apple Pay,
  Google Pay), 3-D Secure for online purchases, and notifications for purchases and closed statements.
- Marketplace still missing: a real aggregator adapter, catalog management by admins, cashback campaigns with
  expiry or caps, cashback on merchant payments, redeeming cashback as a separate balance, and refunds of delivered
  products.
- Antifraud still missing: device and IP signals (fingerprint, geolocation, emulators), a machine learning score
  trained on confirmed cases, step-up authentication instead of a plain decline for medium risk, sharing reports
  through the central bank fraud database (DICT marks), and rule management without redeploying.
- Yield still missing: the annual income report for the tax return (informe de rendimentos), paying the
  withheld taxes to the government, investing the balances in real assets (CDB, government bonds) through a
  custodian, and daily balance snapshots so the end-of-day balance query does not scan the whole posting history.
- Bill payments still missing: a real banking partner adapter, scheduling payments for a future date, the
  clearing cut-off time (payments after it settle on the next business day), installment payment with a credit
  card, and PDF receipts.
- Pix still missing: a real PSP adapter for `PixGateway`, SMS confirmation of phone keys, dynamic QR codes
  (charges with expiry), the lower nighttime Pix limit (8 p.m. to 6 a.m.), MED for Pix exchanged with other
  institutions (through DICT infraction reports), and key portability and claims between institutions.
- Observability still missing: log aggregation (e.g. Loki) next to metrics and traces, Alertmanager routing alerts
  to on-call, SLO burn-rate alerts, and tail-based sampling so production keeps every failed trace at a low
  sampling rate.
- Security still missing: WebAuthn / passkeys and device binding with signed requests, step-up authentication
  that asks for the second factor on unusual outflows, resetting a forgotten PIN through an email code,
  encrypting the counterparty identifiers (documents and Pix keys) kept by the antifraud tables, and a secret
  manager instead of the development secrets in `docker-compose.yml`.
- Kubernetes still missing: scheduled jobs run on every replica (they are idempotent and claim work with
  `SKIP LOCKED`, but a lock such as ShedLock would avoid the duplicate scans), autoscaling on queue depth instead
  of CPU, TLS to Kafka and the databases in the kind setup, and GitOps delivery (Argo CD or Flux) of the published
  image. kind's default network plugin does not enforce NetworkPolicy.
