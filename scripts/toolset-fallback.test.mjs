// The npm server updates at once; the store extension only after review. Until
// then the server must offer the tools the installed extension can run.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";
import { startMcpServer } from "./dev/mcp-client.mjs";

const serverEntry = path.join(path.dirname(fileURLToPath(import.meta.url)), "../server/dist/index.js");

async function toolNamesWith(hello, port, env = {}) {
  const server = await startMcpServer(serverEntry, { YOLO_WS_PORT: String(port), ...env });
  let ws;
  try {
    for (let i = 0; i < 40 && !ws; i++) {
      ws = await new Promise((resolve) => {
        const sock = new WebSocket(`ws://127.0.0.1:${port}/`);
        sock.once("open", () => resolve(sock));
        sock.once("error", () => resolve(null));
      });
      if (!ws) await sleep(50);
    }
    assert.ok(ws, "fake extension could not connect");
    ws.send(JSON.stringify(hello));
    await sleep(150);
    return (await server.listTools()).map((t) => t.name);
  } finally {
    ws?.close();
    server.stop();
  }
}

test("an extension that announces lean support gets read / act", async () => {
  const names = await toolNamesWith({ type: "hello", label: "", lean: true }, 18765);
  assert.ok(names.includes("act") && names.includes("read"));
  assert.ok(!names.includes("getInteractables"));
});

test("an extension from before the lean tools gets the classic tools", async () => {
  const names = await toolNamesWith({ type: "hello", label: "" }, 18775);
  assert.ok(names.includes("getInteractables") && names.includes("click"));
  assert.ok(!names.includes("act"));
});

test("YOLO_TOOLSET pins the surface whatever the extension says", async () => {
  const names = await toolNamesWith({ type: "hello", label: "", lean: true }, 18785, { YOLO_TOOLSET: "classic" });
  assert.ok(names.includes("getInteractables") && !names.includes("act"));
});
