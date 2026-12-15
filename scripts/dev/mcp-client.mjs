// Minimal stdio MCP client: spawns the locally built server and calls tools.
import { spawn } from "node:child_process";

export async function startMcpServer(serverEntry, env) {
  const child = spawn("node", [serverEntry], {
    stdio: ["pipe", "pipe", "ignore"],
    env: { ...process.env, ...env },
  });
  const pending = new Map();
  let nextId = 1;
  let buf = "";
  child.stdout.on("data", (chunk) => {
    buf += chunk.toString();
    let end;
    while ((end = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, end).trim();
      buf = buf.slice(end + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    }
  });

  const rpc = (method, params) =>
    new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });

  await rpc("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "dev-verify", version: "0" },
  });
  child.stdin.write(
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n"
  );

  async function callTool(name, args = {}) {
    const res = await rpc("tools/call", { name, arguments: args });
    const text = res.result?.content?.[0]?.text;
    if (res.error || res.result?.isError) {
      throw new Error(`${name}: ${res.error?.message ?? text ?? "unknown error"}`);
    }
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  const listTools = async () => (await rpc("tools/list", {})).result?.tools ?? [];

  return { callTool, listTools, stop: () => child.kill() };
}
