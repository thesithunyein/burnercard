import { DEVNET_USDC_MINT, MAX_PAYOUT_USDC, DAILY_CAP_USDC, getTreasuryPublicKey, buildRecoveryMessage, verifySolanaSignature, sendDevnetUsdc } from "./devnet-recovery.mjs";
﻿import { getProviderMode, verifyWebhookSignature } from "./core.mjs";


// Lightweight in-memory per-IP rate limit (protects finite sandbox balance)
// Bounded in-memory idempotency + sanitized recent webhook log (per Worker isolate)
const processedWebhookIds = new Set();
const recentWebhookEvents = [];
function getSessionToken(request) {
  const hdr = (request.headers.get("x-burnercard-session") || "").trim();
  if (hdr) return hdr;
  const cookie = request.headers.get("cookie") || "";
  const m = cookie.match(/(?:^|;\s*)bc_session=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : "";
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(str)));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function d1SetCardOwner(env, cardId, sessionToken) {
  const db = getD1(env);
  if (!db || !cardId || !sessionToken) return;
  try {
    await db.prepare(
      "INSERT OR IGNORE INTO card_owners (card_id, owner_session_hash, created_at) VALUES (?, ?, ?)"
    ).bind(cardId, await sha256Hex(sessionToken), new Date().toISOString()).run();
  } catch {}
}

async function d1CheckCardOwner(env, cardId, sessionToken) {
  const db = getD1(env);
  if (!db) return { allowed: false, reason: "Ownership database unavailable." };
  if (!cardId) return { allowed: false, reason: "Missing cardId." };
  try {
    const row = await db.prepare(
      "SELECT owner_session_hash FROM card_owners WHERE card_id = ? LIMIT 1"
    ).bind(cardId).first();
    if (!row) return { allowed: false, reason: "Card has no recorded owner." };
    if (!sessionToken || (await sha256Hex(sessionToken)) !== row.owner_session_hash) {
      return { allowed: false, reason: "Card belongs to a different session." };
    }
    return { allowed: true };
  } catch {
    return { allowed: false, reason: "Ownership lookup failed." };
  }
}

function getD1(env) {
  return env?.DB || env?.burnercard_db || null;
}

async function d1IsProcessed(env, dedupeKey) {
  const db = getD1(env);
  if (!db || !dedupeKey) return false;
  try {
    const row = await db.prepare(
      "SELECT 1 FROM webhook_events_log WHERE dedupe_key = ? AND processed = 1 LIMIT 1"
    ).bind(dedupeKey).first();
    return Boolean(row);
  } catch {
    return false;
  }
}

