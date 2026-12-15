// Runs one task through a real model: `claude -p` with only this repo's MCP
// server attached, and reports time, turns, tokens and cost for the run.
//
// The run is isolated from the user's own Claude Code setup (no user settings,
// no CLAUDE.md, no other MCP servers, no built-in tools), so the numbers
// reflect the browser tools and nothing else.
import { spawn } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export const SYSTEM_PROMPT =
  "You are a browser automation agent. Operate the user's Chrome only through the provided MCP tools to complete the task. " +
  "Do not ask questions. When the task is complete, reply with the requested final answer.";

let workDir;
async function ensureWorkDir() {
  workDir ??= await mkdtemp(path.join(tmpdir(), "yolo-bench-"));
  return workDir;
}

// `model` may carry a reasoning effort after a slash: "haiku/low".
export async function runAgent({ prompt, model: modelSpec, serverEntry, serverEnv, timeoutMs, maxBudgetUsd }) {
  const [model, effort] = modelSpec.split("/");
  const dir = await ensureWorkDir();
  const mcpConfig = path.join(dir, `mcp-${Object.values(serverEnv).join("-")}.json`);
  await writeFile(
    mcpConfig,
    JSON.stringify({
      mcpServers: { browser: { command: "node", args: [serverEntry], env: serverEnv } },
    })
  );
  const args = [
    "-p", prompt,
    "--model", model,
    "--mcp-config", mcpConfig,
    "--strict-mcp-config",
    "--tools", "",
    "--allowedTools", "mcp__browser",
    "--setting-sources", "",
    "--no-session-persistence",
    "--system-prompt", SYSTEM_PROMPT,
    "--output-format", "stream-json",
    "--verbose",
    "--max-budget-usd", String(maxBudgetUsd),
    ...(effort ? ["--effort", effort] : []),
  ];

  const startedAt = Date.now();
  const child = spawn("claude", args, { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
  const run = {
    answer: "",
    error: null,
    wallMs: 0,
    toolMs: 0,
    turns: 0,
    toolCalls: [],
    resultChars: 0,
    images: 0,
    usage: null,
    costUsd: null,
    // What the model said, called and got back, for reading a run afterwards.
    trace: [],
  };

  // Tool time is the span during which at least one tool call is outstanding.
  const pending = new Map();
  let toolPhaseStart = 0;

  function onEvent(ev) {
    const now = Date.now();
    if (ev.type === "assistant") {
      for (const block of ev.message?.content ?? []) {
        if (block.type === "text" && block.text.trim()) run.trace.push({ at: now - startedAt, say: block.text });
        if (block.type !== "tool_use") continue;
        if (pending.size === 0) toolPhaseStart = now;
        pending.set(block.id, { name: block.name.replace("mcp__browser__", ""), at: now, input: block.input });
      }
    } else if (ev.type === "user") {
      for (const block of ev.message?.content ?? []) {
        if (block.type !== "tool_result") continue;
        const call = pending.get(block.tool_use_id);
        if (!call) continue;
        pending.delete(block.tool_use_id);
        let chars = 0;
        let text = "";
        const parts = Array.isArray(block.content) ? block.content : [{ type: "text", text: String(block.content ?? "") }];
        for (const part of parts) {
          if (part.type === "text") {
            chars += part.text.length;
            text += part.text;
          }
          else if (part.type === "image") run.images++;
        }
        run.resultChars += chars;
        run.toolCalls.push({ name: call.name, ms: now - call.at, chars, isError: !!block.is_error });
        run.trace.push({ at: now - startedAt, tool: call.name, input: call.input, ms: now - call.at, chars, result: text.slice(0, 4000) });
        if (pending.size === 0) run.toolMs += now - toolPhaseStart;
      }
    } else if (ev.type === "result") {
      run.answer = typeof ev.result === "string" ? ev.result : "";
      run.turns = ev.num_turns ?? 0;
      run.usage = ev.usage ?? null;
      run.costUsd = ev.total_cost_usd ?? null;
      if (ev.is_error || ev.subtype !== "success") run.error = ev.subtype ?? "error";
    }
  }

  let buf = "";
  child.stdout.on("data", (chunk) => {
    buf += chunk.toString();
    let end;
    while ((end = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, end).trim();
      buf = buf.slice(end + 1);
      if (!line) continue;
      try {
        onEvent(JSON.parse(line));
      } catch {}
    }
  });
  let stderr = "";
  child.stderr.on("data", (c) => (stderr += c.toString()));

  const timer = setTimeout(() => {
    run.error = "timeout";
    child.kill("SIGKILL");
  }, timeoutMs);
  const code = await new Promise((resolve) => child.on("close", resolve));
  clearTimeout(timer);
  run.wallMs = Date.now() - startedAt;
  if (!run.usage && !run.error) run.error = `claude exited ${code}: ${stderr.slice(-300)}`;
  return run;
}
