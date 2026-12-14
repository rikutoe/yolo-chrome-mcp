#!/usr/bin/env node
// Proves that driving Chrome through the extension neither switches the user
// to Chrome nor raises Chrome's window over their other apps (macOS only).
//
// For each operation: run it in the dev Chrome while some other app is in
// front, then watch for a few seconds. The check fails if the dev Chrome
// becomes the frontmost app, or if its window moves forward in the window
// stack (a native popup does that without switching apps). It never changes
// focus itself.
//
//   npm run dev:verify -- --no-e2e   # dev Chrome must be running
//   node scripts/focus-check.mjs
//
// Needs the Xcode command line tools (swiftc) for the window-stack reading.
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { startMcpServer } from "./dev/mcp-client.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(root, "server/dist/index.js");
const wsPort = String(process.env.YOLO_DEV_WS_PORT ?? 8775);
const devDir = process.env.YOLO_DEV_DIR ?? path.join(homedir(), ".yolo-chrome-mcp", "dev");
const chromePid = JSON.parse(readFileSync(path.join(devDir, "state.json"), "utf8")).pid;

const classic = await startMcpServer(serverEntry, { YOLO_WS_PORT: wsPort, YOLO_TOOLSET: "classic" });
const lean = await startMcpServer(serverEntry, { YOLO_WS_PORT: wsPort, YOLO_TOOLSET: "lean" });

// Owner pids of on-screen windows, front to back (scripts/dev/winorder.swift).
const winorder = path.join(devDir, "winorder");
if (!existsSync(winorder)) {
  execFileSync("swiftc", ["-O", path.join(root, "scripts/dev/winorder.swift"), "-o", winorder], { stdio: "inherit" });
}
function windowRank() {
  return execFileSync(winorder).toString().trim().split(" ").indexOf(String(chromePid));
}

function frontPid() {
  const front = execFileSync("lsappinfo", ["front"]).toString().trim();
  const info = execFileSync("lsappinfo", ["info", "-only", "pid", front]).toString();
  return Number(info.match(/pid\s*=\s*(\d+)/)?.[1]);
}

// The check only watches; it never moves focus itself. If the dev Chrome is
// already in front there is nothing to observe, so wait for the user to leave it.
async function waitUntilChromeIsBehind() {
  for (let i = 0; frontPid() === chromePid; i++) {
    if (i === 0) console.log("  (dev Chrome is in front; click any other app to continue)");
    if (i > 300) throw new Error("dev Chrome stayed in front; cannot observe focus changes");
    await sleep(200);
  }
}

// Served over http: page scripts cannot be injected into data: URLs.
const HTML = `<title>focus-check</title><input aria-label="name"><button onclick="document.title='clicked'">Press</button>
<a href="https://example.com/" target="_blank">New tab link</a>
<a href="https://example.com/?card" target="_blank" style="display:block;width:300px;height:80px;background:#eee"><span aria-hidden="true">card</span><button type="button">Inside card</button></a>
<select aria-label="Size"><option>Small<option>Large</select><input type="file" aria-label="Upload">
<button onclick="window.open('https://example.com/','_blank','popup,width=300,height=200')">Popup</button>`;
const http = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end(HTML));
await new Promise((r) => http.listen(0, "127.0.0.1", r));
const PAGE = `http://127.0.0.1:${http.address().port}/`;

const results = [];
async function check(name, fn, { expectSteal = false } = {}) {
  await waitUntilChromeIsBehind();
  const rankBefore = windowRank();
  let error = null;
  try {
    await fn();
  } catch (e) {
    error = e.message;
  }
  let stole = false;
  let raised = false;
  for (let i = 0; i < 15; i++) {
    if (frontPid() === chromePid) stole = true;
    const rank = windowRank();
    if (rank >= 0 && rankBefore >= 0 && rank < rankBefore) raised = true;
    await sleep(150);
  }
  const ok = !error && stole === expectSteal && !raised;
  results.push({ name, ok, stole, error });
  const why = stole ? "  — Chrome became the front app" : raised ? `  — Chrome's window moved forward (${rankBefore} → ahead)` : "";
  console.log(`${ok ? "✓" : "✗"} ${name}${why}${error ? `  — ${error}` : ""}`);
}

