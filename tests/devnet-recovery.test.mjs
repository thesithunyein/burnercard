import test from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import worker from "../src/worker.mjs";
import { buildRecoveryMessage } from "../src/devnet-recovery.mjs";

function makeFakeD1() {
  const owners = new Map();
  const nonces = new Map();
  const payouts = new Map();
  const ipLimits = new Map();
  return {
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...a) { args = a; return stmt; },
        async run() {
          if (sql.includes("INSERT OR IGNORE INTO card_owners")) {
            if (!owners.has(args[0])) owners.set(args[0], args[1]);
          } else if (sql.includes("INSERT INTO recovery_nonces")) {
            nonces.set(args[0], { nonce: args[0], card_id: args[1], owner_session_hash: args[2], expires_at: args[3], used: 0 });
          } else if (sql.includes("UPDATE recovery_nonces SET used = 1")) {
            const r = nonces.get(args[0]);
            if (!r || r.used !== 0) return { meta: { changes: 0 } };
            r.used = 1;
            return { meta: { changes: 1 } };
          } else if (sql.includes("DELETE FROM devnet_recovery_events")) {
            const r = payouts.get(args[0]);
            if (r && r.status === "reserved") payouts.delete(args[0]);
          } else if (sql.includes("INSERT INTO devnet_recovery_events")) {
            if (payouts.has(args[0])) throw new Error("UNIQUE constraint failed: devnet_recovery_events.card_id");
            const pfx = (args[6] || "").replace("%", "");
            let total = 0, sessCnt = 0;
            for (const r of payouts.values()) {
              if (r.created_at.startsWith(pfx) && ["reserved","pending","confirmed"].includes(r.status)) {
                total += Number(r.amount_usdc);
                if (r.owner_session_hash === args[1]) sessCnt++;
              }
            }
            if (total + Number(args[3]) > Number(args[7] || 10) || sessCnt >= 2) return { meta: { changes: 0 } };
            payouts.set(args[0], { card_id: args[0], owner_session_hash: args[1], recipient_address: args[2], amount_usdc: args[3], nonce: args[4], status: "reserved", tx_signature: null, explorer_url: null, created_at: args[5], updated_at: args[5] });
          } else if (sql.includes("UPDATE devnet_recovery_events SET status = 'pending'")) {
            const r = payouts.get(args[3]);
            if (r) { r.status = "pending"; r.tx_signature = args[0]; r.explorer_url = args[1]; r.updated_at = args[2]; }
          } else if (sql.includes("UPDATE devnet_recovery_events SET status = 'confirmed'") && args.length === 2) {
            const r = payouts.get(args[1]);
            if (r) { r.status = "confirmed"; r.updated_at = args[0]; }
          } else if (sql.includes("UPDATE devnet_recovery_events SET status = 'confirmed'") && args.length === 4) {
            const r = payouts.get(args[3]);
            if (r) { r.status = "confirmed"; r.tx_signature = args[0]; r.explorer_url = args[1]; r.updated_at = args[2]; }
          } else if (sql.includes("UPDATE devnet_recovery_events SET status = 'failed'")) {
            const id = args[args.length - 1];
            const r = payouts.get(id);
            if (r) { r.status = "failed"; r.updated_at = args[0]; }
          } else if (sql.includes("INSERT INTO devnet_ip_limits")) {
            const cur = ipLimits.get(args[0]) || 0;
            if (sql.includes("WHERE count < 2") && cur >= 2) return { meta: { changes: 0 } };
            ipLimits.set(args[0], cur + 1);
          }
          return { meta: { changes: 1 } };
        },
        async first() {
          if (sql.includes("FROM card_owners")) {
            return owners.has(args[0]) ? { owner_session_hash: owners.get(args[0]) } : null;
          }
          if (sql.includes("FROM recovery_nonces")) {
            return nonces.get(args[0]) || null;
          }
          if (sql.includes("COUNT(*) AS cnt FROM devnet_recovery_events")) {
            const [hash, like] = args;
            const pfx = like.replace("%", "");
            let cnt = 0;
            for (const r of payouts.values()) {
              if (r.owner_session_hash === hash && r.created_at.startsWith(pfx) && ["reserved","pending","confirmed"].includes(r.status)) cnt++;
            }
            return { cnt };
          }
          if (sql.includes("SUM(amount_usdc) AS total FROM devnet_recovery_events")) {
            const pfx = args[0].replace("%", "");
            let total = 0;
            for (const r of payouts.values()) {
              if (r.created_at.startsWith(pfx) && ["reserved","pending","confirmed"].includes(r.status)) total += Number(r.amount_usdc);
            }
            return { total };
          }
          if (sql.includes("FROM devnet_ip_limits")) {
            return ipLimits.has(args[0]) ? { count: ipLimits.get(args[0]) } : null;
          }
          if (sql.includes("FROM devnet_recovery_events WHERE card_id")) {
            return payouts.get(args[0]) || null;
          }
          return null;
        }
      };
      return stmt;
    },
    _owners: owners,
    _payouts: payouts
  };
}

