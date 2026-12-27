import { getProviderMode, verifyWebhookSignature } from "../../src/core.mjs";

/**
 * POST /api/webhooks/vibed
 * Receives Vibed Cards API authorization webhooks, verifies HMAC signature when configured,
 * and signals an immediate card freeze after the first settled charge.
 */
export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  try {
    const rawBody = typeof req.body === "string" ? req.body : JSON.stringify(req.body || {});
    const signature = req.headers["x-vibed-signature"] || "";
    const secret = process.env.VIBED_WEBHOOK_SECRET || "";

    if (!verifyWebhookSignature(rawBody, signature, secret)) {
      return res.status(401).json({ error: "Invalid webhook signature." });
    }

    const payload = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    const { eventType = "card.charge.settled", cardId = "unknown", amountUsd = 0 } = payload;
    const shouldFreeze = eventType === "card.charge.settled" || eventType === "transaction.authorized";

    return res.status(200).json({
      ok: true,
      received: eventType,
      cardId,
      amountUsd,
      action: shouldFreeze ? "freeze_card" : "none",
      freezeReason: shouldFreeze ? "Single-use payment completed" : null,
      provider: getProviderMode().mode,
      processedAt: new Date().toISOString()
    });
  } catch (err) {
    return res.status(400).json({
      error: err instanceof Error ? err.message : "Invalid webhook payload."
    });
  }
}
