// Lean tool surface: `read`, `act` and `openTab`.
//
// `act` runs a list of steps in one call and answers with what changed on the
// page, so the model does not need one round trip per field plus another to
// look at the result.
import * as cdp from "../cdp.js";
import { ensureAttached, getState, waitForIdle } from "../session.js";
import { confirmIfRisky } from "../handlers.js";
import { looksRiskyLabel } from "../safety.js";
import { pageAgent } from "./pageAgent.js";
import { pageRead } from "./pageRead.js";
import { openInBackground } from "../newTab.js";

// Flip on to see where an act call spends its time.
const TIMING = false;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms)),
  ]);
}

async function inject(tabId: number, func: (...a: any[]) => any, args: any[]) {
  const [res] = await withTimeout(
    chrome.scripting.executeScript({ target: { tabId }, world: "ISOLATED", func, args }),
    15000,
    "page script"
  );
  return res?.result as any;
}

// Each document loaded in a tab gets the next letter as its ref prefix.
const REF_LETTERS = "efghjkmnpqrstuvwxyzabcd";
const refGeneration = new Map<number, number>();
function nextRefPrefix(tabId: number): string {
  const gen = refGeneration.get(tabId) ?? Date.now() % REF_LETTERS.length;
  refGeneration.set(tabId, gen + 1);
  return REF_LETTERS[gen % REF_LETTERS.length];
}

// Run one page command. A fresh document has no reader yet; inject it and retry.
async function page(tabId: number, cmd: string, arg: any = null): Promise<any> {
  let r = await inject(tabId, pageAgent, [cmd, arg]);
  if (r?.needsReader) {
    await inject(tabId, pageRead, [nextRefPrefix(tabId)]);
    r = await inject(tabId, pageAgent, [cmd, arg]);
  }
  return r;
}

// Same, but ride out a navigation: while the document is being replaced the
// injection fails, so retry until the new document answers.
async function pageWhenReady(tabId: number, cmd: string, arg: any = null, budgetMs = 8000): Promise<any> {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    try {
      return await page(tabId, cmd, arg);
    } catch (e) {
      if (Date.now() >= deadline) throw e;
      await sleep(60);
    }
  }
}

// How restless the page was before we touched it. A page that mutates or
// talks to the network on its own (tickers, polling, trackers) never goes
// quiet, so waiting for quiet would only burn the cap on every action.
interface Baseline {
  domNoisy: boolean;
  netNoisy: boolean;
  // A spinner or "loading" marker was already showing: it is decoration.
  busy: boolean;
}

async function baseline(tabId: number): Promise<Baseline> {
  const now = Date.now();
  const net = getState(tabId);
  const requests = net?.requestTimes ?? [];
  const pulse = await page(tabId, "pulse").catch(() => null);
  return {
    domNoisy: (pulse?.lastSecond ?? 0) >= 4,
    busy: !!pulse?.busy,
    // Mid-traffic right now (streams and sockets count), or a steady drip of requests.
    netNoisy: (!!net?.lastNetworkAt && now - net.lastNetworkAt < 300) || requests.filter((t) => now - t < 1500).length >= 3,
  };
}

const CALM: Baseline = { domNoisy: false, netNoisy: false, busy: false };

// Wait for the DOM to stop changing: quiet for `quiet` ms with nothing on
// screen saying "busy", or `max` ms.
async function settle(tabId: number, base: Baseline, quiet = 100, max = 1500) {
  if (base.domNoisy) max = Math.min(max, 350);
  const started = Date.now();
  await sleep(Math.min(quiet, max));
  for (;;) {
    const p = await page(tabId, "pulse");
    const waited = Date.now() - started;
    if (waited >= max) return;
    // A "busy" marker that never clears is decoration, not loading.
    if (p.quietFor >= quiet && (!p.busy || base.busy || waited >= 1000)) return;
    await sleep(Math.max(20, Math.min(quiet - p.quietFor, 60)));
  }
}

