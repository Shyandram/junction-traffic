// v0.4 T10a item 4: an F0 template of 2 or 3 lanes, one entrance and a dead-end acceleration lane failed to load at length 2500 m with
// "Expected straight aligned lane-change geometry: req-e1" (T5b finding) and loaded at 2000, 2200, 2400 and 2600 m. The cause is in
// native/core/world/lane_change.cpp straight_axis: the template's vertex at the end of the transfer window is 429.99999999999994 m at
// 2500 m (430 m at 2600 m), so the next span starts 6e-14 m inside the window and is taken as part of it. The window ends are compared
// without the tolerance (kEps) the rest of the function uses. Skipped when JUNCTION_CORE_CLI is unset.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { buildFreewayTemplate, freewayScenario } from "../freeway-template.mjs";
import { writeFreewayPackage } from "../freeway-package.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
// Fixture values (not model values, not tuned): Vd 100 rural, one 60 km/h entrance at 300 m.
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const ENTRANCE = { kind: "entrance_parallel", id: "e1", side: "right", at_m: 300, ramp_lanes: 1, ...RAMP };

async function load(t, lanes, length_m, acceleration_lane) {
  const mainline = { design_speed_kph: 100, lanes, length_m, road_kind: "freeway", setting: "rural", speed_limit_mps: 100 / 3.6 };
  const template = buildFreewayTemplate({ mainline, elements: [ENTRANCE], vehicle_types: ["car"] }, { acceleration_lane });
  const scenario = freewayScenario(template, {
    arrivals: [{ id: "a", tick: 5, type: "car", start_lane_id: "through-0", end_lane_id: "through-0", desired_mps: 25, entry_speed_mps: 15 }],
    duration_ticks: 50, seed: 1, closed_loop: { following: "leader-braking-v1" },
  });
  const root = await mkdtemp(join(tmpdir(), "junction-v04-tol-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return writeFreewayPackage(scenario, join(root, "pkg"), { cli });
}

for (const lanes of [2, 3]) {
  test(`v04 a ${lanes}-lane template with a dead-end entrance loads at 2500 m, as at the lengths around it`, { skip: !cli }, async t => {
    for (const length of [2400, 2500, 2600]) await load(t, lanes, length, "dead-end");
  });
}

test("v04 the end-merge template loads at 2500 m", { skip: !cli }, async t => {
  await load(t, 3, 2500, "end-merge");
});
