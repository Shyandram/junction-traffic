#!/usr/bin/env node
// Build into a fresh directory. See docs/open-source/visitor-plan.md for the v0.12 WebAssembly build.
import { readFile, cp, mkdir, writeFile, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { staticStudioFiles } from "./static-studio-files.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// The landing page's install section: where the static Studio's 「需在本機執行 Studio」 notes link to (studio/ is one level down).
export const INSTALL_URL = "../#start";

export async function buildPages({ out, webCore = null, siteFrom = join(repo, "docs/open-source/site"), replaysFrom = null, generateReplays = false }) {
  await mkdir(out, { recursive: true });
  await cp(siteFrom, out, { recursive: true, filter: path => !/\/(builder|mechanics|replay)\.webp$/.test(path) });
  if (webCore) {
    await mkdir(join(out, "core"), { recursive: true });
    for (const name of ["baseline.json", "engine.mjs", "inputs.json", "junction_core_cli.wasm","notices.txt"]) {
      await cp(join(webCore, name), join(out, "core", name));
    }
  }
  if (!webCore) {
    for (const name of ["index.html","zh-TW.html"]) {
      const path = join(out,name);
      const html = await readFile(path,"utf8");
      await writeFile(path, html.replace("<body>", '<body data-studio-only>').replace("core/notices.txt","https://github.com/Shyandram/junction-traffic/blob/main/NOTICE"));
    }
  }
  const hasReplays = Boolean(replaysFrom) || generateReplays;
  for (const file of await staticStudioFiles({ redirect: false, media: false,
    meta: { "junction-install-url": INSTALL_URL, ...(hasReplays && { "junction-replays": "replays/index.json" }) } })) {
    await mkdir(dirname(join(out, file.path)), { recursive: true });
    await writeFile(join(out, file.path), file.body);
  }
  if (replaysFrom) await cp(replaysFrom, join(out, "studio", "replays"), { recursive: true });
  else if (generateReplays) {
    const { buildReplays } = await import("./build-pages-replays.mjs");
    await buildReplays({ out: join(out, "studio", "replays"), work: join(repo, ".verification", "pages", "replay-work") });
  }
  const demo = join(out, "demo");
  await mkdir(demo, { recursive: true });
  await mkdir(join(out, "studio/media"), { recursive: true });
  await writeFile(join(out, "studio/media/clips.json"), '{"clips":[]}\n');
  await writeFile(join(demo, "index.html"), '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=../#demo"><title>Junction v0.12</title><a href="../#demo">Open simulator</a>\n');
  await writeFile(join(out, ".nojekyll"), "");
  return (await readdir(out, { recursive: true })).sort();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const get = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const out = get("--out");
  if (!out) { console.error("usage: node scripts/build-pages.mjs --out <dir> [--web-core <dir>] [--replays <dir> | --generate-replays]"); process.exit(2); }
  const files = await buildPages({ out: resolve(out), webCore: get("--web-core"),
    replaysFrom: get("--replays") ? resolve(get("--replays")) : null, generateReplays: args.includes("--generate-replays") });
  console.log(files.join("\n"));
}
