#!/usr/bin/env node
// Browser check of the built Pages site (node scripts/build-pages.mjs --out <dir> [--replays <dir>]): serves it from a plain HTTP server,
// drives headless Chromium over CDP, and checks that a visitor can go from the landing page into the static Studio, run a JavaScript
// sandbox scene, open C++ core recordings (one with a collision and its mechanics charts) and open the example map, with
//   - no console error and no exception,
//   - no request to /studio-api or /core, and none blocked by the page's own guard (window.__junctionStaticBlocked),
//   - no request to any host but the one serving the site.
// With --sandbox-only the site must omit recordings. The default still requires both recording checks.
// Usage: node scripts/pages-site-smoke.mjs --site <dir> [--sandbox-only] [--port 4961] [--shots <dir>] [chrome executable]
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

import { spawnGuarded, stopGuarded } from "./guarded-spawn.mjs";

const { values: args, positionals } = parseArgs({ allowPositionals: true, options: { site: { type: "string" }, port: { type: "string", default: "4961" }, shots: { type: "string" }, "sandbox-only": { type: "boolean" } } });
assert.ok(args.site, "usage: node scripts/pages-site-smoke.mjs --site <dir> [--sandbox-only] [--port 4961] [--shots <dir>] [chrome executable]");
const site = resolve(args.site);
const sandboxOnly = args["sandbox-only"] ?? false;
const port = Number(args.port);
const origin = `http://127.0.0.1:${port}`;
if (args.shots) await mkdir(resolve(args.shots), { recursive: true });

async function findChrome() {
  if (positionals[0]) return resolve(positionals[0]);
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), ".cache", "ms-playwright");
  const folders = (await readdir(cache).catch(() => [])).sort().reverse();
  const found = [process.env.CHROME,
    ...folders.filter(name => name.startsWith("chromium_headless_shell-")).map(name => join(cache, name, "chrome-headless-shell-linux64", "chrome-headless-shell")),
    "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter(Boolean).find(path => existsSync(path));
  assert.ok(found, "Chrome was not found. Pass its path or set CHROME.");
  return found;
}

