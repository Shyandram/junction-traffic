// First person on a real WebGL2: the road seen from the driver's seat has the colour it has without the watched vehicle.
// Needs a headless Chromium (CHROME or the Playwright cache) and a Studio mesh index in either edition.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const cache = join(homedir(), ".cache", "ms-playwright");
const chrome = (process.env.CHROME && existsSync(process.env.CHROME)) || (existsSync(cache) && readdirSync(cache).some(name => name.startsWith("chromium_headless_shell-")));
const skip = !chrome ? "no headless Chromium" : !existsSync(new URL("../../assets/meshes/index.json", import.meta.url)) ? "no meshes" : false;

const KINDS = { car: ["car", 4.6, 1.8, 1.45], motorcycle: ["motorcycle", 1.9, 0.75, 1.7], bus: ["bus", 12, 2.55, 3.3], truck: ["heavy_vehicle", 10.8, 2.4, 3.55] };

function replay([type, length_m, width_m, height_m], id = "viewer") {
  const coordinate_frame = { axes: "ENU", origin: { lat: 25, lon: 121, elevation_m: 0 }, projection: "WGS84-ECEF-ENU-local-layout-height" };
  const scene = { type: "scene", protocol_version: 1, manifest: { schema_version: "0.1", scenario_id: "first-person", site_id: "first-person", coordinate_frame, step_ns: 100000000, duration_ticks: 5 },
    map: { topology_version: "1", coordinate_frame, lanes: [], movements: [], stop_lines: [], signal_groups: [] } };
  const viewer = { id, type, valid: true, length_m, width_m, height_m, position_m: [0, 0, 0], yaw_rad: 0, velocity_mps: [0, 0, 0] };
  const frames = Array.from({ length: 5 }, (_, tick) => ({ type: "frame", observation: { tick, time_ns: tick * 100000000, signals: {}, agents: [viewer] } }));
  return [scene, ...frames].map(line => JSON.stringify(line)).join("\n") + "\n";
}