async function d1RecordWebhook(env, dedupeKey, entry, processed) {
  const db = getD1(env);
  if (!db) return;
  try {
    await db.prepare(
      `INSERT INTO webhook_events_log
       (dedupe_key, event_id, event_type, source, livemode, card_id, payment_id, amount_usd, tx_status, tx_type, description, action, freeze_http_status, processed, processed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      dedupeKey || null,
      entry.eventId || null,
      entry.type || "unknown",
      entry.source || null,
      entry.livemode ? 1 : 0,
      entry.cardId || null,
      entry.paymentId || null,
      entry.amountUsd ?? null,
      entry.txStatus || null,
      entry.txType || null,
      entry.description || null,
      entry.action || null,
      entry.freezeHttpStatus ?? null,
      processed ? 1 : 0,
      entry.processedAt || new Date().toISOString()
    ).run();
  } catch {
    // Non-fatal: keep webhook handler resilient
  }
}

function recordWebhookEvent(entry) {
  recentWebhookEvents.unshift(entry);
  if (recentWebhookEvents.length > 50) recentWebhookEvents.length = 50;
}
function markEventProcessed(eventKey) {
  if (!eventKey) return true;
  if (processedWebhookIds.has(eventKey)) return false;
  processedWebhookIds.add(eventKey);
  if (processedWebhookIds.size > 500) {
    const first = processedWebhookIds.values().next().value;
    processedWebhookIds.delete(first);
  }
  return true;
}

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

function requireLiveMutationAuth(request, env) {
  const apiKey = (env.VIBED_API_KEY || "").trim();
  if (!apiKey.startsWith("vbd_live_")) return null;
  const adminToken = (env.BURNERCARD_ADMIN_TOKEN || "").trim();
  const auth = request.headers.get("authorization") || "";
  if (!adminToken || auth !== `Bearer ${adminToken}`) {
    return json(
      { error: "Public mutations are disabled in live mode without an admin Bearer token." },
      403
    );
  }
  return null;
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
            if (!(env.VIBED_API_KEY || "").trim().startsWith("vbd_live_")) {
              status.balanceUsd = bal.data.balance_usd ?? bal.data.balanceUsd ?? null;
            }
          } else {
            status.balanceCheckError = bal.data.error || `HTTP ${bal.status}`;
          }
        }
        return json(status);
      }

      // === Live Vibed Cards Sandbox Proxy Routes ===
      // === Global live-mode guard for all /api/vibed/* and /api/verify/* routes ===
      if (pathname.startsWith("/api/vibed/") || pathname.startsWith("/api/verify/")) {
        const liveGuard = requireLiveMutationAuth(request, env);
        if (liveGuard) return liveGuard;
      }

      if (pathname === "/api/vibed/balance") {
        if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
        const r = await vibedFetch(env, "/api/v1/balance");
        return json(r.data, r.status);
      }

      if (pathname === "/api/vibed/cards") {
        if (request.method === "GET") {
          const r = await vibedFetch(env, "/api/v1/cards");
          const adminTok = (env.BURNERCARD_ADMIN_TOKEN || "").trim();
          const isAdm = adminTok && (request.headers.get("authorization") || "") === `Bearer ${adminTok}`;
          if (!isAdm && r.ok) {
            const db = getD1(env);
            const tok = getSessionToken(request);
            if (!db || !tok) {
              return json({ data: [], livemode: !(env.VIBED_API_KEY || "").trim().startsWith("vbd_live_") }, 200);
            }
            try {
              const hash = await sha256Hex(tok);
              const ownedRes = await db.prepare("SELECT card_id FROM card_owners WHERE owner_session_hash = ? AND card_id NOT LIKE 'pay:%'").bind(hash).all();
              const ownedSet = new Set((ownedRes.results || []).map((x) => x.card_id));
              const list = Array.isArray(r.data) ? r.data : (r.data?.data || r.data?.cards || []);
              const filtered = list.filter((c) => ownedSet.has(c.id || c.card_id));
              if (Array.isArray(r.data)) return json(filtered, 200);
              return json({ data: filtered, livemode: r.data?.livemode }, 200);
            } catch {
              return json({ data: [] }, 200);
            }
          }
          return json(r.data, r.status);
        }
        if (request.method === "POST") {
          if (!checkIssueRateLimit(request, 8)) {
            return json({ error: "Sandbox rate limit reached. Try again later." }, 429);
          }
          const body = await request.json().catch(() => ({}));
          const payload = {
            type: body.type === "physical" ? "physical" : "online"
          };
          if (body.name) payload.name = String(body.name).slice(0, 50);
          if (body.email) payload.email = String(body.email).trim().slice(0, 120);
          if (body.client_ref) payload.client_ref = String(body.client_ref).slice(0, 80);
          const idem = request.headers.get("idempotency-key") || `bc_${crypto.randomUUID()}`;
          const r = await vibedFetch(env, "/api/v1/cards", {
            method: "POST",
            headers: { "Idempotency-Key": idem },
            body: JSON.stringify(payload)
          });
          const newCardId = r.data?.card?.id || r.data?.id || r.data?.card_id || null;
          let tok = getSessionToken(request);
          const createdSession = !tok;
          if (!tok) tok = crypto.randomUUID();
          if (r.ok && newCardId) await d1SetCardOwner(env, newCardId, tok);
          const resp = json(r.data, r.status);
          if (createdSession) {
            resp.headers.append("Set-Cookie", `bc_session=${encodeURIComponent(tok)}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=2592000`);
          }
          return resp;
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
        const vfAdminTok = (env.BURNERCARD_ADMIN_TOKEN || "").trim();
        const vfIsAdm = vfAdminTok && (request.headers.get("authorization") || "") === `Bearer ${vfAdminTok}`;
        if (!vfIsAdm) {
          const vfOwn = await d1CheckCardOwner(env, cardId, getSessionToken(request));
          if (!vfOwn.allowed) return json({ error: vfOwn.reason || "Forbidden." }, 403);
        }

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
        if (request.method === "POST") {
          const adminTok = (env.BURNERCARD_ADMIN_TOKEN || "").trim();
          const isAdm = adminTok && (request.headers.get("authorization") || "") === `Bearer ${adminTok}`;
          if (!isAdm) {
            const own = await d1CheckCardOwner(env, cardId, getSessionToken(request));
            if (!own.allowed) return json({ error: own.reason || "Forbidden." }, 403);
          }
        }
        if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
        const liveGuard = requireLiveMutationAuth(request, env);
        if (liveGuard) return liveGuard;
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

      // === Native Vibed USDC-on-Solana Payments (isolated, does not touch /topup or /freeze) ===
      if (pathname === "/api/vibed/payments") {
        if (request.method === "GET") {
          const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || 50)));
          const r = await vibedFetch(env, `/api/v1/payments?limit=${limit}`);
          return json(r.data, r.status);
        }
        if (request.method === "POST") {
          const liveGuard = requireLiveMutationAuth(request, env);
          if (liveGuard) return liveGuard;
          if (!checkIssueRateLimit(request, 12)) {
            return json({ error: "Rate limit reached. Try again later." }, 429);
          }
          const body = await request.json().catch(() => ({}));
          const payType = body.type || (body.card_id ? "topup" : "card");
          if (payType !== "topup" && payType !== "card") {
            return json({ error: "type must be 'topup' or 'card'." }, 400);
          }
          const amountUsd = Number(body.amount_usd ?? body.amount);
          const minAmt = payType === "card" ? 10 : 5;
          if (!Number.isFinite(amountUsd) || amountUsd < minAmt) {
            return json({ error: `Minimum amount_usd for ${payType} payment is $${minAmt.toFixed(2)}.` }, 400);
          }
          const payload = {
            type: payType,
            amount_usd: Number(amountUsd.toFixed(2))
          };
          if (payType === "topup") {
            if (!body.card_id) return json({ error: "card_id is required for topup payment." }, 400);
            payload.card_id = String(body.card_id).trim();
            const tpAdminTok = (env.BURNERCARD_ADMIN_TOKEN || "").trim();
            const tpIsAdm = tpAdminTok && (request.headers.get("authorization") || "") === `Bearer ${tpAdminTok}`;
            if (!tpIsAdm) {
              const tpOwn = await d1CheckCardOwner(env, payload.card_id, getSessionToken(request));
              if (!tpOwn.allowed) return json({ error: tpOwn.reason || "Forbidden." }, 403);
            }
          } else {
            payload.card_type = body.card_type || "online";
            if (body.name) payload.name = String(body.name).slice(0, 50);
            if (body.email) payload.email = String(body.email).trim();
          }
          if (body.client_ref) payload.client_ref = String(body.client_ref).slice(0, 80);
          const idem = request.headers.get("idempotency-key") || `pay_${crypto.randomUUID()}`;
          const r = await vibedFetch(env, "/api/v1/payments", {
            method: "POST",
            headers: { "Idempotency-Key": idem },
            body: JSON.stringify(payload)
          });
          let pTok = getSessionToken(request);
          const pCreated = !pTok;
          if (!pTok) pTok = crypto.randomUUID();
          if (r.ok && r.data?.id) {
            await d1SetCardOwner(env, `pay:${r.data.id}`, pTok);
            if (r.data?.card_id) await d1SetCardOwner(env, r.data.card_id, pTok);
          }
          const pResp = json(r.data, r.status);
          if (pCreated) pResp.headers.append("Set-Cookie", `bc_session=${encodeURIComponent(pTok)}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=2592000`);
          return pResp;
        }
        return json({ error: "Method not allowed" }, 405);
      }

      const paymentIdMatch = pathname.match(/^\/api\/vibed\/payments\/([^/]+)$/);
      if (paymentIdMatch) {
        if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
        const paymentId = decodeURIComponent(paymentIdMatch[1]);
        const r = await vibedFetch(env, `/api/v1/payments/${encodeURIComponent(paymentId)}`);
        if (r.ok && r.data?.card_id) {
          const db = getD1(env);
          if (db) {
            try {
              const pRow = await db.prepare("SELECT owner_session_hash FROM card_owners WHERE card_id = ? LIMIT 1").bind(`pay:${paymentId}`).first();
              if (pRow?.owner_session_hash) {
                await db.prepare("INSERT OR IGNORE INTO card_owners (card_id, owner_session_hash, created_at) VALUES (?, ?, ?)")
                  .bind(r.data.card_id, pRow.owner_session_hash, new Date().toISOString()).run();
              }
            } catch {}
          }
        }
        return json(r.data, r.status);
      }

      // === Sandbox-only simulation endpoints (strictly blocked on vbd_live_ keys) ===
      const sbPayMatch = pathname.match(/^\/api\/vibed\/sandbox\/payments\/([^/]+)\/pay$/);
      if (sbPayMatch) {
        if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
        const apiKey = (env.VIBED_API_KEY || "").trim();
        if (!apiKey.startsWith("vbd_test_")) {
          return json({ error: "Sandbox payment simulation is disabled outside vbd_test_ mode." }, 403);
        }
        const paymentId = decodeURIComponent(sbPayMatch[1]);
        const spAdminTok = (env.BURNERCARD_ADMIN_TOKEN || "").trim();
        const spIsAdm = spAdminTok && (request.headers.get("authorization") || "") === `Bearer ${spAdminTok}`;
        if (!spIsAdm) {
          const spOwn = await d1CheckCardOwner(env, `pay:${paymentId}`, getSessionToken(request));
          if (!spOwn.allowed) return json({ error: spOwn.reason || "Forbidden." }, 403);
        }
        const r = await vibedFetch(env, `/api/v1/sandbox/payments/${encodeURIComponent(paymentId)}/pay`, {
          method: "POST",
          body: "{}"
        });
        return json(r.data, r.status);
      }

      const sbTxMatch = pathname.match(/^\/api\/vibed\/sandbox\/cards\/([^/]+)\/transactions$/);
      if (sbTxMatch) {
        if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
        const apiKey = (env.VIBED_API_KEY || "").trim();
        if (!apiKey.startsWith("vbd_test_")) {
          return json({ error: "Sandbox transaction simulation is disabled outside vbd_test_ mode." }, 403);
        }
        const cardId = decodeURIComponent(sbTxMatch[1]);
        const stAdminTok = (env.BURNERCARD_ADMIN_TOKEN || "").trim();
        const stIsAdm = stAdminTok && (request.headers.get("authorization") || "") === `Bearer ${stAdminTok}`;
        if (!stIsAdm) {
          const stOwn = await d1CheckCardOwner(env, cardId, getSessionToken(request));
          if (!stOwn.allowed) return json({ error: stOwn.reason || "Forbidden." }, 403);
        }
        const body = await request.json().catch(() => ({}));
        const amountUsd = Number(body.amount_usd ?? body.amount ?? 12.5);
        const merchant = String(body.merchant || "TEST MERCHANT").slice(0, 60);
        const outcome = body.outcome === "declined" ? "declined" : "approved";
        const r = await vibedFetch(env, `/api/v1/sandbox/cards/${encodeURIComponent(cardId)}/transactions`, {
          method: "POST",
          body: JSON.stringify({ amount_usd: Number(amountUsd.toFixed(2)), merchant, outcome })
        });
        return json(r.data, r.status);
      }

      // Read-only sanitized recent webhook log (for judge verification)
      if (pathname === "/api/webhooks/recent") {
        if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
        const liveGuard = requireLiveMutationAuth(request, env);
        if (liveGuard) return liveGuard;
        const db = getD1(env);
        if (db) {
          try {
            const res = await db.prepare(
              "SELECT event_id AS eventId, event_type AS type, source, livemode, card_id AS cardId, payment_id AS paymentId, amount_usd AS amountUsd, tx_status AS txStatus, tx_type AS txType, description, action, freeze_http_status AS freezeHttpStatus, processed, processed_at AS processedAt FROM webhook_events_log ORDER BY id DESC LIMIT 50"
            ).all();
            const rows = (res.results || []).map((r) => ({ ...r, livemode: Boolean(r.livemode), processed: Boolean(r.processed) }));
            return json({ ok: true, persistence: "d1", count: rows.length, events: rows });
          } catch {}
        }
        return json({ ok: true, persistence: "memory", count: recentWebhookEvents.length, events: recentWebhookEvents });
      }


      // === Step 4: Capped Solana Devnet USDC Recovery (sandbox demo only) ===
      if (pathname === "/api/devnet/info") {
        if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
        return json({
          network: "solana-devnet",
          usdcMint: DEVNET_USDC_MINT,
          treasuryPublicKey: getTreasuryPublicKey(env),
          maxPayoutUsdc: MAX_PAYOUT_USDC,
          dailyCapUsdc: DAILY_CAP_USDC,
          enabled: (env.VIBED_API_KEY || "").trim().startsWith("vbd_test_") && Boolean((env.DEVNET_TREASURY_SECRET_KEY || "").trim()),
          disclosure: "devnet demo; sandbox card balance is not withdrawn"
        });
      }

      if (pathname === "/api/devnet/nonce") {
        if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
        if (!(env.VIBED_API_KEY || "").trim().startsWith("vbd_test_")) {
          return json({ error: "Devnet recovery demo is disabled outside vbd_test_ mode." }, 403);
        }
        const body = await request.json().catch(() => ({}));
        const cardId = String(body.cardId || "").trim();
        if (!cardId) return json({ error: "cardId is required" }, 400);
        const tok = getSessionToken(request);
        const own = await d1CheckCardOwner(env, cardId, tok);
        if (!own.allowed) return json({ error: own.reason || "Forbidden." }, 403);
        const db = getD1(env);
        const nonce = crypto.randomUUID().replace(/-/g, "");
        const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
        await db.prepare(
          "INSERT INTO recovery_nonces (nonce, card_id, owner_session_hash, expires_at, used) VALUES (?, ?, ?, ?, 0)"
        ).bind(nonce, cardId, await sha256Hex(tok), expiresAt).run();
        return json({ nonce, cardId, expiresAt });
      }


      if (pathname === "/api/devnet/status") {
        if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
        if (!(env.VIBED_API_KEY || "").trim().startsWith("vbd_test_")) {
          return json({ error: "Devnet recovery demo is disabled outside vbd_test_ mode." }, 403);
        }
        const cardId = (url.searchParams.get("cardId") || "").trim();
        if (!cardId) return json({ error: "cardId is required." }, 400);
        const tok = getSessionToken(request);
        const own = await d1CheckCardOwner(env, cardId, tok);
        if (!own.allowed) return json({ error: own.reason || "Forbidden." }, 403);
        const db = getD1(env);
        const row = await db.prepare(
          "SELECT card_id, status, tx_signature, explorer_url, amount_usdc, updated_at FROM devnet_recovery_events WHERE card_id = ? LIMIT 1"
        ).bind(cardId).first();
        if (!row) return json({ error: "No devnet payout found for this card." }, 404);
        let status = row.status;
        if (status === "pending" && row.tx_signature) {
          const rpcUrl = (env.SOLANA_DEVNET_RPC_URL || "https://api.devnet.solana.com").trim();
          const rpcRes = await fetch(rpcUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSignatureStatuses", params: [[row.tx_signature], { searchTransactionHistory: true }] })
          }).then((r) => r.json()).catch(() => null);
          const st = rpcRes?.result?.value?.[0];
          if (st?.err) {
            status = "failed";
            await db.prepare("UPDATE devnet_recovery_events SET status = 'failed', updated_at = ? WHERE card_id = ?").bind(new Date().toISOString(), cardId).run();
          } else if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") {
            status = "confirmed";
            await db.prepare("UPDATE devnet_recovery_events SET status = 'confirmed', updated_at = ? WHERE card_id = ?").bind(new Date().toISOString(), cardId).run();
          }
        }
        return json({
          cardId: row.card_id,
          status,
          pending: status === "pending",
          payoutUsdc: row.amount_usdc,
          signature: row.tx_signature || null,
          explorerUrl: row.explorer_url || null,
          updatedAt: row.updated_at
        });
      }

      if (pathname === "/api/devnet/recover") {
        if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
        if (!(env.VIBED_API_KEY || "").trim().startsWith("vbd_test_")) {
          return json({ error: "Devnet recovery demo is disabled outside vbd_test_ mode." }, 403);
        }
        const body = await request.json().catch(() => ({}));
        const cardId = String(body.cardId || "").trim();
        const recipient = String(body.recipient || "").trim();
        const nonce = String(body.nonce || "").trim();
        const signature = String(body.signature || "").trim();
        if (!cardId || !recipient || !nonce || !signature) {
          return json({ error: "cardId, recipient, nonce, and signature are required." }, 400);
        }
        const tok = getSessionToken(request);
        const own = await d1CheckCardOwner(env, cardId, tok);
        if (!own.allowed) return json({ error: own.reason || "Forbidden." }, 403);

        const db = getD1(env);
        const ownerHash = await sha256Hex(tok);
        const nRow = await db.prepare(
          "SELECT nonce, card_id, owner_session_hash, expires_at, used FROM recovery_nonces WHERE nonce = ? LIMIT 1"
        ).bind(nonce).first();
        if (!nRow || nRow.used !== 0 || nRow.card_id !== cardId || nRow.owner_session_hash !== ownerHash || nRow.expires_at < new Date().toISOString()) {
          return json({ error: "Invalid, expired, or already-used nonce." }, 400);
        }
        const consume = await db.prepare(
          "UPDATE recovery_nonces SET used = 1 WHERE nonce = ? AND used = 0"
        ).bind(nonce).run();
        if (consume?.meta && consume.meta.changes === 0) {
          return json({ error: "Nonce already used." }, 409);
        }

        const message = buildRecoveryMessage(cardId, recipient, nonce);
        const sigOk = await verifySolanaSignature(recipient, message, signature).catch(() => false);
        if (!sigOk) return json({ error: "Invalid Solana wallet signature." }, 401);

        const cardRes = await vibedFetch(env, `/api/v1/cards/${encodeURIComponent(cardId)}`);
        if (!cardRes.ok) return json({ error: "Unable to read card from Vibed." }, 502);
        const cardObj = cardRes.data?.card || cardRes.data || {};
        if (String(cardObj.status || "").toLowerCase() !== "frozen" && cardObj.frozen !== true) {
          return json({ error: "Card must be frozen before requesting devnet recovery." }, 400);
        }
        const balUsd = Number(cardObj.balance_usd ?? cardObj.balanceUsd ?? 0);
        if (!Number.isFinite(balUsd) || balUsd <= 0) {
          return json({ error: "No remaining card balance to mirror on devnet." }, 400);
        }
        const payoutUsdc = Number(Math.min(balUsd, MAX_PAYOUT_USDC).toFixed(6));

        const dayPrefix = new Date().toISOString().slice(0, 10);
        const now = new Date().toISOString();
        const clientIp = (request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for") || "unknown").split(",")[0].trim();
        const ipKey = `${dayPrefix}:${await sha256Hex(clientIp)}`;
        await db.prepare("CREATE TABLE IF NOT EXISTS devnet_ip_limits (day_ip TEXT PRIMARY KEY, count INTEGER NOT NULL)").run();

        // Atomic conditional insert enforces daily cap + per-session cap + unique card_id in one statement
        let resv;
        try {
          resv = await db.prepare(`
            INSERT INTO devnet_recovery_events
              (card_id, owner_session_hash, recipient_address, amount_usdc, nonce, status, created_at, updated_at)
            SELECT ?1, ?2, ?3, ?4, ?5, 'reserved', ?6, ?6
            WHERE (SELECT COALESCE(SUM(amount_usdc), 0) FROM devnet_recovery_events
                   WHERE created_at LIKE ?7 AND status IN ('reserved','pending','confirmed')) + ?4 <= ?8
              AND (SELECT COUNT(*) FROM devnet_recovery_events
                   WHERE owner_session_hash = ?2 AND created_at LIKE ?7
                     AND status IN ('reserved','pending','confirmed')) < 2
          `).bind(cardId, ownerHash, recipient, payoutUsdc, nonce, now, `${dayPrefix}%`, DAILY_CAP_USDC).run();
        } catch {
          return json({ error: "Devnet payout already reserved or completed for this card." }, 409);
        }
        if (resv?.meta && Number(resv.meta.changes) === 0) {
          return json({ error: "Daily or per-session devnet payout cap reached." }, 429);
        }

        // Atomic IP slot claim; roll back reservation if IP already hit 2/day
        const ipSlot = await db.prepare(
          "INSERT INTO devnet_ip_limits (day_ip, count) VALUES (?, 1) ON CONFLICT(day_ip) DO UPDATE SET count = count + 1 WHERE count < 2"
        ).bind(ipKey).run();
        if (ipSlot?.meta && Number(ipSlot.meta.changes) === 0) {
          await db.prepare("DELETE FROM devnet_recovery_events WHERE card_id = ? AND status = 'reserved'").bind(cardId).run();
          return json({ error: "Per-IP daily devnet payout limit (2) reached." }, 429);
        }

        try {
          let sentSig = null;
          let sentUrl = null;
          const sent = await sendDevnetUsdc(env, recipient, payoutUsdc, async (sig, url) => {
            sentSig = sig;
            sentUrl = url;
            await db.prepare(
              "UPDATE devnet_recovery_events SET status = 'pending', tx_signature = ?, explorer_url = ?, updated_at = ? WHERE card_id = ?"
            ).bind(sig, url, new Date().toISOString(), cardId).run();
          });
          if (!sent.confirmed) {
            return json({
              ok: true,
              pending: true,
              network: "solana-devnet",
              disclosure: "devnet demo; sandbox card balance is not withdrawn",
              cardId,
              recipient,
              cardBalanceUsd: balUsd,
              payoutUsdc,
              capped: balUsd > MAX_PAYOUT_USDC,
              signature: sent.signature,
              explorerUrl: sent.explorerUrl,
              status: "pending"
            }, 202);
          }
          await db.prepare(
            "UPDATE devnet_recovery_events SET status = 'confirmed', tx_signature = ?, explorer_url = ?, updated_at = ? WHERE card_id = ?"
          ).bind(sent.signature, sent.explorerUrl, new Date().toISOString(), cardId).run();
          return json({
            ok: true,
            network: "solana-devnet",
            disclosure: "devnet demo; sandbox card balance is not withdrawn",
            cardId,
            recipient,
            cardBalanceUsd: balUsd,
            payoutUsdc,
            capped: balUsd > MAX_PAYOUT_USDC,
            signature: sent.signature,
            explorerUrl: sent.explorerUrl,
            status: "confirmed"
          });
        } catch (err) {
          const failStatus = sentSig ? "pending" : "failed";
          await db.prepare(
            "UPDATE devnet_recovery_events SET status = ?, updated_at = ? WHERE card_id = ?"
          ).bind(failStatus, new Date().toISOString(), cardId).run();
          return json({ error: err instanceof Error ? err.message : "Devnet payout failed.", cardId, status: "failed" }, 502);
        }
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
        const eventId = payload.id || null;
        const eventType = request.headers.get("x-vibed-event") || payload.eventType || payload.type || "card.charge.settled";
        const isTestWebhook = request.headers.get("x-vibed-test") === "1" || payload.livemode === false;
        const paymentObj = payload.data?.payment || null;
        const cardId = payload.cardId || payload.card_id || payload.data?.card_id || paymentObj?.card_id || "unknown";
        const paymentId = paymentObj?.id || payload.data?.payment_id || null;
        const amountUsd = payload.amountUsd ?? payload.amount_usd ?? payload.amount ?? payload.data?.amount_usd ?? paymentObj?.amount_usd ?? 0;
        const txObj = payload.data?.transaction || payload.data || payload;
        const txStatus = String(payload.status || txObj.status || txObj.outcome || "").toLowerCase();
        const txType = String(txObj.type || txObj.tx_type || txObj.kind || payload.tx_type || "").toLowerCase();
        const txDesc = String(txObj.description || txObj.merchant || payload.description || payload.merchant || "").toLowerCase();
        const txDir = String(txObj.direction || "").toLowerCase();
        const isFailedTx = ["declined", "failed", "reversed", "cancelled", "canceled"].includes(txStatus);
        const nonPurchaseTypes = ["topup", "top-up", "top_up", "load", "credit", "refund", "deposit", "funding", "reversal"];
        const isNonPurchaseTx = txObj.is_credit === true || nonPurchaseTypes.includes(txType) || txDir === "credit";

        const dedupeKey = eventId ? `${eventId}:${eventType}` : null;
        if (dedupeKey && (processedWebhookIds.has(dedupeKey) || await d1IsProcessed(env, dedupeKey))) {
          return json({
            ok: true,
            duplicate: true,
            eventId,
            received: eventType,
            cardId,
            paymentId,
            action: "none",
            processedAt: new Date().toISOString()
          });
        }

        const shouldFreeze = !isFailedTx && !isNonPurchaseTx && (
          eventType === "card.charge.settled" ||
          eventType === "transaction.authorized" ||
          eventType === "card.transaction"
        );

        let freezeResult = null;
        if (shouldFreeze && cardId !== "unknown" && (env.VIBED_API_KEY || "").trim()) {
          const fr = await vibedFetch(env, `/api/v1/cards/${encodeURIComponent(cardId)}/freeze`, {
            method: "POST",
            headers: { "Idempotency-Key": `freeze_${cardId}_${eventId || eventType}` },
            body: "{}"
          });
          freezeResult = { called: true, ok: fr.ok, status: fr.status, response: fr.data };
        }

        const freezeFailed = shouldFreeze && freezeResult && !freezeResult.ok;
        if (!freezeFailed && dedupeKey) {
          markEventProcessed(dedupeKey);
        }

        const summary = {
          ok: true,
          eventId,
          received: eventType,
          source: signature ? "provider-signed" : "unsigned-local",
          livemode: !isTestWebhook,
          cardId,
          paymentId,
          paymentStatus: paymentObj?.status || null,
          amountUsd,
          txStatus: txStatus || null,
          action: shouldFreeze ? "freeze_card" : "none",
          freezeReason: shouldFreeze ? "Single-use payment completed" : null,
          provider: mode,
          freezeResult,
          processedAt: new Date().toISOString()
        };
        recordWebhookEvent({
          eventId,
          type: eventType,
          source: summary.source,
          livemode: summary.livemode,
          cardId,
          paymentId,
          amountUsd,
          txStatus: summary.txStatus,
          txType: txType || null,
          description: txDesc ? txDesc.slice(0, 60) : null,
          payloadKeys: Object.keys(txObj).slice(0, 15),
          action: summary.action,
          freezeHttpStatus: freezeResult ? freezeResult.status : null,
          processedAt: summary.processedAt
        });
        await d1RecordWebhook(env, dedupeKey, {
          eventId,
          type: eventType,
          source: summary.source,
          livemode: summary.livemode,
          cardId,
          paymentId,
          amountUsd,
          txStatus: summary.txStatus,
          txType: txType || null,
          description: txDesc ? txDesc.slice(0, 60) : null,
          action: summary.action,
          freezeHttpStatus: freezeResult ? freezeResult.status : null,
          processedAt: summary.processedAt
        }, !freezeFailed);
        if (freezeFailed) {
          return json({ ...summary, ok: false, retryable: true, error: "Freeze call failed; event not marked processed." }, 502);
        }
        return json(summary);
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