const children = [];
const consoleErrors = [], exceptions = [], requests = [], badResponses = [];
let socket, commandId = 0;
const serverCall = url => /\/studio-api\/|\/core(?:\/|$)/u.test(new URL(url).pathname);
const pending = new Map();
const send = (method, params = {}) => new Promise((resolveCommand, reject) => {
  const id = ++commandId;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${method}`)); }, 20_000);
  pending.set(id, { resolve: value => { clearTimeout(timer); resolveCommand(value); }, reject });
  socket.send(JSON.stringify({ id, method, params }));
});
async function evaluate(fn, ...fnArgs) {
  const result = await send("Runtime.evaluate", { expression: `(${fn.toString()})(...${JSON.stringify(fnArgs)})`, awaitPromise: true, returnByValue: true, userGesture: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}
async function until(check, label, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}
const click = selector => evaluate(selector => {
  const element = document.querySelector(selector);
  if (!element || element.disabled || !element.getClientRects().length) throw new Error(`Unavailable control: ${selector}`);
  element.click();
}, selector);
const text = selector => evaluate(selector => document.querySelector(selector)?.textContent ?? null, selector);
async function shot(name) {
  if (!args.shots) return null;
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const path = join(resolve(args.shots), name);
  await writeFile(path, Buffer.from(data, "base64"));
  return path;
}
async function navigate(url, ready) {
  await send("Page.navigate", { url });
  await until(() => evaluate(ready), `${url} ready`);
}
const results = [];
const step = (name, detail = {}) => { results.push({ name, ...detail }); console.log(`ok  ${name}${Object.keys(detail).length ? ` ${JSON.stringify(detail)}` : ""}`); };

async function checkRecordings() {
  // 4. A recording without a collision: full replay with timeline and inspector.
  async function openRecordingFromHome(id) {
    await click("#homeButton");
    await until(() => evaluate(() => !document.querySelector("#homeStart").hidden && document.querySelectorAll("#homeRecordings button").length > 0), "start page");
    await evaluate(id => document.querySelector(`#homeRecordings button[data-recording="${id}"]`).click(), id);
    await until(() => evaluate(() => document.querySelector("#sourceKind").textContent === "C++ replay" && !document.querySelector("#loadProgress").textContent.includes("Reading")), `${id} loaded`);
    await until(() => evaluate(() => /\d+ frames/u.test(document.querySelector("#loadProgress").textContent)), `${id} frames`);
  }
  await openRecordingFromHome("signal-junction-mixed");
  await until(() => evaluate(() => /Vehicles [1-9]/.test(document.querySelector("#statusText").textContent)), "mixed traffic visible");
  const recordingNote = await text(".static-note");
  assert.match(recordingNote, /C\+\+ recording \(read-only\)/u);
  assert.match(await text("#sourceName"), /C\+\+ recording \(read-only\)/u);
  const r0 = await text("#timeLabel");
  await until(async () => (await text("#timeLabel")) !== r0, "recording plays", 20_000);
  await click('[data-camera="top"]');
  const events = await evaluate(() => document.querySelectorAll("#eventList li").length);
  await delay(1500);
  await shot("4-recording-junction.png");
  step("a C++ recording opens with timeline, camera modes and events", { events });

  // 5. A recording with a collision, and its mechanics charts.
  await openRecordingFromHome("pedestrian-collision");
  // Wait until the button can actually be pressed: it un-hides as soon as the recording is chosen, before its toolbar is laid out.
  await until(() => evaluate(() => { const b = document.querySelector("#mechanicsButton"); return Boolean(b && !b.hidden && !b.disabled && b.getClientRects().length); }), "mechanics button");
  await click("#mechanicsButton");
  await until(() => evaluate(() => !document.querySelector("#mechanicsCharts").hidden && document.querySelectorAll("#mechanicsCharts svg").length > 0), "mechanics charts", 40_000);
  const mechanics = await evaluate(() => ({ svgs: document.querySelectorAll("#mechanicsCharts svg").length, contact: document.querySelector(".mech-contact")?.textContent ?? "",
    people: document.querySelector("#mechanicsCharts")?.textContent.includes("Pedestrian") }));
  assert.ok(mechanics.svgs >= 3, JSON.stringify(mechanics));
  assert.match(mechanics.contact, /Contact 1/u);
  assert.ok(mechanics.people, "pedestrian measurements are labelled in English");
  assert.doesNotMatch(await evaluate(() => document.querySelector("#mechanicsCharts").innerText), /[一-鿿]/u);
  await shot("5-mechanics.png");
  await click("#mechanicsCharts .exr-close");
  // Jump to the impact from the event list: the camera frames it.
  await evaluate(() => [...document.querySelectorAll("#eventList .event-row")].find(item => item.textContent.toLowerCase().includes("impact"))?.click());
  await delay(2500);
  await shot("5b-collision-3d.png");
  step("a collision recording opens its mechanics charts", mechanics);
}

