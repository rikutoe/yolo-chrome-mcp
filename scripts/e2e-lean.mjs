#!/usr/bin/env node
// End-to-end check of the lean tool surface (read / act / openTab) against the
// local fixture form: the whole 3-step application goes through the tools and
// the fixture server must have received exactly the expected payload.
//
// Needs the dev Chrome with the current build: run through `npm run dev:verify`.
import { fileURLToPath } from "node:url";
import path from "node:path";
import { startMcpServer } from "./dev/mcp-client.mjs";
import { startFixtureServer } from "../bench/fixtures/server.mjs";
import { WIZARD_EXPECTED } from "../bench/scenarios/local.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = { YOLO_WS_PORT: String(process.env.YOLO_WS_PORT ?? 8775), YOLO_TOOLSET: "lean" };
const server = await startMcpServer(path.join(root, "server/dist/index.js"), env);
const fixture = await startFixtureServer({ port: 0 });

let failed = 0;
async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    console.log(`✓ ${name} (${Date.now() - t0}ms)`);
  } catch (e) {
    failed++;
    console.log(`✗ ${name}: ${e.message}`);
  }
}
function expect(cond, message) {
  if (!cond) throw new Error(message);
}
const has = (text, needle) => expect(String(text).includes(needle), `expected ${JSON.stringify(needle)} in:\n${String(text).slice(0, 1200)}`);

let tabId;
let firstRef;
try {
  await step("tool list is the lean surface", async () => {
    const names = (await server.listTools()).map((t) => t.name);
    for (const n of ["read", "act", "openTab", "listTabs", "screenshot"]) expect(names.includes(n), `missing tool ${n}`);
    expect(!names.includes("getInteractables"), "classic tools leaked into the lean surface");
  });

  await step("openTab returns the tab id and the page's fields", async () => {
    const out = await server.callTool("openTab", { url: `${fixture.url}/wizard`, active: true });
    tabId = Number(String(out).match(/^tab (\d+)/)?.[1]);
    expect(Number.isInteger(tabId), `no tab id in: ${String(out).slice(0, 200)}`);
    has(out, 'text "Full name');
    has(out, 'select "Prefecture');
    firstRef = String(out).match(/^(\w\d+) text "Full name/m)?.[1];
    expect(firstRef, "no ref for the Full name field");
  });

  await step("read with find narrows to matching elements", async () => {
    const out = await server.callTool("read", { tabId, find: "Email" });
    has(out, "Email address");
    expect(!String(out).includes("Full name"), "find did not filter");
  });

  await step("act stops at the first failing step and says why", async () => {
    const out = await server.callTool("act", {
      tabId,
      steps: [{ set: "Full name", to: "Temp" }, { set: "Prefecture", to: "Atlantis" }, { set: "Email address", to: "x@example.com" }],
    });
    has(out, "1 ok set");
    has(out, "2 FAILED");
    has(out, "no option");
    has(out, "(1 later step not run)");
  });

  await step("a fill written as {click, fill} or {click, value} still fills the field", async () => {
    const out = await server.callTool("act", {
      tabId,
      steps: [{ click: "Full name", fill: "Mistaken Shape" }, { click: "Email address", value: "shape@example.com" }],
    });
    has(out, "1 ok set");
    has(out, "2 ok set");
    has(await server.callTool("read", { tabId, find: "Full name" }), '="Mistaken Shape"');
  });

  await step("the older {fill, value} spelling still works", async () => {
    const out = await server.callTool("act", { tabId, steps: [{ fill: "Full name", value: "Older Spelling" }] });
    has(out, "1 ok set");
  });

  await step("a step naming two actions is refused", async () => {
    const out = await server.callTool("act", { tabId, steps: [{ click: "Next", press: "Enter" }] });
    has(out, "1 FAILED");
    has(out, "one action per step");
  });

  await step("act refuses when validation blocks the step, and reports the new error text", async () => {
    const out = await server.callTool("act", { tabId, steps: [{ click: "Next" }] });
    has(out, "new text:");
  });

  await step("step 1 in one call: text, date, native select, radio, then Next", async () => {
    const out = await server.callTool("act", {
      tabId,
      steps: [
        { set: "Full name", to: "Aiko Tanaka" },
        { set: "Email address", to: "aiko.tanaka@harborfreight.example" },
        { set: "Phone number", to: "090-4821-7735" },
        { set: "Date of birth", to: "1991-04-23" },
        { set: "Prefecture", to: "Kanagawa" },
        { set: "Team", to: true },
        { click: "Next" },
      ],
    });
    has(out, "7 ok click");
    has(out, "Team size");
  });

  await step("step 2 in one call: custom combobox, checkbox that reveals fields, placeholder-only field", async () => {
    const out = await server.callTool("act", {
      tabId,
      steps: [
        { click: "Industry" },
        { click: "Logistics & Warehousing" },
        { set: "Team size", to: 35 },
        { set: "I am applying on behalf of a company", to: true },
        { set: "Company name", to: "Harbor Freight Systems KK" },
        { set: "Department", to: "Operations Planning" },
        { set: "Workflow automation", to: true },
        { set: "Third-party integrations", to: true },
        { set: "Scheduled reporting", to: true },
        { set: "What do you want to achieve", to: "Replace our spreadsheet-based dispatch tracking with shared dashboards for 3 warehouses." },
        { set: "Referral code", to: "NWC-FRIEND-2026" },
        { click: "Next" },
      ],
    });
    has(out, "12 ok click");
    has(out, "I agree");
  });

  await step("submit, and the server holds exactly the expected application", async () => {
    const out = await server.callTool("act", {
      tabId,
      steps: [{ set: "I agree", to: true }, { click: "Submit application" }],
    });
    const { submissions } = fixture.state().wizard;
    expect(submissions.length === 1, `expected 1 submission, got ${submissions.length}\n${String(out).slice(0, 800)}`);
    expect(
      JSON.stringify(submissions[0].payload) === JSON.stringify(WIZARD_EXPECTED),
      `payload differs: ${JSON.stringify(submissions[0].payload)}`
    );
    has(out, submissions[0].confirmationCode);
  });

  await step("read text with find returns the matching lines", async () => {
    const code = fixture.state().wizard.submissions[0]?.confirmationCode ?? "NW-";
    has(await server.callTool("read", { tabId, what: "text", find: code }), code);
  });

  await step("a ref from before a navigation is rejected with a usable message", async () => {
    await server.callTool("act", { tabId, steps: [{ navigate: `${fixture.url}/admin` }] });
    const out = await server.callTool("act", { tabId, steps: [{ click: firstRef }] });
    has(out, "1 FAILED");
    has(out, "from a page that has since navigated");
  });
} finally {
  if (tabId) await server.callTool("closeTab", { tabIds: tabId }).catch(() => {});
  server.stop();
  await fixture.close();
}
console.log(failed ? `\n${failed} lean e2e step(s) failed` : "\nlean e2e passed");
process.exit(failed ? 1 : 0);
