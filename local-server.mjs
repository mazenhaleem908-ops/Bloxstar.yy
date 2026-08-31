/**
 * Local runner for the SAME handlers Vercel Functions execute (no Vercel needed).
 * Serves public/ statically and maps /api/<path> -> api/<path>.ts default export.
 * Usage: DATABASE_URL=... SESSION_SECRET=... node scripts/local-server.mjs 3100
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const port = Number(process.argv[2] ?? 3100);
const cache = new Map();

async function loadHandler(routePath) {
  if (cache.has(routePath)) return cache.get(routePath);
  const file = path.join(root, routePath + ".ts");
  if (!fs.existsSync(file)) return null;
  const mod = await import(pathToFileURL(file).href);
  cache.set(routePath, mod.default);
  return mod.default;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  if (url.pathname.startsWith("/api/")) {
    const handler = await loadHandler("api" + url.pathname.slice(4));
    if (!handler) {
      res.writeHead(404, { "Content-Type": "application/json" });
      return res.end('{"ok":false,"error":"not_found"}');
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const request = new Request(`http://localhost:${port}${req.url}`, {
      method: req.method,
      headers: req.headers,
      ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
    });
    try {
      const out = await handler(request);
      res.writeHead(out.status, Object.fromEntries(out.headers));
      return res.end(Buffer.from(await out.arrayBuffer()));
    } catch (e) {
      console.error("[local]", e);
      res.writeHead(500, { "Content-Type": "application/json" });
      return res.end('{"ok":false,"error":"server_error"}');
    }
  }
  const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  const full = path.join(root, "public", file);
  if (!fs.existsSync(full)) {
    res.writeHead(404);
    return res.end("not found");
  }
  const type = full.endsWith(".html") ? "text/html; charset=utf-8" : "application/octet-stream";
  res.writeHead(200, { "Content-Type": type });
  fs.createReadStream(full).pipe(res);
});

server.listen(port, () => console.log(`bloxstar local server on http://localhost:${port}`));