async function sha256(str) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

import { createPrivateKey, sign as cryptoSign } from "node:crypto";
function signMsg(kp, text) {
  const pkcs8 = Buffer.concat([
    Buffer.from("302e020100300506032b657004220420", "hex"),
    Buffer.from(kp.secretKey.subarray(0, 32))
  ]);
  const keyObj = createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
  return bs58.encode(cryptoSign(null, Buffer.from(text, "utf8"), keyObj));
}

const treasuryKp = Keypair.generate();
function makeEnv(db) {
  return {
    VIBED_API_KEY: "vbd_test_mock_key",
    DEVNET_TREASURY_SECRET_KEY: JSON.stringify([...treasuryKp.secretKey]),
    SOLANA_DEVNET_RPC_URL: "https://mock-rpc.local",
    burnercard_db: db
  };
}

async function callWorker(env, path, method, body, session, ip = "203.0.113.10") {
  const req = new Request("https://burnercard.sithunyein.com" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      "x-burnercard-session": session,
      "cf-connecting-ip": ip
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const res = await worker.fetch(req, env, {});
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

function mockFetch(sigStatusRef) {
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes("/api/v1/cards/")) {
      return new Response(JSON.stringify({ card: { status: "frozen", balance_usd: 3 } }), { status: 200 });
    }
    if (u.includes("mock-rpc.local")) {
      const b = JSON.parse(opts.body);
      if (b.method === "getLatestBlockhash") {
        return new Response(JSON.stringify({ result: { value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 100 } } }), { status: 200 });
      }
      if (b.method === "sendTransaction") {
        return new Response(JSON.stringify({ result: "mockSig123456789" }), { status: 200 });
      }
      if (b.method === "getSignatureStatuses") {
        return new Response(JSON.stringify({ result: { value: [sigStatusRef.val] } }), { status: 200 });
      }
      return new Response(JSON.stringify({ result: {} }), { status: 200 });
    }
    return orig(url, opts);
  };
  return () => { globalThis.fetch = orig; };
}

test("devnet payout succeeds (1.00 USDC capped) and rejects replay (400)", async () => {
  const db = makeFakeD1();
  const env = makeEnv(db);
  const sess = "sess_ok_1";
  db._owners.set("card_ok_1", await sha256(sess));
  const kp = Keypair.generate();
  const rec = kp.publicKey.toBase58();
  const restore = mockFetch({ val: { confirmationStatus: "confirmed", err: null } });
  try {
    const n = await callWorker(env, "/api/devnet/nonce", "POST", { cardId: "card_ok_1", recipient: rec }, sess);
    assert.equal(n.status, 200);
    const sig = signMsg(kp, buildRecoveryMessage("card_ok_1", rec, n.data.nonce));
    const ok = await callWorker(env, "/api/devnet/recover", "POST", { cardId: "card_ok_1", recipient: rec, nonce: n.data.nonce, signature: sig }, sess);
    assert.equal(ok.status, 200);
    assert.equal(ok.data.ok, true);
    assert.equal(ok.data.payoutUsdc, 1);
    assert.equal(ok.data.capped, true);

    const rep = await callWorker(env, "/api/devnet/recover", "POST", { cardId: "card_ok_1", recipient: rec, nonce: n.data.nonce, signature: sig }, sess);
    assert.equal(rep.status, 400);
  } finally { restore(); }
});

test("devnet payout blocks double payout on same card with fresh nonce (409)", async () => {
  const db = makeFakeD1();
  const env = makeEnv(db);
  const sess = "sess_dbl_1";
  db._owners.set("card_dbl_1", await sha256(sess));
  const kp = Keypair.generate();
  const rec = kp.publicKey.toBase58();
  const restore = mockFetch({ val: { confirmationStatus: "confirmed", err: null } });
  try {
    const n1 = await callWorker(env, "/api/devnet/nonce", "POST", { cardId: "card_dbl_1", recipient: rec }, sess);
    const s1 = signMsg(kp, buildRecoveryMessage("card_dbl_1", rec, n1.data.nonce));
    const r1 = await callWorker(env, "/api/devnet/recover", "POST", { cardId: "card_dbl_1", recipient: rec, nonce: n1.data.nonce, signature: s1 }, sess);
    assert.equal(r1.status, 200);

    const n2 = await callWorker(env, "/api/devnet/nonce", "POST", { cardId: "card_dbl_1", recipient: rec }, sess);
    const s2 = signMsg(kp, buildRecoveryMessage("card_dbl_1", rec, n2.data.nonce));
    const r2 = await callWorker(env, "/api/devnet/recover", "POST", { cardId: "card_dbl_1", recipient: rec, nonce: n2.data.nonce, signature: s2 }, sess);
    assert.equal(r2.status, 409);
  } finally { restore(); }
});

