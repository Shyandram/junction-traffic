// Captures the real Studio screenshots that the how-to clips (and docs/studio-guide.md) use, plus the pixel rectangles of the
// controls to highlight. Output: <out>/<name>.png and <out>/shots.json (rectangles per shot, in 1280x720 page pixels).
//   node scripts/demo-manim/capture.mjs --out <dir> [--only start,place,custom,replay,region,builder,lab] [--port 4410] [--stub-port 4412]
//     [--network] [--overpass <snapshot.json>[,<more.json>]] [--place 倫敦]
// Only synthetic scenes and OpenStreetMap places are shown (the open-source rule): the start page and the world map are
// filtered to the OSM places that ship in the public export. Run under the heavy lock and thermal-run (see CLAUDE.md notes).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { launch, until } from "../demo-cdp.mjs";

const { values } = parseArgs({ options: { out: { type: "string" }, only: { type: "string" }, port: { type: "string", default: "4410" }, network: { type: "boolean" }, overpass: { type: "string" }, "stub-port": { type: "string", default: "4412" }, place: { type: "string", default: "倫敦 Bloomsbury" } } });
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
await mkdir(out, { recursive: true });
const only = new Set((values.only ?? "start,place,custom,replay,region,builder,lab").split(","));
const W = 1280, H = 720;
// The region download is always answered by a local stand-in from stored snapshots, never by the public Overpass servers.
const snapshots = values.overpass ?? ["osm", "surroundings"].map(name => `research/fixtures/place-oxford-the-plain/${name}.json`).join(",");
const { spawn } = await import("node:child_process");
const stub = spawn(process.execPath, [new URL("./overpass-stub.mjs", import.meta.url).pathname, snapshots, values["stub-port"]], { stdio: "ignore" });
const studioEnv = { JUNCTION_OVERPASS_URL: `http://127.0.0.1:${values["stub-port"]}/api/interpreter` };
await new Promise(done => setTimeout(done, 1500));
const b = await launch({ port: Number(values.port), width: W, height: H, network: Boolean(values.network), studioEnv });
const { evaluate, click, send, delay } = b;
let index = {};
try { index = JSON.parse(await readFile(join(out, "shots.json"), "utf8")); } catch { /* first run */ }

