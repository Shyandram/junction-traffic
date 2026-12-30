import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, existsSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { buildPages, INSTALL_URL } from "./build-pages.mjs";

// The folders these tests make go with them.
const made = [];
const folder = prefix => { made.push(mkdtempSync(join(tmpdir(), prefix))); return made.at(-1); };
after(() => { for (const path of made) rmSync(path, { recursive: true, force: true }); });
const site = async options => {
  const out = join(folder("pages-"), "site");
  const files = await buildPages({ out, ...options });
  return { out, files };
};

test("pages: landing page at the root, static Studio under studio/, redirect under demo/, no Jekyll", async () => {
  const { out, files } = await site();
  for (const name of ["index.html", "img/r7-TW-day.webp", ".nojekyll", "studio/index.html", "studio/js/main.js", "studio/sandbox/engine.js", "physics/weather.js", "library/index.js",
    "demo/index.html", "demo.mjs", "draw.mjs", "worker.mjs", "frames.mjs"]) assert.ok(files.includes(name), name);
  const landing = readFileSync(join(out, "index.html"), "utf8");
  assert.match(landing, /href="studio\/"/);
  assert.doesNotMatch(landing, /http-equiv="refresh"/, "the landing page is not the Studio redirect");
  for (const src of landing.matchAll(/src="([^"]+)"/g)) assert.ok(existsSync(join(out, src[1])), src[1]);
  assert.doesNotMatch(landing, /https?:\/\/(?!github\.com\/[A-Za-z0-9-]+\/junction-traffic|127\.0\.0\.1:4400\/)/, "no third-party requests or links");
  assert.ok(readFileSync(join(out,"demo/index.html"),"utf8").includes("../#demo"));
  assert.ok(!files.includes("demo/app.js"));
});

test("pages: the Studio page is marked static and knows where the install section is", async () => {
  const { out } = await site();
  const studio = readFileSync(join(out, "studio/index.html"), "utf8");
  assert.match(studio, /<html lang="en">/);
  assert.match(studio, /<meta name="junction-mode" content="static">/);
  assert.match(studio, new RegExp(`<meta name="junction-install-url" content="${INSTALL_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}">`));
  assert.doesNotMatch(studio, /junction-replays/, "no recordings, so no index is announced");
  // The landing page has the section the link points at, one level up from studio/.
  assert.equal(INSTALL_URL, "../#start");
  assert.match(readFileSync(join(out, "index.html"), "utf8"), /<section id="start"/);
  for (const href of studio.matchAll(/(?:href|src)="([^"#]+)"/g)) assert.ok(!/^(?:https?:)?\/\//.test(href[1]), `external reference ${href[1]}`);
  for (const css of studio.matchAll(/href="([^"]+\.css)"/g)) assert.ok(existsSync(join(out, "studio", css[1])), css[1]);
});

test("pages: every module and worker the static Studio loads is in the site", async () => {
  const { out } = await site();
  const seen = new Set();
  const queue = [join(out, "studio/js/main.js"), join(out, "studio/js/sources/sandbox-worker.js")];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    assert.ok(existsSync(file), `missing from the site: ${file.slice(out.length)}`);
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)["'](\.{1,2}\/[^"']+)["']|new URL\(\s*["'](\.{1,2}\/[^"']+)["']\s*,\s*import\.meta\.url/g)) {
      const target = resolve(dirname(file), match[1] ?? match[2]);
      if (target.endsWith(".js")) queue.push(target);
    }
  }
  assert.ok(seen.size > 100, `${seen.size} modules`);
});

test("pages: the site carries no local path, account name or address", async () => {
  const { out, files } = await site();
  // The account, host and folder names of the machine that builds the site are read at run time, so no private name or path is written in this file.
  const quote = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const own = [userInfo().username, hostname(), homedir(), resolve(dirname(fileURLToPath(import.meta.url)), "..")].filter(name => name.length > 3).map(quote);
  const bad = new RegExp(`${own.join("|")}|[\\w.+-]+@[\\w-]+\\.[a-z]{2,}`, "i");
  for (const name of files) {
    if (!/\.(?:html|m?js|css|json|md)$/.test(name) || !statSync(join(out, name)).isFile()) continue;
    assert.doesNotMatch(readFileSync(join(out, name), "utf8"), bad, name);
  }
});

