# CLAUDE.md

## Doc-driven
- On session start: read `docs/PROJECT.md` and the Current Phase before acting.
- On task completion or structural changes: call the `doc-driven` skill to sync docs.
- When you make a technical decision: append a one-liner to `docs/PROJECT.md` Decisions.

## Project-specific
- The WS protocol types are duplicated inline in `server/src/wire.ts` and `extension/src/wire.ts`. If you change one, change both.
- MV3 service worker recovery uses `chrome.alarms` every minute. Active reconnects back off from 2s to a 60s cap; scheduling lives in `extension/src/reconnect.ts`, with lifecycle integration in `extension/src/background.ts`.
- To verify an extension or server change in the real Chrome, run `npm run dev:verify` (needs to launch Chrome, so run it outside the sandbox). It builds the dev copy (`extension/dist-dev`, port 8775), loads it into the installed Chrome on a dedicated profile (`~/.yolo-chrome-mcp/dev/profile`), checks Chrome runs that exact build, then runs `scripts/e2e.mjs`. `npm run dev:stop` closes that Chrome. The `mcp__yolo-chrome__*` tools of your own session talk to the user's everyday Chrome (store build, port 8765), not the dev build.
- For a copy loaded by hand from `extension/dist`: after rebuilding the extension, you must click the ↻ reload button on the extension's card in `chrome://extensions` — Chrome does not auto-pick up the new build.
- Two tool surfaces share the extension: `lean` (default; `read` / `act` / `openTab`, defined in `server/src/toolsLean.ts`, implemented in `extension/src/lean/`) and `classic` (`YOLO_TOOLSET=classic`, `server/src/tools.ts` + `extension/src/handlers.ts`). `scripts/e2e.mjs` covers classic, `scripts/e2e-lean.mjs` covers lean; `npm run dev:verify` runs both.
- `extension/src/lean/pageAgent.ts` and `pageRead.ts` run inside the page via `chrome.scripting.executeScript`, which ships the function as source text. Each must stay one self-contained function: no imports, nothing referenced from outside its body.
- Speed and token cost are judged by `bench/` (a real model driving fixed tasks), not by tool latency. Read `bench/README.md` before changing tool descriptions, result formats or waits, and rerun the baseline arm when you compare.
- `node scripts/focus-check.mjs` (macOS, dev Chrome running) proves no operation pulls Chrome in front of the user's current app. Run it after touching anything that opens tabs or clicks.
- Adding a new tool:
  1. Define the zod schema + description in `server/src/toolsLean.ts` (and `server/src/tools.ts` if classic needs it too)
  2. Implement the handler in `extension/src/handlers.ts`
  3. Register it in the `handlers` table in `extension/src/background.ts`
  4. Add a case to `scripts/e2e.mjs`
- Version lives in several files (root/server/extension `package.json`, `extension/manifest.json`). The `.mcpb` bundle version is NOT one of them: `scripts/build-mcpb.mjs` injects the root `package.json` version into the manifest at build time, so the `version` field committed in `mcpb/manifest.json` is just a template and is ignored at build. Don't rely on bumping it; bump the root `package.json`.
- Release rule: a normal push to `main` does not publish. For every release, create and push a new version tag such as `v0.3.3`; the tag starts `.github/workflows/release.yml` and rolls out npm, GitHub Release, and Chrome Web Store.