const OSM_PLACES = /牛津|倫敦|芝加哥/u; // the places whose data is OpenStreetMap only
async function shot(name, rectSelectors = {}) {
  await evaluate(() => document.activeElement?.blur?.()); // no stray focus ring in the picture
  // the clips are public: no run date or time in the header, no run file name anywhere
  await evaluate(() => {
    const name = document.querySelector("#sourceName");
    if (name) name.textContent = name.textContent.replace(/[（(]\d+\/\d+ \d+:\d+[）)]/u, "").replace(/・builder-[\w-]+/u, "").trim();
    // any "12/9 00:42" style run time in a list (the lab's experiment list shows one)
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (/\d{1,2}\/\d{1,2} \d{1,2}:\d{2}/u.test(node.nodeValue)) node.nodeValue = node.nodeValue.replace(/\s*[（(]?\d{1,2}\/\d{1,2} \d{1,2}:\d{2}[）)]?/gu, "");
    }
    for (const node of document.querySelectorAll('#homeRuns li, #runList .run-item, [data-home="runs"]')) node.style.display = "none";
  });
  const { data } = await send("Page.captureScreenshot", { format: "png" }, 150_000);
  await writeFile(join(out, `${name}.png`), Buffer.from(data, "base64"));
  const rects = {};
  for (const [key, selector] of Object.entries(rectSelectors)) rects[key] = await b.rect(selector);
  index[name] = { file: `${name}.png`, rects };
  await writeFile(join(out, "shots.json"), JSON.stringify(index, null, 2));
  console.log("shot", name);
}
const byText = (selector, text) => evaluate((selector, text) => {
  const node = [...document.querySelectorAll(selector)].find(item => item.textContent.trim() === text);
  if (!node) return false;
  node.click();
  return true;
}, selector, text);
const hideFieldPlaces = () => evaluate(allowed => {
  const keep = new RegExp(allowed, "u");
  for (const node of document.querySelectorAll("#homePlaces li, .map-list-items li")) if (!keep.test(node.textContent)) node.style.display = "none";
  for (const pin of document.querySelectorAll(".map-pin, .map-pin-slot, .map-pin-district")) {
    const label = `${pin.getAttribute("aria-label") ?? ""}${pin.textContent}`;
    if (!keep.test(label)) pin.style.display = "none";
  }
}, OSM_PLACES.source);
const scrub = seconds => evaluate(seconds => {
  const scrubber = document.querySelector("#scrubber");
  scrubber.value = String(seconds);
  scrubber.dispatchEvent(new Event("input", { bubbles: true }));
  scrubber.dispatchEvent(new Event("change", { bubbles: true }));
}, seconds);
const dismissHelp = () => evaluate(() => document.querySelector("#helpDismiss")?.click());
// Software rendering on a loaded host is slow: every wait counts drawn frames, not seconds.
const frames = async (n = 3) => {
  await evaluate(n => { globalThis.__frames = 0; const step = () => { if (++globalThis.__frames < n) requestAnimationFrame(step); }; requestAnimationFrame(step); }, n);
  await until(() => evaluate(n => globalThis.__frames >= n, n), "frames", 300_000);
};
// The realistic picture (textures, meshes, buildings) and everything it has to load.
const real = async () => {
  await evaluate(() => document.querySelector('[data-look] [data-value="real"]').click());
  await frames(3);
  await until(() => evaluate(() => document.querySelector("#lookLoading").hidden), "realistic picture loaded", 900_000);
  await frames(3);
};
const look = async camera => {
  await evaluate(camera => { const view = globalThis.junctionStudioProbe.camera(); view.setMode("orbit"); Object.assign(view, camera); }, camera);
  await frames(3);
};
// Street cameras of the places (the daytime form of the presets the picture work was judged with).
const STREET = {
  s1: { target: [9.08, 28.22, 1.2], distance: 30, yaw: 3.82, pitch: 0.135 },
  s2: { target: [12.03, -53.84, 1.2], distance: 30, yaw: 2.23, pitch: 0.135 },
};
const simple = async () => {
  await evaluate(() => document.querySelector('[data-look] [data-value="simple"]').click());
  await frames(2);
};
// The moment with the most road users moving in the picture and no accident so far: a still stands for the whole step.
const busiest = async (target, radius = 45, times = Array.from({ length: 35 }, (_, i) => 80 + i * 20)) => {
  let best = null;
  await simple(); // searching in the simple picture: the realistic one takes many seconds a frame without a graphics card
  for (const t of times) {
    await scrub(t);
    await frames(1);
    const row = await evaluate((target, radius) => {
      const view = document.querySelector("#view").getBoundingClientRect();
      const near = globalThis.junctionStudioProbe.agents().filter(a => {
        if (!a.position_m || Math.hypot(a.position_m[0] - target[0], a.position_m[1] - target[1]) >= radius) return false;
        const q = globalThis.junctionStudioProbe.project([a.position_m[0], a.position_m[1], 0.8]);
        return q && q[0] > view.width * 0.1 && q[0] < view.width * 0.9 && q[1] > view.height * 0.2 && q[1] < view.height * 0.8;
      });
      const cars = near.filter(a => !/pedestrian/u.test(a.type ?? ""));
      return { moving: cars.filter(a => (a.speed ?? 0) > 2).length, cars: cars.length, near: near.length, accidents: Number(/事故 (\d+)/u.exec(document.querySelector("#statusText").textContent)?.[1] ?? 0) };
    }, target, radius);
    const score = row.accidents ? -1 : row.moving * 4 + row.cars + row.near;
    if (!best || score > best.score) best = { t, score, ...row };
  }
  console.log("moment", JSON.stringify(best));
  await real();
  await scrub(best.t);
  await frames(3);
  return best;
};
const rectOf = (selector, text) => evaluate((selector, text) => {
  const node = [...document.querySelectorAll(selector)].find(item => item.textContent.trim() === text);
  const box = node?.getBoundingClientRect();
  return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
}, selector, text);
const closeCard = () => evaluate(() => document.querySelector("#selectionCard:not([hidden]) #selectionClose")?.click());
const screenPoint = point => evaluate(point => {
  const q = globalThis.junctionStudioProbe.project(point), view = document.querySelector("#view").getBoundingClientRect();
  return q ? [q[0] + view.x, q[1] + view.y] : null;
}, point);
// Click road users or lanes near the middle of the picture until the floating card holds the wanted button (or its title matches).
const pickAt = async (points, wanted) => {
  const view = await b.rect("#view");
  const middle = [view.x + view.width * 0.45, view.y + view.height * 0.5];
  const screen = [];
  for (const point of points) {
    const p = await screenPoint(point);
    // clear of the toolbar below, the header above and the place the card takes on the right
    if (p && p[0] > view.x + view.width * 0.08 && p[0] < view.x + view.width * 0.68 && p[1] > view.y + view.height * 0.18 && p[1] < view.y + view.height * 0.72) screen.push(p);
  }
  screen.sort((x, y) => Math.hypot(x[0] - middle[0], x[1] - middle[1]) - Math.hypot(y[0] - middle[0], y[1] - middle[1]));
  for (const p of screen.slice(0, 12)) {
    await closeCard();
    await frames(2);
    await b.pointer(p[0], p[1]);
    await frames(2);
    const text = await evaluate(() => document.querySelector("#selectionCard:not([hidden])")?.innerText.replace(/\n+/g, " | ") ?? "");
    console.log("card at", p.map(Math.round).join(","), text.slice(0, 120));
    if (new RegExp(wanted, "u").test(text)) return p;
  }
  return null;
};
const vehiclePoints = () => evaluate(() => globalThis.junctionStudioProbe.agents().filter(a => a.position_m && /car|taxi|van|bus|truck/u.test(a.type ?? "")).map(a => [a.position_m[0], a.position_m[1], 0.8]));
const lanePoints = () => evaluate(() => globalThis.junctionStudioProbe.lanes().filter(line => line.length > 1 && Math.hypot(line.at(-1)[0] - line[0][0], line.at(-1)[1] - line[0][1]) > 30)
  .flatMap(line => [0.3, 0.5, 0.7].map(share => { const i = Math.floor((line.length - 1) * share); return [(line[i][0] + line[i + 1][0]) / 2, (line[i][1] + line[i + 1][1]) / 2, 0]; })));
