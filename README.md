# BloxStar — independent production system (Vercel + PostgreSQL + Resend + MoonPay)

This folder is the **entire production system**. It runs on Vercel Functions and an
external PostgreSQL database. It has **no Lovable Cloud, no Supabase and no Lovable
runtime dependency**: nothing here imports a Lovable service, and the browser talks
only to same-origin `/api/public/*`.

```
public/index.html                the verified BloxStar storefront (= bloxstar_production_FINAL.html)
api/health.ts                    GET  /api/health
api/public/auth/send-code.ts     POST /api/public/auth/send-code
api/public/auth/verify-code.ts   POST /api/public/auth/verify-code
api/public/auth/session.ts       POST /api/public/auth/session
api/public/email/send.ts         POST /api/public/email/send
api/public/orders.ts             POST | GET | PATCH /api/public/orders
api/public/abandoned-cart.ts     POST /api/public/abandoned-cart
api/public/transak-widget-url.ts POST -> 410 (provider removed, kept for compatibility)
api/public/nowpayments/…         POST -> 410 (provider removed, kept for compatibility)
lib/                             db, http/CORS, security (OTP/sessions/rate limits), pricing, Resend
migrations/001_init.sql          products, admin_emails, otp_codes, rate_events, sessions, orders,
                                 order_items, email_log, abandoned_carts, order_events
data/products.json               the 341-product catalogue (ids, names, games, categories, tiers,
                                 prices, images) — every item on sale
scripts/migrate.ts               apply migrations
scripts/seed.ts                  seed catalogue + admin emails (idempotent)
scripts/build-frontend.mjs       regenerates public/index.html from the source page
scripts/local-server.mjs         run the exact same handlers locally, no Vercel needed
tests/                           vitest: pricing, security primitives, real end-to-end API tests
```

## Environment variables (Vercel → Project → Settings → Environment Variables)

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string (Neon/RDS/self-hosted). Server-side only. |
| `SESSION_SECRET` | yes | ≥24 random chars. Pepper for OTP hashes and session-token hashes. |
| `RESEND_API_KEY` | yes | Resend API key. **Server-side only — never in the page.** |
| `ALLOWED_ORIGINS` | no | Default `https://www.bloxistar.com,https://bloxistar.com`. Never `*`. |
| `ADMIN_EMAILS` | seed only | Comma list seeded into `admin_emails`. |
| `BLOXSTAR_API_URL` | no | Only for external callers; the storefront uses same-origin. |
| `DEFAULT_STOCK` | no | Stock applied to new catalogue rows on seed (default 12). |

No MoonPay secret key is required: payment verification is a **manual admin workflow**.

## Deploy to Vercel

```bash
cd vercel
npm i -g vercel
vercel link                      # create/pick the project
vercel env add DATABASE_URL production
vercel env add SESSION_SECRET production
vercel env add RESEND_API_KEY production
vercel deploy --prod
```

Then prepare the database once (from any machine that can reach it):

```bash
DATABASE_URL=... npm run migrate
DATABASE_URL=... ADMIN_EMAILS="business@bloxistar.com,…" npm run seed
curl https://www.bloxistar.com/api/health     # {"ok":true,"database":"up","products":341}
```

## Domain / DNS

In Vercel → Project → Domains add **both** `www.bloxistar.com` (primary) and
`bloxistar.com`. Point DNS at Vercel (`CNAME www → cname.vercel-dns.com`,
apex `A 76.76.21.21` or Vercel's current apex target). `vercel.json` already
308-redirects every apex request to `https://www.bloxistar.com/...`.

## Local run / verification

```bash
npm install
npm run typecheck
DATABASE_URL=... SESSION_SECRET=... npm test          # includes real DB end-to-end tests
DATABASE_URL=... SESSION_SECRET=... node scripts/local-server.mjs 3100
```

## Security model (do not weaken)

* Price, subtotal, fee (4.5% / $3.99 min), total, status, paid, stock and admin are
  **always computed server-side**; the equivalent client fields are ignored.
* One `intentId` → at most one order (replay protection); stock is reserved inside a
  `SELECT … FOR UPDATE` transaction, deducted exactly once on admin confirm and
  released/restored exactly once on cancel.
* Returning from MoonPay never marks an order paid. Only a session whose email is in
  `admin_emails` can confirm/cancel; confirmation is idempotent.
* OTPs: 6 digits from `crypto.randomInt`, stored as HMAC-SHA256, 10-minute expiry,
  single use, 5 attempts max, per-email cooldown/hour/day plus per-IP hour/day limits
  enforced in the API (the browser limiter is UX only).
* Sessions: 256-bit tokens, only their HMAC is stored, 7-day expiry, revocable.
* Resend is the only mail provider; sender/reply-to are forced server-side.
* CORS is an explicit allow-list; the API returns no `*`.
