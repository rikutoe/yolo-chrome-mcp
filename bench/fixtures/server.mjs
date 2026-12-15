// Deterministic local fixture sites for the browser-agent benchmark.
//   node bench/fixtures/server.mjs [--port 8791]
// Sites: /wizard (multi-step form), /shop (pushState SPA), /admin (server-rendered MPA).
// Control: POST /__reset restores the seeded state, GET /__state returns what agents changed.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createAdminSite } from "./admin.mjs";
import { send, sendJson } from "./lib.mjs";
import { createShopSite } from "./shop.mjs";
import { createWizardSite } from "./wizard.mjs";

const pagesDir = new URL("./pages/", import.meta.url);
const STATIC = {
  "/static/base.css": ["base.css", "text/css; charset=utf-8"],
  "/static/wizard.js": ["wizard.js", "text/javascript; charset=utf-8"],
  "/static/wizard-rules.js": ["wizard-rules.js", "text/javascript; charset=utf-8"],
  "/static/shop.js": ["shop.js", "text/javascript; charset=utf-8"],
};

const INDEX = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Benchmark fixtures</title>
<link rel="stylesheet" href="/static/base.css"></head><body><main class="container narrow"><h1>Benchmark fixtures</h1>
<ul><li><a href="/wizard">Wizard: multi-step application form</a></li><li><a href="/shop">Shop: single-page store</a></li>
<li><a href="/admin">Admin: user management console</a></li></ul></main></body></html>`;

export async function startFixtureServer({ port = 8791 } = {}) {
  const sites = { wizard: createWizardSite({ pagesDir }), shop: createShopSite({ pagesDir }), admin: createAdminSite() };
  const reset = () => Object.values(sites).forEach((s) => s.reset());
  // JSON round-trip so the in-process value and GET /__state have the same shape and no shared references.
  const state = () => JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(sites).map(([k, s]) => [k, s.state()]))));

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    try {
      if (url.pathname === "/__reset" && req.method === "POST") {
        reset();
        return sendJson(res, 200, { ok: true });
      }
      if (url.pathname === "/__state" && req.method === "GET") return sendJson(res, 200, state());
      if (req.method === "GET" && url.pathname === "/") return send(res, 200, INDEX);
      if (req.method === "GET" && url.pathname === "/favicon.ico") return send(res, 204, "");
      const asset = req.method === "GET" && STATIC[url.pathname];
      if (asset) return send(res, 200, await readFile(new URL(asset[0], pagesDir)), asset[1]);
      for (const site of Object.values(sites)) if (await site.handle(req, res, url)) return;
      send(res, 404, "<!doctype html><title>Not found</title><h1>Not found</h1>");
    } catch (err) {
      console.error(err);
      if (!res.headersSent) send(res, 500, "Internal error", "text/plain; charset=utf-8");
      else res.end();
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const actualPort = server.address().port;
  return {
    url: `http://127.0.0.1:${actualPort}`,
    reset,
    state,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const i = process.argv.indexOf("--port");
  const port = i > 0 ? Number(process.argv[i + 1]) : Number(process.env.PORT) || 8791;
  const fx = await startFixtureServer({ port });
  console.log(`Fixture sites on ${fx.url}  (/wizard, /shop, /admin; POST /__reset, GET /__state)`);
}