const opened = [];
const before = (await classic.callTool("listTabs")).map((t) => t.id);
try {
  let tab;
  await check("createTab (background)", async () => {
    const t = await classic.callTool("createTab", { url: "https://example.com/" });
    opened.push(t.id);
  });
  // The rest runs in the window's visible tab, where real input events are
  // delivered and native popups can actually open.
  await check("createTab active:true", async () => {
    tab = await classic.callTool("createTab", { url: PAGE, active: true });
    opened.push(tab.id);
  });
  await sleep(500);
  await check("getPageText (first debugger attach)", () => classic.callTool("getPageText", { tabId: tab.id }));
  await check("screenshot of a background tab", () => classic.callTool("screenshot", { tabId: tab.id }));
  let nodes;
  await check("getInteractables", async () => {
    nodes = (await classic.callTool("getInteractables", { tabId: tab.id, viewport: "all" })).nodes;
  });
  const idOf = (label) => nodes.find((n) => n.label === label)?.stableId;
  await check("type", () => classic.callTool("type", { tabId: tab.id, stableId: idOf("name"), text: "hello" }));
  await check("click", () => classic.callTool("click", { tabId: tab.id, stableId: idOf("Press") }));
  await check("classic click on a native <select> does not open its popup", async () => {
    const r = await classic.callTool("click", { tabId: tab.id, stableId: idOf("Size") });
    if (!r.focused) throw new Error(`expected the popup to be skipped, got ${JSON.stringify(r)}`);
  });
  await check("lean sets a native <select> without opening it", async () => {
    const out = await lean.callTool("act", { tabId: tab.id, steps: [{ set: "Size", to: "Large" }] });
    if (!String(out).includes("1 ok set")) throw new Error(String(out).slice(0, 200));
  });
  await check("lean click on a native <select> is refused", async () => {
    const out = await lean.callTool("act", { tabId: tab.id, steps: [{ click: "Size" }] });
    if (!String(out).includes("use set")) throw new Error(String(out).slice(0, 200));
  });
  await check("navigate", () => classic.callTool("navigate", { tabId: tab.id, url: PAGE }));
  await check("lean act: fill + click", () =>
    lean.callTool("act", { tabId: tab.id, steps: [{ set: "name", to: "hi" }, { click: "Press" }] })
  );
  await check("lean act: click a target=_blank link", () =>
    lean.callTool("act", { tabId: tab.id, steps: [{ click: "New tab link" }] })
  );
  await check("classic click on a target=_blank link", async () => {
    nodes = (await classic.callTool("getInteractables", { tabId: tab.id, viewport: "all" })).nodes;
    const r = await classic.callTool("click", { tabId: tab.id, stableId: idOf("New tab link") });
    if (!r.openedTabId) throw new Error(`expected a background tab, got ${JSON.stringify(r)}`);
  });
  // The clicked node is not a link itself, but the press lands inside one.
  await check("classic click on a control inside a new-tab card", async () => {
    nodes = (await classic.callTool("getInteractables", { tabId: tab.id, viewport: "all" })).nodes;
    const r = await classic.callTool("click", { tabId: tab.id, stableId: idOf("Inside card") });
    if (!r.openedTabId) throw new Error(`expected a background tab, got ${JSON.stringify(r)}`);
  });
  await check("classic click with a stale id whose old position is now a new-tab link", async () => {
    const stale = idOf("Press");
    const pressAt = nodes.find((n) => n.label === "Press").bounds;
    await classic.callTool("evalJs", {
      tabId: tab.id,
      expression: `(() => { const a = document.createElement("a"); a.href = "https://example.com/?stale"; a.target = "_blank"; a.textContent = "x"; a.style.cssText = "position:fixed;left:${pressAt.x}px;top:${pressAt.y}px;width:${pressAt.width}px;height:${pressAt.height}px;z-index:9;background:#fc0"; document.body.appendChild(a); return true; })()`,
    });
    const r = await classic.callTool("click", { tabId: tab.id, stableId: stale });
    if (!r.openedTabId) throw new Error(`expected a background tab, got ${JSON.stringify(r)}`);
  });
  await check("lean openTab", async () => {
    const out = await lean.callTool("openTab", { url: "https://example.com/" });
    opened.push(Number(String(out).match(/^tab (\d+)/)?.[1]));
  });
  // The last-focused Chrome window is now a popup, where tabs cannot be added.
  await check("page opens a popup window", () => lean.callTool("act", { tabId: tab.id, steps: [{ click: "Popup", native: true }] }));
  await sleep(800);
  await check("createTab while a popup is Chrome's last window", async () => {
    const t = await classic.callTool("createTab", { url: "https://example.com/" });
    opened.push(t.id);
  });
  await check("lean openTab while a popup is Chrome's last window", async () => {
    const out = await lean.callTool("openTab", { url: "https://example.com/" });
    opened.push(Number(String(out).match(/^tab (\d+)/)?.[1]));
  });
  await check("closeTab", async () => classic.callTool("closeTab", { tabIds: opened.splice(0, 1) }));
} finally {
  const leftover = (await classic.callTool("listTabs")).map((t) => t.id).filter((id) => !before.includes(id));
  if (leftover.length) await classic.callTool("closeTab", { tabIds: leftover }).catch(() => {});
  classic.stop();
  lean.stop();
  http.close();
}
const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `\n${failed.length} operation(s) pulled Chrome to the front or failed` : "\nno operation pulled Chrome to the front");
process.exit(failed.length ? 1 : 0);
