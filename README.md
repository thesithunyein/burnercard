<p align="center">
  <img src="web/public/logo.jpg" alt="BurnerCard Logo" width="150" />
</p>

<h1 align="center">BurnerCard</h1>

<p align="center">
  <strong>Exact USDC amount, one charge only, auto-freeze the instant it settles, unused funds recovered automatically.</strong>
</p>

<p align="center">
  <a href="https://burnercard.sithunyein.com/app">Launch /app</a> ·
  <a href="https://burnercard.sithunyein.com/verify">Quick Verify</a> ·
  <a href="https://burnercard.sithunyein.com/api/status">Live API Status</a> ·
  <a href="https://vibed.cards/hackathon">Vibed Cards Hackathon</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Solana-USDC-162A22?style=flat-square" alt="Solana USDC" />
  <img src="https://img.shields.io/badge/Runtime-Cloudflare_Workers-F38020?style=flat-square" alt="Cloudflare Workers" />
  <img src="https://img.shields.io/badge/Tests-9%2F9_passing-34D399?style=flat-square" alt="9/9 Tests Passing" />
  <img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="MIT License" />
</p>

<p align="center">
  <img src="docs/screenshots/landing.png" alt="BurnerCard landing page" width="100%" />
</p>

## For Judges

| Link | What it checks |
| :--- | :--- |
| **[burnercard.sithunyein.com/verify](https://burnercard.sithunyein.com/verify)** | One-click live sandbox check: issues a real `type: "online"` card, fires an **HMAC-SHA256 signed** `card.charge.settled` webhook to freeze it live on Vibed servers, and confirms `status: "frozen"` via `GET /api/v1/cards/:id`. |
| **[burnercard.sithunyein.com/app](https://burnercard.sithunyein.com/app)** | Commercial card workspace with persistent `localStorage` state, ISO `1.586:1` card face, live card issue/top-up/freeze/unfreeze/transactions, in-app **Test auto-freeze webhook** with collapsible HMAC verification details, **Receipt JSON** export, and Phantom Devnet ownership check. |
| **[burnercard.sithunyein.com/api/status](https://burnercard.sithunyein.com/api/status)** | Live runtime JSON (`mode: "vibed-sandbox-live"`, `apiKeyConfigured: true`, `webhookConfigured: true`, live sandbox balance). |
| **Frozen live proof IDs** | `card_test_online_tsyq12n77p` · `card_test_online_glixidb8dq` · `card_test_online_pumsyr1bp2` · `card_test_online_htzbe5uy39` (`livemode: false`) |

## Overview

**BurnerCard** is a single-use virtual card experience built on **Solana** for the **Vibed Cards Hackathon** (`Cards` primary track, `Bring Users to Solana` secondary track).

Instead of handing out your primary debit or credit card to free trials, unfamiliar stores, or one-off SaaS checkouts, you mint a disposable virtual card locked to an exact USDC cap. The moment the first payment settles, an HMAC-SHA256-verified webhook freezes the card automatically, blocks every future renewal attempt, and makes every unused cent recoverable back to your wallet.

## Problem, Why, Who, and What

| Dimension | Detail |
| :--- | :--- |
| **Problem** | Free trials silently convert into recurring charges, unfamiliar checkouts leak card numbers, and users lose track of idle funds sitting across disposable or per-subscription cards. |
| **Why BurnerCard** | Unlike generic spend guards or manual per-subscription cards that require users to remember to freeze or withdraw, BurnerCard enforces a strict **single-charge lifecycle**: exact cap, one settled payment, instant webhook auto-freeze, and automatic unused-balance recovery. |
| **Who It's For** | Everyday shoppers trying new online merchants, developers testing paid APIs and SaaS trials, and crypto-native users bridging USDC onto Solana for safe real-world spending. |
| **What It Ships** | A live Cloudflare Workers web app (`https://burnercard.sithunyein.com`), a zero-login `/app` virtual card dashboard, an honest `/api/status` health endpoint, a live Vibed Cards Sandbox API proxy (`vbd_test_`), an HMAC-SHA256 webhook processor (`POST /api/webhooks/vibed`), downloadable JSON receipts, and a `9/9` passing Node test suite. |

## Honest Integration Status

BurnerCard reports its runtime mode transparently at `GET /api/status` so judges and users always know what is live vs. sandbox:

| Capability | Current Status | Notes |
| :--- | :--- | :--- |
| Landing UI, `/app` Dashboard & `/verify` | **Live** | Deployed on Cloudflare Workers at `burnercard.sithunyein.com` |
| Vibed Cards Sandbox API (`vbd_test_`) | **Live (Sandbox)** | Connected via Cloudflare secrets (`apiKeyConfigured: true`, `livemode: false`); live cards issued and frozen on Vibed servers |
| HMAC-SHA256 Webhook Handler (`POST /api/webhooks/vibed`) | **Live** | Strictly verifies `x-vibed-signature` using `VIBED_WEBHOOK_SECRET` and triggers live `/freeze` |
| In-App Auto-Freeze Check & Receipt Export | **Live** | User-facing freeze notification with collapsible HMAC proof details and downloadable `burnercard-receipt-<cardId>.json` |
| Exact-limit Issuance, Charge, Freeze & Recovery Logic | **Live** | Covered by `9/9` passing unit tests in `tests/burnercard.test.mjs` |
| Honest Mode Reporting (`GET /api/status`) | **Live** | Reports `runtime: "cloudflare-workers"`, `mode: "vibed-sandbox-live"`, and live sandbox balance |
| Multi-user Database Persistence | **Schema Ready** | Browser `localStorage` persistence is live in `/app`; `schema.sql` is ready to bind to Cloudflare D1 (`burnercard-db`) |

## 60-Second Judge Script

1. Open **[burnercard.sithunyein.com/verify](https://burnercard.sithunyein.com/verify)** for the one-click server-side lifecycle test.
2. Open **[burnercard.sithunyein.com/app](https://burnercard.sithunyein.com/app)** (zero login required).
3. Issue a single-use virtual card and refresh the page to confirm persistence.
4. Click **Test auto-freeze webhook** to run a signed `card.charge.settled` webhook that freezes the card live on Vibed servers.
5. Expand **View verification details** inside the freeze notification to inspect the event, algorithm, signature preview, and HTTP `200` status.
6. Click **Receipt JSON** to download or copy the signed verification receipt.
7. Optionally verify the live API status endpoint directly:
   ```bash
   curl -s https://burnercard.sithunyein.com/api/status
   ```

## System Architecture

```mermaid
flowchart LR
    U["User / Judge Browser"] --> CF["Cloudflare Workers Edge (burnercard.sithunyein.com)"]
    CF --> ASSETS["Static Assets (web/index.html, web/app.html, web/verify.html, logo.jpg)"]
    CF --> STATUS["GET /api/status"]
    CF --> WH["POST /api/webhooks/vibed"]
    CF --> VTEST["POST /api/verify/webhook-freeze"]
    V["Vibed Cards Sandbox API (vbd_test_)"] -->|"x-vibed-signature (HMAC-SHA256)"| WH
    WH --> CORE["src/core.mjs (Cap, Auto-Freeze & Recovery Rules)"]
    VTEST --> CORE
    CORE -->|"POST /api/v1/cards/:id/freeze"| V
    CORE -->|"Unused USDC earmarked"| W["Solana Wallet"]
```

## Single-Use Card Lifecycle

```mermaid
sequenceDiagram
    participant User as User (Solana Wallet)
    participant App as BurnerCard (/app)
    participant Edge as Worker (src/worker.mjs)
    participant Merchant as Merchant Checkout

    User->>App: Set exact USDC cap (e.g. $25.00)
    App-->>User: Single-use virtual card issued (Active)
    User->>Merchant: Pay once ($18.00)
    Merchant->>Edge: POST /api/webhooks/vibed (card.charge.settled)
    Edge->>Edge: Verify HMAC-SHA256 signature
    Edge-->>App: Freeze card live (HTTP 200)
    Merchant->>App: Recurring renewal attempt
    App-->>Merchant: DECLINED (card frozen)
    App-->>User: Export receipt JSON & recover unused USDC
```

## Project Structure

```text
burnercard/
├── api/
│   ├── status.js               # Vercel-compatible GET /api/status handler
│   └── webhooks/
│       └── vibed.js            # Vercel-compatible POST /api/webhooks/vibed handler
├── src/
│   ├── core.mjs                # Single-use cap, auto-freeze, recovery, HMAC verification
│   ├── dev-server.mjs          # Local Node development server
│   └── worker.mjs              # Cloudflare Workers entry (assets + /api/* routes)
├── tests/
│   └── burnercard.test.mjs     # 9 unit tests (node --test)
├── web/
│   ├── index.html              # Commercial landing page
│   ├── app.html                # Card workspace (/app) with webhook proof & receipt export
│   ├── verify.html             # One-click live sandbox verifier (/verify)
│   └── public/
│       ├── logo.jpg            # Brand mark
│       └── logo.svg            # Legacy vector mark
├── .env.example                # VIBED_API_KEY & VIBED_WEBHOOK_SECRET template
├── CODE_OF_CONDUCT.md          # Community standards
├── LICENSE                     # MIT License
├── README.md                   # Project overview & judge guide
├── SECURITY.md                 # Vulnerability reporting & webhook security model
├── package.json                # Zero-dependency ESM package & scripts
├── schema.sql                  # Ready-to-bind Cloudflare D1 schema
├── vercel.json                 # Legacy Vercel rewrite config
└── wrangler.jsonc              # Cloudflare Workers deployment config
```

## Verified Live Test Cards (Frozen on Vibed Servers)

| Card ID | Type | Cap / Charge | Final Status | Proof |
| :--- | :--- | :--- | :--- | :--- |
| `card_test_online_tsyq12n77p` | `online` | `$10.05` | `frozen` | CLI issue + live freeze (`balance_usd: 979.90`) |
| `card_test_online_glixidb8dq` | `online` | `$10.05` | `frozen` | Browser `/verify` run (HTTP `201`, `balance_usd: 969.85`) |
| `card_test_online_pumsyr1bp2` | `online` | `$10.05` | `frozen` | Full HMAC-SHA256 webhook freeze + `GET /cards/:id` confirmation (`balance_usd: 959.80`) |
| `card_test_online_htzbe5uy39` | `online` | `$25.00` cap / `$18.00` event | `frozen` | In-app `/app` **Test auto-freeze webhook** (`HMAC-SHA256`, `Sig: 767dd0c23a32...e0a12b08`, HTTP `200`) + downloadable Receipt JSON |

## Live Server-Side API Routes

- `GET /api/status`: runtime mode, secret configuration flags, and live Vibed sandbox balance
- `GET /api/vibed/balance`: live prepaid balance from `https://vibed.cards/api/v1/balance`
- `GET /api/vibed/cards`: list sandbox cards
- `GET /api/vibed/cards/:id`: fetch live card status directly from Vibed
- `POST /api/vibed/cards`: issue a `type: "online"` card (rate-limited: `8`/hr per IP, `Idempotency-Key` safe)
- `POST /api/vibed/cards/:id/topup`: top up exact USD amount (`>= $5`)
- `POST /api/vibed/cards/:id/freeze` & `/unfreeze`: live server-side freeze/unfreeze
- `GET /api/vibed/cards/:id/transactions`: live card transaction history
- `POST /api/verify/webhook-freeze`: triggers an HMAC-SHA256 signed `card.charge.settled` event into the live freeze flow (rate-limited: `20`/hr per IP)
- `POST /api/webhooks/vibed`: verifies HMAC signature and calls live Vibed `/freeze`

## Production Readiness (Mainnet Path)

- **Zero-code mainnet switch:** swap `vbd_test_` for `vbd_live_` in Cloudflare secrets (`VIBED_API_KEY`).
- **Database schema included:** `schema.sql` provides ready-to-bind **Cloudflare D1** tables (`wallets`, `cards`, `recovery_events`).
- **Wallet auth:** Phantom `signMessage` ownership verification built into `/app` Recovery (no email/password required).

## Local Development & Verification

Requires **Node.js 20+**. Zero external npm dependencies are required to run or test.

```bash
# Run all 9 unit tests
npm test

# Start local dev server
npm run dev
```

To deploy to Cloudflare Workers:

```bash
npx wrangler deploy
```

### Environment Variables

See `.env.example`:
- `VIBED_API_KEY`: Optional locally. When unset, BurnerCard runs in simulation mode. Production uses `vbd_test_` in Cloudflare secrets.
- `VIBED_WEBHOOK_SECRET`: When set, `POST /api/webhooks/vibed` strictly enforces HMAC-SHA256 signature verification.

## Security

See **[SECURITY.md](SECURITY.md)** for the threat model, webhook signature verification details, secret handling, and responsible disclosure instructions.

## Code of Conduct

See **[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)** for community and contributor standards.

## License

Released under the **[MIT License](LICENSE)**.
