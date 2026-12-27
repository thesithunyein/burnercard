import crypto from "node:crypto";

export const CARD_STATUS = {
  ACTIVE: "ACTIVE",
  FROZEN: "FROZEN",
  RECOVERED: "RECOVERED"
};

export function toCents(amountUsd) {
  const num = Number(amountUsd);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error("Amount must be a positive USD value.");
  }
  const cents = Math.round(num * 100);
  if (cents < 50 || cents > 1000000) {
    throw new Error("Amount must be between $0.50 and $10,000.00.");
  }
  return cents;
}

export function formatUsd(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}

export function getProviderMode(env = process.env) {
  const hasKey = Boolean(env.VIBED_API_KEY && env.VIBED_API_KEY.trim());
  const baseUrl = (env.VIBED_API_BASE_URL || "https://api.vibed.cards").replace(/\/+$/, "");
  return {
    mode: hasKey ? "vibed-api-live" : "sandbox-simulation",
    baseUrl,
    webhookConfigured: Boolean(env.VIBED_WEBHOOK_SECRET && env.VIBED_WEBHOOK_SECRET.trim())
  };
}

export function issueBurnerCard({ label, limitUsd, category = "Checkout", expiryHours = 72 }) {
  const limitCents = toCents(limitUsd);
  const id = `bc_${crypto.randomBytes(6).toString("hex")}`;
  const last4 = String(crypto.randomInt(1000, 9999));
  const cvv = String(crypto.randomInt(100, 999));
  const now = new Date();
  const expiresAt = new Date(now.getTime() + expiryHours * 3600 * 1000).toISOString();

  return {
    id,
    label: (label || "Single-use card").trim().slice(0, 48),
    category,
    last4,
    maskedNumber: `•••• •••• •••• ${last4}`,
    exp: "12/29",
    cvv,
    limitCents,
    spentCents: 0,
    remainingCents: limitCents,
    recoveredCents: 0,
    chargeCount: 0,
    maxCharges: 1,
    status: CARD_STATUS.ACTIVE,
    createdAt: now.toISOString(),
    expiresAt,
    frozenAt: null,
    recoveredAt: null,
    freezeReason: null,
    events: [
      {
        id: `evt_${crypto.randomBytes(4).toString("hex")}`,
        type: "card.issued",
        merchant: "BurnerCard Vault",
        amountCents: limitCents,
        note: `Funded ${formatUsd(limitCents)} exact cap`,
        at: now.toISOString()
      }
    ]
  };
}

/**
 * Processes an authorization webhook event.
 * Enforces exact-limit spending and ALWAYS freezes after the first successful charge.
 */
export function applyChargeWebhook(card, { merchant, amountUsd }) {
  if (!card) throw new Error("Card not found.");
  if (card.status !== CARD_STATUS.ACTIVE) {
    return {
      accepted: false,
      reason: `Declined: card is ${card.status.toLowerCase()} (${card.freezeReason || "single-use limit reached"}).`,
      card
    };
  }

  const amountCents = toCents(amountUsd);
  const now = new Date().toISOString();

  if (amountCents > card.remainingCents) {
    const declinedEvent = {
      id: `evt_${crypto.randomBytes(4).toString("hex")}`,
      type: "card.charge.declined",
      merchant: merchant || "Unknown Merchant",
      amountCents,
      note: `Declined: exceeds ${formatUsd(card.remainingCents)} cap`,
      at: now
    };
    return {
      accepted: false,
      reason: `Declined: charge ${formatUsd(amountCents)} exceeds remaining cap ${formatUsd(card.remainingCents)}.`,
      card: {
        ...card,
        events: [declinedEvent, ...card.events]
      }
    };
  }

  const spentCents = card.spentCents + amountCents;
  const remainingCents = card.limitCents - spentCents;
  const chargeCount = card.chargeCount + 1;

  const updated = {
    ...card,
    spentCents,
    remainingCents,
    chargeCount,
    status: CARD_STATUS.FROZEN,
    frozenAt: now,
    freezeReason: "Auto-frozen after 1 payment",
    events: [
      {
        id: `evt_${crypto.randomBytes(4).toString("hex")}`,
        type: "card.frozen",
        merchant: "Auto-Freeze Webhook",
        amountCents: 0,
        note: "Single-use rule triggered; renewals blocked",
        at: now
      },
      {
        id: `evt_${crypto.randomBytes(4).toString("hex")}`,
        type: "card.charge.settled",
        merchant: merchant || "Merchant",
        amountCents,
        note: `Authorized within ${formatUsd(card.limitCents)} limit`,
        at: now
      },
      ...card.events
    ]
  };

  return {
    accepted: true,
    reason: `Approved ${formatUsd(amountCents)} at ${merchant || "Merchant"} and auto-frozen immediately.`,
    card: updated
  };
}

export function freezeCardManually(card) {
  if (!card) throw new Error("Card not found.");
  if (card.status !== CARD_STATUS.ACTIVE) return card;
  const now = new Date().toISOString();
  return {
    ...card,
    status: CARD_STATUS.FROZEN,
    frozenAt: now,
    freezeReason: "Frozen manually by owner",
    events: [
      {
        id: `evt_${crypto.randomBytes(4).toString("hex")}`,
        type: "card.frozen",
        merchant: "Owner Action",
        amountCents: 0,
        note: "Card frozen immediately",
        at: now
      },
      ...card.events
    ]
  };
}

export function recoverUnusedUsdc(card) {
  if (!card) throw new Error("Card not found.");
  if (card.status === CARD_STATUS.ACTIVE) {
    throw new Error("Freeze the card before recovering unused USDC.");
  }
  if (card.remainingCents <= 0) {
    throw new Error("No unused USDC balance left to recover.");
  }
  const now = new Date().toISOString();
  const recovered = card.remainingCents;
  return {
    ...card,
    remainingCents: 0,
    recoveredCents: card.recoveredCents + recovered,
    status: CARD_STATUS.RECOVERED,
    recoveredAt: now,
    events: [
      {
        id: `evt_${crypto.randomBytes(4).toString("hex")}`,
        type: "usdc.recovered",
        merchant: "Solana Wallet",
        amountCents: recovered,
        note: `Returned ${formatUsd(recovered)} unused USDC`,
        at: now
      },
      ...card.events
    ]
  };
}

export function verifyWebhookSignature(rawBody, signature, secret) {
  if (!secret) return true; // sandbox mode without secret
  if (!signature || typeof signature !== "string") return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(signature, "utf8"), Buffer.from(expected, "utf8"));
  } catch {
    return false;
  }
}