const isReplay = () => evaluate(() => document.querySelector("#sourceKind")?.textContent === "重播" && document.querySelector("#timeLabel").textContent.includes("/")
  && document.querySelector("#emptyState").hidden && globalThis.junctionStudioProbe.lanes().length > 0);
// The run of a place made by the "place" step, from the start page's recent runs.
const openSavedRun = async () => {
  await until(() => evaluate(() => document.querySelector("[data-run-name]")), "a saved run", 60_000);
  const names = await evaluate(() => [...document.querySelectorAll("[data-run-name]")].map(node => node.dataset.runName).filter(name => name.endsWith("site.jsonl")));
  for (const name of names) {
    await b.goto();
    await until(() => evaluate(name => Boolean(document.querySelector(`[data-run-name="${name}"]`)), name), "listed", 60_000);
    await evaluate(name => document.querySelector(`[data-run-name="${name}"]`).click(), name);
    await until(isReplay, "replay", 600_000);
    const found = await evaluate(() => `${document.querySelector("#sourceName").textContent} | ${document.querySelector("#timeLabel").textContent}`);
    console.log("run", name, found);
    if (found.includes("51.524") && found.includes("/ 780.0")) return; // the run of the place, with its own traffic
  }
  throw new Error("no saved run of the place");
};
const openPlacePreview = async name => {
  await b.goto(); // the start page again, whatever was open
  await delay(2000);
  await click("#openWorld");
  await until(() => evaluate(() => document.querySelectorAll(".map-list-items li").length > 2), "place list", 60_000);
  await delay(2500);
  await hideFieldPlaces();
  await evaluate(name => [...document.querySelectorAll(".map-list-items li button")].find(node => node.textContent.includes(name)).click(), name);
  await delay(2500);
  await hideFieldPlaces();
  await evaluate(() => [...document.querySelectorAll(".map-sheet button")].find(item => item.textContent.trim() === "開啟").click());
  await until(() => evaluate(() => !document.querySelector("#sitePreviewDock").hidden && !document.querySelector("[data-preview-run]").disabled), "preview ready", 300_000);
  await delay(800);
};

