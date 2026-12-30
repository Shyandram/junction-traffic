// The real renderer in a headless browser: the static shader must link, the textures must load and reach the pixels of the
// ground and of a wall. Skipped where there is no browser or no texture folder (the public version).
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const textures = existsSync(new URL("../../assets/textures/walls.json", import.meta.url));
const browser = process.env.CHROME && existsSync(process.env.CHROME) || existsSync(join(homedir(), ".cache", "ms-playwright"));
const driver = new URL("../../../scripts/demo-cdp.mjs", import.meta.url);

test("photographed ground and walls reach the screen", { skip: !textures || !browser || !existsSync(driver), timeout: 600_000 }, async () => {
  const { launch, until } = await import(driver);
  const page = await launch({ port: 0, width: 640, height: 360 });
  try {
    await page.goto();
    await page.evaluate(async () => {
      const { Renderer } = await import("/js/render/renderer.js");
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "position:fixed;left:0;top:0;width:640px;height:360px;z-index:99";
      document.body.append(canvas);
      const r = globalThis.testRenderer = new Renderer(canvas);
      r.adapt = () => {};
      r.setScene({ map: { coordinate_frame: { origin: { lat: 25, lon: 121.3 } }, lanes: [], roads: [], junctions: [] } });
      r.setScenery({ areas: [{ kind: "grass", polygon: [[-40, -40], [40, -40], [40, -8], [-40, -8]] }],
        buildings: [{ footprint: [[-8, 0], [8, 0], [8, 8], [-8, 8]], height: 9, levels: 3, kind: "yes", material: "brick", roof: "flat", variation: 0.3 }] });
      r.setRealism(true);
      // Draws from the south, then reads an 80 x 40 patch about a point of the model.
      globalThis.testPatch = point => {
        r.camera.setMode("orbit");
        Object.assign(r.camera, { target: [0, -6, 2], distance: 24, yaw: -Math.PI / 2, pitch: 0.25 });
        const view = { agents: [], selectedId: null, timeOfDay: 13, colorMode: "natural" };
        r.render(view);
        r.render(view);
        const at = r.project(point), ratio = r.canvas.width / r.canvas.clientWidth, data = new Uint8Array(80 * 40 * 4);
        r.gl.readPixels(Math.round(at.x * ratio) - 40, r.canvas.height - Math.round(at.y * ratio) - 20, 80, 40, r.gl.RGBA, r.gl.UNSIGNED_BYTE, data);
        return Array.from(data);
      };
    });
    assert.equal(await page.evaluate(() => globalThis.testRenderer.realismError ?? null), null);
    await until(() => page.evaluate(() => { const s = globalThis.testRenderer.surfaces; return s.state !== "loading" && s.state !== "idle" && s.walls.state !== "loading" && s.walls.state !== "idle"; }), "textures", 180_000);
    const state = await page.evaluate(() => {
      const r = globalThis.testRenderer;
      r.gl.bindVertexArray(r.scenerySolids.vao);
      const walls = r.gl.getVertexAttrib(8, r.gl.VERTEX_ATTRIB_ARRAY_ENABLED);
      r.gl.bindVertexArray(null);
      return { ground: r.surfaces.state, walls: r.surfaces.walls.state, attribute: walls };
    });
    assert.deepEqual(state, { ground: "ready", walls: "ready", attribute: true });
    const points = { ground: [0, -12, 0.05], wall: [1.2, 0, 3.6] };
    const patches = () => page.evaluate(points => Object.fromEntries(Object.entries(points).map(([name, p]) => [name, globalThis.testPatch(p)])), points);
    const textured = await patches();
    assert.equal(await page.evaluate(() => globalThis.testRenderer.gl.getError()), 0);
    await page.evaluate(() => { const s = globalThis.testRenderer.surfaces; s.mask = 0; s.walls.mask = 0; });
    const plain = await patches();
    for (const name of Object.keys(points)) {
      let difference = 0;
      for (let i = 0; i < textured[name].length; i++) difference += Math.abs(textured[name][i] - plain[name][i]);
      assert(difference / textured[name].length > 2, `${name}: ${difference / textured[name].length}`);
    }
  } finally { await page.close(); }
});
