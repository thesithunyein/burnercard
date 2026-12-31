# Security Policy

## Supported Versions

BurnerCard is actively maintained on the `main` branch and deployed at `https://burnercard.sithunyein.com`.

## Security Model

- **Zero secrets in client code:** All API keys (`VIBED_API_KEY`) and webhook signing secrets (`VIBED_WEBHOOK_SECRET`) are server-side environment bindings only.
- **Webhook integrity:** When `VIBED_WEBHOOK_SECRET` is configured, `POST /api/webhooks/vibed` verifies the `x-vibed-signature` header using HMAC-SHA256 and rejects tampered or unsigned requests with HTTP `401`.
- **Fail-closed defaults:** Invalid card amounts (`<= 0` or below `$0.50`), over-limit charges, post-freeze recurring charges, and malformed webhook payloads are rejected explicitly.
- **No custody claims:** Until live Vibed sandbox/production credentials are configured, BurnerCard clearly reports simulation mode via `GET /api/status` and never requests real wallet private keys or seed phrases.

## Reporting a Vulnerability

Please do **not** open a public GitHub issue for security vulnerabilities. Report suspected issues privately by contacting the maintainer via GitHub (`@thesithunyein`) with reproduction steps, impact, and any relevant request/response payloads.
