// G26 flag-on pins (plan Tasks 4 and 10), kept in fixtures-rear-axle/ apart from the flag-off fixtures/ (P12).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DT, SandboxWorld } from "./engine.js";
import { goldenOf } from "./regress/golden.mjs";
import { trajectories } from "./regress/kinematics-golden.mjs";
import { SCENARIOS, settingsFor } from "./scenarios.js";

test("flag-on single-vehicle trajectories are pinned as hex doubles (Node 24)", () => {
  assert.deepEqual(trajectories(), JSON.parse(readFileSync(new URL("./fixtures-rear-axle/kinematics-trajectories.json", import.meta.url))));
});

// Task 10: the flag-on counterparts of the flag-off pins in fixtures/ (P12). Never regenerated without listing the diff.
const ON = { kinematics: "rear-axle" };
const pinned = name => JSON.parse(readFileSync(new URL(`./fixtures-rear-axle/${name}`, import.meta.url)));
const root = fileURLToPath(new URL("../..", import.meta.url));

// G27 1b (T2): the top-level entries are the "pre-g27" pins; the "g27-1b" block pins the same cases under "off".
test("rear-axle golden: frames and metrics pinned; junction-flagger equals junction", async () => {
  const got = await goldenOf(root, { ...ON, behaviourLegacy: "pre-g27" });
  const { "g27-1b": _off, ...golden } = pinned("director-golden.json");
  void _off;
  assert.deepEqual(got, golden);
  assert.deepEqual(got["junction-flagger"], got.junction);
});
test("rear-axle golden: frames and metrics pinned; junction-flagger equals junction (g27-1b)", async () => {
  const got = await goldenOf(root, { ...ON, behaviourLegacy: "off" });
  assert.deepEqual(got, pinned("director-golden.json")["g27-1b"]);
  assert.deepEqual(got["junction-flagger"], got.junction);
});

// variants.test.mjs digestRun, with the kinematics flag on (procedure recorded in the fixture).
const CLASS_DIGEST_PROCEDURE = "junction scenario, settingsFor defaults except seed 7, vehicleDetail 'class' and kinematics " +
  "'rear-axle'; step 120 s at DT=0.05; every 1 s take observe([]).observation.agents and keep [id, position_m[0], " +
  "position_m[1], speed_mps]; sha256 of JSON.stringify([[time_s, rows]...])";
// `legacy` (G27 1b) is the run's behaviourLegacy; it is not part of the recorded settings, which describe the procedure.
function classDigest(legacy) {
  const junction = SCENARIOS.find(scene => scene.id === "junction");
  const world = new SandboxWorld(junction, settingsFor(junction, { seed: 7, maxFrames: 0, vehicleDetail: "class", ...ON, behaviourLegacy: legacy }));
  const every = Math.round(1 / DT), sequence = [];
  for (let i = 1; i <= Math.round(120 / DT); i++) {
    world.step({ observe: false });
    if (i % every !== 0) continue;
    const { agents } = world.observe([]).observation;
    sequence.push([i * DT, agents.map(a => [a.id, a.position_m[0], a.position_m[1], a.speed_mps])]);
  }
  const json = JSON.stringify(sequence);
  return { procedure: CLASS_DIGEST_PROCEDURE, scenario: "junction", seed: 7, durationS: 120, settings: { vehicleDetail: "class", ...ON },
    sha256: createHash("sha256").update(json).digest("hex"), snapshots: sequence.length,
    agentRows: sequence.reduce((n, [, rows]) => n + rows.length, 0) };
}

// G27 1b (T2): sha256/agentRows pin the "pre-g27" run; sha256_g27_1b/agentRows_g27_1b the same procedure under "off".
const offKeys = digest => Object.fromEntries(Object.entries(digest).filter(([key]) => key.endsWith("_g27_1b")));
const withoutOffKeys = digest => Object.fromEntries(Object.entries(digest).filter(([key]) => !key.endsWith("_g27_1b")));
test("rear-axle class-mode digest pinned", () => {
  const got = classDigest("pre-g27");
  // Written only on request, as variants.test.mjs UPDATE_CLASS_DIGEST does; list the diff in the report when used.
  if (process.env.UPDATE_REAR_AXLE_DIGEST) {
    writeFileSync(new URL("./fixtures-rear-axle/class-mode-digest.json", import.meta.url), JSON.stringify({ ...got, ...offKeys(pinned("class-mode-digest.json")) }, null, 2) + "\n");
  }
  assert.deepEqual(got, withoutOffKeys(pinned("class-mode-digest.json")));
});
test("rear-axle class-mode digest pinned (g27-1b)", () => {
  const got = classDigest("off");
  const expected = pinned("class-mode-digest.json");
  assert.equal(got.snapshots, expected.snapshots);
  assert.equal(got.agentRows, expected.agentRows_g27_1b);
  assert.equal(got.sha256, expected.sha256_g27_1b);
});
