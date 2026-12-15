#!/usr/bin/env node
// Build the current source, put it into the installed Chrome (dedicated dev
// profile), prove Chrome is running exactly that build, then run the E2E suite.
//
//   npm run dev:verify          build → load/reload → confirm build id → e2e
//   npm run dev:verify -- --no-e2e   stop after confirming the build id
//   npm run dev:stop            close the dev Chrome
//
// The dev build talks to its own port (default 8775), so the store build in
// your everyday Chrome and other Claude sessions on 8765 are left alone.
import { execFileSync, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { ensureDevChrome, stopDevChrome } from "./dev/chrome.mjs";
import { startMcpServer } from "./dev/mcp-client.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const extensionDir = path.join(root, "extension");
const devDist = path.join(extensionDir, "dist-dev");
const serverEntry = path.join(root, "server/dist/index.js");
const wsPort = String(process.env.YOLO_DEV_WS_PORT ?? 8775);
// The verifier and scripts/e2e.mjs drive the classic tool names.
const serverEnv = { YOLO_WS_PORT: wsPort, YOLO_TOOLSET: "classic" };

if (process.argv.includes("--stop")) {
  console.log((await stopDevChrome()) ? "dev Chrome stopped" : "dev Chrome was not running");
  process.exit(0);
}

console.log("building server + dev extension...");
execFileSync("npm", ["run", "build", "-w", "server"], { cwd: root, stdio: "ignore" });
execFileSync("node", ["build.mjs"], {
  cwd: extensionDir,
  stdio: "ignore",
  env: { ...process.env, YOLO_DEV: "1", YOLO_DEV_WS_PORT: wsPort },
});
const expected = JSON.parse(await readFile(path.join(devDist, "build.json"), "utf8"));

// The server listens before Chrome loads the extension, so the extension's
// first connection attempt succeeds instead of waiting out a retry delay.
const server = await startMcpServer(serverEntry, serverEnv);
let chrome;

async function waitForExtension(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      return await server.callTool("listTabs");
    } catch (e) {
      lastError = e;
      await sleep(200);
    }
  }
  // A dev Chrome whose extension is gone (e.g. after reloadSelf) never recovers
  // in place; closing it makes the next run start from a clean launch.
  await stopDevChrome();
  throw new Error(
    `extension did not connect within ${timeoutMs / 1000}s (${lastError?.message}). Closed the dev Chrome; run again.`
  );
}

// build.html asks the running service worker for the build id it was bundled
// with. A match proves Chrome has loaded the build we just produced, not merely
// that the files on disk are new.
async function readRunningBuildId() {
  const tab = await server.callTool("createTab", {
    url: `chrome-extension://${chrome.extensionId}/build.html`,
  });
  try {
    for (let i = 0; i < 20; i++) {
      await sleep(250);
      const page = await server.callTool("getPageText", { tabId: tab.id });
      if (page.text.trim()) return page.text.trim();
    }
    throw new Error("the running extension did not report a build id");
  } finally {
    await server.callTool("closeTab", { tabIds: tab.id }).catch(() => {});
  }
}

let exitCode = 0;
try {
  chrome = await ensureDevChrome(devDist);
  console.log(
    `dev Chrome ${chrome.started ? "started" : "already running"} (pid ${chrome.pid}, extension ${chrome.extensionId})`
  );
  await waitForExtension(30000);
  const running = await readRunningBuildId();
  if (running !== expected.buildId) {
    throw new Error(`Chrome runs build ${running}, expected ${expected.buildId}`);
  }
  console.log(`✓ Chrome runs the latest build (${running})`);

  if (!process.argv.includes("--no-e2e")) {
    const e2e = spawnSync("node", [path.join(root, "scripts/e2e.mjs")], {
      stdio: "inherit",
      env: { ...process.env, ...serverEnv },
    });
    exitCode = e2e.status ?? 1;
    const lean = spawnSync("node", [path.join(root, "scripts/e2e-lean.mjs")], {
      stdio: "inherit",
      env: { ...process.env, YOLO_WS_PORT: wsPort },
    });
    exitCode ||= lean.status ?? 1;
  }
} catch (e) {
  console.error(`✗ ${e.message}`);
  exitCode = 1;
} finally {
  server.stop();
}
process.exit(exitCode);