// Wait until the page has reacted to an action: any navigation has loaded, the
// DOM has stopped changing, and the network has gone quiet.
// `full: false` is for a step that has more steps after it: the DOM must have
// reacted, but the network may still be talking. The last step always gets
// the full wait, and a later step that names its target by text waits for it.
async function stabilize(tabId: number, base: Baseline = CALM, full = true) {
  const deadline = Date.now() + 5000;
  let waitedForNetwork = !full;
  await sleep(30);
  while (Date.now() < deadline) {
    // pendingUrl is set from the moment a navigation starts until it commits.
    // After the commit, page scripts wait for the new document by themselves,
    // so there is no need to sit through the full load of trackers and ads.
    if ((await chrome.tabs.get(tabId)).pendingUrl) {
      await sleep(40);
      continue;
    }
    try {
      await settle(tabId, base);
    } catch {
      // The document is being replaced; nothing is known about the new one.
      base = CALM;
      await sleep(40);
      continue;
    }
    if ((await chrome.tabs.get(tabId)).pendingUrl) continue;
    const s = getState(tabId);
    // Once only, and only where network activity is news.
    if (!waitedForNetwork && !base.netNoisy && s && s.lastNetworkAt && Date.now() - s.lastNetworkAt < 250) {
      waitedForNetwork = true;
      await waitForIdle(tabId, 1500);
      // Let what the responses rendered land.
      await settle(tabId, base, 100, 400).catch(() => {});
    }
    return;
  }
}

async function trustedClick(tabId: number, x: number, y: number) {
  await ensureAttached(tabId);
  const base = { x, y, button: "left", clickCount: 1 };
  await cdp.send(tabId, "Input.dispatchMouseEvent", { ...base, type: "mousePressed", buttons: 1 });
  await cdp.send(tabId, "Input.dispatchMouseEvent", { ...base, type: "mouseReleased", buttons: 0 });
}

const KEYS: Record<string, { key: string; code: string; vk: number; text?: string }> = {
  enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", vk: 9 },
  escape: { key: "Escape", code: "Escape", vk: 27 },
  backspace: { key: "Backspace", code: "Backspace", vk: 8 },
  delete: { key: "Delete", code: "Delete", vk: 46 },
  space: { key: " ", code: "Space", vk: 32, text: " " },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  home: { key: "Home", code: "Home", vk: 36 },
  end: { key: "End", code: "End", vk: 35 },
  pagedown: { key: "PageDown", code: "PageDown", vk: 34 },
  pageup: { key: "PageUp", code: "PageUp", vk: 33 },
};

const MODIFIERS: Record<string, number> = { alt: 1, option: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, shift: 8 };

async function pressKey(tabId: number, combo: string) {
  await ensureAttached(tabId);
  // "Control+a", "Shift+Tab": modifiers, then one key.
  const parts = combo.length > 1 ? combo.split("+").map((p) => p.trim()).filter(Boolean) : [combo];
  const name = parts.pop() ?? combo;
  let modifiers = 0;
  for (const m of parts) {
    const bit = MODIFIERS[m.toLowerCase()];
    if (!bit) throw new Error(`unknown modifier "${m}" in "${combo}"`);
    modifiers |= bit;
  }
  // Real key events only reach the tab that is on screen in its window.
  const hidden = !!(await page(tabId, "pulse").catch(() => null))?.hidden;
  if (hidden) {
    const named = KEYS[name.toLowerCase().replace(/[\s_-]/g, "")];
    if (!named && [...name].length !== 1) throw new Error(`unknown key "${name}". Known: ${Object.values(KEYS).map((v) => v.code).join(", ")}`);
    const key = named ? { key: named.key, code: named.code, vk: named.vk } : { key: name, code: `Key${name.toUpperCase()}`, vk: name.toUpperCase().charCodeAt(0) };
    await page(tabId, "key", { ...key, modifiers });
    return;
  }
  if (modifiers && [...name].length === 1) {
    const base = { key: name, code: `Key${name.toUpperCase()}`, modifiers, windowsVirtualKeyCode: name.toUpperCase().charCodeAt(0) };
    await cdp.send(tabId, "Input.dispatchKeyEvent", { ...base, type: "rawKeyDown" });
    await cdp.send(tabId, "Input.dispatchKeyEvent", { ...base, type: "keyUp" });
    return;
  }
  if ([...name].length === 1) {
    // A printable character (keyboard shortcuts such as "/" or "t").
    const base = { key: name, text: name, unmodifiedText: name };
    await cdp.send(tabId, "Input.dispatchKeyEvent", { ...base, type: "keyDown" });
    await cdp.send(tabId, "Input.dispatchKeyEvent", { key: name, type: "keyUp" });
    return;
  }
  const k = KEYS[name.toLowerCase().replace(/[\s_-]/g, "")];
  if (!k) throw new Error(`unknown key "${name}". Known: ${Object.values(KEYS).map((v) => v.code).join(", ")}`);
  await ensureAttached(tabId);
  const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers };
  await cdp.send(tabId, "Input.dispatchKeyEvent", { ...base, type: k.text ? "keyDown" : "rawKeyDown", text: k.text });
  await cdp.send(tabId, "Input.dispatchKeyEvent", { ...base, type: "keyUp" });
}

