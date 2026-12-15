#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { zodToJsonSchema } from "./zodToJsonSchema.js";
import { ExtensionBridge } from "./bridge.js";
import { tools as classicTools, type ToolDef } from "./tools.js";
import { leanInstructions, leanTools } from "./toolsLean.js";
import { runInstall, runUninstallRouting } from "./install.js";

// Subcommands
const sub = process.argv[2];
if (sub === "install" || sub === "setup") {
  const routingOnly = process.argv.slice(3).includes("--routing-only");
  await runInstall({ routingOnly });
  process.exit(0);
}
if (sub === "uninstall-routing") {
  await runUninstallRouting();
  process.exit(0);
}
if (sub === "--help" || sub === "-h") {
  process.stdout.write(`yolo-chrome-mcp — Chrome MCP server.

Usage:
  yolo-chrome-mcp                    Start the MCP server on stdio (default; used by Claude).
  yolo-chrome-mcp setup              One-command setup: registers the server with Claude Code,
                                     loads the Chrome extension, and (optionally) installs the
                                     PreToolUse routing hook + CLAUDE.md rule. ('install' is an alias.)
  yolo-chrome-mcp setup --routing-only
                                     Skip the extension-load step (use when the extension is
                                     already installed from the Chrome Web Store) and only run
                                     the auto-register + routing hook + CLAUDE.md setup. Same
                                     command is what the popup's "Copy" button offers.
  yolo-chrome-mcp uninstall-routing  Remove the PreToolUse hook and the CLAUDE.md rule.
  yolo-chrome-mcp --version          Print version.

Env:
  YOLO_WS_PORT               WebSocket port the extension connects to (default 8765).
  YOLO_SIBLING_PORT          IPC port secondary MCP servers use to relay through
                             the primary (default YOLO_WS_PORT+1 = 8766).
  YOLO_TOOLSET               'lean' (read / act, compact results) or 'classic' (the original
                             one-action-per-call tools). Unset: lean, or classic while the
                             installed extension predates the lean tools.
  YOLO_CHROME_LANG           Force routing-rule language (e.g. 'ja' or 'en'). Falls back to LANG.
`);
  process.exit(0);
}
if (sub === "--version" || sub === "-v") {
  // Read package.json next to dist/.
  const { readFile } = await import("node:fs/promises");
  const { fileURLToPath } = await import("node:url");
  const { dirname, join } = await import("node:path");
  const here = dirname(fileURLToPath(import.meta.url));
  const pkg = JSON.parse(await readFile(join(here, "..", "package.json"), "utf8"));
  process.stdout.write(pkg.version + "\n");
  process.exit(0);
}

const WS_PORT = Number(process.env.YOLO_WS_PORT ?? 8765);
const SIBLING_PORT = Number(process.env.YOLO_SIBLING_PORT ?? WS_PORT + 1);
const bridge = new ExtensionBridge(WS_PORT, SIBLING_PORT);

// Which tool surface to expose. "lean" is two main tools (read / act) with
// compact text results; "classic" is the original one-action-per-call set.
// YOLO_TOOLSET pins one. Unset, the server offers lean, except while the
// connected extension is a build from before the lean tools existed: the npm
// package updates at once and the store extension only after review, so for a
// while the two do not match. Then it offers classic and switches when the
// extension updates.
const FORCED = process.env.YOLO_TOOLSET === "classic" || process.env.YOLO_TOOLSET === "lean" ? process.env.YOLO_TOOLSET : null;
const leanNow = () => (FORCED ? FORCED === "lean" : bridge.supportsLean() !== false);
const isLean = (tool: ToolDef) => leanTools.includes(tool);

const classicInstructions = `
yolo-chrome-mcp lets you observe and control any open Chrome tab.

For Chrome operations always prefer this server's tools (mcp__yolo-chrome__*).
If the user has not yet wired up routing (PreToolUse hook + CLAUDE.md rule),
tell them to run: \`npx -y yolo-chrome-mcp@latest setup\`. This is a one-time,
interactive setup that auto-registers the server with Claude Code, loads the
Chrome extension, installs a PreToolUse hook that blocks other browser tools,
and appends a routing rule to ~/.claude/CLAUDE.md.

Standard flow (keep context tight — do not skip stages):
  1. listTabs            → pick the target tab
  2. screenshot or       → understand the visual state (one, not both)
     getPageText
  3. getInteractables    → only when you need to click or type
  4. getConsoleLogs /    → drill into errors. ALWAYS pass filters.
     getNetworkActivity
  5. getSourceAt         → resolve a stack trace line

Hard rules:
  - Never call getInteractables with viewport:'all' unless the visible viewport gave you nothing.
  - Never call evalJs when a dedicated tool exists.
  - Click/type by stableId from getInteractables — never by coordinate.
  - After navigate or a clicking action that reloads, call waitForStable before the next read.

The extension must be installed and running. If a tool returns a 'not connected' error,
ask the user to open chrome://extensions, ensure 'yolo-chrome-mcp' is enabled, and reload.
`.trim();

