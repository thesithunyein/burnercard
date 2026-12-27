import { getProviderMode } from "../src/core.mjs";

export default function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  const info = getProviderMode();
  return res.status(200).json({
    ok: true,
    runtime: "vercel-serverless",
    ...info
  });
}