export interface Step {
  click?: string;
  // "set <field> to <value>". `fill` / `value` are the older spelling.
  set?: string;
  to?: string | number | boolean;
  fill?: string;
  value?: string | number | boolean;
  press?: string;
  wait?: string | number;
  navigate?: string;
  scroll?: string;
  native?: boolean;
}

const quote = (s: any) => JSON.stringify(String(s));

const ACTIONS = ["click", "fill", "press", "navigate", "scroll"] as const;

// One spelling inside: {fill: target, value}. Models also write a field entry
// as {set, to}, {click: target, fill: text} or {click: target, value: text};
// running only the click of those would report success for a field that was
// never filled, so they are read as the fill they mean. Any other step naming
// two actions is refused.
function normalize(step: Step): Step {
  const { set, to, ...rest } = step;
  let s: Step = rest;
  if (set !== undefined) s = { ...rest, fill: set, value: to ?? rest.value };
  else if (to !== undefined && s.click !== undefined) s = { wait: s.wait, fill: s.click, value: to };
  else if (s.click !== undefined && s.fill !== undefined) s = { wait: s.wait, fill: s.click, value: s.value ?? s.fill };
  else if (s.click !== undefined && s.value !== undefined) s = { wait: s.wait, fill: s.click, value: s.value };
  const named = ACTIONS.filter((k) => s[k] !== undefined);
  if (named.length > 1) throw new Error(`one action per step, got ${named.join(" + ")}; split them into separate steps`);
  if (s.fill !== undefined && s.value === undefined) {
    throw new Error(`set needs both the field and the value: {"set": "<field ref or label>", "to": "<value>"}`);
  }
  return s;
}

// Runs one step. Returns the line to report, and whether the page needs time
// to react before the next step.
async function runStep(tabId: number, step: Step, base: Baseline): Promise<{ line: string; settle: boolean }> {
  if (step.click !== undefined) {
    const p = await pageWhenReady(tabId, "point", { target: step.click });
    if (p.err) throw new Error(p.err);
    const risky = looksRiskyLabel(p.name) || ((p.tag === "button" || p.type === "submit") && p.inPasswordForm);
    if (!(await confirmIfRisky(tabId, "click", { label: p.name }, risky))) throw new Error("the user declined this click");
    if (p.newTabUrl) {
      const opened = await openInBackground(tabId, p.newTabUrl);
      return { line: `click ${p.ref} ${quote(p.name)} — opens a new tab: opened in the background as tab ${opened} (${p.newTabUrl})`, settle: false };
    }
    if (p.trusted && !step.native) await trustedClick(tabId, p.x, p.y);
    else await page(tabId, "nativeClick", { ref: p.ref, plain: !!step.native });
    return { line: `click ${p.ref} ${quote(p.name)}${p.note ? ` (${p.note})` : ""}`, settle: true };
  }
  if (step.fill !== undefined) {
    const value = step.value ?? "";
    const f = await pageWhenReady(tabId, "fill", { target: step.fill, value });
    if (f.err) throw new Error(f.err);
    let actual = "";
    if (f.insert) {
      const text = String(value);
      const risky = f.type === "password" || /cc-/.test(f.autocomplete) || /\b\d{13,19}\b/.test(text.replace(/[ -]/g, ""));
      if (!(await confirmIfRisky(tabId, "type", { label: f.name, sample: text.slice(0, 40) }, risky))) {
        throw new Error("the user declined this input");
      }
      await ensureAttached(tabId);
      if (text) await cdp.send(tabId, "Input.insertText", { text });
      else await pressKey(tabId, "Delete");
      const v = await page(tabId, "verify", { ref: f.ref, value: text });
      if (v?.actual !== undefined) actual = ` — field now holds ${quote(v.actual)}`;
    }
    return { line: `set ${f.ref} ${quote(f.name)}${actual}${f.note ? ` (${f.note})` : ""}`, settle: false };
  }
  if (step.press !== undefined) {
    await pressKey(tabId, step.press);
    return { line: `press ${step.press}`, settle: true };
  }
  if (step.wait !== undefined) {
    if (typeof step.wait === "number") {
      // "Give it a moment": up to that long, but no longer than the page
      // actually needs. Small numbers are seconds, large ones milliseconds.
      const maxMs = Math.min(step.wait > 20 ? step.wait : step.wait * 1000, 10000);
      const started = Date.now();
      // The step before it has already waited for the page; when nothing is
      // moving there is nothing more to wait for.
      const now = await page(tabId, "pulse").catch(() => null);
      if (!(now && now.quietFor >= 150 && (!now.busy || base.busy))) {
        await sleep(Math.min(100, maxMs));
        await settle(tabId, base, 150, maxMs).catch(() => {});
      }
      return { line: `wait (page settled after ${((Date.now() - started) / 1000).toFixed(1)}s)`, settle: false };
    }
    const w = await pageWhenReady(tabId, "waitText", { text: step.wait, timeoutMs: 8000 });
    if (w.err) throw new Error(w.err);
    return { line: `wait ${quote(step.wait)}`, settle: false };
  }
  if (step.navigate !== undefined) {
    await ensureAttached(tabId);
    await chrome.tabs.update(tabId, { url: step.navigate });
    return { line: `navigate ${step.navigate}`, settle: true };
  }
  if (step.scroll !== undefined) {
    const s = await pageWhenReady(tabId, "scroll", { to: step.scroll });
    if (s.err) throw new Error(s.err);
    return { line: `scroll ${step.scroll}`, settle: false };
  }
  throw new Error("step needs one of: click, set, press, wait, navigate, scroll");
}

