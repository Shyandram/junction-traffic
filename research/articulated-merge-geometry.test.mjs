import assert from "node:assert/strict";
import test from "node:test";

import { advanceTrailerHeading, compileArticulatedPath } from "./articulated-merge-geometry.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { createTowManeuver } from "./corridor-tow-dynamics.mjs";
import { compileRoutes } from "./route-geometry.mjs";

test("straight aligned bodies have the same outer longitudinal bounds as the original 16.5 m footprint", () => {
  const route = compileRoutes({ lanes: [{ id: "road", centerline_m: [[0, 0, 0], [100, 0, 0]], successors: [] }],
    movements: [] })(["road"]);
  const [tractor, trailer] = compileArticulatedPath(route, 10)(40.19);
  assert.equal(tractor.yaw_rad, 0);
  assert.equal(trailer.yaw_rad, 0);
  assert(Math.abs(tractor.position_m[0] + tractor.length_m / 2 - (40.19 + 8.25)) < 1e-12);
  assert(Math.abs(trailer.position_m[0] - trailer.length_m / 2 - (40.19 - 8.25)) < 1e-12);
});

test("piecewise straight trailer updates converge to the existing closed-form circular solution", () => {
  for (const direction of [-1, 1]) {
    const turn = direction * 0.5, radius = 20, drawbar = 8;
    const arc = createTowManeuver({ hitch_origin_m: [0, 0, 0], radius_m: radius, turn_rad: turn,
      tow_rear_offset_m: 3, load_hitch_offset_m: drawbar, tow_mass_kg: 6000, load_mass_kg: 1500,
      grip: 1, braked_mass_fraction: 1, tow_rolling_coefficient: 0, load_rolling_coefficient: 0,
      max_speed_mps: 2, max_drive_force_n: 7500, max_brake_force_n: 15000 });
    const expected = arc.sample(arc.duration_s).load.yaw_rad;
    const approximate = pieces => {
      let yaw = 0;
      const angle = turn / pieces;
      const chord = 2 * radius * Math.sin(Math.abs(angle) / 2);
      for (let i = 0; i < pieces; i++) yaw = advanceTrailerHeading(yaw, angle * (i + 0.5), chord, drawbar);
      return Math.abs(yaw - expected);
    };
    assert(approximate(100) < approximate(20) / 20);
    assert(approximate(200) < 1e-6);
  }
});

test("footprint audits ignore a vehicle's own two bodies and detect another vehicle in the same space", () => {
  const audit = createCorridorFootprintAudit({ includeSameSection: true, sweptActor: () => true });
  const body = { type: "articulated_vehicle", lane_id: "lane", position_m: [0, 0, 0], yaw_rad: 0,
    length_m: 5, width_m: 2, valid: true, body_owner_id: "truck" };
  const coupled = [{ ...body, id: "tractor" }, { ...body, id: "trailer" }];
  audit.step(coupled);
  audit.step(coupled);
  assert.equal(audit.result().overlapping_frames, 0);
  assert.equal(audit.result().swept_actors.overlapping_intervals, 0);
  const other = { ...body, id: "other", body_owner_id: "other" };
  audit.step([...coupled, other]);
  audit.step([...coupled, other]);
  assert.equal(audit.result().overlapping_frames, 2);
  assert.equal(audit.result().swept_actors.overlapping_intervals, 1);
});
