// The simple look's distance haze on a real WebGL2: looking down, a road keeps its colour at any height; looking along the
// ground, the far road fades. Needs a headless Chromium (CHROME or the Playwright cache); skipped without one.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const cache = join(homedir(), ".cache", "ms-playwright");
const chrome = (process.env.CHROME && existsSync(process.env.CHROME)) || (existsSync(cache) && readdirSync(cache).some(name => name.startsWith("chromium_headless_shell-")));

// One very wide road, so that a patch of it is a few pixels even seen flat from 300 m.
function replay() {
  const coordinate_frame = { axes: "ENU", origin: { lat: 25, lon: 121, elevation_m: 0 }, projection: "WGS84-ECEF-ENU-local-layout-height" };
  const scene = { type: "scene", protocol_version: 1, manifest: { schema_version: "0.1", scenario_id: "haze", site_id: "haze", coordinate_frame, step_ns: 100000000, duration_ticks: 2 },
    map: { topology_version: "1", coordinate_frame, lanes: [{ id: "road", width_m: 40, centerline_m: [[-200, 0, 0], [200, 0, 0]] }], movements: [], stop_lines: [], signal_groups: [] } };
  const frames = Array.from({ length: 2 }, (_, tick) => ({ type: "frame", observation: { tick, time_ns: tick * 100000000, signals: {}, agents: [] } }));
  return [scene, ...frames].map(line => JSON.stringify(line)).join("\n") + "\n";
}

test("simple look: haze does not wash out a road seen from above", { skip: chrome ? false : "no headless Chromium", timeout: 600_000 }, async () => {
  const { launch, until } = await import("../../../scripts/demo-cdp.mjs");
  const scratch = await mkdtemp(join(tmpdir(), "junction-haze-"));
  const patient = ask => async (...args) => { for (let i = 0; ; i++) try { return await ask(...args); } catch (error) { if (i >= 6 || !/Timed out/.test(error.message)) throw error; } };
  const browser = await launch({ port: 0, width: 1280, height: 800 });
  try {
    const { send, delay, goto } = browser, evaluate = patient(browser.evaluate);
    const file = join(scratch, "road.jsonl");
    await writeFile(file, replay());
    await goto();
    const { root } = await send("DOM.getDocument", { depth: 1 });
    const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector: "#fileInput" });
    await send("DOM.setFileInputFiles", { nodeId, files: [file] });
    await until(() => evaluate(() => document.querySelector("#sourceKind")?.textContent === "重播"), "replay opened", 60_000);
    await evaluate(() => {
      document.querySelector('[data-look="simple"]')?.click();
      document.querySelector("#helpDismiss")?.click();
    });
    await delay(8000); // the scene is framed once it is built; a camera set before that is moved again
    // Mean colour of the road 2 m beside its middle, from `distance` metres away at `pitch` above the ground.
    const road = async (mode, distance, pitch, label) => {
      await evaluate((mode, distance, pitch) => Object.assign(globalThis.junctionStudioProbe.camera(), { mode, target: [0, 0, 0], distance, pitch, yaw: 0 }), mode, distance, pitch);
      await delay(4000);
      await send("Page.captureScreenshot", { format: "png" }, 150_000); // the first picture can be of the view before
      const png = (await send("Page.captureScreenshot", { format: "png" }, 150_000)).data;
      if (process.env.HAZE_SHOTS) await writeFile(join(process.env.HAZE_SHOTS, `${label}.png`), Buffer.from(png, "base64"));
      return evaluate(async png => {
        const box = document.querySelector("canvas").getBoundingClientRect(), [x, y] = globalThis.junctionStudioProbe.project([0, 2, 0]);
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
        const g = new OffscreenCanvas(image.width, image.height).getContext("2d");
        g.drawImage(image, 0, 0);
        const d = g.getImageData(Math.round(x + box.left) - 2, Math.round(y + box.top), 5, 2).data;
        return [0, 1, 2].map(c => Math.round(d.reduce((sum, value, i) => i % 4 === c ? sum + value : sum, 0) / 10));
      }, png);
    };
    const near = await road("top", 50, 1.5, "top-50"), high = await road("top", 300, 1.5, "top-300"),
      oblique = await road("orbit", 300, 0.72, "oblique-300"), low = await road("orbit", 300, 0.09, "low-300");
    console.log(JSON.stringify({ near, high, oblique, low, fog: await evaluate(() => globalThis.junctionStudioProbe.camera().sceneSize) }));
    near.forEach((value, c) => assert.ok(Math.abs(value - high[c]) <= 6, `road from 300 m up ${high}, from 50 m ${near}`));
    near.forEach((value, c) => assert.ok(Math.abs(value - oblique[c]) <= 8, `road from 300 m obliquely ${oblique}, from 50 m ${near}`));
    assert.ok(low[1] - near[1] >= 20, `the far road seen flat keeps its haze: ${low}, near ${near}`);
  } finally {
    await browser.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