// The bottom toolbar opens one tray at a time; the start page has no toolbar, its library button brings the workbench up.
const openTool = async name => {
  if (await evaluate(() => document.body.classList.contains("is-start"))) await click("#openSceneLibrary");
  if (await evaluate(name => document.querySelector(`#toolNav [data-tool="${name}"]`).getAttribute("aria-expanded") !== "true", name)) await click(`#toolNav [data-tool="${name}"]`);
};
const pause = () => evaluate(() => { const play = document.querySelector("#playButton"); if (play.getAttribute("aria-label") === "暫停") play.click(); });

try {
  await b.goto();
  await evaluate(() => { localStorage.clear(); });
  await b.goto();

  if (only.has("start")) {
    await shot("01-home", { openAtlas: "#openAtlas", search: "#homeSearchInput", worldMap: "#openWorld", howto: "#homeHowtoBox", cards: ".home-cards", builder: "#homeBuilder" });
    await click("#openAtlas");
    await until(() => evaluate(() => document.querySelectorAll("#mapHome .map-list-items button, #mapHome button").length > 8), "atlas list");
    await delay(800);
    await shot("02-atlas", { list: ".map-list", search: "#mapSearch" });
    await evaluate(() => { const node = [...document.querySelectorAll("#mapHome button")].find(item => item.textContent.trim() === "十字號誌路口"); node.scrollIntoView({ block: "center" }); });
    await shot("02b-atlas-pick", { item: "#mapHome button:is(.map-list-item, [data-example]), .map-list-items button" });
  }

  if (only.has("place")) {
    await click("#homeButton").catch(() => {});
    await delay(500);
    await click("#openWorld");
    await until(() => evaluate(() => document.querySelectorAll(".map-list-items li").length > 2), "place list", 60_000);
    await delay(2500);
    await hideFieldPlaces();
    await evaluate(name => [...document.querySelectorAll(".map-list-items li button")].find(node => node.textContent.includes(name)).scrollIntoView({ block: "center" }), values.place);
    await delay(500);
    await shot("04-world", { list: ".map-list", search: "#mapSearch" });
    index["04-world"].rects.place = await evaluate(name => {
      const box = [...document.querySelectorAll(".map-list-items li button")].find(node => node.textContent.includes(name)).getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    }, values.place);
    await evaluate(name => [...document.querySelectorAll(".map-list-items li button")].find(node => node.textContent.includes(name)).click(), values.place);
    await delay(2500);
    await hideFieldPlaces();
    await shot("05-sheet", { open: ".map-sheet button:not(.map-sheet-close)", sheet: ".map-sheet" });
    await evaluate(() => [...document.querySelectorAll(".map-sheet button")].find(item => item.textContent.trim() === "開啟").click());
    await until(() => evaluate(() => !document.querySelector("#sitePreviewDock").hidden && !document.querySelector("[data-preview-run]").disabled), "preview ready", 300_000);
    await delay(800);
    await shot("06-preview", { run: "[data-preview-run]", next: ".site-preview-next", canvas: ".site-preview-map" });
    index["06-preview"].rects.adjust = await evaluate(() => {
      const box = [...document.querySelectorAll("#sitePreviewDock button")].find(item => /調整/.test(item.textContent))?.getBoundingClientRect();
      return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
    });
    await click("[data-preview-run]");
    await until(isReplay, "replay opened", 900_000);
    await dismissHelp();
    await pause();
    await look(STREET.s1);
    await busiest(STREET.s1.target);
    await shot("09-replay", { canvas: "#view", scrubber: "#scrubber", play: "#playButton", rate: "#rateSelect", markers: "#timelineMarkers", time: "#timeLabel", camera: ".camera-bar" });
    // close a lane from this moment: the lane of the street in the picture, looked at from above so that it stays clear of its card
    const spot = (await lanePoints()).sort((x, y) => Math.hypot(x[0] - STREET.s1.target[0], x[1] - STREET.s1.target[1]) - Math.hypot(y[0] - STREET.s1.target[0], y[1] - STREET.s1.target[1]))[0];
    await look({ target: spot, distance: 50, yaw: STREET.s1.yaw, pitch: 0.75 });
    const lane = await pickAt([spot, ...await lanePoints()], "從這一刻封閉");
    console.log("lane", lane);
    if (lane) {
      await shot("09b-lane", { card: "#selectionCard" });
      index["09b-lane"].rects.close = await rectOf("#selectionCard button", "從這一刻封閉");
      index["09b-lane"].pick = lane;
      await evaluate(() => [...document.querySelectorAll("#selectionCard button")].find(x => x.textContent === "從這一刻封閉").click());
      await until(() => evaluate(() => document.querySelector("#sourceKind").textContent === "接續模擬"), "carried on", 900_000);
      await click("#playButton");
      await delay(25_000);
      await pause();
      await frames(4);
      await shot("09c-closed", { card: "#selectionCard", time: "#timeLabel" });
      index["09c-closed"].rects.reopen = await rectOf("#selectionCard button", "重新開放車道");
      await writeFile(join(out, "shots.json"), JSON.stringify(index, null, 2));
    }
    await evaluate(() => [...document.querySelectorAll("#selectionCard button")].find(x => x.textContent === "回到原本的重播")?.click());
  }

  if (only.has("replay")) {
    await openSavedRun();
    await dismissHelp();
    await closeCard();
    await pause();
    await look({ ...STREET.s1, distance: 42, pitch: 0.32 });
    await busiest(STREET.s1.target);
    await shot("09r-replay", { canvas: "#view", scrubber: "#scrubber", play: "#playButton", rate: "#rateSelect", markers: "#timelineMarkers", time: "#timeLabel", camera: ".camera-bar" });
    await look({ ...STREET.s1, distance: 55, pitch: 0.55 });
    await busiest(STREET.s1.target, 35);
    const moving = await evaluate(() => globalThis.junctionStudioProbe.agents().filter(a => a.position_m && /car|taxi|van|bus|truck/u.test(a.type ?? "") && (a.speed ?? 0) > 3).map(a => [a.position_m[0], a.position_m[1], 0.8]));
    const picked = await pickAt(moving, "跟隨") ?? await pickAt(await vehiclePoints(), "跟隨");
    console.log("picked", picked);
    await shot("10-inspector", { selected: "#selectionCard", inspector: "#selectionCard" });
    index["10-inspector"].pick = picked;
    if (picked) {
      for (const [mode, name] of [["follow", "11-camera-follow"], ["top", "11-camera-top"]]) {
        await click(`[data-camera="${mode}"]`);
        await frames(6);
        await shot(name, { button: `[data-camera="${mode}"]`, bar: ".camera-bar" });
      }
    }
    await closeCard();
    await look({ ...STREET.s1, distance: 60, pitch: 0.55 });
    await shot("12-timeline", { scrubber: "#scrubber", markers: "#timelineMarkers", transport: "#workspaceTransport" });
    // the card of a junction: its signal state and timing
    const junctions = await evaluate(() => globalThis.junctionStudioProbe.junctions().map(j => ({ center: j.center, signalized: j.signalized, n: j.approaches.length })));
    const target = junctions.sort((x, y) => Number(y.signalized) - Number(x.signalized) || y.n - x.n)[0];
    if (target) {
      await look({ target: [target.center[0], target.center[1], 0], distance: 80, yaw: STREET.s1.yaw, pitch: 0.9 });
      const at = await screenPoint([target.center[0], target.center[1], 0]);
      await b.pointer(at[0], at[1]);
      await frames(4);
      console.log("junction card", await evaluate(() => document.querySelector("#selectionCard:not([hidden])")?.innerText.replace(/\n+/g, " | ") ?? "none"));
      await shot("13-junction", { card: "#selectionCard" });
    }
    await closeCard();
  }

  if (only.has("custom")) {
    await openPlacePreview(values.place);
    await shot("06b-preview", { canvas: ".site-preview-map" });
    index["06b-preview"].rects.adjust = await evaluate(() => {
      const box = [...document.querySelectorAll("#sitePreviewDock button")].find(item => /調整/.test(item.textContent))?.getBoundingClientRect();
      return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
    });
    await evaluate(() => [...document.querySelectorAll("#sitePreviewDock button")].find(item => /調整/.test(item.textContent)).click());
    await delay(800);
    await evaluate(() => {
      const fields = [...document.querySelectorAll("[data-site-import] .field")];
      fields.find(field => field.textContent.startsWith("需求種子"))?.scrollIntoView({ block: "start" });
    });
    await delay(300);
    console.log("fields", await evaluate(() => [...document.querySelectorAll("[data-site-import] .field")].map(field => `${field.querySelector("span")?.textContent}=${field.querySelector("input,select")?.value}`).join(" / ")));
    await evaluate(() => {
      const set = (label, value) => {
        const input = [...document.querySelectorAll("[data-site-import] .field")].find(item => item.querySelector("span")?.textContent.startsWith(label))?.querySelector("input");
        if (!input) return;
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      };
      set("每小時抵達車輛", "700");
      set("機車比例", "15");
    });
    await delay(500);
    const fieldRect = label => evaluate(label => {
      const box = [...document.querySelectorAll("[data-site-import] .field")].find(item => item.querySelector("span")?.textContent.startsWith(label))?.getBoundingClientRect();
      return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
    }, label);
    const extra = { flow: await fieldRect("每小時抵達車輛"), motorcycle: await fieldRect("機車比例") };
    await shot("07-traffic-form", { previewButton: "[data-site-preview]", runButton: "[data-site-run]" });
    index["07-traffic-form"].rects = { ...index["07-traffic-form"].rects, ...extra };
    await click("[data-site-preview]");
    await until(() => evaluate(() => !document.querySelector("[data-site-run]").disabled), "preview refreshed", 300_000);
    await delay(800);
    await shot("07b-traffic-ready", { run: "[data-preview-run]" });
    await click("[data-preview-run]");
    await until(isReplay, "replay opened", 900_000);
    await dismissHelp();
    await pause();
    await look({ ...STREET.s1, distance: 48, pitch: 0.45 });
    await busiest(STREET.s1.target);
    await shot("08-custom-replay", { time: "#timeLabel" });
  }

  if (only.has("region")) {
    await b.goto(); // from the start page, whatever the step before left open
    await delay(2000);
    await openTool("place");
    await click("#regionMode");
    await delay(1500);
    await shot("14-region-empty", { search: "#regionPanel .region-search input", select: "#regionPanel .segmented button:nth-child(2)", howto: ".region-howto", start: ".region-start" });
    await evaluate(() => {
      const input = document.querySelector("#regionPanel .region-search input");
      input.value = "The Plain, Oxford";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector("#regionPanel .region-search").requestSubmit();
    });
    await until(() => evaluate(() => document.querySelector("#regionPanel .region-results li button")), "geocode results", 60_000);
    await delay(500);
    await shot("15-region-results", { results: "#regionPanel .region-results", search: "#regionPanel .region-search input" });
    await evaluate(() => document.querySelector("#regionPanel .region-results li button").click());
    await delay(6000);
    for (let n = 0; n < 2; n++) { await evaluate(() => document.querySelector('#regionPanel [aria-label="縮小地圖"]').click()); await delay(1200); }
    await evaluate(() => [...document.querySelectorAll("#regionPanel button")].find(item => item.textContent === "框選").click());
    const map = await b.rect("#regionPanel .region-map-surface, #regionPanel canvas, #regionPanel [class*='region-map']");
    const mouse = (type, x, y) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
    const cx = map.x + map.width * 0.475, cy = map.y + map.height * 0.53; // the roundabout
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cx - 126, y: cy - 102 });
    await mouse("mousePressed", cx - 126, cy - 102);
    for (let step = 1; step <= 6; step++) { await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cx - 126 + step * 42, y: cy - 102 + step * 34, button: "left", buttons: 1 }); await delay(60); }
    await mouse("mouseReleased", cx + 126, cy + 102);
    await delay(1500);
    await shot("16-region-box", { card: ".region-selection", preview: ".region-selection-detail button:not(.region-start)", start: ".region-start", traffic: ".region-settings summary" });
    await click(".region-settings summary");
    await delay(500);
    await shot("17-region-traffic", { traffic: ".region-settings", start: ".region-start" });
    await click(".region-settings summary");
    await click(".region-selection-detail > button");
    await until(() => evaluate(() => /可以|已|完成/.test(document.querySelector(".region-status")?.textContent ?? "") || !document.querySelector(".region-start").disabled), "region preview", 300_000);
    await delay(800);
    await shot("18-region-preview", { start: ".region-start" });
    await click(".region-start");
    await until(() => evaluate(() => document.querySelector("#sourceKind")?.textContent === "重播" && !document.querySelector("#regionPanel") || document.querySelector("#regionPanel")?.hidden), "region replay", 900_000);
    await until(isReplay, "region replay ready", 600_000);
    await dismissHelp();
    await pause();
    // the two street cameras of the place (the box is centred on its roundabout); the first is used, the second is a spare
    for (const [name, camera] of [["19-region-replay", { target: [18.77, 29.96, 1.2], distance: 30, yaw: 3.03, pitch: 0.16 }],
      ["19b-region-replay", { target: [-46.19, 37.88, 1.2], distance: 30, yaw: 5.47, pitch: 0.16 }]]) {
      await look(camera);
      await busiest([camera.target[0], camera.target[1]], 50, Array.from({ length: 16 }, (_, i) => 60 + i * 20));
      await shot(name, {});
    }
    await simple();
  }

  if (only.has("builder")) {
    await b.goto(); // from the start page, whatever the step before left open
    await delay(2000);
    await openTool("roads");
    await click("#builderMode");
    await until(() => evaluate(() => { const c = document.querySelector("#builderPanel .bld-canvas"); return !document.querySelector("#builderPanel").hidden && c?.style.width && c.dataset.view; }), "canvas");
    await delay(1200);
    const mouse = (type, x, y, extra = {}) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
    const toPage = (wx, wy) => evaluate((x, y) => {
      const canvas = document.querySelector("#builderPanel .bld-canvas"), rect = canvas.getBoundingClientRect(), view = JSON.parse(canvas.dataset.view);
      return [rect.left + view.width / 2 + (x - view.cx) * view.scale, rect.top + view.height / 2 - (y - view.cy) * view.scale];
    }, wx, wy);
    const clickWorld = async (wx, wy, count = 1) => {
      const [x, y] = await toPage(wx, wy);
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0 });
      for (let i = 1; i <= count; i++) { await mouse("mousePressed", x, y, { clickCount: i }); await mouse("mouseReleased", x, y, { clickCount: i }); }
    };
    const tool = name => click(`#builderPanel [data-tool="${name}"]`);
    await shot("20-builder-empty", { draw: '#builderPanel [data-tool="draw"]', junction: '#builderPanel [data-tool="junction"]', entry: '#builderPanel [data-tool="entry"]', canvas: "#builderPanel .bld-canvas", simulate: "#builderPanel .bld-simulate" });
    await tool("draw");
    await clickWorld(-100, 0); await delay(300); await clickWorld(100, 0, 2); await delay(500);
    await shot("21-builder-road", { canvas: "#builderPanel .bld-canvas" });
    await clickWorld(0, -60); await clickWorld(0, 60, 2); await delay(500);
    await tool("junction"); await clickWorld(0, 0);
    await until(() => evaluate(() => document.querySelector('#builderPanel [data-field="bld-control"]')), "junction inspector");
    await evaluate(() => { const select = document.querySelector('#builderPanel [data-field="bld-control"]'); select.value = "signal"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await delay(400);
    await shot("22-builder-junction", { inspector: "#builderPanel .bld-inspector, #builderPanel aside", junction: '#builderPanel [data-tool="junction"]' });
    await tool("entry"); await clickWorld(-100, 0); await clickWorld(0, -60); await delay(1200);
    await until(() => evaluate(() => !document.querySelector("#builderPanel .bld-simulate").disabled), "simulate enabled", 30_000);
    await shot("23-builder-ready", { simulate: "#builderPanel .bld-simulate", entry: '#builderPanel [data-tool="entry"]' });
    await click("#builderPanel .bld-simulate");
    await until(() => evaluate(() => document.querySelector("#builderPanel").hidden && document.querySelector("#sourceName").dataset.run), "builder replay", 120_000);
    await dismissHelp();
    await pause();
    await look({ target: [0, 0, 1], distance: 60, yaw: 0.8, pitch: 0.45 });
    await busiest([0, 0], 45, [20, 25, 30, 35, 40, 45, 50, 55]);
    await shot("24-builder-replay", { back: '#toolNav [data-tool="roads"]' });
    await simple(); // the choice is stored; the next section should not start in the slow realistic picture
  }

  if (only.has("lab")) {
    await b.goto(); // from the start page, whatever the step before left open
    await delay(2000);
    await openTool("analyze");
    await until(() => evaluate(() => !document.querySelector("#tab-experiment").hidden), "experiment entry");
    await click("#tab-experiment");
    await until(() => evaluate(() => Boolean(document.querySelector("#experimentTarget"))), "experiment form");
    await evaluate(() => { const select = document.querySelector("#experimentTarget"); select.value = "sandbox:junction"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await until(() => evaluate(() => [...document.querySelectorAll(".exp-param-label")].some(node => node.textContent === "需求倍率")), "parameters");
    await evaluate(() => {
      const type = (input, value) => { input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); };
      const fieldInput = label => [...document.querySelectorAll("#experimentHost .field")].find(field => field.querySelector("span")?.textContent.startsWith(label))?.querySelector("input");
      type(fieldInput("模擬時長"), "60");
      type(document.querySelector('#experimentHost input[aria-label="種子次數"]'), "3");
      const param = [...document.querySelectorAll(".exp-param")].find(node => node.querySelector(".exp-param-label").textContent === "需求倍率");
      param.querySelector('.exp-sweep input[type="checkbox"]').click();
      type(param.querySelector('input[aria-label="需求倍率掃描值"]'), "0.5, 1, 1.5");
    });
    await until(() => evaluate(() => /^共 \d+ 次執行$/u.test(document.querySelector(".exp-count").textContent)), "valid design");
    await evaluate(() => {
      const param = [...document.querySelectorAll(".exp-param")].find(node => node.querySelector(".exp-param-label").textContent === "需求倍率");
      param.dataset.shot = "param";
      param.scrollIntoView({ block: "center" });
    });
    await delay(400);
    await shot("25-lab-design", { param: '[data-shot="param"]', run: "#experimentHost button.primary" });
    await click("#experimentHost button.primary");
    await until(() => evaluate(() => document.querySelector(".exp-item")?.dataset.id), "experiment created");
    await evaluate(() => [...document.querySelectorAll(".exp-item .exp-actions button")].find(node => node.textContent === "結果").click());
    await until(() => evaluate(() => !document.querySelector("#experimentResults").hidden), "results panel");
    await delay(4000);
    await shot("26-lab-running", { results: "#experimentResults" });
    await until(() => evaluate(() => document.querySelector("#experimentResults .exr-head .exp-status")?.textContent === "完成" && document.querySelectorAll("#experimentResults svg circle").length >= 3), "experiment results", 600_000);
    await delay(1000);
    await shot("27-lab-results", { results: "#experimentResults", chart: "#experimentResults svg" });
  }
} finally {
  console.log("console errors:", JSON.stringify(b.consoleErrors.slice(0, 5)), "exceptions:", JSON.stringify(b.exceptions.slice(0, 5)));
  await b.close();
  stub?.kill();
}