let python, browser, profile;
try {
  python = spawnGuarded("python3", ["-m", "http.server", String(port), "--bind", "127.0.0.1", "--directory", site], { stdio: "ignore" });
  children.push(python);
  await until(() => fetch(`${origin}/`).then(response => response.ok, () => false), "site server");
  const index = await fetch(`${origin}/studio/replays/index.json`);
  assert.equal(index.status, sandboxOnly ? 404 : 200, sandboxOnly ? "unexpected recording index" : "recording index missing (use --sandbox-only for a build without replays)");
  const recordings = sandboxOnly ? { replays: [] } : await index.json();

  profile = await mkdtemp(join(tmpdir(), "pages-smoke-"));
  const chrome = await findChrome();
  browser = spawnGuarded(chrome, ["--headless=new", "--no-first-run", "--disable-background-networking", "--disable-sync", "--disable-default-apps", "--disable-extensions",
    "--disable-component-update", "--no-proxy-server", "--password-store=basic", "--use-mock-keychain", "--no-sandbox",
    // Any host but the site's own does not resolve: a third-party request would fail loudly and be listed.
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
    "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--window-size=1440,1000", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
  children.push(browser);
  const debugPort = await until(() => readFile(join(profile, "DevToolsActivePort"), "utf8").then(info => info.split(/\r?\n/)[0]).catch(() => null), "Chrome DevTools");
  const tabs = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  socket = new WebSocket(tabs.find(tab => tab.type === "page").webSocketDebuggerUrl);
  await once(socket, "open");
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Runtime.consoleAPICalled" && ["error", "assert"].includes(message.params.type)) consoleErrors.push(message.params.args.map(arg => arg.value ?? arg.description).join(" "));
    if (message.method === "Log.entryAdded" && message.params.entry.level === "error") consoleErrors.push(`${message.params.entry.source}: ${message.params.entry.text} ${message.params.entry.url ?? ""}`.trim());
    if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    if (message.method === "Network.requestWillBeSent") requests.push(message.params.request.url);
    if (message.method === "Network.responseReceived" && message.params.response.status >= 400) badResponses.push(`${message.params.response.status} ${message.params.response.url}`);
    if (message.method === "Network.loadingFailed" && !message.params.canceled) badResponses.push(`failed ${message.params.errorText} ${message.params.requestId}`);
    const waiting = pending.get(message.id);
    if (!waiting) return;
    pending.delete(message.id);
    if (message.error) waiting.reject(new Error(message.error.message)); else waiting.resolve(message.result);
  });
  for (const domain of ["Runtime", "Page", "Log", "Network"]) await send(`${domain}.enable`);
  // Workers report their own errors and requests as attached targets.
  await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }).catch(() => {});

  // 1. Landing page, then the hero button into the Studio.
  await navigate(`${origin}/`, () => document.readyState === "complete" && Boolean(document.querySelector("h1")));
  const hero = await evaluate(() => [...document.querySelectorAll("a.btn")].map(link => ({ text: link.textContent.trim(), href: link.getAttribute("href") })));
  assert.ok(hero.some(link => link.href === "studio/" && link.text.includes("在瀏覽器開 Studio")), JSON.stringify(hero));
  assert.ok(await evaluate(() => [...document.querySelectorAll("a")].some(link => link.getAttribute("href") === "demo/" && link.textContent.includes("簡易示範"))), "the old demo stays as a smaller link");
  // The how-to section: five clips, posters loaded, nothing plays by itself, and a clip plays when asked.
  const clips = await evaluate(async () => {
    const videos = [...document.querySelectorAll("#howto video")];
    const posters = await Promise.all(videos.map(video => new Promise(resolve => { const image = new Image(); image.onload = () => resolve(image.naturalWidth); image.onerror = () => resolve(0); image.src = video.poster; })));
    return { count: videos.length, posters, playing: videos.filter(video => !video.paused).length, preload: videos.map(video => video.preload) };
  });
  assert.equal(clips.count, 5);
  assert.ok(clips.posters.every(width => width > 0), JSON.stringify(clips));
  assert.equal(clips.playing, 0);
  assert.deepEqual(clips.preload, ["none", "none", "none", "none", "none"]);
  await evaluate(() => document.querySelector("#howto").scrollIntoView());
  await delay(600);
  await shot("1b-landing-howto.png");
  const played = await evaluate(async () => {
    const video = document.querySelector("#howto video");
    await video.play().catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 2500));
    return { time: video.currentTime, error: video.error?.message ?? null, source: video.currentSrc.split("/").pop() };
  });
  assert.ok(played.time > 0.5, JSON.stringify(played));
  step("landing page how-to clips: posters load, none autoplays, one plays", { ...played, posters: clips.posters.length });
  // The CARLA section: two clips rendered in CARLA, posters load, nothing plays by itself, and the one-way sentence is on the page.
  const carla = await evaluate(async () => {
    const videos = [...document.querySelectorAll("#carla video")];
    const posters = await Promise.all(videos.map(video => new Promise(resolve => { const image = new Image(); image.onload = () => resolve(image.naturalWidth); image.onerror = () => resolve(0); image.src = video.poster; })));
    return { count: videos.length, posters, playing: videos.filter(video => !video.paused).length, preload: videos.map(video => video.preload), autoplay: videos.some(video => video.autoplay),
      sentence: document.querySelector("#carla")?.textContent.includes("單向、離線，CARLA 不會回頭影響 Junction") ?? false };
  });
  assert.ok(carla.count >= 2 && carla.count <= 3, JSON.stringify(carla));
  assert.ok(carla.posters.every(width => width > 0), JSON.stringify(carla));
  assert.equal(carla.playing, 0);
  assert.equal(carla.autoplay, false);
  assert.ok(carla.preload.every(value => value === "none") && carla.sentence, JSON.stringify(carla));
  await evaluate(() => document.querySelector("#carla").scrollIntoView());
  await delay(600);
  await shot("1c-landing-carla.png");
  step("landing page CARLA section: posters load, none autoplays", carla);
  await evaluate(() => scrollTo(0, 0));
  await shot("1-landing.png");
  await evaluate(() => [...document.querySelectorAll("a.btn")].find(link => link.getAttribute("href") === "studio/").click());
  await until(() => evaluate(() => location.pathname === "/studio/" && document.querySelector("#hud")?.textContent.includes("fps")), "static Studio");
  step("landing page links into the static Studio", { recordings: recordings.replays.length });

  // 2. The start page: what is offered, what is explained.
  if (!sandboxOnly) await until(() => evaluate(() => document.querySelectorAll("#homeRecordings button").length > 0), "recordings listed on the start page");
  const home = await evaluate(() => ({
    status: document.querySelector("#serverStatus").textContent,
    banner: document.querySelector(".static-banner")?.textContent ?? "",
    world: document.querySelector('[data-home="world"]').textContent,
    worldLink: document.querySelector('[data-home="world"] a')?.getAttribute("href"),
    searchInput: Boolean(document.querySelector("#homeSearchInput")),
    places: [...document.querySelectorAll('[data-home="places"], #homePlaces')].every(node => node.hidden),
    recordings: document.querySelectorAll("#homeRecordings button").length,
    tabs: ["tab-core", "tab-compare", "tab-experiment"].map(id => document.getElementById(id).hidden),
    hidden: ["builderMode", "regionMode"].map(id => document.getElementById(id).hidden),
  }));
  assert.equal(await evaluate(() => document.documentElement.lang), "en");
  assert.match(home.status, /Web Studio/u);
  assert.match(home.banner, /local/i);
  assert.match(home.world, /local/i);
  assert.equal(home.worldLink, "../#start");
  assert.equal(home.searchInput, false, "no place search on the static start page");
  assert.ok(home.places, "no place cards (they open a map with tiles)");
  assert.equal(home.recordings, recordings.replays.length);
  assert.equal(await evaluate(() => document.querySelectorAll("#homeRecordings strong").length), home.recordings);
  assert.doesNotMatch(await evaluate(() => document.querySelector("#homeStart").innerText), /[一-鿿]/u);
  for (const width of [320, 390, 1440]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height: width < 500 ? 820 : 1000, mobile: false, deviceScaleFactor: 1 });
    await delay(350);
    const layout = await evaluate(() => {
      const home = document.querySelector("#homeStart");
      return { overflow: home.scrollWidth - home.clientWidth, visible: home.getBoundingClientRect().width > 0 };
    });
    assert.ok(layout.visible && layout.overflow <= 1, JSON.stringify({ width, layout }));
    await shot("studio-" + width + ".png");
  }
  await send("Emulation.clearDeviceMetricsOverride");
  assert.deepEqual(home.tabs, [true, true, true]);
  assert.deepEqual(home.hidden, [true, true]);
  const howto = await evaluate(async () => {
    document.querySelector("#homeHowtoBox").open = true;
    const cards = [...document.querySelectorAll("#homeHowto .howto-clip")];
    const loaded = await Promise.all(cards.map(card => { const image = card.querySelector("img"); return image ? (image.complete && image.naturalWidth > 0) || new Promise(resolve => { image.onload = () => resolve(true); image.onerror = () => resolve(false); }) : false; }));
    return { clips: cards.length, postersLoaded: loaded.every(Boolean), steps: document.querySelectorAll("#homeHowto .howto-steps li").length, stepsText: document.querySelector("#homeHowto .howto-steps").textContent };
  });
  assert.equal(howto.clips, 5);
  assert.ok(howto.postersLoaded, JSON.stringify(howto));
  assert.match(howto.stepsText, /local/i);
  await shot("2-home.png");
  step("start page explains the static site", { status: home.status, recordings: home.recordings });

  // 3. A JavaScript sandbox scene runs live.
  await click("#openSceneLibrary");
  await until(() => evaluate(() => document.querySelectorAll("#scenarioList .template-card").length > 0), "scene library");
  const library = await evaluate(() => ({ notice: document.querySelector(".library-notice")?.textContent ?? "", kinds: [...document.querySelectorAll("#scenarioList .case-kind")].map(node => node.textContent) }));
  assert.match(library.notice, /local/i);
  assert.ok(library.kinds.some(kind => kind.includes("JavaScript sandbox")), library.kinds.join("|"));
  await evaluate(() => document.querySelector('#scenarioList .card[data-id="junction"]').closest(".template-card").querySelector("button.primary").click());
  await until(() => evaluate(() => document.querySelector("#sourceKind").textContent === "JS sandbox"), "sandbox opened");
  const sandboxNote = await text(".static-note");
  assert.match(sandboxNote, /Legacy JavaScript engine/u);
  const t0 = await text("#timeLabel");
  await until(async () => (await text("#timeLabel")) !== t0, "sandbox time advances", 20_000);
  await delay(3000);
  const t1 = await text("#timeLabel");
  const gl = await evaluate(() => document.querySelector("#view").getContext("webgl2").getError());
  assert.equal(gl, 0);
  await shot("3-sandbox.png");
  step("JavaScript sandbox runs in the browser", { from: t0, to: t1 });

  if (!sandboxOnly) await checkRecordings();

  // 6. The example map (the only map): no tiles, no place search, recordings listed beside the sandbox scenes.
  await click('[data-tool="place"]');
  await click("#mapMode");
  await until(() => evaluate(() => !document.querySelector("#mapHome").hidden && document.querySelectorAll("#mapHome .map-list-items button").length > 0), "example map");
  const atlas = await evaluate(() => ({ items: document.querySelectorAll("#mapHome .map-list-items button").length, mode: document.querySelector("#mapHome").dataset.mode,
    switchHidden: document.querySelector("#mapSwitch").hidden, tiles: document.querySelectorAll("#mapHome img").length }));
  assert.equal(atlas.mode, "atlas");
  assert.equal(atlas.switchHidden, true);
  assert.equal(atlas.tiles, 0, "no tile images");
  assert.ok(atlas.items >= recordings.replays.length + 4, JSON.stringify(atlas));
  await delay(800);
  await shot("6-example-map.png");
  step("example map lists the available scenes without tiles", atlas);

  // 7. Nothing left the site, nothing failed.
  const blocked = await evaluate(() => globalThis.__junctionStaticBlocked ?? null);
  const serverCalls = requests.filter(serverCall);
  const foreign = requests.filter(url => ["http:", "https:", "ws:", "wss:"].includes(new URL(url).protocol) && new URL(url).origin !== origin);
  assert.deepEqual(serverCalls, [], "requests to the Studio server");
  assert.deepEqual(blocked, [], "requests the page's own guard had to block");
  assert.deepEqual(foreign, [], "requests to other hosts");
  assert.deepEqual(badResponses, [], "failed or 4xx/5xx requests");
  assert.deepEqual(exceptions, [], "browser exceptions");
  assert.deepEqual(consoleErrors, [], "console errors");
  step("no server request, no foreign request, no console error", { requests: requests.length });
  console.log(JSON.stringify({ ok: true, requests: requests.length, steps: results.length }));
} catch (error) {
  console.error(error.stack ?? error);
  console.error(JSON.stringify({ consoleErrors, exceptions, badResponses, serverCalls: requests.filter(serverCall) }));
  if (args.shots && socket?.readyState === 1) await shot("failure.png").catch(() => {});
  process.exitCode = 1;
} finally {
  socket?.close();
  for (const child of children) stopGuarded(child);
  if (profile) await rm(profile, { recursive: true, force: true });
}
