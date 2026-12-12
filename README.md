# Mini Billing Service (Paystack test mode)

A learning project: subscription billing built around the failure cases that matter.
Test mode only. It has not run in production.

## What works so far
- Prisma schema: customers, plans, subscriptions, payments, refunds, append-only ledger, raw webhook events
- `POST /subscriptions`: creates a pending subscription and payment, initializes a Paystack transaction,
  returns the checkout URL. The amount always comes from the plan table, never from the client.
- `POST /webhooks/paystack`: HMAC SHA512 signature check on the raw body, idempotent processing,
  amount check, then (atomically) payment paid + ledger entry + subscription active + saved authorization
- Renewal job (`npm run renew`): charges due subscriptions with a deterministic reference
  (`renew_<sub>_<period>_try<n>`) so re-running never double-charges
- Failed renewals: subscription goes PAST_DUE and retries after 1, 3 and 7 days, then is canceled
- Network errors during a charge are NOT treated as failures: the payment stays PENDING for reconciliation
- Money stored as integers in kobo; "paid" is only ever set by the verified webhook
- 19 Jest and Supertest tests

## Run
    npm install
    cp .env.example .env      # add DATABASE_URL and your TEST secret key
    npx prisma migrate dev --name init
    npm test
    npm start

Seed a plan first (e.g. in `npx prisma studio`): name "Basic", amountKobo 500000, intervalDays 30.
Expose your server with a tunnel (e.g. ngrok) and set the webhook URL in your Paystack test dashboard.

## Design decisions
- Webhook is the source of truth; API responses never mark a payment as paid.
- Idempotency at two layers: unique WebhookEvent key, and unique Payment reference.
- Renewals extend from the old period end so billing dates do not drift.
- Unknown-outcome charges are left PENDING instead of guessed.

## Next steps
1. Refund endpoint with reversing ledger entries
2. Reconciliation script comparing Paystack transactions to the Payment table
   (it should also catch stuck PENDING renewals)
3. Email notifications on failed payments
