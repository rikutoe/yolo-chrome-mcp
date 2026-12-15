#!/usr/bin/env node
// Summarize bench/run.mjs results: one row per scenario × arm × model, medians
// over successful runs, and each cell's ratio against the baseline cell.
//
//   node bench/report.mjs bench/results/a.jsonl [more.jsonl ...] [--baseline classic:sonnet]
import { readFile } from "node:fs/promises";

const files = process.argv.slice(2).filter((a) => !a.startsWith("--") && a.endsWith(".jsonl"));
const bi = process.argv.indexOf("--baseline");
if (files.length === 0) {
  console.error("usage: node bench/report.mjs <results.jsonl> [...] [--baseline arm:model]");
  process.exit(1);
}

const rows = [];
const siteDown = new Map();
for (const f of files) {
  for (const line of (await readFile(f, "utf8")).split("\n")) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (row.meta) continue;
    // Runs where the site itself was down or rate-limiting say nothing about the tools.
    if (row.siteDown) siteDown.set(row.scenario, (siteDown.get(row.scenario) ?? 0) + 1);
    else rows.push(row);
  }
}

const median = (xs) => {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const range = (xs) => (xs.length ? `${Math.min(...xs).toFixed(0)}–${Math.max(...xs).toFixed(0)}` : "-");

const cellKey = (r) => `${r.arm}:${r.model}`;
const cells = [...new Set(rows.map(cellKey))];
const baseline = bi >= 0 ? process.argv[bi + 1] : cells[0];
const scenarios = [...new Set(rows.map((r) => r.scenario))];

function summarize(group) {
  const ok = group.filter((r) => r.ok);
  const ctx = (r) => r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens;
  return {
    n: group.length,
    ok: ok.length,
    wallS: median(ok.map((r) => r.wallMs / 1000)),
    wallRange: range(ok.map((r) => r.wallMs / 1000)),
    toolS: median(ok.map((r) => r.toolMs / 1000)),
    turns: median(ok.map((r) => r.turns)),
    calls: median(ok.map((r) => r.toolCallCount)),
    ctxTokens: median(ok.map(ctx)),
    outTokens: median(ok.map((r) => r.outputTokens)),
    cost: median(ok.map((r) => r.costUsd ?? 0)),
    costRange: ok.length
      ? `${Math.min(...ok.map((r) => r.costUsd)).toFixed(3)}–${Math.max(...ok.map((r) => r.costUsd)).toFixed(3)}`
      : "-",
  };
}

const f = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : "-");
const table = [];
const totals = new Map();
for (const scenario of scenarios) {
  const base = summarize(rows.filter((r) => r.scenario === scenario && cellKey(r) === baseline));
  for (const cell of cells) {
    const s = summarize(rows.filter((r) => r.scenario === scenario && cellKey(r) === cell));
    if (s.n === 0) continue;
    table.push({
      scenario,
      cell,
      success: `${s.ok}/${s.n}`,
      "wall s (median)": f(s.wallS),
      "wall range": s.wallRange,
      "tool s": f(s.toolS),
      turns: f(s.turns, 0),
      calls: f(s.calls, 0),
      "ctx tokens": f(s.ctxTokens, 0),
      "out tokens": f(s.outTokens, 0),
      "cost $": f(s.cost, 4),
      "cost range": s.costRange,
      "speedup": cell === baseline ? "1.0x" : `${f(base.wallS / s.wallS, 1)}x`,
      "cost vs base": cell === baseline ? "100%" : `${f((s.cost / base.cost) * 100, 0)}%`,
    });
    const t = totals.get(cell) ?? { wall: 0, cost: 0, ok: 0, n: 0, complete: true };
    t.ok += s.ok;
    t.n += s.n;
    if (s.ok === 0) t.complete = false;
    else {
      t.wall += s.wallS;
      t.cost += s.cost;
    }
    totals.set(cell, t);
  }
}
console.table(table);

// Whole-suite view: sum of per-scenario medians. Only meaningful when every
// scenario has at least one successful run in the cell.
const baseTotal = totals.get(baseline);
console.log(`\nSuite totals (sum of per-scenario medians), baseline = ${baseline}`);
console.table(
  [...totals.entries()].map(([cell, t]) => ({
    cell,
    success: `${t.ok}/${t.n}`,
    "wall s": t.complete ? f(t.wall) : "incomplete",
    "cost $": t.complete ? f(t.cost, 4) : "incomplete",
    speedup: t.complete && baseTotal?.complete ? `${f(baseTotal.wall / t.wall, 2)}x` : "-",
    "cost vs base": t.complete && baseTotal?.complete ? `${f((t.cost / baseTotal.cost) * 100, 0)}%` : "-",
  }))
);

if (siteDown.size) {
  console.log("\nExcluded runs (site down or rate-limited):", Object.fromEntries(siteDown));
}
