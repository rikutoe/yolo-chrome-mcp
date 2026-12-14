import { z } from "zod";
import type { ToolDef } from "./tools.js";

// Lean tool surface. Two tools carry almost every task: `read` (what is on the
// page) and `act` (do several things, get back what changed). Descriptions are
// short on purpose: they are re-sent to the model on every turn.

const tabId = z.number().int().describe("Tab id");

const step = z
  .object({
    click: z.string().optional().describe("Element to click: its ref (e12) or visible text"),
    set: z.string().optional().describe("Field to set: its ref (e12) or label. Goes with `to`"),
    to: z
      .union([z.string(), z.number(), z.boolean()])
      .optional()
      .describe("Value for `set`: text to type; a select's option text; true/false for a checkbox or radio; 2026-01-31 for dates, 18:30 for times"),
    press: z.string().optional().describe("Key: Enter, Tab, Escape, ArrowDown, Control+a, ..."),
    wait: z
      .union([z.string(), z.number()])
      .optional()
      .describe("Text to wait for. Rarely needed: every step already waits for the page to react"),
    navigate: z.string().url().optional(),
    scroll: z.string().optional().describe("down | up | top | bottom | ref"),
    native: z.boolean().optional().describe("With click: use element.click() if a normal click had no effect"),
  })
  // Not advertised, still accepted: the older {fill, value} spelling of {set, to}.
  .passthrough()
  .describe('One action: {"click": "e12"} | {"set": "e5", "to": "text"} | {"press": "Enter"} | {"wait": "text"} | {"navigate": url} | {"scroll": "down"}');

export const leanInstructions = `
Control any open tab of the user's Chrome.

1. listTabs (or openTab) to get a tab id.
2. read: lists the page's interactive elements as \`ref kind "name" state\`. On big pages pass find.
3. act: run every step you can already predict in ONE call — set every field of a form and click Next together, e.g. [{"set":"e5","to":"Aiko"},{"set":"Plan","to":"Team"},{"click":"Next"}]. The result shows what changed (new text, new or changed elements, URL), so do not read again after it.

Targets are a ref from the latest result (e12) or the element's visible text. If a step fails the rest are skipped and the result says why.
Use screenshot only when text is not enough. The remaining tools are for debugging a page.
If a tool reports the extension is not connected, ask the user to enable 'yolo-chrome-mcp' in chrome://extensions.
`.trim();

function formatTabs(tabs: any): string {
  if (!Array.isArray(tabs)) return JSON.stringify(tabs);
  return tabs.map((t) => `${t.id}${t.active ? " *" : ""} ${t.title ?? ""} | ${t.url ?? ""}`).join("\n");
}

export const leanTools: ToolDef[] = [
  {
    name: "listTabs",
    description: "Open tabs, one per line: id, * if active, title | url.",
    inputSchema: z.object({}),
    handler: async (b) => formatTabs(await b.call("listTabs", {})),
  },
  {
    name: "openTab",
    description: "Open a URL in a new background tab, wait for it to load, and return the tab id with the page's elements.",
    inputSchema: z.object({ url: z.string().url(), active: z.boolean().optional() }),
    handler: (b, i) => b.call("openTab", i, 30000),
  },
  {
    name: "closeTab",
    description: "Close tabs by id.",
    inputSchema: z.object({ tabIds: z.union([z.number().int(), z.array(z.number().int()).min(1)]) }),
    handler: (b, i) => b.call("closeTab", i, 15000),
  },
  {
    name: "read",
    description:
      'Read a tab. what:"elements" (default) lists interactive elements of the whole page as `ref kind "name" state`, with headings as `# ...`. what:"text" returns the visible text. find keeps only elements or text lines containing that substring — use it on large pages and to look up a specific value.',
    inputSchema: z.object({
      tabId,
      what: z.enum(["elements", "text"]).optional(),
      find: z.string().optional(),
      max: z.number().int().min(1).max(20000).optional().describe("Max elements (default 120) or text chars (default 3000)"),
      offset: z.number().int().min(0).optional().describe("Text only: start offset"),
    }),
    handler: (b, i) => b.call("read", i, 30000),
  },
  {
    name: "act",
    description:
      "Run steps in order in one call and return what changed (new text, new or changed elements, URL). Batch everything predictable; stops at the first failing step. Risky clicks may ask the user to confirm.",
    inputSchema: z.object({ tabId, steps: z.array(step).min(1).max(50) }),
    handler: (b, i) => b.call("act", i, 120000),
  },
  {
    name: "screenshot",
    description: "JPEG screenshot of the tab's viewport (fullPage for the whole page). Only when text is not enough.",
    inputSchema: z.object({
      tabId,
      fullPage: z.boolean().optional().default(false),
      format: z.enum(["png", "jpeg"]).optional().default("jpeg"),
      quality: z.number().int().min(1).max(100).optional().default(60),
    }),
    handler: (b, i) => b.call("screenshot", i, 30000),
  },
  {
    name: "evalJs",
    description: "Evaluate a JavaScript expression in the page and return its JSON value. Last resort.",
    inputSchema: z.object({ tabId, expression: z.string(), awaitPromise: z.boolean().optional().default(true) }),
    handler: (b, i) => b.call("evalJs", i, 30000),
  },
  {
    name: "getConsoleLogs",
    description: "Debug: recent console entries. Default: last 20 errors.",
    inputSchema: z.object({
      tabId,
      level: z.enum(["log", "info", "warning", "error", "all"]).optional().default("error"),
      since: z.number().optional(),
      limit: z.number().int().min(1).max(500).optional().default(20),
    }),
    handler: (b, i) => b.call("getConsoleLogs", i),
  },
  {
    name: "getNetworkActivity",
    description: "Debug: recent requests (url, method, status, duration, size, requestId). Default: last 20 failures.",
    inputSchema: z.object({
      tabId,
      failedOnly: z.boolean().optional().default(true),
      since: z.number().optional(),
      limit: z.number().int().min(1).max(500).optional().default(20),
    }),
    handler: (b, i) => b.call("getNetworkActivity", i),
  },
  {
    name: "getNetworkRequest",
    description: "Debug: one request's headers and bodies.",
    inputSchema: z.object({ tabId, requestId: z.string() }),
    handler: (b, i) => b.call("getNetworkRequest", i, 30000),
  },
  {
    name: "getStorage",
    description: "Debug: cookies / localStorage / sessionStorage of the tab.",
    inputSchema: z.object({
      tabId,
      types: z.array(z.enum(["cookie", "localStorage", "sessionStorage"])).min(1).default(["cookie"]),
    }),
    handler: (b, i) => b.call("getStorage", i),
  },
  {
    name: "getSourceAt",
    description: "Debug: JS source around (url, line), sourcemap-resolved.",
    inputSchema: z.object({
      tabId,
      url: z.string(),
      line: z.number().int().min(0),
      range: z.number().int().min(1).max(100).optional().default(10),
    }),
    handler: (b, i) => b.call("getSourceAt", i, 30000),
  },
  {
    name: "setSafetyMode",
    description: "Confirmation overlay: 'always', 'dangerous-only' (default: money, account deletion, passwords, cards) or 'off'.",
    inputSchema: z.object({ mode: z.enum(["always", "dangerous-only", "off"]) }),
    handler: (b, i) => b.call("setSafetyMode", i),
  },
  {
    name: "reloadSelf",
    description: "Reload the extension after rebuilding it. Call once; the connection drops briefly.",
    inputSchema: z.object({}),
    handler: (b) => b.call("reloadSelf", {}, 5000),
  },
];