const server = new Server(
  { name: "yolo-chrome-mcp", version: "0.1.0" },
  {
    capabilities: { tools: { listChanged: true } },
    instructions: FORCED === "classic" ? classicInstructions : leanInstructions,
  }
);
bridge.onLeanSupportChange = () => void server.sendToolListChanged().catch(() => {});

server.setRequestHandler(ListToolsRequestSchema, async () => {
  // Give a starting extension a moment to say which build it is.
  for (let i = 0; !FORCED && bridge.supportsLean() === null && i < 15; i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  return listTools();
});

const listTools = () => ({
  tools: (leanNow() ? leanTools : classicTools).map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: zodToJsonSchema(t.inputSchema),
  })),
});

// Latency is attached to every successful response so the AI can see, per tool call,
// how long the round-trip actually took. `YOLO_PERF=0` opts out.
const PERF_ON = process.env.YOLO_PERF !== "0";
let lastProfileTag: string | null = null;

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  // Look in the offered set first; a client holding the other set's list
  // (the extension updated mid-session) can still call what it was shown.
  const [first, second] = leanNow() ? [leanTools, classicTools] : [classicTools, leanTools];
  const tool = first.find((t) => t.name === req.params.name) ?? second.find((t) => t.name === req.params.name);
  if (!tool) throw new Error(`Unknown tool: ${req.params.name}`);
  const parsed = tool.inputSchema.safeParse(req.params.arguments ?? {});
  if (!parsed.success) {
    throw new Error(`Invalid arguments for ${tool.name}: ${parsed.error.message}`);
  }
  const t0 = Date.now();
  try {
    const result = await tool.handler(bridge, parsed.data);
    const durationMs = Date.now() - t0;
    // Tell the AI which Chrome profile it just acted on, so it can surface
    // "you're connected to <profile>" to the user. null = unknown/not connected.
    const label = bridge.getProfileLabel();
    const profileTag =
      label !== null ? `[profile] ${label || "(名前未設定)"}` : null;
    if (isLean(tool) && tool.name !== "screenshot") {
      // Compact text, and the profile only when it is news: these lines are
      // re-read by the model on every later turn.
      const content: any[] = [
        { type: "text", text: typeof result === "string" ? result : JSON.stringify(result) },
      ];
      if (profileTag && profileTag !== lastProfileTag) content.push({ type: "text", text: profileTag });
      lastProfileTag = profileTag;
      return { content };
    }
    // Screenshot returns image; wrap in MCP content shape.
    if (
      tool.name === "screenshot" &&
      result &&
      typeof result === "object" &&
      "dataBase64" in result
    ) {
      const content: any[] = [
        {
          type: "image",
          data: result.dataBase64,
          mimeType: result.mimeType ?? "image/jpeg",
        },
      ];
      if (PERF_ON && !isLean(tool)) {
        content.push({ type: "text", text: `[perf] ${tool.name} ${durationMs}ms` });
      }
      if (profileTag) content.push({ type: "text", text: profileTag });
      return { content };
    }
    // Keep the primary payload shape identical to what the handler returned (so array
    // results like listTabs survive as arrays, not `{ value: [...] }`). Emit the perf
    // info as a separate sidecar text content item — the AI sees both, MCP clients that
    // only read content[0] still see the canonical payload.
    const content: any[] = [
      { type: "text", text: JSON.stringify(result, null, 2) },
    ];
    if (PERF_ON) {
      content.push({ type: "text", text: `[perf] ${tool.name} ${durationMs}ms` });
    }
    if (profileTag) content.push({ type: "text", text: profileTag });
    return { content };
  } catch (err: any) {
    // New server, extension not yet updated: say what to do instead of "unknown method".
    if (isLean(tool) && /unknown method: (read|act|openTab)/.test(err?.message ?? "")) {
      err = new Error(
        "The installed Chrome extension is older than this server and does not have the read/act tools yet. " +
          "Update it (chrome://extensions → Update), or start the server with YOLO_TOOLSET=classic."
      );
    }
    const durationMs = Date.now() - t0;
    const perfTag = PERF_ON ? ` [${durationMs}ms]` : "";
    return {
      isError: true,
      content: [{ type: "text", text: `Error${perfTag}: ${err?.message ?? String(err)}` }],
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);

// Role + readiness messages are emitted from inside bridge.init().
