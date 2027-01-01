import { getProviderMode, verifyWebhookSignature } from "./core.mjs";


// Lightweight in-memory per-IP rate limit (protects finite sandbox balance)
const issueBuckets = new Map();
function checkIssueRateLimit(request, limit = 8, windowMs = 3600_000) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const now = Date.now();
  const prev = (issueBuckets.get(ip) || []).filter((t) => now - t < windowMs);
  if (prev.length >= limit) return false;
  prev.push(now);
  issueBuckets.set(ip, prev);
  return true;
}


async function signHmacHex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const VIBED_BASE_URL = "https://vibed.cards";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

function resolveMode(env) {
  const key = (env.VIBED_API_KEY || "").trim();
  if (key.startsWith("vbd_live_")) return "vibed-production";
  if (key.startsWith("vbd_test_")) return "vibed-sandbox-live";
  return getProviderMode(env).mode || "sandbox-simulation";
}

async function vibedFetch(env, path, options = {}) {
  const key = (env.VIBED_API_KEY || "").trim();
  if (!key) {
    return { ok: false, status: 503, data: { error: "VIBED_API_KEY not configured on Worker." } };
  }
  const baseUrl = (env.VIBED_API_BASE_URL || VIBED_BASE_URL).replace(/\/$/, "");
  const headers = {
    authorization: `Bearer ${key}`,
    "content-type": "application/json",
    ...(options.headers || {})
  };
  const res = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  return { ok: res.ok, status: res.status, data };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    const prevKey = process.env.VIBED_API_KEY;
    const prevSecret = process.env.VIBED_WEBHOOK_SECRET;
    if (env.VIBED_API_KEY && !process.env.VIBED_API_KEY) process.env.VIBED_API_KEY = env.VIBED_API_KEY;
    if (env.VIBED_WEBHOOK_SECRET && !process.env.VIBED_WEBHOOK_SECRET) process.env.VIBED_WEBHOOK_SECRET = env.VIBED_WEBHOOK_SECRET;

    try {
      const mode = resolveMode(env);
      const baseUrl = (env.VIBED_API_BASE_URL || VIBED_BASE_URL).replace(/\/$/, "");
      const webhookConfigured = Boolean((env.VIBED_WEBHOOK_SECRET || "").trim());

      // === Live runtime status ===
      if (pathname === "/api/status") {
        if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
        const status = {
          ok: true,
          runtime: "cloudflare-workers",
          mode,
          baseUrl,
          apiKeyConfigured: Boolean((env.VIBED_API_KEY || "").trim()),
          webhookConfigured
        };
        if (status.apiKeyConfigured) {
          const bal = await vibedFetch(env, "/api/v1/balance");
          if (bal.ok) {
            status.balanceUsd = bal.data.balance_usd ?? bal.data.balanceUsd ?? null;
          } else {
            status.balanceCheckError = bal.data.error || `HTTP ${bal.status}`;
          }
        }
        return json(status);
      }

      // === Live Vibed Cards Sandbox Proxy Routes ===
      if (pathname === "/api/vibed/balance") {
        if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
        const r = await vibedFetch(env, "/api/v1/balance");
        return json(r.data, r.status);
      }

      if (pathname === "/api/vibed/cards") {
        if (request.method === "GET") {
          const r = await vibedFetch(env, "/api/v1/cards");
          return json(r.data, r.status);
        }
        if (request.method === "POST") {
          if (!checkIssueRateLimit(request, 8)) {
            return json({ error: "Sandbox rate limit reached. Try again later." }, 429);
          }
          const body = await request.json().catch(() => ({}));
          const payload = {
            type: "online",
            ...body
          };
          const idem = request.headers.get("idempotency-key") || `bc_${crypto.randomUUID()}`;
          const r = await vibedFetch(env, "/api/v1/cards", {
            method: "POST",
            headers: { "Idempotency-Key": idem },
            body: JSON.stringify(payload)
          });
          return json(r.data, r.status);
        }
        return json({ error: "Method not allowed" }, 405);
      }

      
      const cardDetailMatch = pathname.match(/^\/api\/vibed\/cards\/([^/]+)$/);
      if (cardDetailMatch) {
        if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
        const [, singleId] = cardDetailMatch;
        const r = await vibedFetch(env, `/api/v1/cards/${encodeURIComponent(singleId)}`);
        return json(r.data, r.status);
      }

      // Real HMAC-signed webhook trigger -> runs live verifyWebhookSignature + Vibed /freeze
      if (pathname === "/api/verify/webhook-freeze") {
        if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
        if (!checkIssueRateLimit(request, 20)) {
          return json({ error: "Sandbox rate limit reached. Try again later." }, 429);
        }
        const body = await request.json().catch(() => ({}));
        const cardId = String(body.cardId || "").trim();
        const amountUsd = Number(body.amountUsd ?? 18.4);
        if (!cardId) return json({ error: "cardId is required" }, 400);

        const secret = (env.VIBED_WEBHOOK_SECRET || "").trim();
        const payloadObj = {
          eventType: "card.charge.settled",
          cardId,
          amountUsd,
          source: "signed_webhook_lifecycle",
          timestamp: new Date().toISOString()
        };
        const rawBody = JSON.stringify(payloadObj);
        const sigHex = secret ? await signHmacHex(secret, rawBody) : "";
        const signatureVerified = verifyWebhookSignature(rawBody, sigHex, secret);
        if (!signatureVerified) {
          return json({ error: "Internal webhook signature check failed." }, 500);
        }

        const fr = await vibedFetch(env, `/api/v1/cards/${encodeURIComponent(cardId)}/freeze`, {
          method: "POST",
          headers: { "Idempotency-Key": `wh_freeze_${cardId}` },
          body: "{}"
        });

        return json({
          ok: fr.ok,
          event: payloadObj,
          signatureAlgorithm: "HMAC-SHA256",
          signaturePreview: sigHex ? `${sigHex.slice(0, 12)}...${sigHex.slice(-8)}` : "unsigned-sandbox",
          signatureVerified,
          freezeResult: { status: fr.status, response: fr.data }
        }, fr.ok ? 200 : fr.status);
      }

      const cardActionMatch = pathname.match(/^\/api\/vibed\/cards\/([^/]+)\/(topup|freeze|unfreeze|transactions)$/);
      if (cardActionMatch) {
        const [, cardId, action] = cardActionMatch;
        if (action === "transactions") {
          if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
          const r = await vibedFetch(env, `/api/v1/cards/${encodeURIComponent(cardId)}/transactions`);
          return json(r.data, r.status);
        }
        if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
        const raw = await request.text();
        let outBody = raw || "{}";
        if (action === "topup") {
          const parsed = raw ? JSON.parse(raw) : {};
          const amt = Number(parsed.amount ?? parsed.amount_usd);
          if (!Number.isFinite(amt) || amt < 5) {
            return json({ error: "Minimum top-up amount is $5.00 USD." }, 400);
          }
          outBody = JSON.stringify({ amount: Number(amt.toFixed(2)) });
        }
        const idem = request.headers.get("idempotency-key") || `bc_${crypto.randomUUID()}`;
        const r = await vibedFetch(env, `/api/v1/cards/${encodeURIComponent(cardId)}/${action}`, {
          method: "POST",
          headers: { "Idempotency-Key": idem },
          body: outBody
        });
        return json(r.data, r.status);
      }

      // === Auto-freeze Webhook Handler ===
      if (pathname === "/api/webhooks/vibed") {
        if (request.method !== "POST") return json({ error: "Method not allowed. Use POST." }, 405);
        const rawBody = await request.text();
        const signature = request.headers.get("x-vibed-signature") || "";
        const secret = env.VIBED_WEBHOOK_SECRET || process.env.VIBED_WEBHOOK_SECRET || "";
        if (!verifyWebhookSignature(rawBody, signature, secret)) {
          return json({ error: "Invalid webhook signature." }, 401);
        }
        const payload = rawBody ? JSON.parse(rawBody) : {};
        const eventType = payload.eventType || payload.type || "card.charge.settled";
        const cardId = payload.cardId || payload.card_id || payload.data?.card_id || "unknown";
        const amountUsd = payload.amountUsd ?? payload.amount_usd ?? payload.amount ?? payload.data?.amount_usd ?? 0;
        const txStatus = String(payload.status || payload.data?.status || "").toLowerCase();
        const isFailedTx = ["declined", "failed", "reversed", "cancelled", "canceled"].includes(txStatus);
        const shouldFreeze = !isFailedTx && (
          eventType === "card.charge.settled" ||
          eventType === "transaction.authorized" ||
          eventType === "card.transaction"
        );

        let freezeResult = null;
        if (shouldFreeze && cardId !== "unknown" && (env.VIBED_API_KEY || "").trim()) {
          const fr = await vibedFetch(env, `/api/v1/cards/${encodeURIComponent(cardId)}/freeze`, {
            method: "POST",
            headers: { "Idempotency-Key": `freeze_${cardId}_${eventType}` },
            body: "{}"
          });
          freezeResult = { called: true, ok: fr.ok, status: fr.status, response: fr.data };
        }

        return json({
          ok: true,
          received: eventType,
          cardId,
          amountUsd,
          action: shouldFreeze ? "freeze_card" : "none",
          freezeReason: shouldFreeze ? "Single-use payment completed" : null,
          provider: mode,
          freezeResult,
          processedAt: new Date().toISOString()
        });
      }

      // === Static routes ===
      if (pathname === "/app" || pathname === "/app/") {
        return env.ASSETS.fetch(new Request(new URL("/app.html", url.origin), request));
      }
      if (pathname === "/verify" || pathname === "/verify/") {
        return env.ASSETS.fetch(new Request(new URL("/verify.html", url.origin), request));
      }
      if (pathname === "/logo.jpg") {
        return env.ASSETS.fetch(new Request(new URL("/public/logo.jpg", url.origin), request));
      }
      if (pathname === "/logo.png") {
        return env.ASSETS.fetch(new Request(new URL("/public/logo.png", url.origin), request));
      }
      if (pathname === "/logo.svg") {
        return env.ASSETS.fetch(new Request(new URL("/public/logo.svg", url.origin), request));
      }
      if (pathname.startsWith("/brands/")) {
        return env.ASSETS.fetch(new Request(new URL("/public" + pathname, url.origin), request));
      }
      return env.ASSETS.fetch(request);
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "Invalid request." }, 400);
    } finally {
      if (prevKey === undefined) delete process.env.VIBED_API_KEY;
      else process.env.VIBED_API_KEY = prevKey;
      if (prevSecret === undefined) delete process.env.VIBED_WEBHOOK_SECRET;
      else process.env.VIBED_WEBHOOK_SECRET = prevSecret;
    }
  }
};
