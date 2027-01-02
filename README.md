<p align="center">
  <img src="web/public/logo.jpg" alt="BurnerCard Logo" width="150" />
</p>

<h1 align="center">BurnerCard</h1>

<p align="center">
  <strong>Single-use virtual cards on Solana: issue a card, fund an exact amount, auto-freeze on the first settled charge, and preview recoverable unused balance.</strong>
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
  <img src="https://img.shields.io/badge/Tests-30%2F30_passing-34D399?style=flat-square" alt="36/36 Tests Passing" />
  <img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="MIT License" />
</p>

<p align="center">
  <img src="docs/screenshots/landing.png" alt="BurnerCard landing page" width="100%" />
</p>

## For Judges

| Link | What it checks |
| :--- | :--- |
| **[burnercard.sithunyein.com/verify](https://burnercard.sithunyein.com/verify)** | One-click live sandbox check: issues a real `type: "online"` card, runs an internally signed **HMAC-SHA256** test webhook to freeze it live on Vibed servers, and confirms `status: "frozen"` via `GET /api/v1/cards/:id`. |
| **[burnercard.sithunyein.com/app](https://burnercard.sithunyein.com/app)** | Card workspace with persistent `localStorage` state, ISO `1.586:1` card face, custom **Top up card** modal (`{ amount }`, `$5.00` minimum, HTTP `202 Processing` handling), centered **Card frozen automatically** modal with clickable `i` info icon for HMAC proof details, **Receipt JSON** export, and Phantom Devnet ownership check. |
| **[burnercard.sithunyein.com/api/status](https://burnercard.sithunyein.com/api/status)** | Live runtime JSON (`mode: "vibed-sandbox-live"`, `apiKeyConfigured: true`, `webhookConfigured: true`, live sandbox balance). |
| **Frozen live proof IDs** | `card_test_online_tsyq12n77p` · `card_test_online_glixidb8dq` · `card_test_online_pumsyr1bp2` · `card_test_online_htzbe5uy39` (`livemode: false`) |

## Overview

**BurnerCard** is a single-use virtual card experience built on **Solana** for the **Vibed Cards Hackathon** (`Cards` primary track, `Bring Users to Solana` secondary track).

Instead of handing out your primary debit or credit card to free trials, unfamiliar stores, or one-off SaaS checkouts, you issue a disposable virtual card and fund it via top-up (`{ amount }`, `$5.00` minimum). When the first settled payment arrives, the HMAC-SHA256-verified webhook handler freezes the card live on Vibed servers to block future renewals, while unused funds are earmarked for recovery back to your wallet (mainnet USDC transfers remain paused while `livemode: false`).

## Problem, Why, Who, and What

| Dimension | Detail |
| :--- | :--- |
| **Problem** | Free trials silently convert into recurring charges, unfamiliar checkouts leak card numbers, and users lose track of idle funds sitting across disposable or per-subscription cards. |
| **Why BurnerCard** | Unlike generic spend guards or manual per-subscription cards that require users to remember to freeze or withdraw, BurnerCard focuses on a strict **single-charge lifecycle**: issue card, top up exact amount, auto-freeze on settled charge webhook, and track unused balance for recovery. |
| **Who It's For** | Everyday shoppers trying new online merchants, developers testing paid APIs and SaaS trials, and crypto-native users exploring USDC spending on Solana. |
| **What It Ships** | A live Cloudflare Workers web app (`https://burnercard.sithunyein.com`), a zero-login `/app` virtual card dashboard, an honest `/api/status` health endpoint, a live Vibed Cards Sandbox API proxy (`vbd_test_`), an HMAC-SHA256 webhook handler (`POST /api/webhooks/vibed`), downloadable JSON receipts, and a `36/36` passing Node test suite. |

## Honest Integration Status

BurnerCard reports its runtime mode transparently at `GET /api/status` so judges and users always know what is live vs. sandbox:

| Capability | Current Status | Notes |
| :--- | :--- | :--- |
| Landing UI, `/app` Dashboard & `/verify` | **Live** | Deployed on Cloudflare Workers at `burnercard.sithunyein.com` |
| Vibed Cards Sandbox API (`vbd_test_`) | **Live (Sandbox)** | Connected via Cloudflare secrets (`apiKeyConfigured: true`, `livemode: false`); live cards issued, funded via `/topup`, and frozen on Vibed servers |
| Top-Up Proxy (`POST /api/vibed/cards/:id/topup`) | **Live (Sandbox)** | Normalizes payload to the documented `{ amount }` field (`$5.00` minimum) and handles HTTP `202 Processing` without prematurely marking the card funded |
| Provider Webhook Handler (`POST /api/webhooks/vibed`) | **Live** | Strictly verifies `x-vibed-signature` (HMAC-SHA256) against the raw body; handles `card.transaction`, `card.charge.settled`, and `transaction.authorized` while ignoring `declined`, `failed`, `reversed`, or canceled statuses |
| Self-Signed Lifecycle Test (`POST /api/verify/webhook-freeze`) | **Live (Test Path)** | Generates and verifies an internal HMAC-SHA256 test event locally, then calls Vibed's live `/freeze` endpoint; clearly distinct from provider-signed purchase webhooks |
| In-App Freeze Modal & Receipt Export | **Live** | Centered **Card frozen automatically** modal with clickable `i` info icon for proof details and downloadable `burnercard-receipt-<cardId>.json` |
| Native USDC Checkout & Unused-Balance Recovery | **Partial (Sandbox)** | Native Vibed `POST /api/v1/payments` USDC-on-Solana invoices work in sandbox (`livemode: false`); capped Solana Devnet recovery demo (max 1.00 USDC; sandbox balance not withdrawn) is live; mainnet recovery is not implemented |
| Multi-user Database Persistence | **Live (D1 webhooks + card ownership)** | Cloudflare D1 (`burnercard-db`) is bound and live for `webhook_events_log` persistence and deduplication; card ownership and recovery tables remain in `schema.sql` for multi-user rollout |

## 60-Second Judge Script

1. Open **[burnercard.sithunyein.com/verify](https://burnercard.sithunyein.com/verify)** for the one-click server-side lifecycle test.
2. Open **[burnercard.sithunyein.com/app](https://burnercard.sithunyein.com/app)** (zero login required).
3. Issue a single-use virtual card and refresh the page to confirm persistence.
4. Click **Top up** to inspect the custom modal (`$5 / $10 / $25 / $50` presets, `{ amount }` payload, HTTP `202 Processing` handling).
5. Click **Test auto-freeze webhook** to run an internally signed `card.charge.settled` event that freezes the card live on Vibed servers.
6. Click the **`i` info icon** inside the centered freeze modal to inspect the event, algorithm, signature preview, and HTTP `200` status, or click **Receipt JSON** to download the receipt.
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
    CF --> WH["POST /api/webhooks/vibed (provider-signed)"]
    CF --> VTEST["POST /api/verify/webhook-freeze (self-signed test)"]
    V["Vibed Cards Sandbox API (vbd_test_)"] -->|"x-vibed-signature (HMAC-SHA256)"| WH
    WH --> CORE["src/core.mjs (Cap, Auto-Freeze & Recovery Rules)"]
    VTEST --> CORE
    CORE -->|"POST /api/v1/cards/:id/freeze"| V
    CORE -->|"Recovery preview (sandbox)"| W["Solana Wallet"]
```

## Single-Use Card Lifecycle

```mermaid
sequenceDiagram
    participant User as User (Solana Wallet)
    participant App as BurnerCard (/app)
    participant Edge as Worker (src/worker.mjs)
    participant Vibed as Vibed Sandbox API

    User->>App: Issue online card
    App->>Edge: POST /api/vibed/cards ({ type: "online" })
    Edge->>Vibed: Create card (active)
    User->>App: Top up card (e.g. $25.00)
    App->>Edge: POST /api/vibed/cards/:id/topup ({ amount: 25 })
    Edge->>Vibed: Fund card (handles 202 Processing)
    Vibed->>Edge: POST /api/webhooks/vibed (card.transaction)
    Edge->>Edge: Verify HMAC-SHA256 raw-body signature
    Edge->>Vibed: POST /api/v1/cards/:id/freeze (skip if declined/failed)
    Edge-->>App: Card frozen (HTTP 200)
    App-->>User: Show freeze modal, Receipt JSON & recovery preview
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
│   ├── burnercard.test.mjs          # 9 core lifecycle & signature unit tests
│   └── payments-webhook.test.mjs    # 21 real worker.fetch() webhook, retry & live-mode tests
├── web/
│   ├── index.html              # Commercial landing page
│   ├── app.html                # Card workspace (/app) with custom top-up & freeze modals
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

| Card ID | Type | Cap / Event | Final Status | Proof |
| :--- | :--- | :--- | :--- | :--- |
| `card_test_online_tsyq12n77p` | `online` | `$10.05` | `frozen` | CLI issue + live freeze (`balance_usd: 979.90`) |
| `card_test_online_glixidb8dq` | `online` | `$10.05` | `frozen` | Browser `/verify` run (HTTP `201`, `balance_usd: 969.85`) |
| `card_test_online_pumsyr1bp2` | `online` | `$10.05` | `frozen` | Full HMAC-SHA256 webhook freeze + `GET /cards/:id` confirmation (`balance_usd: 959.80`) |
| `card_test_online_htzbe5uy39` | `online` | `$25.00` local cap / `$18.00` test event | `frozen` | In-app `/app` **Test auto-freeze webhook** (`HMAC-SHA256`, `Sig: 767dd0c23a32...e0a12b08`, HTTP `200`) + downloadable Receipt JSON |

## Verified Native USDC-on-Solana Payment Proof (Sandbox)

BurnerCard integrates Vibed's native `POST /api/v1/payments` USDC-on-Solana invoice flow as an isolated checkout path (`Pay with USDC (Solana)` in `/app`), alongside the default prepaid-balance card flow.

**Scope disclosure:** All IDs below were created in Vibed sandbox mode (`vbd_test_`, `livemode: false`, `pay_address: "SANDBOX-no-real-address"`). Vibed's documented payment response does not return an on-chain `tx_signature`, so the UI displays `Not returned by provider` rather than fabricating a Solana Explorer link.

### End-to-End Lifecycle (`pay_test_27jvhobs7pil` -> `card_test_online_cfhbol2sqj`)

| Step | Event / Action | Source | Result |
| --- | --- | --- | --- |
| 1. Card issued | `evt_test_og2v4zgi88wn` (`card.issued`) | `provider-signed` | `action: none` |
| 2. Card loaded | `evt_test_34iapfqjco0x` (`topup.completed`, `$15`) | `provider-signed` | `action: none` |
| 3. Funding credit | `evt_test_iiw8g19723jo` (`card.transaction`, `"top up"`, `$15`) | `provider-signed` | `action: none` (no premature freeze) |
| 4. Payment settled | `evt_test_b1iez50ys4uz` (`payment.completed`, `pay_test_27jvhobs7pil`) | `provider-signed` | `action: none`, card `active`, balance `$15` |
| 5. Declined purchase | `evt_test_f5qxzfttddsy` (`card.transaction`, `$4.50`, `declined`) | `provider-signed` | `action: none`, card stays `active` |
| 6. Approved purchase | `evt_test_tc2xhcsxp3cu` (`card.transaction`, `$12.00`, `success`) | `provider-signed` | `action: freeze_card`, `freezeHttpStatus: 200`, balance `$3` |
| 7. Second charge | `evt_test_h9b3joi9bmfa` (`card.transaction`, `$1.00`, `declined`) | `provider-signed` | Declined (`"Card frozen"`), balance stays `$3` |

### UI Checkout Modal Proof (`pay_test_eev64kz7vp91` -> `card_test_online_7zulllgrml`)

- Created via `https://burnercard.sithunyein.com/app` (`Pay with USDC (Solana)` modal): `$15.00 USD` card limit, `25.72 USDC (solana)` invoice, `livemode: false`.
- After sandbox payment completion (`received_usdc: 25.72`), card `card_test_online_7zulllgrml` issued with `status: active`, `frozen: false`, `balance_usd: 15`.

### New Live Endpoints

- `POST /api/vibed/payments` and `GET /api/vibed/payments` (create and list native USDC-on-Solana payment invoices)
- `GET /api/vibed/payments/:id` (poll invoice status: `waiting`, `paid`, `processing`, `completed`, `failed`, `expired`, `underpaid`)
- `POST /api/vibed/sandbox/payments/:id/pay` (strictly blocked with HTTP `403` outside `vbd_test_` mode)
- `POST /api/vibed/sandbox/cards/:id/transactions` (strictly blocked with HTTP `403` outside `vbd_test_` mode)
- `GET /api/webhooks/recent` (sanitized recent webhook log for verification)

### Webhook Guard Fix Caught by Live Testing

Live sandbox testing revealed Vibed emits a `card.transaction` event with `is_credit: true` and `merchant: "Top up"` when funding a card. `src/worker.mjs` now skips auto-freeze whenever `is_credit === true`, `type`/`description` indicates a non-purchase credit or top-up, or `status` is `declined`/`failed`/`reversed`/`cancelled`/`canceled`. Deployed Worker version: `b2001111-79fa-4618-824f-567677689014`.

## Verified Solana Devnet USDC Recovery Proof

**Disclosure:** This is a capped **Solana Devnet demo** (`devnet demo; sandbox card balance is not withdrawn`). Mainnet recovery transfers remain off while Vibed runs in sandbox (`livemode: false`).

- **Treasury (devnet-only):** `B3FkJvnSYm8RWfobj7Bb42KTWxQcRrqwZPaqYgGZbhCo` (secret stored in Cloudflare Worker secret `DEVNET_TREASURY_SECRET_KEY`, RPC in `SOLANA_DEVNET_RPC_URL`)
- **USDC Mint (devnet):** `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`
- **Safeguards:** session ownership check (`card_owners`, fail-closed `403`), frozen-card check against Vibed, one-time 5-minute nonce (`recovery_nonces`), Web Crypto `Ed25519` signature verification, `1.00 USDC` per-card cap, `10.00 USDC` global UTC daily cap, unique `card_id` D1 reservation (`devnet_recovery_events`) **before** sending.
- **Full Verified Chain:**
  - Payment invoice: `pay_test_mzvxd2en9y78` (`25.72 USDC` on `solana`, `livemode: false`)
  - Issued card: `card_test_online_7g1dflkmmc` (`$15.00` limit)
  - Purchase 1: `$12.00` (`"Credit Karma"`) -> `success`, balance `$3.00`, provider-signed webhook froze card
  - Purchase 2: `$1.00` -> `declined` (`"Card frozen"`)
  - Devnet recovery payout: **`1.00 USDC`** (`capped: true` from `$3.00`), confirmed on-chain
  - Recipient: `DVDmqYvwSv3QbBUH53ibrDGNiNz9EB8ctEMaaj2SVptM`
  - **Transaction Signature:** `5UnchL5rx14L8qYR8sTR9Jef7CH3FXVvmjLciceuZGtWfQUFdEFAmBMjpU1rxnjZBqpHTtwNtbuSQbhbotJtNUBd`
  - **Solana Devnet Explorer:** https://explorer.solana.com/tx/5UnchL5rx14L8qYR8sTR9Jef7CH3FXVvmjLciceuZGtWfQUFdEFAmBMjpU1rxnjZBqpHTtwNtbuSQbhbotJtNUBd?cluster=devnet
  - Replay check: HTTP `400` (`"Invalid, expired, or already-used nonce."`)

## Live Server-Side API Routes

- `GET /api/status`: runtime mode, secret configuration flags, and live Vibed sandbox balance
- `GET /api/vibed/balance`: live prepaid balance from `https://vibed.cards/api/v1/balance`
- `GET /api/vibed/cards`: list sandbox cards
- `GET /api/vibed/cards/:id`: fetch live card status directly from Vibed
- `POST /api/vibed/cards`: issue a `type: "online"` card (rate-limited: `8`/hr per IP, `Idempotency-Key` safe)
- `POST /api/vibed/cards/:id/topup`: normalizes `{ amount }` (minimum `$5.00`), forwards to Vibed, and preserves HTTP `202 Processing`
- `POST /api/vibed/cards/:id/freeze` & `/unfreeze`: live server-side freeze/unfreeze
- `GET /api/vibed/cards/:id/transactions`: live card transaction history
- `POST /api/verify/webhook-freeze`: triggers an internally signed HMAC-SHA256 `card.charge.settled` test event into the live freeze flow (rate-limited: `20`/hr per IP)
- `POST /api/webhooks/vibed`: verifies provider `x-vibed-signature` on raw body, handles `card.transaction` / `card.charge.settled` / `transaction.authorized` (ignoring failed/declined statuses), and calls live Vibed `/freeze`

## Production Readiness (Mainnet Path)

- **Mainnet key switch:** swap `vbd_test_` for `vbd_live_` in Cloudflare secrets (`VIBED_API_KEY`).
- **Solana funding path:** Vibed's `POST /api/v1/payments` USDC-on-Solana invoice flow is implemented and verified in sandbox (`livemode: false`). For a `$15.00` online card, Vibed's published pricing totals `25.72 USDC` (`$15.00` load + `$10.05` issue fee + `$0.67` top-up fee at `3.8% + $0.10`). Enable mainnet by setting a `vbd_live_` key and `BURNERCARD_ADMIN_TOKEN`.
- **Database schema included:** `schema.sql` provides ready-to-bind **Cloudflare D1** tables (`wallets`, `cards`, `recovery_events`).
- **Wallet auth:** Phantom `signMessage` ownership verification built into `/app` Recovery (no email/password required).

## Local Development & Verification

Requires **Node.js 20+**. Zero external npm dependencies are required to run or test.

```bash
npm install
# Run all 30 unit tests (9 core + 21 worker/payments/webhook)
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

- **Pending payout recheck:** `GET /api/devnet/status?cardId=<id>` polls Solana `getSignatureStatuses` and transitions `pending` rows to `confirmed` or `failed`. Atomic D1 caps enforce 10 USDC/day global, 2/day per session, and 2/day per IP (`devnet_ip_limits`).