test("pages: a replays folder is copied into studio/replays and announced", async () => {
  const replays = folder("replays-");
  mkdirSync(replays, { recursive: true });
  writeFileSync(join(replays, "index.json"), JSON.stringify({ replays: [{ id: "a", title: "A", summary: "a", group: "g", file: "a.jsonl" }] }));
  writeFileSync(join(replays, "a.jsonl"), '{"type":"scene"}\n');
  const { out, files } = await site({ replaysFrom: replays });
  assert.ok(files.includes("studio/replays/index.json") && files.includes("studio/replays/a.jsonl"));
  assert.match(readFileSync(join(out, "studio/index.html"), "utf8"), /<meta name="junction-replays" content="replays\/index\.json">/);
});


test("pages: only the browser engine assets are copied, with no archived videos", async () => {
  const webCore = folder("core-");
  const names = ["engine.mjs","baseline.json","inputs.json","junction_core_cli.wasm","notices.txt"];
  for (const name of [...names,"extra"]) writeFileSync(join(webCore,name),"fixture");
  const {files,out} = await site({webCore});
  assert.deepEqual(files.filter(f=>f.startsWith("core/")),names.map(f=>"core/"+f).sort());
  assert.ok(!files.some(f=>f.startsWith("media/")));
  assert.deepEqual(JSON.parse(readFileSync(join(out,"studio/media/clips.json"))).clips,[]);
});

test("pages: a plain static Studio export carries the clips beside its own clips.json", async () => {
  const { staticStudioFiles } = await import("./static-studio-files.mjs");
  const files = await staticStudioFiles();
  const paths = files.map(file => file.path);
  for (const id of ["explain-pipeline", "explain-scales", "real-place", "draw-road", "region-select"]) for (const extension of ["webm", "mp4", "jpg"]) assert.ok(paths.includes(`studio/media/${id}.${extension}`), `${id}.${extension}`);
  const list = JSON.parse(files.find(file => file.path === "studio/media/clips.json").body.toString("utf8")).clips;
  for (const clip of list) assert.ok(paths.includes(`studio/${clip.file}`) && paths.includes(`studio/${clip.poster}`) && paths.includes(`studio/${clip.mp4}`), clip.id);
});

test("pages: both languages share the same sections, media and public benchmark limits", async () => {
  const { out, files } = await site();
  const signatures = [];
  for (const [name, lang, other, warning] of [
    ["zh-TW.html", "zh-Hant", "./", "合成路口"],
    ["index.html", "en", "zh-TW.html", "synthetic"],
  ]) {
    const html = readFileSync(join(out, name), "utf8");
    assert.ok(html.includes('<html lang="' + lang + '">'));
    assert.ok(html.includes('id="language" href="' + other + '"'));
    assert.ok(html.includes('href="site.css"') && files.includes("site.css"));
    assert.ok(html.includes('id="benchmarks"') && html.includes(warning));
    assert.ok(html.includes("public_exam.py --seed 1"));
    assert.ok(html.includes(lang === "en" ? "/main/README.md" : "/main/README.zh-TW.md"));
    assert.ok(html.includes("img/r7-TW-day.webp") && html.includes("v0.12"));
    for (const [, path] of html.matchAll(/(?:src|poster)="([^"]+)"/g)) assert.ok(files.includes(path), path);
    for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(html.includes('id="' + id + '"'), id);
    signatures.push([...html.matchAll(/(?:<section id|src|poster)="([^"]+)"/g)].map(m => m[1]));
  }
  assert.deepEqual(signatures[0], signatures[1]);
});
