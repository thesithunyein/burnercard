import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  CARD_STATUS,
  issueBurnerCard,
  applyChargeWebhook,
  freezeCardManually,
  recoverUnusedUsdc,
  verifyWebhookSignature,
  getProviderMode
} from "../src/core.mjs";

test("issues a single-use card with exact cap", () => {
  const card = issueBurnerCard({ label: "Free Trial", limitUsd: 1.0, category: "Trial" });
  assert.equal(card.limitCents, 100);
  assert.equal(card.remainingCents, 100);
  assert.equal(card.status, CARD_STATUS.ACTIVE);
  assert.equal(card.maxCharges, 1);
  assert.equal(card.events.length, 1);
});

test("rejects invalid amounts below $0.50 or non-positive", () => {
  assert.throws(() => issueBurnerCard({ label: "Bad", limitUsd: 0 }));
  assert.throws(() => issueBurnerCard({ label: "Too small", limitUsd: 0.25 }));
});

test("approves charge within limit and auto-freezes immediately after 1 payment", () => {
  const card = issueBurnerCard({ label: "One-Time Shop", limitUsd: 25 });
  const res = applyChargeWebhook(card, { merchant: "Cloudspace Pro", amountUsd: 18.4 });
  assert.equal(res.accepted, true);
  assert.equal(res.card.status, CARD_STATUS.FROZEN);
  assert.equal(res.card.spentCents, 1840);
  assert.equal(res.card.remainingCents, 660);
  assert.equal(res.card.chargeCount, 1);
});

test("blocks second recurring charge after auto-freeze", () => {
  const card = issueBurnerCard({ label: "Stream Trial", limitUsd: 10 });
  const first = applyChargeWebhook(card, { merchant: "StreamPlus", amountUsd: 1 });
  const second = applyChargeWebhook(first.card, { merchant: "StreamPlus Renewal", amountUsd: 9 });
  assert.equal(first.accepted, true);
  assert.equal(second.accepted, false);
  assert.match(second.reason, /frozen/i);
  assert.equal(second.card.spentCents, 100);
});

test("declines charge exceeding exact cap while staying active", () => {
  const card = issueBurnerCard({ label: "Exact Checkout", limitUsd: 15 });
  const res = applyChargeWebhook(card, { merchant: "Overcharge Co", amountUsd: 19.99 });
  assert.equal(res.accepted, false);
  assert.equal(res.card.status, CARD_STATUS.ACTIVE);
  assert.equal(res.card.remainingCents, 1500);
});

test("recovers unused USDC only after card is frozen", () => {
  const card = issueBurnerCard({ label: "Travel Deposit", limitUsd: 50 });
  assert.throws(() => recoverUnusedUsdc(card));
  const charged = applyChargeWebhook(card, { merchant: "Hotel Hold", amountUsd: 32.5 });
  const recovered = recoverUnusedUsdc(charged.card);
  assert.equal(recovered.status, CARD_STATUS.RECOVERED);
  assert.equal(recovered.recoveredCents, 1750);
  assert.equal(recovered.remainingCents, 0);
});

test("supports manual freeze and recovery without spending", () => {
  const card = issueBurnerCard({ label: "Unused Card", limitUsd: 40 });
  const frozen = freezeCardManually(card);
  assert.equal(frozen.status, CARD_STATUS.FROZEN);
  const recovered = recoverUnusedUsdc(frozen);
  assert.equal(recovered.recoveredCents, 4000);
});

test("verifies HMAC-SHA256 webhook signatures strictly when secret is set", () => {
  const secret = "test_secret_123";
  const body = JSON.stringify({ eventType: "card.charge.settled", cardId: "bc_1" });
  const validSig = crypto.createHmac("sha256", secret).update(body).digest("hex");
  assert.equal(verifyWebhookSignature(body, validSig, secret), true);
  assert.equal(verifyWebhookSignature(body, "bad_sig", secret), false);
  assert.equal(verifyWebhookSignature(body, "", ""), true);
});

test("reports honest provider mode based on VIBED_API_KEY", () => {
  assert.equal(getProviderMode({}).mode, "sandbox-simulation");
  assert.equal(getProviderMode({ VIBED_API_KEY: "vk_live_123" }).mode, "vibed-api-live");
});
