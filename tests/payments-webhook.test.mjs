import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import worker from "../src/worker.mjs";

const SECRET = "whsec_test_audit_secret";

function sign(raw, secret = SECRET) {
  return crypto.createHmac("sha256", secret).update(raw).digest("hex");
}

function makeEnv(apiKey = "vbd_test_mock_key") {
  return {
    VIBED_API_KEY: apiKey,
    VIBED_WEBHOOK_SECRET: SECRET,
    ASSETS: { fetch: async () => new Response("ok", { status: 200 }) }
  };
}

function makeWebhookReq(payload, sig = null) {
  const raw = JSON.stringify(payload);
  return new Request("https://burnercard.sithunyein.com/api/webhooks/vibed", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-vibed-event": payload.type || "card.transaction",
      "x-vibed-signature": sig === null ? sign(raw) : sig
    },
    body: raw
  });
}

test("rejects invalid webhook HMAC signature with 401", async () => {
  const req = makeWebhookReq({ id: "evt_bad_sig", type: "card.transaction", data: { card_id: "card_1", status: "success", amount_usd: -5, merchant: "Shop" } }, "deadbeef");
  const res = await worker.fetch(req, makeEnv());
  assert.equal(res.status, 401);
});

test("skips auto-freeze when is_credit is true (funding credit)", async () => {
  let freezeCalled = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes("/freeze")) freezeCalled = true;
    return new Response(JSON.stringify({ status: "frozen" }), { status: 200 });
  };
  try {
    const req = makeWebhookReq({
      id: "evt_credit_1",
      type: "card.transaction",
      data: { card_id: "card_credit", is_credit: true, status: "success", amount_usd: 15, merchant: "Top up" }
    });
    const res = await worker.fetch(req, makeEnv());
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.action, "none");
    assert.equal(freezeCalled, false);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("real merchants with credit/deposit/refund/funding/top-up words DO freeze", async () => {
  const merchants = ["Credit Karma", "Depositphotos", "Refund Geeks", "Funding Circle", "Top Up Games"];
  const frozenIds = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    frozenIds.push(String(url));
    return new Response(JSON.stringify({ status: "frozen" }), { status: 200 });
  };
  try {
    for (let i = 0; i < merchants.length; i++) {
      const req = makeWebhookReq({
        id: `evt_merch_${i}`,
        type: "card.transaction",
        data: { card_id: `card_m_${i}`, is_credit: false, status: "success", amount_usd: -9.99, merchant: merchants[i] }
      });
      const res = await worker.fetch(req, makeEnv());
      const data = await res.json();
      assert.equal(res.status, 200, merchants[i]);
      assert.equal(data.action, "freeze_card", merchants[i]);
    }
    assert.equal(frozenIds.length, merchants.length);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("failed freeze returns 502 and is NOT marked duplicate so redelivery retries and succeeds", async () => {
  let attempt = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    attempt += 1;
    if (attempt === 1) return new Response(JSON.stringify({ error: "bad gateway" }), { status: 502 });
    return new Response(JSON.stringify({ status: "frozen" }), { status: 200 });
  };
  try {
    const payload = {
      id: "evt_retry_502",
      type: "card.transaction",
      data: { card_id: "card_retry", is_credit: false, status: "success", amount_usd: -12, merchant: "Acme" }
    };
    const r1 = await worker.fetch(makeWebhookReq(payload), makeEnv());
    assert.equal(r1.status, 502);
    const d1 = await r1.json();
    assert.equal(d1.retryable, true);

    const r2 = await worker.fetch(makeWebhookReq(payload), makeEnv());
    assert.equal(r2.status, 200);
    const d2 = await r2.json();
    assert.equal(d2.duplicate, undefined);
    assert.equal(d2.action, "freeze_card");
    assert.equal(attempt, 2);

    const r3 = await worker.fetch(makeWebhookReq(payload), makeEnv());
    assert.equal(r3.status, 200);
    const d3 = await r3.json();
    assert.equal(d3.duplicate, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("declined/failed/reversed/canceled card.transaction never freezes", async () => {
  let freezeCalled = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    freezeCalled = true;
    return new Response(JSON.stringify({ status: "frozen" }), { status: 200 });
  };
  try {
    for (const st of ["declined", "failed", "reversed", "cancelled", "canceled"]) {
      const req = makeWebhookReq({
        id: `evt_bad_${st}`,
        type: "card.transaction",
        data: { card_id: "card_bad", is_credit: false, status: st, amount_usd: -10, merchant: "Shop" }
      });
      const res = await worker.fetch(req, makeEnv());
      const data = await res.json();
      assert.equal(res.status, 200);
      assert.equal(data.action, "none");
    }
    assert.equal(freezeCalled, false);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("blocks anonymous mutating requests in live mode (vbd_live_)", async () => {
  const req = new Request("https://burnercard.sithunyein.com/api/vibed/cards/card_live_1/freeze", {
    method: "POST",
    body: "{}"
  });
  const res = await worker.fetch(req, makeEnv("vbd_live_real_key"));
  assert.equal(res.status, 403);

  const payReq = new Request("https://burnercard.sithunyein.com/api/vibed/payments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "card", amount_usd: 15 })
  });
  const payRes = await worker.fetch(payReq, makeEnv("vbd_live_real_key"));
  assert.equal(payRes.status, 403);
});

test("blocks sandbox simulation endpoints in live mode (vbd_live_)", async () => {
  const env = makeEnv("vbd_live_real_key");
  const r1 = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/sandbox/payments/pay_1/pay", { method: "POST", body: "{}" }), env);
  assert.equal(r1.status, 403);
  const r2 = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/sandbox/cards/card_1/transactions", { method: "POST", body: "{}" }), env);
  assert.equal(r2.status, 403);
});

test("blocks anonymous POST /api/verify/webhook-freeze, POST /api/vibed/cards, and GET /api/vibed/cards in live mode", async () => {
  const env = makeEnv("vbd_live_real_key");
  const r1 = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/verify/webhook-freeze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cardId: "card_live_999" })
  }), env);
  assert.equal(r1.status, 403);

  const r2 = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/cards", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "online" })
  }), env);
  assert.equal(r2.status, 403);

  const r3 = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/cards", { method: "GET" }), env);
  assert.equal(r3.status, 403);
});