export async function act({ tabId, steps }: { tabId: number; steps: Step[] }): Promise<string> {
  const before = await chrome.tabs.query({});
  const knownTabs = new Set(before.map((t) => t.id));
  await pageWhenReady(tabId, "mark").catch(() => {});
  const base = await baseline(tabId);

  const log: string[] = [];
  let settled = true;
  for (let i = 0; i < steps.length; i++) {
    try {
      const t0 = Date.now();
      const step = normalize(steps[i]);
      const hasAction = ACTIONS.some((k) => step[k] !== undefined);
      // {click: x, wait: 1} means "click, then give it a moment".
      const r = await runStep(tabId, hasAction ? { ...step, wait: undefined } : step, base);
      if (hasAction && step.wait !== undefined) {
        if (r.settle) await stabilize(tabId, base, false);
        r.settle = false;
        await runStep(tabId, { wait: step.wait }, base);
      }
      const t1 = Date.now();
      settled = !r.settle;
      if (r.settle) await stabilize(tabId, base, i === steps.length - 1);
      log.push(`${i + 1} ok ${r.line}` + (TIMING ? ` [step ${t1 - t0}ms, settle ${Date.now() - t1}ms, base ${JSON.stringify(base)}]` : ""));
    } catch (e: any) {
      log.push(`${i + 1} FAILED ${JSON.stringify(steps[i])}: ${e?.message ?? e}`);
      const skipped = steps.length - i - 1;
      if (skipped) log.push(`(${skipped} later step${skipped > 1 ? "s" : ""} not run)`);
      break;
    }
  }
  if (!settled) await stabilize(tabId, base);
  else await settle(tabId, base, 60, 600).catch(() => {});

  const opened = (await chrome.tabs.query({})).filter((t) => !knownTabs.has(t.id) && t.openerTabId === tabId);
  for (const t of opened) {
    if (!log.some((l) => l.includes(`as tab ${t.id} `))) log.push(`the page opened new tab ${t.id}: ${t.pendingUrl ?? t.url}`);
  }

  const tc = Date.now();
  const changes = await pageWhenReady(tabId, "changes", {});
  if (TIMING) log.push(`[changes ${Date.now() - tc}ms]`);
  return `${log.join("\n")}\n${typeof changes === "string" ? changes : JSON.stringify(changes)}`;
}

export async function read(p: { tabId: number; what?: "elements" | "text"; find?: string; max?: number; offset?: number }) {
  const { tabId, ...arg } = p;
  const r = await pageWhenReady(tabId, "read", arg, 5000);
  return typeof r === "string" ? r : JSON.stringify(r);
}

export async function openTab({ url, active }: { url: string; active?: boolean }): Promise<string> {
  const t = await chrome.tabs.create({ url, active: active ?? false });
  const tabId = t.id!;
  await stabilize(tabId);
  const body = await pageWhenReady(tabId, "changes", {});
  return `tab ${tabId}\n${typeof body === "string" ? body : JSON.stringify(body)}`;
}
