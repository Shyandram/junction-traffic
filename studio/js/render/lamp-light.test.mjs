import assert from "node:assert/strict";
import test from "node:test";

import { countryData } from "../countries/index.js";
import { createEnvironment, updateEnvironment } from "./environment.js";
import { lampLight, lampShown, linearOf, roundLamp } from "./lamp-light.js";

test("a chromaticity becomes linear sRGB: the white point is grey, the primaries are themselves", () => {
  for (const [xy, Y, expected] of [[[0.3127, 0.3290], 1, [1, 1, 1]], [[0.64, 0.33], 0.2126, [1, 0, 0]], [[0.30, 0.60], 0.7152, [0, 1, 0]], [[0.15, 0.06], 0.0722, [0, 0, 1]]])
    linearOf(xy, Y).forEach((value, k) => assert.ok(Math.abs(value - expected[k]) < 0.01, `${xy}: ${value}`));
});

test("a lamp's light grows with its intensity; what the lens mirrors does not", () => {
  const [weak, strong, none] = [200, 400, 0].map(candela => roundLamp("red", candela));
  assert.ok(Math.abs((strong[0] - none[0]) - 2 * (weak[0] - none[0])) < 1e-9);
  assert.equal(strong[1], none[1]);
});

test("every country gives the intensity of its three lamps, and the luminance of a hand", () => {
  for (const code of ["TW", "GB", "US", "JP", null]) {
    const data = countryData(code), walk = data.signal.pedestrian;
    for (const lamp of ["red", "yellow", "green"]) assert.ok(data.lampIntensity_cd[lamp] >= 100, `${code} ${lamp}`);
    if (walk.symbol === "hand") for (const lamp of ["red", "green"]) assert.ok(walk.luminance_cd_m2[lamp] >= 1400, `${code} ${lamp}`);
  }
});

test("the hand is orange, redder than an amber lamp and yellower than a red one; the walking person is white", () => {
  const share = light => light[1] / light[0], [r, g, b] = lampShown(lampLight("white", 5300));
  assert.ok(share(roundLamp("red", 400)) < share(lampLight("orange", 3750)) && share(lampLight("orange", 3750)) < share(roundLamp("yellow", 400)));
  assert.ok(Math.max(r, g, b) - Math.min(r, g, b) < 0.03, `${[r, g, b]}`);
});

test("a lamp is drawn as bright at every hour: through dusk too the exposure is taken out", () => {
  const env = createEnvironment();
  for (let timeOfDay = 0; timeOfDay < 24; timeOfDay += 0.25) {
    updateEnvironment(env, { timeOfDay }, true, [0, 0, 0], 0);
    assert.ok(Math.abs(env.signal * env.exposure - 1.6) < 1e-9, `${timeOfDay} h: ${env.signal * env.exposure}`);
  }
});
