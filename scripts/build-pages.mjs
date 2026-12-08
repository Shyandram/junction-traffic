#!/usr/bin/env node
// Builds the GitHub Pages site of the public repo: the landing page from docs/open-source/site/ at the root; the static Studio
// (scripts/static-studio-files.mjs) at studio/, with its scripts at physics/ and library/ beside it, and the
// C++ core recordings at studio/replays/ (scripts/build-pages-replays.mjs); the five public how-to clips at media/; and the frozen JavaScript demo (index.html, app.js,
// renderer.js, simulation.js, style.css from the repo root) under demo/, with a bar that says what the demo is and links back.
// Usage: node scripts/build-pages.mjs --out <dir> [--demo-from <dir>] [--replays <dir> | --generate-replays]
// --replays copies a directory that build-pages-replays.mjs wrote; --generate-replays runs it into the site (heavy: it runs the C++ core).
import { cp, mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { publicClips, staticStudioFiles } from "./static-studio-files.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DEMO_FILES = ["index.html", "app.js", "renderer.js", "simulation.js", "style.css"];
export const DEMO_BAR = '<div style="background:#1f1a15;color:#eff4f7;border-bottom:1px solid #34414d;padding:8px 16px;font:14px/1.5 system-ui,sans-serif">'
  + '這是早期 JavaScript 引擎的瀏覽器示範，已凍結，結果和 C++ 核心不同。'
  + ' <a href="../" style="color:#86e3cd">回到 Junction 首頁</a></div>';

export function addDemoBar(html) {
  const at = html.indexOf("<body>");
  if (at < 0 || html.indexOf("<body>", at + 1) >= 0) throw new Error("demo index.html needs exactly one <body>");
  return html.slice(0, at + 6) + "\n" + DEMO_BAR + html.slice(at + 6);
}

// The landing page's install section: where the static Studio's 「需在本機執行 Studio」 notes link to (studio/ is one level down).
export const INSTALL_URL = "../#start";

export async function buildPages({ out, demoFrom = repo, siteFrom = join(repo, "docs/open-source/site"), replaysFrom = null, generateReplays = false }) {
  await mkdir(out, { recursive: true });
  await cp(siteFrom, out, { recursive: true });
  const hasReplays = Boolean(replaysFrom) || generateReplays;
  for (const file of await staticStudioFiles({ redirect: false, media: "outside",
    meta: { "junction-install-url": INSTALL_URL, ...(hasReplays && { "junction-replays": "replays/index.json" }) } })) {
    await mkdir(dirname(join(out, file.path)), { recursive: true });
    await writeFile(join(out, file.path), file.body);
  }
  // One copy of the public how-to clips (studio/media/README.md): the landing page's 怎麼用 section and the Studio's both play them.
  await mkdir(join(out, "media"), { recursive: true });
  for (const clip of await publicClips()) {
    for (const key of ["file", "mp4", "poster"]) {
      if (typeof clip[key] !== "string") continue;
      await cp(join(repo, "studio", clip[key]), join(out, clip[key]));
    }
  }
  if (replaysFrom) await cp(replaysFrom, join(out, "studio", "replays"), { recursive: true });
  else if (generateReplays) {
    const { buildReplays } = await import("./build-pages-replays.mjs");
    await buildReplays({ out: join(out, "studio", "replays"), work: join(repo, ".verification", "pages", "replay-work") });
  }
  const demo = join(out, "demo");
  await mkdir(demo, { recursive: true });
  for (const name of DEMO_FILES) {
    const text = await readFile(join(demoFrom, name), "utf8");
    await writeFile(join(demo, name), name === "index.html" ? addDemoBar(text) : text);
  }
  await writeFile(join(out, ".nojekyll"), "");
  return (await readdir(out, { recursive: true })).sort();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const get = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const out = get("--out");
  if (!out) { console.error("usage: node scripts/build-pages.mjs --out <dir> [--demo-from <dir>] [--replays <dir> | --generate-replays]"); process.exit(2); }
  const files = await buildPages({ out: resolve(out), demoFrom: get("--demo-from") ? resolve(get("--demo-from")) : repo,
    replaysFrom: get("--replays") ? resolve(get("--replays")) : null, generateReplays: args.includes("--generate-replays") });
  console.log(files.join("\n"));
}
