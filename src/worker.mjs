import { getProviderMode, verifyWebhookSignature } from "./core.mjs";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    // Pass Cloudflare Worker bindings through to core helpers expecting process.env
    const prevKey = process.env.VIBED_API_KEY;
    const prevSecret = process.env.VIBED_WEBHOOK_SECRET;
    if (env.VIBED_API_KEY && !process.env.VIBED_API_KEY) process.env.VIBED_API_KEY = env.VIBED_API_KEY;
    if (env.VIBED_WEBHOOK_SECRET && !process.env.VIBED_WEBHOOK_SECRET) process.env.VIBED_WEBHOOK_SECRET = env.VIBED_WEBHOOK_SECRET;

    try {
      if (pathname === "/api/status") {
        if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
        return json({ ok: true, runtime: "cloudflare-workers", ...getProviderMode(env) });
      }

      if (pathname === "/api/webhooks/vibed") {
        if (request.method !== "POST") return json({ error: "Method not allowed. Use POST." }, 405);
        const rawBody = await request.text();
        const signature = request.headers.get("x-vibed-signature") || "";
        const secret = env.VIBED_WEBHOOK_SECRET || process.env.VIBED_WEBHOOK_SECRET || "";
        if (!verifyWebhookSignature(rawBody, signature, secret)) {
          return json({ error: "Invalid webhook signature." }, 401);
        }
        const payload = rawBody ? JSON.parse(rawBody) : {};
        const { eventType = "card.charge.settled", cardId = "unknown", amountUsd = 0 } = payload;
        const shouldFreeze = eventType === "card.charge.settled" || eventType === "transaction.authorized";
        return json({
          ok: true,
          received: eventType,
          cardId,
          amountUsd,
          action: shouldFreeze ? "freeze_card" : "none",
          freezeReason: shouldFreeze ? "Single-use payment completed" : null,
          provider: getProviderMode(env).mode,
          processedAt: new Date().toISOString()
        });
      }

      // Clean static route rewrites matching vercel.json
      if (pathname === "/app" || pathname === "/app/") {
        return env.ASSETS.fetch(new Request(new URL("/app.html", url.origin), request));
      }
      if (pathname === "/logo.jpg") { return env.ASSETS.fetch(new Request(new URL("/public/logo.jpg", url.origin), request)); }
      if (pathname === "/logo.png") { return env.ASSETS.fetch(new Request(new URL("/public/logo.png", url.origin), request)); }
      if (pathname === "/logo.jpg" || pathname === "/logo.png") { return env.ASSETS.fetch(new Request(new URL("/public/logo.png", url.origin), request)); }
      if (pathname.startsWith("/brands/")) { return env.ASSETS.fetch(new Request(new URL("/public" + pathname, url.origin), request)); }
      if (pathname === "/logo.svg") {
        return env.ASSETS.fetch(new Request(new URL("/public/logo.svg", url.origin), request));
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