test("devnet payout enforces per-IP daily cap (429) across new sessions", async () => {
  const db = makeFakeD1();
  const env = makeEnv(db);
  const kp = Keypair.generate();
  const rec = kp.publicKey.toBase58();
  const restore = mockFetch({ val: { confirmationStatus: "confirmed", err: null } });
  try {
    for (let i = 1; i <= 3; i++) {
      const sess = `sess_ip_${i}`;
      const cid = `card_ip_${i}`;
      db._owners.set(cid, await sha256(sess));
      const n = await callWorker(env, "/api/devnet/nonce", "POST", { cardId: cid, recipient: rec }, sess, "198.51.100.77");
      const s = signMsg(kp, buildRecoveryMessage(cid, rec, n.data.nonce));
      const r = await callWorker(env, "/api/devnet/recover", "POST", { cardId: cid, recipient: rec, nonce: n.data.nonce, signature: s }, sess, "198.51.100.77");
      if (i <= 2) assert.equal(r.status, 200);
      else assert.equal(r.status, 429);
    }
  } finally { restore(); }
});

test("GET /api/devnet/status transitions pending payout to confirmed", async () => {
  const db = makeFakeD1();
  const env = makeEnv(db);
  const sess = "sess_pend_ok";
  db._owners.set("card_pend_ok", await sha256(sess));
  const now = new Date().toISOString();
  db._payouts.set("card_pend_ok", { card_id: "card_pend_ok", owner_session_hash: await sha256(sess), status: "pending", tx_signature: "sigOk", explorer_url: "https://explorer.solana.com/tx/sigOk?cluster=devnet", amount_usdc: 1, created_at: now, updated_at: now });
  const restore = mockFetch({ val: { confirmationStatus: "finalized", err: null } });
  try {
    const r = await callWorker(env, "/api/devnet/status?cardId=card_pend_ok", "GET", null, sess);
    assert.equal(r.status, 200);
    assert.equal(r.data.status, "confirmed");
    assert.equal(r.data.pending, false);
  } finally { restore(); }
});

test("GET /api/devnet/status transitions pending payout to failed on chain err", async () => {
  const db = makeFakeD1();
  const env = makeEnv(db);
  const sess = "sess_pend_fail";
  db._owners.set("card_pend_fail", await sha256(sess));
  const now = new Date().toISOString();
  db._payouts.set("card_pend_fail", { card_id: "card_pend_fail", owner_session_hash: await sha256(sess), status: "pending", tx_signature: "sigBad", explorer_url: "https://explorer.solana.com/tx/sigBad?cluster=devnet", amount_usdc: 1, created_at: now, updated_at: now });
  const restore = mockFetch({ val: { confirmationStatus: "confirmed", err: { InstructionError: [0, "Custom"] } } });
  try {
    const r = await callWorker(env, "/api/devnet/status?cardId=card_pend_fail", "GET", null, sess);
    assert.equal(r.status, 200);
    assert.equal(r.data.status, "failed");
    assert.equal(r.data.pending, false);
  } finally { restore(); }
});

test("devnet payout atomic IP cap allows only 2 of 8 parallel requests across sessions", async () => {
  const db = makeFakeD1();
  const env = makeEnv(db);
  const kp = Keypair.generate();
  const rec = kp.publicKey.toBase58();
  const restore = mockFetch({ val: { confirmationStatus: "confirmed", err: null } });
  try {
    const items = [];
    for (let i = 1; i <= 8; i++) {
      const sess = `sess_par_${i}`;
      const cid = `card_par_${i}`;
      db._owners.set(cid, await sha256(sess));
      const n = await callWorker(env, "/api/devnet/nonce", "POST", { cardId: cid, recipient: rec }, sess, "198.51.100.99");
      const s = signMsg(kp, buildRecoveryMessage(cid, rec, n.data.nonce));
      items.push({ cid, sess, nonce: n.data.nonce, sig: s });
    }
    const results = await Promise.all(
      items.map((x) => callWorker(env, "/api/devnet/recover", "POST", { cardId: x.cid, recipient: rec, nonce: x.nonce, signature: x.sig }, x.sess, "198.51.100.99"))
    );
    const okCount = results.filter((r) => r.status === 200).length;
    const capCount = results.filter((r) => r.status === 429).length;
    assert.equal(okCount, 2);
    assert.equal(capCount, 6);
  } finally { restore(); }
});
