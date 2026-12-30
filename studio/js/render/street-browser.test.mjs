// The real renderer in a headless browser: mapped street things are set on the street layer and reach the pixels. Skipped
// where there is no browser.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const browser = process.env.CHROME && existsSync(process.env.CHROME) || existsSync(join(homedir(), ".cache", "ms-playwright"));
const driver = new URL("../../../scripts/demo-cdp.mjs", import.meta.url);

test("a mapped bin reaches the screen", { skip: !browser || !existsSync(driver), timeout: 180_000 }, async () => {
  const { launch } = await import(driver);
  const page = await launch({ port: 0, width: 640, height: 360 });
  try {
    await page.goto();
    const difference = await page.evaluate(async () => {
      const { Renderer } = await import("/js/render/renderer.js");
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "position:fixed;left:0;top:0;width:640px;height:360px;z-index:99";
      document.body.append(canvas);
      const r = new Renderer(canvas);
      r.adapt = () => {};
      r.setScene({ map: { coordinate_frame: { origin: { lat: 51.5, lon: -0.13 } }, lanes: [], roads: [], junctions: [] } });
      const patch = things => {
        r.setScenery({ street: { things, canopies: [], undrawn: {}, country: "GB" } });
        r.camera.setMode("orbit");
        Object.assign(r.camera, { target: [0, 0, 0.6], distance: 4, yaw: -Math.PI / 2, pitch: 0.15 });
        const view = { agents: [], selectedId: null, timeOfDay: 13, colorMode: "natural" };
        r.render(view);
        r.render(view);
        const data = new Uint8Array(40 * 40 * 4);
        r.gl.readPixels((r.canvas.width >> 1) - 20, (r.canvas.height >> 1) - 20, 40, 40, r.gl.RGBA, r.gl.UNSIGNED_BYTE, data);
        return data;
      };
      const without = patch([]), withBin = patch([{ id: 1, kind: "bin", position: [0, 0], yaw: null }]);
      return without.reduce((sum, value, i) => sum + Math.abs(value - withBin[i]), 0) / without.length;
    });
    assert.ok(difference > 2, `${difference}`);
  } finally { await page.close(); }
});
