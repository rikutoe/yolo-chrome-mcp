#!/usr/bin/env node
// Call one tool of the dev build by hand, to explore a site or debug a scenario.
//
//   node bench/lib/tool-cli.mjs read '{"tabId":123,"find":"Search"}'
//   YOLO_TOOLSET=classic node bench/lib/tool-cli.mjs evalJs '{"tabId":123,"expression":"location.href"}'
//
// Needs the dev Chrome (npm run dev:verify -- --no-e2e).
import { fileURLToPath } from "node:url";
import path from "node:path";
import { startMcpServer } from "../../scripts/dev/mcp-client.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const [name, json = "{}"] = process.argv.slice(2);
const server = await startMcpServer(path.join(root, "server/dist/index.js"), {
  YOLO_WS_PORT: String(process.env.YOLO_DEV_WS_PORT ?? 8775),
  YOLO_TOOLSET: process.env.YOLO_TOOLSET ?? "lean",
});
const t0 = Date.now();
try {
  const out = await server.callTool(name, JSON.parse(json));
  console.log(typeof out === "string" ? out : JSON.stringify(out, null, 1));
} catch (e) {
  console.log(`ERROR ${e.message}`);
}
console.error(`[${Date.now() - t0}ms]`);
server.stop();
process.exit(0);
