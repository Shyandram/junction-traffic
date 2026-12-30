import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, existsSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { addDemoBar, buildPages, DEMO_FILES, INSTALL_URL } from "./build-pages.mjs";

// The folders these tests make go with them.
const made = [];
const folder = prefix => { made.push(mkdtempSync(join(tmpdir(), prefix))); return made.at(-1); };
after(() => { for (const path of made) rmSync(path, { recursive: true, force: true }); });
const site = async options => {
  const out = join(folder("pages-"), "site");
  const files = await buildPages({ out, ...options });
  return { out, files };
};

test("pages: the demo bar goes right after <body> and needs exactly one", () => {
  assert.equal(addDemoBar("<html><body>x</body>").indexOf("回到 Junction 首頁") > 0, true);
  assert.throws(() => addDemoBar("<html>no body</html>"), /exactly one/);
});

test("pages: landing page at the root, static Studio under studio/, frozen demo under demo/, no Jekyll", async () => {
  const { out, files } = await site();
  for (const name of ["index.html", "img/replay.webp", ".nojekyll", "studio/index.html", "studio/js/main.js", "studio/sandbox/engine.js", "physics/weather.js", "library/index.js",
    ...DEMO_FILES.map(f => `demo/${f}`)]) assert.ok(files.includes(name), name);
  const landing = readFileSync(join(out, "index.html"), "utf8");
  assert.match(landing, /href="studio\/"/);
  assert.match(landing, /href="demo\/"/, "the old demo stays as a smaller link");
  assert.match(landing, /在瀏覽器開 Studio/);
  assert.doesNotMatch(landing, /http-equiv="refresh"/, "the landing page is not the Studio redirect");
  for (const src of landing.matchAll(/src="([^"]+)"/g)) assert.ok(existsSync(join(out, src[1])), src[1]);
  assert.doesNotMatch(landing, /https?:\/\/(?!github\.com\/[A-Za-z0-9-]+\/junction-traffic|127\.0\.0\.1:4400\/)/, "no third-party requests or links");
  assert.match(readFileSync(join(out, "demo/index.html"), "utf8"), /<body>\n<div[^>]*>這是早期 JavaScript 引擎/);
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
    if (!/\.(?:html|js|css|json|md)$/.test(name) || !statSync(join(out, name)).isFile()) continue;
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

test("pages: the five public clips are on the landing page and in the Studio's how-to list, with every file in the site once", async () => {
  const { out, files } = await site();
  const landing = readFileSync(join(out, "index.html"), "utf8");
  const picks = ["explain-pipeline", "explain-scales", "real-place", "draw-road", "region-select"];
  for (const id of picks) {
    for (const extension of ["webm", "mp4", "jpg"]) assert.ok(files.includes(`media/${id}.${extension}`), `${id}.${extension}`);
    assert.match(landing, new RegExp(`<source src="media/${id}\\.webm" type="video/webm"><source src="media/${id}\\.mp4" type="video/mp4">`));
    assert.match(landing, new RegExp(`poster="media/${id}\\.jpg"`));
  }
  assert.equal([...landing.matchAll(/<video\b/g)].length, 5 + 2, "five how-to clips and the two CARLA clips");
  for (const video of landing.matchAll(/<video\b[^>]*>/g)) {
    assert.match(video[0], /\bcontrols\b/);
    assert.match(video[0], /\bmuted\b/);
    assert.match(video[0], /\bplaysinline\b/);
    assert.match(video[0], /preload="none"/);
    assert.doesNotMatch(video[0], /autoplay|loop/);
  }
  // The scales clip's caption keeps the two honest statements.
  assert.match(landing, /中觀和微觀視窗的連接這一版沒有做成/);
  assert.match(landing, /沒有任何一項經過現場校準/);
  assert.ok(!files.some(name => /^media\/(?:custom-traffic|replay-inspector|lab-sweep)\./.test(name)), "only the public picks");
  // The Studio list points at the one copy, one level up, and every path in it exists.
  const list = JSON.parse(readFileSync(join(out, "studio/media/clips.json"), "utf8")).clips;
  assert.deepEqual(list.map(clip => clip.id), picks, "the Studio's list does not carry the CARLA clips");
  for (const clip of list) for (const key of ["file", "mp4", "poster"]) {
    assert.match(clip[key], /^\.\.\/media\//);
    assert.ok(existsSync(join(out, "studio", clip[key])), clip[key]);
  }
  assert.ok(!files.some(name => name.startsWith("studio/media/") && name !== "studio/media/clips.json"), "no second copy of the clips");
});

test("pages: the CARLA clips are in the site once, on the landing page with the one-way sentence and the licence credit, and nowhere else", async () => {
  const { out, files } = await site();
  const landing = readFileSync(join(out, "index.html"), "utf8");
  const carla = JSON.parse(readFileSync(new URL("../studio/media/clips.json", import.meta.url), "utf8")).clips.filter(clip => clip.group === "carla" && clip.public === true);
  assert.ok(carla.length >= 2 && carla.length <= 3, `${carla.length} public CARLA clips`);
  for (const clip of carla) {
    for (const extension of ["webm", "mp4", "jpg"]) assert.ok(files.includes(`media/${clip.id}.${extension}`), `${clip.id}.${extension}`);
    assert.match(landing, new RegExp(`<source src="media/${clip.id}\\.webm" type="video/webm"><source src="media/${clip.id}\\.mp4" type="video/mp4">`));
    assert.match(landing, new RegExp(`poster="media/${clip.id}\\.jpg"`));
    assert.ok(!files.some(name => name.startsWith("studio/media/") && name.includes(clip.id)), `${clip.id} is not copied into studio/media`);
    assert.ok(clip.seconds <= 30, `${clip.id}: ${clip.seconds} s`);
    for (const extension of ["webm", "mp4"]) assert.ok(statSync(join(out, "media", `${clip.id}.${extension}`)).size <= 4 * 1024 * 1024, `${clip.id}.${extension} is over 4 MB`);
  }
  assert.match(landing, /Junction 的軌跡在 CARLA 0\.9\.15 裡重播：單向、離線，CARLA 不會回頭影響 Junction/);
  assert.match(landing, /MIT 授權/);
  assert.match(landing, /CC-BY 授權/);
  assert.match(landing, /沒有在畫面上疊任何浮水印/);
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
    ["index.html", "zh-Hant", "en.html", "九題供開發使用"],
    ["en.html", "en", "index.html", "nine development examples"],
  ]) {
    const html = readFileSync(join(out, name), "utf8");
    assert.ok(html.includes('<html lang="' + lang + '">'));
    assert.ok(html.includes('class="language" href="' + other + '"'));
    assert.ok(html.includes('href="site.css"') && files.includes("site.css"));
    assert.ok(html.includes('id="benchmarks"') && html.includes(warning));
    assert.ok(html.includes("public_exam.py --seed 1"));
    assert.ok(html.includes(lang === "en" ? "/main/README.md" : "/main/README.zh-TW.md"));
    assert.ok(html.includes("img/r7-TW-day.webp") && html.includes("R7 C++"));
    assert.match(html, /<details><summary>[^<]+CARLA[\s\S]+?carla-signal-junction[\s\S]+?<\/details>/);
    assert.ok(html.includes("CARLA") && html.includes("© CARLA team"));
    for (const [, path] of html.matchAll(/(?:src|poster)="([^"]+)"/g)) assert.ok(files.includes(path), path);
    for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(html.includes('id="' + id + '"'), id);
    signatures.push([...html.matchAll(/(?:<section id|src|poster)="([^"]+)"/g)].map(m => m[1]));
  }
  assert.deepEqual(signatures[0], signatures[1]);
});
