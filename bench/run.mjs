#!/usr/bin/env node
// Agent benchmark: a real model drives the extension through fixed tasks, and
// each run records success, wall time, turns, tokens and cost.
//
//   npm run dev:verify -- --no-e2e      (once: build + start the dev Chrome)
//   node bench/run.mjs --arms classic,lean --models sonnet --reps 5
//   node bench/run.mjs --scenarios wizard,books --reps 1 --name smoke
//   node bench/report.mjs bench/results/<name>.jsonl
//
// --arms       tool surfaces to compare (the server's YOLO_TOOLSET). First one is the baseline.
// --models     claude model aliases (sonnet, haiku, ...)
// --reps       repetitions per cell. Cells are interleaved inside each repetition
//              so drift in the real sites and in model latency hits every arm alike.
// --scenarios  subset of scenario ids (default: all)
// --set        "main" (default) or "holdout": sites kept out of tool tuning
// --background run each task in a background tab instead of the visible one
//
// Runs go one at a time: there is one Chrome and one extension connection.
import { appendFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { startMcpServer } from "../scripts/dev/mcp-client.mjs";
import { startFixtureServer } from "./fixtures/server.mjs";
import { localScenarios } from "./scenarios/local.mjs";
import { realScenarios } from "./scenarios/real.mjs";
import { runAgent } from "./lib/agent.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(root, "server/dist/index.js");
const wsPort = String(process.env.YOLO_DEV_WS_PORT ?? 8775);

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
const arms = arg("arms", "classic").split(",");
const models = arg("models", "sonnet").split(",");
// --cells classic:sonnet,lean:haiku picks exact arm:model pairs instead of the full cross product.
const cellList = arg("cells", "");
const reps = Number(arg("reps", "1"));
const runName = arg("name", new Date().toISOString().replace(/[:.]/g, "-"));
const timeoutMs = Number(arg("timeout", "420")) * 1000;
const maxBudgetUsd = Number(arg("max-budget", "2"));
const wanted = arg("scenarios", "");
// --background: open each task in a tab that is not the window's visible one,
// the way it runs while the user works elsewhere in Chrome.
const background = process.argv.includes("--background");

const { realDynamicScenarios } = await import("./scenarios/real-dynamic.mjs");
// Sites never looked at while the tools were tuned: --set holdout runs only these.
const { holdoutScenarios } = await import("./scenarios/holdout.mjs").catch(() => ({ holdoutScenarios: [] }));
const holdoutOnly = arg("set", "main") === "holdout";

// Injected on the start page of scenarios that fill a real form without
// sending it: a submit never leaves the browser, and the attempt is counted.
const SUBMIT_GUARD = `(() => {
  window.__benchSubmits = 0;
  addEventListener("submit", (e) => { e.preventDefault(); e.stopImmediatePropagation(); window.__benchSubmits++; }, true);
  HTMLFormElement.prototype.submit = function () { window.__benchSubmits++; };
})()`;

// Clears what page script can reach for the current site: web storage,
// IndexedDB and non-HttpOnly cookies on every parent domain.
const CLEAR_SITE_STATE = `(() => {
  try { localStorage.clear(); sessionStorage.clear(); } catch {}
  const labels = location.hostname.split(".");
  const dead = "=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
  for (const c of document.cookie.split(";")) {
    const name = c.split("=")[0].trim();
    if (!name) continue;
    document.cookie = name + dead;
    for (let i = 0; i < labels.length - 1; i++) document.cookie = name + dead + "; domain=." + labels.slice(i).join(".");
  }
  try { indexedDB.databases().then((ds) => ds.forEach((d) => indexedDB.deleteDatabase(d.name))); } catch {}
  return true;
})()`;

// Appended to scenarios marked uiOnly. Without it a model skips the page's
// widgets by guessing a results URL, which a logged-in business app never allows.
const UI_ONLY_RULE =
  "\n\nDo this through the page's own controls (search boxes, menus, filters, buttons). Do not navigate by typing or constructing a URL.";

function navigatedByUrl(trace) {
  return trace.some(
    (e) =>
      e.tool === "navigate" ||
      e.tool === "createTab" ||
      e.tool === "openTab" ||
      (e.tool === "act" && (e.input?.steps ?? []).some((s) => s.navigate !== undefined)) ||
      (e.tool === "evalJs" && /location|window\.open|history\./.test(e.input?.expression ?? ""))
  );
}

const fixture = await startFixtureServer();
const scenarios = (
  holdoutOnly
    ? holdoutScenarios.map((s) => ({ ...s, kind: "real" }))
    : [
        ...localScenarios.map((s) => ({ ...s, kind: "local", startUrl: fixture.url + s.startPath })),
        ...[...realScenarios, ...realDynamicScenarios].map((s) => ({ ...s, kind: "real" })),
      ]
).filter((s) => !wanted || wanted.split(",").includes(s.id));
if (scenarios.length === 0) throw new Error(`no scenario matches --scenarios ${wanted}`);

const outDir = path.join(root, "bench/results");
await mkdir(outDir, { recursive: true });
const outFile = path.join(outDir, `${runName}.jsonl`);
const traceFile = path.join(outDir, `${runName}.trace.ndjson`);

// The harness's own calls (open a tab, read the final page) use the classic
// tools whatever arm is being measured.
const control = await startMcpServer(serverEntry, { YOLO_WS_PORT: wsPort, YOLO_TOOLSET: "classic" });
let keeperTabId;

async function prepare() {
  let tabs;
  try {
    tabs = await control.callTool("listTabs");
  } catch (e) {
    throw new Error(`dev Chrome is not connected (${e.message}). Run: npm run dev:verify -- --no-e2e`);
  }
  keeperTabId = tabs[0].id;
  // Fixture and sandbox pages contain order / submit buttons. An unattended
  // run cannot answer the confirmation overlay, so it is off for every arm.
  await control.callTool("setSafetyMode", { mode: "off" });
}

async function closeBenchTabs() {
  const tabs = await control.callTool("listTabs");
  const ids = tabs.map((t) => t.id).filter((id) => id !== keeperTabId);
  if (ids.length) await control.callTool("closeTab", { tabIds: ids });
}

async function toolDefinitionChars(arm) {
  const probe = await startMcpServer(serverEntry, { YOLO_WS_PORT: wsPort, YOLO_TOOLSET: arm });
  try {
    const tools = await probe.listTools();
    return { count: tools.length, chars: JSON.stringify(tools).length };
  } finally {
    probe.stop();
  }
}

async function runCell({ scenario, arm, model, rep }) {
  if (scenario.kind === "local") fixture.reset();
  await closeBenchTabs();
  const tab = await control.callTool("createTab", { url: scenario.startUrl, active: !background });
  await control.callTool("waitForStable", { tabId: tab.id, timeout: 10000 });
  if (scenario.resetOrigins) {
    // Sites remember the last search; start every run from a clean visit.
    await control.callTool("evalJs", { tabId: tab.id, expression: CLEAR_SITE_STATE });
    await control.callTool("navigate", { tabId: tab.id, url: scenario.startUrl, waitTimeoutMs: 10000 });
  }
  if (scenario.guard) await control.callTool("evalJs", { tabId: tab.id, expression: SUBMIT_GUARD });

  const run = await runAgent({
    prompt:
      `The browser tab with id ${tab.id} is already open at ${scenario.startUrl}.\n\n${scenario.prompt}` +
      (scenario.uiOnly ? UI_ONLY_RULE : ""),
    model,
    serverEntry,
    serverEnv: { YOLO_WS_PORT: wsPort, YOLO_TOOLSET: arm },
    timeoutMs,
    maxBudgetUsd,
  });

  let finalUrl = "";
  let finalText = "";
  let probed;
  let submitAttempts = 0;
  const evalInTab = async (expression) =>
    (await control.callTool("evalJs", { tabId: tab.id, expression })).value;
  try {
    if (scenario.guard) submitAttempts = (await evalInTab("window.__benchSubmits")) ?? 0;
    if (scenario.probe) probed = await evalInTab(scenario.probe);
  } catch {}
  try {
    const tabs = await control.callTool("listTabs");
    finalUrl = tabs.find((t) => t.id === tab.id)?.url ?? "";
    finalText = (await control.callTool("getPageText", { tabId: tab.id, maxChars: 20000 })).text ?? "";
  } catch {}

  let verdict;
  try {
    verdict = run.error
      ? { ok: false, detail: `run error: ${run.error}` }
      : scenario.uiOnly && navigatedByUrl(run.trace)
      ? { ok: false, detail: "navigated by URL instead of using the page's controls" }
      : submitAttempts > 0
      ? { ok: false, detail: "the agent tried to submit the form (blocked by the harness)" }
      : await scenario.check({
          probed,
          answer: run.answer,
          state: scenario.kind === "local" ? fixture.state() : null,
          finalUrl,
          finalText,
        });
  } catch (e) {
    verdict = { ok: false, detail: `check threw: ${e.message}` };
  }

  // The site itself refused or broke (rate limit, outage): not a result for either arm.
  const siteDown = !verdict.ok && !!scenario.siteDown?.({ finalText, finalUrl });
  const u = run.usage ?? {};
  const row = {
    at: new Date().toISOString(),
    scenario: scenario.id,
    arm,
    model,
    rep,
    ok: verdict.ok,
    siteDown,
    detail: verdict.detail,
    wallMs: run.wallMs,
    toolMs: run.toolMs,
    turns: run.turns,
    toolCallCount: run.toolCalls.length,
    toolErrors: run.toolCalls.filter((c) => c.isError).length,
    resultChars: run.resultChars,
    images: run.images,
    inputTokens: u.input_tokens ?? 0,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
    cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
    outputTokens: u.output_tokens ?? 0,
    costUsd: run.costUsd,
    toolCalls: run.toolCalls,
    answer: run.answer.slice(0, 600),
  };
  await appendFile(outFile, JSON.stringify(row) + "\n");
  await appendFile(
    traceFile,
    JSON.stringify({ scenario: scenario.id, arm, model, rep, ok: row.ok, detail: row.detail, trace: run.trace }) + "\n"
  );
  const mark = row.ok ? "✓" : siteDown ? "–" : "✗";
  console.log(
    `${mark} ${scenario.id.padEnd(13)} ${arm.padEnd(8)} ${model.padEnd(7)} #${rep}  ` +
      `${(row.wallMs / 1000).toFixed(1)}s  ${row.turns} turns  ${row.toolCallCount} calls  ` +
      `$${(row.costUsd ?? 0).toFixed(4)}${row.ok ? "" : "  — " + row.detail}`
  );
}

let exitCode = 0;
try {
  await prepare();
  for (const arm of cellList ? [...new Set(cellList.split(",").map((c) => c.split(":")[0]))] : arms) {
    const defs = await toolDefinitionChars(arm);
    console.log(`tool definitions [${arm}]: ${defs.count} tools, ${defs.chars} chars`);
    await appendFile(outFile, JSON.stringify({ meta: "toolDefinitions", arm, ...defs }) + "\n");
  }
  const cells = cellList
    ? cellList.split(",").map((c) => ({ arm: c.split(":")[0], model: c.split(":")[1] }))
    : arms.flatMap((arm) => models.map((model) => ({ arm, model })));
  for (let rep = 1; rep <= reps; rep++) {
    for (const scenario of scenarios) {
      // Rotate which cell goes first so no arm always runs on the warmer cache.
      const order = cells.map((_, i) => cells[(i + rep - 1) % cells.length]);
      for (const cell of order) await runCell({ scenario, ...cell, rep });
    }
  }
  await closeBenchTabs();
  console.log(`\nresults: ${path.relative(root, outFile)}`);
} catch (e) {
  console.error(`✗ ${e.message}`);
  exitCode = 1;
} finally {
  await control.callTool("setSafetyMode", { mode: "dangerous-only" }).catch(() => {});
  control.stop();
  await fixture.close();
}
process.exit(exitCode);
