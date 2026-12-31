<p align="center"><img src="web/public/logo.jpg" alt="BurnerCard" width="112" /></p>

<p align="center">
  <img src="./web/public/logo.jpg" width="76" height="76" alt="BurnerCard Logo" />
</p>

<h1 align="center">BurnerCard</h1>

<p align="center">
  <strong>Single-use virtual cards with an exact USDC limit that automatically freeze after one payment.</strong><br />
  Built for the Vibed Cards Hackathon on Solana (Cards &amp; Bring Users to Solana).
</p>

## Why BurnerCard

People avoid entering real card numbers into free trials, unfamiliar online stores, or one-time checkouts because of surprise renewals and card leaks. **BurnerCard** turns Solana USDC into disposable, exact-limit virtual cards that automatically freeze the moment the first charge lands, letting you recover every unused cent.

## Architecture

```mermaid
flowchart LR
  User["User Browser (/app)"] --> UI["BurnerCard UI (Kaori Forest & Mist)"]
  UI --> Issue["Issue Exact-Limit Card"]
  Issue --> Vibed["Vibed Cards API (Adapter Ready)"]
  Vibed -->|"POST /api/webhooks/vibed"| Webhook["HMAC-Verified Auto-Freeze Handler"]
  Webhook -->|"1/1 charge settled"| Freeze["Auto-Freeze Card"]
  Freeze --> Recover["Recover Unused USDC to Solana Wallet"]
```

## Quick Start & Tests

```bash
npm test
npm run dev
```

Open:
- Landing page: `http://localhost:5175/`
- Interactive app: `http://localhost:5175/app`

## Honest Status

| Component | Status |
|---|---|
| Kaori-inspired Landing Page (`/`) & Interactive App (`/app`) | **Live** |
| Exact-limit issuance, webhook auto-freeze, second-charge decline & USDC recovery engine | **Live (`9/9` tests passing)** |
| Serverless `/api/status` & HMAC-verified `/api/webhooks/vibed` | **Live** |
| Live Vibed Cards API sandbox keys | **Adapter ready; runs honestly in `sandbox-simulation` until keys are configured** |

## License

MIT


