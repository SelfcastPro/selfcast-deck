import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, extname, sep } from "node:path";
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const envfile = resolve(root, ".env.casting.local");
if (existsSync(envfile))
  for (const line of readFileSync(envfile, "utf8").split("\n")) {
    const match = line.match(/^([A-Z_]+)=(.*)$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
  }
const { default: handler } = await import("../server/casting/handler.mjs");
const port = Number(process.env.CASTING_PORT || 4317);
process.env.CASTING_ORIGIN ||= `http://127.0.0.1:${port}`;
const base = resolve(root, "admin/casting");
const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://local");
  if (url.pathname === "/api/casting-admin") return handler(req, res);
  if (url.pathname === "/" || url.pathname === "/admin/casting") {
    res.writeHead(302, { Location: "/admin/casting/" });
    return res.end();
  }
  if (!url.pathname.startsWith("/admin/casting/")) {
    res.writeHead(404);
    return res.end("Not found");
  }
  const relative =
    decodeURIComponent(url.pathname.slice("/admin/casting/".length)) ||
    "index.html";
  const file = resolve(base, relative);
  if (!file.startsWith(base + sep) || !mime[extname(file)]) {
    res.writeHead(404);
    return res.end("Not found");
  }
  try {
    const data = readFileSync(file);
    res.setHeader("Content-Type", mime[extname(file)]);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' data: https:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end("Not found");
  }
});
server.listen(port, "127.0.0.1", () =>
  console.log(`Casting Admin: http://127.0.0.1:${port}/admin/casting/`),
);
