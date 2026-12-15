#!/usr/bin/env node
// Print one run's conversation from a trace file, to see where turns went.
//   node bench/trace.mjs bench/results/<name>.trace.ndjson <scenario> [arm] [rep]
import { readFile } from "node:fs/promises";

const [file, scenario, arm, rep] = process.argv.slice(2);
const runs = (await readFile(file, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
const run = runs.find((r) => r.scenario === scenario && (!arm || r.arm === arm) && (!rep || r.rep === Number(rep)));
if (!run) throw new Error("no such run in the trace file");
console.log(`${run.scenario} ${run.arm} ${run.model} #${run.rep} ok=${run.ok} — ${run.detail}`);
const width = Number(process.env.TRACE_WIDTH ?? 700);
for (const e of run.trace) {
  const t = `${(e.at / 1000).toFixed(1)}s`.padStart(6);
  if (e.say) console.log(`${t} SAY  ${e.say.slice(0, width)}`);
  else console.log(`${t} CALL ${e.tool} ${JSON.stringify(e.input)} [${e.ms}ms, ${e.chars} chars]\n${e.result.slice(0, width).replace(/^/gm, "         ")}`);
}
