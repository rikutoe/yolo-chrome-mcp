import { build } from "esbuild";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";

// YOLO_DEV=1 builds a separate dev copy (dist-dev) that talks to its own port,
// so it never competes with the store build for the single connection, and
// stamps it with a build id so a verifier can prove which build Chrome is running.
const dev = process.env.YOLO_DEV === "1";
const outdir = dev ? "dist-dev" : "dist";
// Release builds keep the default port from src/buildInfo.ts.
const devWsPort = Number(process.env.YOLO_DEV_WS_PORT ?? 8775);
const buildId = new Date().toISOString();

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });

await build({
  entryPoints: {
    background: "src/background.ts",
    overlay: "src/overlay.ts",
    popup: "src/popup.ts",
  },
  bundle: true,
  format: "esm",
  target: "es2022",
  outdir,
  define: dev
    ? { __YOLO_WS_PORT__: String(devWsPort), __YOLO_BUILD_ID__: JSON.stringify(buildId) }
    : {},
  platform: "browser",
  sourcemap: false,
  logLevel: "info",
});

await cp("manifest.json", `${outdir}/manifest.json`);
await cp("popup.html", `${outdir}/popup.html`);
await cp("icons", `${outdir}/icons`, { recursive: true });
await cp("_locales", `${outdir}/_locales`, { recursive: true });

if (dev) {
  // build.json is what the verifier expects; build.html asks the *running*
  // service worker for its build id, since files on disk are always fresh and
  // prove nothing about what Chrome has loaded.
  await writeFile(`${outdir}/build.json`, JSON.stringify({ buildId }));
  await writeFile(`${outdir}/build.html`, `<script src="build-info.js"></script>`);
  await writeFile(
    `${outdir}/build-info.js`,
    `chrome.runtime.sendMessage({ type: "status" }).then((s) => { document.body.textContent = String(s.buildId);  });`
  );
}

console.log(`extension built -> extension/${outdir}`);
