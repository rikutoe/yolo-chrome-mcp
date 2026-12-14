// Dev Chrome: the Chrome installed on this machine, run on a dedicated profile
// with extension/dist-dev loaded unpacked.
//
// Branded Chrome ignores --load-extension, and chrome://extensions cannot be
// automated, so the one way to load an unpacked build without a human click is
// the CDP `Extensions.loadUnpacked` call over --remote-debugging-pipe. That
// install lasts only for the session and Chrome exits when the pipe closes, so
// a detached keeper process (this file run with --keeper) owns the pipe for as
// long as the dev Chrome runs.
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const CHROME =
  process.env.YOLO_CHROME_BIN ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const DEV_DIR = process.env.YOLO_DEV_DIR ?? join(homedir(), ".yolo-chrome-mcp", "dev");
const PROFILE = join(DEV_DIR, "profile");
const STATE = join(DEV_DIR, "state.json");

async function readState() {
  try {
    return JSON.parse(await readFile(STATE, "utf8"));
  } catch {
    return {};
  }
}

async function writeState(state) {
  await mkdir(DEV_DIR, { recursive: true });
  await writeFile(STATE, JSON.stringify(state, null, 2));
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForExit(pid, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (isAlive(pid) && Date.now() < deadline) await sleep(200);
  if (isAlive(pid)) throw new Error(`dev Chrome (pid ${pid}) did not exit`);
}

// If the extension reloads itself (the reloadSelf tool), Chrome marks an unpacked
// copy as disabled and remembers that. With developer mode on, a fresh launch
// loads it again anyway; without it the profile stays broken. Chrome accepts
// this preference from a file only while the profile is brand new.
async function seedProfile() {
  const prefs = join(PROFILE, "Default", "Preferences");
  if (existsSync(prefs)) return;
  await mkdir(join(PROFILE, "Default"), { recursive: true });
  await writeFile(prefs, JSON.stringify({ extensions: { ui: { developer_mode: true } } }));
}

// Keeper: launch Chrome with a debugging pipe, load the unpacked extension,
// record the result, and stay alive holding the pipe until Chrome exits.
async function runKeeper(extensionPath) {
  await seedProfile();
  const child = spawn(
    CHROME,
    [
      `--user-data-dir=${PROFILE}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-pipe",
      "--enable-unsafe-extension-debugging",
      "https://example.com",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] }
  );
  child.on("exit", () => process.exit(0));
  const [, , , toChrome, fromChrome] = child.stdio;
  const pending = new Map();
  let nextId = 1;
  let buf = "";
  fromChrome.on("data", (chunk) => {
    buf += chunk.toString();
    let end;
    while ((end = buf.indexOf("\0")) >= 0) {
      const msg = JSON.parse(buf.slice(0, end));
      buf = buf.slice(end + 1);
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    }
  });
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, (msg) =>
        msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)
      );
      toChrome.write(JSON.stringify({ id, method, params }) + "\0");
    });

  // Loading the same path again replaces the running copy with what is on disk.
  // A failed load closes Chrome, so the next run starts from a clean launch.
  let loads = 0;
  const load = async () => {
    try {
      const { id } = await call("Extensions.loadUnpacked", { path: extensionPath });
      loads++;
      await writeState({ pid: child.pid, keeperPid: process.pid, extensionId: id, extensionPath, loads });
    } catch (e) {
      await writeState({ error: e.message });
      child.kill();
    }
  };
  process.on("SIGUSR2", () => void load());
  await load();
}

// Make sure the dev Chrome is running with what is currently on disk at
// `extensionPath`. A running dev Chrome gets the extension loaded again in place.
// Returns { extensionId, pid, started } — started is true when we launched it.
export async function ensureDevChrome(extensionPath) {
  const state = await readState();
  if (isAlive(state.pid) && isAlive(state.keeperPid) && state.extensionPath === extensionPath) {
    process.kill(state.keeperPid, "SIGUSR2");
    const reloaded = await waitForState((next) => next.loads > state.loads);
    return { ...reloaded, started: false };
  }
  await stopDevChrome();
  await writeState({});
  spawn(process.execPath, [fileURLToPath(import.meta.url), "--keeper", extensionPath], {
    stdio: "ignore",
    detached: true,
  }).unref();

  const started = await waitForState((next) => next.extensionId && isAlive(next.pid));
  return { ...started, started: true };
}

async function waitForState(isReady) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    await sleep(300);
    const next = await readState();
    if (next.error) throw new Error(`could not load the dev extension: ${next.error}`);
    if (isReady(next)) return next;
  }
  throw new Error("dev Chrome did not load the extension within 30s");
}

export async function stopDevChrome() {
  const state = await readState();
  if (!isAlive(state.pid)) return false;
  process.kill(state.pid);
  await waitForExit(state.pid);
  return true;
}

if (process.argv[2] === "--keeper") await runKeeper(process.argv[3]);