test("first person: the road through the windscreen keeps its own colour", { skip, timeout: 1_500_000 }, async () => {
  const { launch, until } = await import("../../../scripts/demo-cdp.mjs");
  const scratch = await mkdtemp(join(tmpdir(), "junction-first-person-"));
  let browser, send, evaluate, pointer, delay;
  // A software renderer can keep the page busy past one request's time limit: ask again.
  const patient = ask => async (...args) => { for (let i = 0; ; i++) try { return await ask(...args); } catch (error) { if (i >= 6 || !/Timed out/.test(error.message)) throw error; } };
  const shot = async () => (await send("Page.captureScreenshot", { format: "png" }, 150_000)).data;
  // Mean colour of a 60 × 12 px patch of a screenshot.
  const mean = (png, [x, y]) => evaluate(async (png, x, y) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const g = new OffscreenCanvas(image.width, image.height).getContext("2d");
    g.drawImage(image, 0, 0);
    const data = g.getImageData(x - 30, y - 6, 60, 12).data;
    return [0, 1, 2].map(c => data.reduce((sum, value, i) => i % 4 === c ? sum + value : sum, 0) / (data.length / 4));
  }, png, x, y);
  try {
    const seen = {};
    for (const [kind, spec] of Object.entries(KINDS)) {
      const file = join(scratch, `${kind}.jsonl`);
      await writeFile(file, replay(spec));
      await browser?.close();
      browser = await launch({ port: 0, width: 1280, height: 800 });
      ({ send, pointer, delay } = browser);
      evaluate = patient(browser.evaluate);
      await browser.goto();
      const { root } = await send("DOM.getDocument", { depth: 1 });
      const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector: "#fileInput" });
      await send("DOM.setFileInputFiles", { nodeId, files: [file] });
      await until(() => evaluate(() => document.querySelector("#sourceKind")?.textContent === "重播"), "replay opened", 60_000);
      await until(async () => {
        await evaluate(() => Object.assign(globalThis.junctionStudioProbe.camera(), { mode: "orbit", target: [0, 0, 0], distance: 25, pitch: 1.4 }));
        await delay(2000);
        const at = await evaluate(() => {
          const box = document.querySelector("canvas").getBoundingClientRect(), [x, y] = globalThis.junctionStudioProbe.project([0, 0, 0.8]);
          return [x + box.left, y + box.top];
        });
        await pointer(at[0], at[1]);
        await delay(1000);
        return evaluate(() => [...document.querySelectorAll("button")].some(button => button.textContent.trim() === "取消選取"));
      }, `${kind} selected`, 60_000);
      // Watch what the near level is handed; `__drop` then leaves the watched vehicle out.
      await evaluate(async () => {
        const { NearLevel } = await import(new URL("js/render/near-level.js", location.href));
        const add = NearLevel.prototype.add;
        NearLevel.prototype.add = function (asset, agent) {
          if (agent.id.startsWith("viewer")) { globalThis.__own = true; if (globalThis.__drop) return; }
          add.call(this, asset, agent);
        };
      });
      await evaluate(() => {
        const realism = document.querySelector('input[data-toggle="realism"]');
        if (!realism.checked) realism.click();
        document.querySelector('[data-camera="ego"]').click();
        document.querySelector("#helpDismiss")?.click();
        // The cards lie over the picture (and one has orange lettering of its own).
        const style = document.createElement("style");
        style.textContent = "#selectionCard, #helpCard { visibility: hidden !important }";
        document.head.append(style);
      });
      await delay(3000);
      await until(() => evaluate(() => document.querySelector("#lookLoading")?.hidden !== false), "meshes", 120_000);
      await delay(5000);
      // A point of the ground 25 m ahead and to the left, clear of the bonnet, the pillars and the cards.
      const at = await evaluate(() => {
        const box = document.querySelector("canvas").getBoundingClientRect(), camera = globalThis.junctionStudioProbe.camera();
        const [x, y] = globalThis.junctionStudioProbe.project([camera.eye[0] + 25, camera.eye[1] + 4, 0]);
        return [Math.round(x + box.left), Math.round(y + box.top)];
      });
      await evaluate(() => { globalThis.__own = false; });
      const picture = await shot(), inside = await mean(picture, at);
      assert.ok(await evaluate(() => globalThis.__own), `${kind}: its own mesh is drawn from the near level`);
      // Pixels of the selection ring in the road below the windscreen, where it would pass for a road marking. By day it comes out cream,
      // about 237 228 174; sunlit grass is darker and greener.
      // Measured: 0 to 75 without the ring (a rider's lit hand); with it 457 from the bus, 3649 or more from car and motorcycle, and
      // from the lorry it is out of sight.
      const ringed = await evaluate(async png => {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
        const g = new OffscreenCanvas(image.width, image.height).getContext("2d");
        g.drawImage(image, 0, 0);
        const d = g.getImageData(0, 520, image.width, 160).data;
        let count = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i] > 215 && d[i + 1] > 205 && d[i + 2] < 190 && d[i] - d[i + 2] > 45) count++;
        return count;
      }, picture);
      // The same view with the watched vehicle not drawn at all.
      await evaluate(() => { globalThis.__drop = true; });
      await delay(5000);
      const without = await mean(await shot(), at);
      seen[kind] = { at, ringed, inside: inside.map(Math.round), without: without.map(Math.round) };
    }
    console.log(JSON.stringify(seen));
    for (const [kind, { inside, without, ringed }] of Object.entries(seen)) {
      assert.ok(ringed < 200, `${kind}: ${ringed} ring-coloured pixels on the road`);
      inside.forEach((value, c) => assert.ok(Math.abs(value - without[c]) <= 8, `${kind}: ${inside} through its own glass, ${without} without`));
    }
  } finally {
    await browser?.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

test("first person: the dashboard can be seen by day and stays dark at night", { skip, timeout: 1_500_000 }, async () => {
  const { launch, until } = await import("../../../scripts/demo-cdp.mjs");
  const scratch = await mkdtemp(join(tmpdir(), "junction-cabin-"));
  const patient = ask => async (...args) => { for (let i = 0; ; i++) try { return await ask(...args); } catch (error) { if (i >= 6 || !/Timed out/.test(error.message)) throw error; } };
  const browser = await launch({ port: 0, width: 1280, height: 800 });
  try {
    const { send, delay, goto } = browser, evaluate = patient(browser.evaluate);
    const file = join(scratch, "car.jsonl");
    // The dashboard patches refer to a sedan. The ordinary "viewer" may drive a crossover.
    await writeFile(file, replay(KINDS.car, "viewer-2"));
    await goto();
    const { root } = await send("DOM.getDocument", { depth: 1 });
    const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector: "#fileInput" });
    await send("DOM.setFileInputFiles", { nodeId, files: [file] });
    await until(() => evaluate(() => document.querySelector("#sourceKind")?.textContent === "重播"), "replay opened", 60_000);
    await until(async () => {
      await evaluate(() => Object.assign(globalThis.junctionStudioProbe.camera(), { mode: "orbit", target: [0, 0, 0], distance: 25, pitch: 1.4 }));
      await delay(2000);
      const at = await evaluate(() => {
        const box = document.querySelector("canvas").getBoundingClientRect(), [x, y] = globalThis.junctionStudioProbe.project([0, 0, 0.8]);
        return [x + box.left, y + box.top];
      });
      await browser.pointer(at[0], at[1]);
      await delay(1000);
      return evaluate(() => [...document.querySelectorAll("button")].some(button => button.textContent.trim() === "取消選取"));
    }, "car selected", 60_000);
    await evaluate(async () => {
      const { NearLevel } = await import(new URL("js/render/near-level.js", location.href));
      const add = NearLevel.prototype.add;
      NearLevel.prototype.add = function (asset, agent) {
        if (agent.id.startsWith("viewer")) globalThis.__sedan = asset.key;
        add.call(this, asset, agent);
      };
      const realism = document.querySelector('input[data-toggle="realism"]');
      if (!realism.checked) realism.click();
      document.querySelector('[data-camera="ego"]').click();
      document.querySelector("#helpDismiss")?.click();
      const style = document.createElement("style");
      style.textContent = "#selectionCard, #helpCard { visibility: hidden !important }";
      document.head.append(style);
    });
    // Mean brightness (0 to 255) of three patches of the dashboard, to the right of the wheel.
    const at = async hour => {
      await evaluate(hour => {
        const slider = document.querySelector("#timeOfDay");
        slider.value = String(hour);
        for (const type of ["input", "change"]) slider.dispatchEvent(new Event(type, { bubbles: true }));
      }, hour);
      await delay(3000);
      await until(() => evaluate(() => document.querySelector("#lookLoading")?.hidden !== false), "meshes", 120_000);
      await delay(5000);
      const png = (await send("Page.captureScreenshot", { format: "png" }, 150_000)).data;
      if (process.env.CABIN_SHOTS) await writeFile(join(process.env.CABIN_SHOTS, `cabin-${hour}.png`), Buffer.from(png, "base64"));
      return evaluate(async png => {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
        const g = new OffscreenCanvas(image.width, image.height).getContext("2d");
        g.drawImage(image, 0, 0);
        // Near-white pixels down the pillar and door left of the wheel: white paint showing through the lining, were any there.
        const slot = g.getImageData(380, 480, 140, 205).data;
        let slivers = 0;
        for (let i = 0; i < slot.length; i += 4) if (Math.min(slot[i], slot[i + 1], slot[i + 2]) > 150) slivers++;
        // Dashboard, then pillar and headliner.
        // In the generated saloon the header is higher. At (1000,120) the eye sees the
        // inside mirror instead. The original file mesh keeps its original sample locations.
        const generated = /^studio_saloon(?:_tw)?$/.test(globalThis.__sedan);
        const patches = generated
          ? [[900, 468], [1060, 505], [1200, 540], [330, 300], [640, 17], [200, 150]]
          : [[900, 468], [1060, 505], [1200, 560], [330, 300], [1000, 120], [200, 150]];
        const all = patches.map(([x, y]) => {
          const d = g.getImageData(x - 20, y - 6, 40, 12).data;
          return Math.round(d.reduce((sum, value, i) => i % 4 === 3 ? sum : sum + value, 0) / (d.length / 4 * 3));
        });
        return { patches: all.slice(0, 3), walls: all.slice(3), slivers, key: globalThis.__sedan };
      }, png);
    };
    const noon = await at(13), dark = await at(21), day = noon.patches, night = dark.patches;
    assert.match(noon.key, /^(?:car_sedan|studio_saloon)(?:_tw)?$/, "expected a sedan, saw " + noon.key);
    assert.equal(noon.key, dark.key);
    console.log(JSON.stringify({ model:noon.key, day, night, walls: noon.walls, wallsAtNight: dark.walls, slivers: noon.slivers }));
    noon.walls.forEach(value => assert.ok(value >= 34, `pillar and headliner by day, above the black of the page: ${noon.walls}`));
    assert.ok(Math.max(...noon.walls) - Math.min(...noon.walls) >= 5, `pillar and headliner have a shape: ${noon.walls}`);
    dark.walls.forEach(value => assert.ok(value <= 25, `pillar and headliner at night: ${dark.walls}`));
    assert.ok(noon.slivers < 400, `${noon.slivers} white pixels down the pillar`);
    day.forEach(value => assert.ok(value >= 50, `dashboard by day: ${day}`));
    night.forEach((value, i) => assert.ok(value <= 40 && value < day[i] * 0.45, `dashboard at night: ${night}, by day ${day}`));
  } finally {
    await browser.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
