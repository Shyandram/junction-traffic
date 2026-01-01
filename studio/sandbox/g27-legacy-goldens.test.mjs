// G27 phase 1b: the sandbox goldens under the legacy flag set. A guard test (Task 3): with behaviourLegacy "pre-g27" the
// sandbox reproduces the BASE goldens, before and after the engine moved onto the D11 streams. Tasks 4 and 8 extend this file.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { DT, SandboxWorld } from "./engine.js";
import { goldenOf } from "./regress/golden.mjs";
import { SCENARIOS, settingsFor } from "./scenarios.js";

const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const root = fileURLToPath(new URL("../..", import.meta.url));

// variants.test.mjs digestRun at seed 7, 120 s, class mode (the procedure recorded in class-mode-digest.json).
function classDigest(settings) {
  const junction = SCENARIOS.find(scene => scene.id === "junction");
  const world = new SandboxWorld(junction, settingsFor(junction, { seed: 7, maxFrames: 0, vehicleDetail: "class", ...settings }));
  const every = Math.round(1 / DT), sequence = [];
  for (let i = 1; i <= Math.round(120 / DT); i++) {
    world.step({ observe: false });
    if (i % every !== 0) continue;
    const { agents } = world.observe([]).observation;
    sequence.push([i * DT, agents.map(a => [a.id, a.position_m[0], a.position_m[1], a.speed_mps])]);
  }
  return createHash("sha256").update(JSON.stringify(sequence)).digest("hex");
}

test("pre-g27 sandbox reproduces BASE goldens", async () => {
  const { "g27-1b": _new, ...legacy } = fixture("director-golden.json");
  void _new;
  assert.deepEqual(await goldenOf(root, { behaviourLegacy: "pre-g27" }), legacy);
  assert.equal(classDigest({ behaviourLegacy: "pre-g27" }), fixture("class-mode-digest.json").sha256);
});

// Task 4 (D14/D15): the renames move no sandbox golden. Every Task 3 golden is asserted under both flag states.
test("renames move no sandbox golden", async () => {
  const golden = fixture("director-golden.json");
  const { "g27-1b": off, ...legacy } = golden;
  assert.deepEqual(await goldenOf(root, { behaviourLegacy: "off" }), off);
  assert.deepEqual(await goldenOf(root, { behaviourLegacy: "pre-g27" }), legacy);
  assert.equal(classDigest({ behaviourLegacy: "pre-g27" }), fixture("class-mode-digest.json").sha256);
  assert.equal(classDigest({ behaviourLegacy: "off" }), fixture("class-mode-digest.json").sha256_g27_1b);
});
