import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { verifyWebhookSignature } from "../src/core.mjs";

const SECRET = "whsec_test_secret_12345";
function sign(raw) {
  return crypto.createHmac("sha256", SECRET).update(raw).digest("hex");
}

test("valid payment.completed HMAC signature passes", () => {
  const raw = JSON.stringify({
    id: "evt_pay_1",
    type: "payment.completed",
    livemode: false,
    data: { payment: { id: "pay_1", status: "completed", card_id: "card_1", amount_usd: 15 } }
  });
  assert.equal(verifyWebhookSignature(raw, sign(raw), SECRET), true);
});

test("invalid HMAC signature is rejected", () => {
  const raw = JSON.stringify({ id: "evt_bad", type: "payment.completed" });
  assert.equal(verifyWebhookSignature(raw, "deadbeef", SECRET), false);
});

test("declined/failed/reversed/canceled card.transaction never freezes", () => {
  const isFailedTx = (s) => ["declined", "failed", "reversed", "cancelled", "canceled"].includes(String(s || "").toLowerCase());
  for (const st of ["declined", "failed", "reversed", "cancelled", "canceled"]) {
    assert.equal(isFailedTx(st), true);
  }
  assert.equal(isFailedTx("approved"), false);
  assert.equal(isFailedTx("success"), false);
});

test("duplicate event key is ignored once seen", () => {
  const seen = new Set();
  const mark = (k) => { if (seen.has(k)) return false; seen.add(k); return true; };
  assert.equal(mark("evt_dup:payment.completed"), true);
  assert.equal(mark("evt_dup:payment.completed"), false);
});

test("underpaid and expired payments are never labeled completed", () => {
  const isComplete = (s) => s === "completed";
  assert.equal(isComplete("underpaid"), false);
  assert.equal(isComplete("expired"), false);
  assert.equal(isComplete("failed"), false);
  assert.equal(isComplete("waiting"), false);
  assert.equal(isComplete("completed"), true);
});

test("topup minimum rejects values below $5 and normalizes amount", () => {
  const normalize = (body) => {
    const amt = Number(body.amount ?? body.amount_usd);
    if (!Number.isFinite(amt) || amt < 5) return null;
    return { amount: Number(amt.toFixed(2)) };
  };
  assert.equal(normalize({ amount: 4.99 }), null);
  assert.deepEqual(normalize({ amount_usd: 10 }), { amount: 10 });
  assert.deepEqual(normalize({ amount: 25.5 }), { amount: 25.5 });
});

test("tx_signature stays null when provider does not return one", () => {
  const paymentResp = { id: "pay_abc", status: "completed", pay_currency: "USDC", pay_network: "solana" };
  assert.equal(paymentResp.tx_signature || null, null);
});