test("omits balanceUsd on GET /api/status in live mode", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ balance_usd: 9999.99 }), { status: 200 });
  try {
    const res = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/status"), makeEnv("vbd_live_real_key"));
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.balanceUsd, undefined);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("blocks anonymous GET /api/webhooks/recent in live mode (vbd_live_)", async () => {
  const res = await worker.fetch(
    new Request("https://burnercard.sithunyein.com/api/webhooks/recent", { method: "GET" }),
    makeEnv("vbd_live_real_key")
  );
  assert.equal(res.status, 403);
});

function makeFakeD1() {
  const rows = []; const owners = new Map();
  return {
    rows, owners,
    prepare(sql) {
      return { bind(...a) { return {
        async first() {
          if (sql.includes("webhook_events_log")) return rows.find((r) => r.k === a[0] && r.p === 1) ? { ok: 1 } : null;
          if (sql.includes("card_owners")) return owners.has(a[0]) ? { owner_session_hash: owners.get(a[0]) } : null;
          return null;
        },
        async all() { if (sql.includes("card_owners")) return { results: Array.from(owners.entries()).filter(([, h]) => h === a[0]).map(([card_id]) => ({ card_id })) }; return { results: rows.slice().reverse() }; },
        async run() {
          if (sql.includes("webhook_events_log")) rows.push({ k: a[0], p: a[13] });
          if (sql.includes("INSERT OR IGNORE INTO card_owners")) { if (!owners.has(a[0])) owners.set(a[0], a[1]); } else if (sql.includes("INSERT OR REPLACE INTO card_owners")) owners.set(a[0], a[1]);
          return { success: true };
        }
      }; } };
    }
  };
}
test("fake D1 deduplicates webhook event across simulated restart", async () => {
  const db = makeFakeD1();
  const env = { ...makeEnv("vbd_test_mock"), burnercard_db: db };
  let n = 0; const orig = globalThis.fetch;
  globalThis.fetch = async () => { n++; return new Response(JSON.stringify({ status: "frozen" }), { status: 200 }); };
  try {
    const p = { id: "evt_d1_r1", type: "card.transaction", data: { card_id: "c_d1", is_credit: false, status: "success", amount_usd: -8, merchant: "Cafe" } };
    assert.equal((await worker.fetch(makeWebhookReq(p), env)).status, 200);
    assert.equal((await (await worker.fetch(makeWebhookReq(p), env)).json()).duplicate, true);
    assert.equal(n, 1);
  } finally { globalThis.fetch = orig; }
});
test("card ownership blocks different session from unfreezing another session's card", async () => {
  const db = makeFakeD1();
  const env = { ...makeEnv("vbd_test_mock"), burnercard_db: db };
  const orig = globalThis.fetch;
  globalThis.fetch = async (u) => new Response(JSON.stringify(String(u).endsWith("/api/v1/cards") ? { id: "card_own1" } : { status: "active" }), { status: String(u).endsWith("/api/v1/cards") ? 201 : 200 });
  try {
    assert.equal((await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/cards", { method: "POST", headers: { "Content-Type": "application/json", "x-burnercard-session": "sessA" }, body: JSON.stringify({ type: "online" }) }), env)).status, 201);
    assert.equal((await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/cards/card_own1/unfreeze", { method: "POST", headers: { "x-burnercard-session": "sessB" }, body: "{}" }), env)).status, 403);
    assert.equal((await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/cards/card_own1/unfreeze", { method: "POST", headers: { "x-burnercard-session": "sessA" }, body: "{}" }), env)).status, 200);
  } finally { globalThis.fetch = orig; }
});

test("blocks stranger on POST /api/verify/webhook-freeze for an owned card", async () => {
  const db = makeFakeD1();
  const env = { ...makeEnv("vbd_test_mock"), burnercard_db: db };
  const orig = globalThis.fetch;
  globalThis.fetch = async (u) => new Response(JSON.stringify(String(u).endsWith("/api/v1/cards") ? { card: { id: "card_nested_1" } } : { status: "frozen" }), { status: String(u).endsWith("/api/v1/cards") ? 201 : 200 });
  try {
    const c = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/cards", { method: "POST", headers: { "Content-Type": "application/json", "x-burnercard-session": "sessOwner" }, body: JSON.stringify({ type: "online" }) }), env);
    assert.equal(c.status, 201);
    assert.equal(db.owners.has("card_nested_1"), true);

    const strRes = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/verify/webhook-freeze", { method: "POST", headers: { "Content-Type": "application/json", "x-burnercard-session": "sessStranger" }, body: JSON.stringify({ cardId: "card_nested_1" }) }), env);
    assert.equal(strRes.status, 403);
  } finally { globalThis.fetch = orig; }
});

test("fails closed (403) when card has no owner row or D1 lookup throws", async () => {
  const dbEmpty = makeFakeD1();
  const envEmpty = { ...makeEnv("vbd_test_mock"), burnercard_db: dbEmpty };
  const r1 = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/cards/card_no_owner/unfreeze", { method: "POST", headers: { "x-burnercard-session": "anyone" }, body: "{}" }), envEmpty);
  assert.equal(r1.status, 403);

  const dbBroken = { prepare() { throw new Error("D1 down"); } };
  const envBroken = { ...makeEnv("vbd_test_mock"), burnercard_db: dbBroken };
  const r2 = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/cards/card_any/unfreeze", { method: "POST", headers: { "x-burnercard-session": "anyone" }, body: "{}" }), envBroken);
  assert.equal(r2.status, 403);
});

test("records owner for card created via USDC invoice payment", async () => {
  const db = makeFakeD1();
  const env = { ...makeEnv("vbd_test_mock"), burnercard_db: db };
  const orig = globalThis.fetch;
  globalThis.fetch = async (u) => {
    if (String(u).endsWith("/api/v1/payments")) return new Response(JSON.stringify({ id: "pay_inv_1", status: "waiting" }), { status: 201 });
    return new Response(JSON.stringify({ id: "pay_inv_1", status: "completed", card_id: "card_from_pay_1" }), { status: 200 });
  };
  try {
    const p1 = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/payments", { method: "POST", headers: { "Content-Type": "application/json", "x-burnercard-session": "sessPay" }, body: JSON.stringify({ type: "card", amount_usd: 15 }) }), env);
    assert.equal(p1.status, 201);
    assert.equal(db.owners.has("pay:pay_inv_1"), true);

    const p2 = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/payments/pay_inv_1", { method: "GET" }), env);
    assert.equal(p2.status, 200);
    assert.equal(db.owners.has("card_from_pay_1"), true);
  } finally { globalThis.fetch = orig; }
});

test("blocks top-up invoice takeover naming another session's card", async () => {
  const db = makeFakeD1();
  const env = { ...makeEnv("vbd_test_mock"), burnercard_db: db };
  const orig = globalThis.fetch;
  globalThis.fetch = async (u) => new Response(JSON.stringify(String(u).endsWith("/api/v1/cards") ? { card: { id: "card_A_safe" } } : { id: "pay_evil", card_id: "card_A_safe" }), { status: 201 });
  try {
    await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/cards", { method: "POST", headers: { "Content-Type": "application/json", "x-burnercard-session": "sessA" }, body: JSON.stringify({ type: "online" }) }), env);
    const atk = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/payments", { method: "POST", headers: { "Content-Type": "application/json", "x-burnercard-session": "sessB" }, body: JSON.stringify({ type: "topup", card_id: "card_A_safe", amount_usd: 5 }) }), env);
    assert.equal(atk.status, 403);
  } finally { globalThis.fetch = orig; }
});

test("blocks stranger on sandbox payment simulate and sandbox transactions", async () => {
  const db = makeFakeD1();
  const env = { ...makeEnv("vbd_test_mock"), burnercard_db: db };
  const orig = globalThis.fetch;
  globalThis.fetch = async (u) => new Response(JSON.stringify(String(u).endsWith("/api/v1/cards") ? { card: { id: "card_sb_A" } } : { id: "pay_sb_A", status: "waiting" }), { status: 201 });
  try {
    await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/cards", { method: "POST", headers: { "Content-Type": "application/json", "x-burnercard-session": "sessA" }, body: JSON.stringify({ type: "online" }) }), env);
    await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/payments", { method: "POST", headers: { "Content-Type": "application/json", "x-burnercard-session": "sessA" }, body: JSON.stringify({ type: "card", amount_usd: 15 }) }), env);

    const txAtk = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/sandbox/cards/card_sb_A/transactions", { method: "POST", headers: { "Content-Type": "application/json", "x-burnercard-session": "sessB" }, body: JSON.stringify({ amount_usd: 5, merchant: "<img src=x>" }) }), env);
    assert.equal(txAtk.status, 403);

    const payAtk = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/sandbox/payments/pay_sb_A/pay", { method: "POST", headers: { "x-burnercard-session": "sessB" }, body: "{}" }), env);
    assert.equal(payAtk.status, 403);
  } finally { globalThis.fetch = orig; }
});

test("GET /api/vibed/cards returns only cards owned by caller session", async () => {
  const db = makeFakeD1();
  const env = { ...makeEnv("vbd_test_mock"), burnercard_db: db };
  const orig = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    if (init?.method === "POST") return new Response(JSON.stringify({ card: { id: "card_list_A" } }), { status: 201 });
    return new Response(JSON.stringify({ data: [{ id: "card_list_A", name: "Mine" }, { id: "card_list_B", name: "Other" }] }), { status: 200 });
  };
  try {
    const pRes = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/cards", { method: "POST", headers: { "Content-Type": "application/json", "x-burnercard-session": "sessA", "cf-connecting-ip": "10.0.0.27" }, body: JSON.stringify({ type: "online", name: "Mine", evil_field: 1 }) }), env);
    assert.equal(pRes.status, 201);
    const resA = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/cards", { headers: { "x-burnercard-session": "sessA" } }), env);
    const dA = await resA.json();
    assert.deepEqual(dA.data.map((c) => c.id), ["card_list_A"]);
    const resB = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/cards", { headers: { "x-burnercard-session": "sessB" } }), env);
    const dB = await resB.json();
    assert.equal(dB.data.length, 0);
  } finally { globalThis.fetch = orig; }
});

test("GET /api/vibed/cards filters { cards: [...] } shape without leaking raw cards array", async () => {
  const db = makeFakeD1();
  const env = { ...makeEnv("vbd_test_mock"), burnercard_db: db };
  const orig = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    if (init?.method === "POST") return new Response(JSON.stringify({ card: { id: "card_sh_A" } }), { status: 201 });
    return new Response(JSON.stringify({ cards: [{ id: "card_sh_A" }, { id: "card_sh_OTHER" }], livemode: false }), { status: 200 });
  };
  try {
    const pRes = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/cards", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-burnercard-session": "sessShA", "cf-connecting-ip": "10.0.0.28" },
      body: JSON.stringify({ type: "online" })
    }), env);
    assert.equal(pRes.status, 201);
    const resB = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/vibed/cards", { headers: { "x-burnercard-session": "sessShB" } }), env);
    const dB = await resB.json();
    assert.equal(dB.cards, undefined);
    assert.deepEqual(dB.data, []);
  } finally { globalThis.fetch = orig; }
});

test("devnet recovery routes are disabled (403) in live mode (vbd_live_)", async () => {
  const env = makeEnv("vbd_live_real_key");
  const r1 = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/devnet/nonce", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cardId: "card_1" }) }), env);
  assert.equal(r1.status, 403);
  const r2 = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/devnet/recover", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cardId: "card_1", recipient: "x", nonce: "n", signature: "s" }) }), env);
  assert.equal(r2.status, 403);
});

test("devnet nonce rejects stranger or unowned card with 403", async () => {
  const db = makeFakeD1();
  const env = { ...makeEnv("vbd_test_mock"), burnercard_db: db };
  const r1 = await worker.fetch(new Request("https://burnercard.sithunyein.com/api/devnet/nonce", { method: "POST", headers: { "Content-Type": "application/json", "x-burnercard-session": "stranger" }, body: JSON.stringify({ cardId: "card_unowned" }) }), env);
  assert.equal(r1.status, 403);
});
