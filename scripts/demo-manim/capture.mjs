// Captures the real Studio screenshots that the how-to clips (and docs/studio-guide.md) use, plus the pixel rectangles of the
// controls to highlight. Output: <out>/<name>.png and <out>/shots.json (rectangles per shot, in 1280x720 page pixels).
//   node scripts/demo-manim/capture.mjs --out <dir> [--only start,place,replay,region,builder,lab] [--port 4410] [--network]
// Only synthetic scenes and OpenStreetMap places are shown (the open-source rule): the start page and the world map are
// filtered to the OSM places that ship in the public export. Run under the heavy lock and thermal-run (see CLAUDE.md notes).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { launch, until } from "../demo-cdp.mjs";

const { values } = parseArgs({ options: { out: { type: "string" }, only: { type: "string" }, port: { type: "string", default: "4410" }, network: { type: "boolean" }, overpass: { type: "string" } } });
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
await mkdir(out, { recursive: true });
const only = new Set((values.only ?? "start,place,replay,region,builder,lab").split(","));
const W = 1280, H = 720;
// --overpass <snapshot.json>: answer the region download from a local OSM snapshot instead of the public Overpass servers.
let stub = null;
const studioEnv = {};
if (values.overpass) {
  const { spawn } = await import("node:child_process");
  stub = spawn(process.execPath, [new URL("./overpass-stub.mjs", import.meta.url).pathname, values.overpass, "4412"], { stdio: "ignore" });
  studioEnv.JUNCTION_OVERPASS_URL = "http://127.0.0.1:4412/api/interpreter";
  await new Promise(done => setTimeout(done, 1500));
}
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
  await b.shot(join(out, `${name}.png`));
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
    await click("#homeButton");
    await delay(500);
    await click("#openWorld");
    await until(() => evaluate(() => document.querySelectorAll(".map-list-items li").length > 2), "place list");
    await delay(2500);
    await hideFieldPlaces();
    await shot("04-world", { list: ".map-list", firstPlace: ".map-list-items li:first-child button", search: "#mapSearch" });
    await evaluate(() => document.querySelector(".map-list-items li button").click());
    await delay(2500);
    await hideFieldPlaces();
    await shot("05-sheet", { open: ".map-sheet button:not(.map-sheet-close)", sheet: ".map-sheet" });
    await evaluate(() => [...document.querySelectorAll(".map-sheet button")].find(item => item.textContent.trim() === "開啟").click());
    await until(() => evaluate(() => !document.querySelector("#sitePreviewDock").hidden && !document.querySelector("[data-preview-run]").disabled), "preview ready", 60_000);
    await delay(500);
    await shot("06-preview", { run: "[data-preview-run]", adjust: "#sitePreviewDock button:nth-of-type(2)", close: "#sitePreviewDock button:nth-of-type(3)", next: ".site-preview-next", canvas: ".site-preview-map" });
    await evaluate(() => [...document.querySelectorAll("#sitePreviewDock button")].find(item => /調整/.test(item.textContent)).click());
    await delay(800);
    // scroll so the traffic fields are in view and the snapshot path field is not
    await evaluate(() => {
      const fields = [...document.querySelectorAll("[data-site-import] .field")];
      const seed = fields.find(field => field.textContent.startsWith("需求種子"));
      seed?.scrollIntoView({ block: "start" });
      document.querySelector("#workspacePanel").scrollTop += 0;
    });
    await delay(300);
    const rectsOf = label => `[data-site-import] .field:has(> span:first-child)`;
    await evaluate(() => {
      const set = (label, value) => {
        const field = [...document.querySelectorAll("[data-site-import] .field")].find(item => item.querySelector("span")?.textContent.startsWith(label));
        const input = field?.querySelector("input");
        if (!input) return;
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      };
      set("每小時抵達車輛", "900");
      set("機車比例", "30");
    });
    await delay(500);
    const fieldRect = label => evaluate(label => {
      const field = [...document.querySelectorAll("[data-site-import] .field")].find(item => item.querySelector("span")?.textContent.startsWith(label));
      if (!field) return null;
      const box = field.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    }, label);
    const extra = { profile: await fieldRect("交通案例"), flow: await fieldRect("每小時抵達車輛"), motorcycle: await fieldRect("機車比例"), trips: await fieldRect("旅次數") };
    await shot("07-traffic-form", { previewButton: "[data-site-preview]", runButton: "[data-site-run]" });
    index["07-traffic-form"].rects = { ...index["07-traffic-form"].rects, ...extra };
    await click("[data-site-preview]");
    await until(() => evaluate(() => !document.querySelector("[data-site-run]").disabled), "preview refreshed", 60_000);
    await shot("07b-traffic-ready", { run: "[data-preview-run]" });
    await click("[data-preview-run]");
    await until(() => evaluate(() => document.querySelector("#sourceKind")?.textContent === "重播" && document.querySelector("#timeLabel").textContent.includes("/")), "replay opened", 120_000);
    await shot("08-first-replay", { help: "#helpCard", helpDismiss: "#helpDismiss" });
  }

  if (only.has("replay")) {
    // the real-place replay is already open when "place" ran; otherwise open it from the saved runs list
    const open = await evaluate(() => document.querySelector("#sourceKind")?.textContent === "重播");
    if (!open) {
      await click("#openSceneLibrary");
      await until(() => evaluate(() => document.querySelector("#runList .run-item button")), "a saved run", 20_000);
      await evaluate(() => document.querySelector("#runList .run-item button").click());
      await until(() => evaluate(() => document.querySelector("#sourceKind")?.textContent === "重播"), "replay");
    }
    await dismissHelp();
    await scrub(180);
    await delay(1200);
    await pause();
    await shot("09-replay", { canvas: "#view", scrubber: "#scrubber", play: "#playButton", rate: "#rateSelect", markers: "#timelineMarkers", time: "#timeLabel", camera: ".camera-bar" });
    // pick a vehicle: click a grid of points until the inspector names one
    const box = await b.rect("#view");
    let picked = null;
    for (let row = 0; row < 9 && !picked; row++) for (let col = 0; col < 12 && !picked; col++) {
      const x = box.x + box.width * (0.2 + col * 0.055), y = box.y + box.height * (0.25 + row * 0.07);
      await b.pointer(x, y);
      await delay(120);
      if (await evaluate(() => !/尚未選取/.test(document.querySelector("#selectedBody").textContent))) picked = [x, y];
    }
    console.log("picked", picked);
    await delay(400);
    await shot("10-inspector", { selected: "#selectedPanel", inspector: "#inspectorPanel", pick: null });
    index["10-inspector"].pick = picked;
    if (picked) {
      for (const [mode, name] of [["follow", "11-camera-follow"], ["top", "11-camera-top"], ["ego", "11-camera-ego"], ["orbit", "11-camera-orbit"]]) {
        await click(`[data-camera="${mode}"]`);
        await delay(1200);
        await shot(name, { button: `[data-camera="${mode}"]`, bar: ".camera-bar" });
      }
    }
    await shot("12-timeline", { scrubber: "#scrubber", markers: "#timelineMarkers", transport: "#workspaceTransport" });
    await click('[data-open-drawer="workspacePanel"]');
    await delay(400);
    await click('[data-open-drawer="workspacePanel"]');
    await delay(400);
    await shot("13-sidebar-closed", { open: '[data-open-drawer="workspacePanel"]', openInspector: '[data-open-drawer="inspectorPanel"]' });
    await click('[data-open-drawer="workspacePanel"]');
  }

  if (only.has("region")) {
    await click("#regionMode");
    await delay(1500);
    await shot("14-region-empty", { search: "#regionPanel .region-search input", select: "#regionPanel .segmented button:nth-child(2)", howto: ".region-howto", start: ".region-start" });
    await evaluate(() => {
      const input = document.querySelector("#regionPanel .region-search input");
      input.value = "The Plain, Oxford";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector("#regionPanel .region-search").requestSubmit();
    });
    await until(() => evaluate(() => document.querySelector("#regionPanel .region-results li button")), "geocode results", 30_000);
    await delay(500);
    await shot("15-region-results", { results: "#regionPanel .region-results", search: "#regionPanel .region-search input" });
    await evaluate(() => document.querySelector("#regionPanel .region-results li button").click());
    await delay(6000);
    for (let n = 0; n < 2; n++) { await evaluate(() => document.querySelector('#regionPanel [aria-label="縮小地圖"]').click()); await delay(1200); }
    await evaluate(() => [...document.querySelectorAll("#regionPanel button")].find(item => item.textContent === "框選").click());
    const map = await b.rect("#regionPanel .region-map-surface, #regionPanel canvas, #regionPanel [class*='region-map']");
    const mouse = (type, x, y) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
    const cx = map.x + map.width * 0.42, cy = map.y + map.height * 0.5;
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cx - 70, y: cy - 55 });
    await mouse("mousePressed", cx - 70, cy - 55);
    for (let step = 1; step <= 6; step++) { await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cx - 70 + step * 23, y: cy - 55 + step * 18, button: "left", buttons: 1 }); await delay(60); }
    await mouse("mouseReleased", cx + 68, cy + 53);
    await delay(1500);
    await shot("16-region-box", { card: ".region-selection", preview: ".region-selection-detail button:not(.region-start)", start: ".region-start", traffic: ".region-settings summary" });
    await click(".region-settings summary");
    await delay(500);
    await shot("17-region-traffic", { traffic: ".region-settings", start: ".region-start" });
    await click(".region-settings summary");
    await click(".region-selection-detail > button");
    await until(() => evaluate(() => /可以|已|完成/.test(document.querySelector(".region-status")?.textContent ?? "") || !document.querySelector(".region-start").disabled), "region preview", 90_000);
    await delay(800);
    await shot("18-region-preview", { start: ".region-start" });
    await click(".region-start");
    await until(() => evaluate(() => document.querySelector("#sourceKind")?.textContent === "重播" && !document.querySelector("#regionPanel") || document.querySelector("#regionPanel")?.hidden), "region replay", 240_000);
    await delay(2000);
    await dismissHelp();
    await scrub(120);
    await delay(1200);
    await pause();
    await shot("19-region-replay", {});
  }

  if (only.has("builder")) {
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
    await scrub(25);
    await delay(1000);
    await shot("24-builder-replay", { back: "#builderMode" });
  }

  if (only.has("lab")) {
    await click("#openSceneLibrary").catch(() => {});
    await until(() => evaluate(() => { const tab = document.querySelector('[data-tab="experiment"]'); if (!tab || tab.hidden) return false; tab.click(); return true; }), "experiment tab");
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
    await evaluate(() => document.querySelector(".exp-count").scrollIntoView({ block: "end" }));
    await delay(400);
    await shot("25-lab-design", { target: "#experimentTarget", count: ".exp-count", run: "#experimentHost button.primary" });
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
