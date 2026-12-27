import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getProviderMode } from "./core.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const webDir = path.join(rootDir, "web");
const PORT = Number(process.env.PORT || 5175);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8"
};

function sendFile(res, filePath) {
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
      return;
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    res.end(content);
  });
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || "/").split("?")[0];

  if (urlPath === "/api/status") {
    const info = getProviderMode();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, runtime: "local-node", ...info }));
    return;
  }

  if (urlPath === "/logo.svg") {
    sendFile(res, path.join(webDir, "public", "logo.svg"));
    return;
  }

  if (urlPath === "/app" || urlPath === "/app/") {
    sendFile(res, path.join(webDir, "app.html"));
    return;
  }

  if (urlPath === "/" || urlPath === "/index.html") {
    sendFile(res, path.join(webDir, "index.html"));
    return;
  }

  const candidate = path.join(webDir, urlPath.replace(/^\/+/, ""));
  if (candidate.startsWith(webDir) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    sendFile(res, candidate);
    return;
  }

  sendFile(res, path.join(webDir, "index.html"));
});

server.listen(PORT, () => {
  console.log(`BurnerCard running at http://localhost:${PORT}/ (App: http://localhost:${PORT}/app)`);
});
