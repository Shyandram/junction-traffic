import assert from "node:assert/strict";
import test from "node:test";

import { compileDriverVisibility } from "./driver-visibility.mjs";
import { compileWeather } from "./corridor-weather.mjs";
import { compareDriverVisibility, compareRadarWarning } from "./corridor-driver-visibility-demo.mjs";

const observer = { id: "eyes", agent_id: "ego", target_ids: ["walker"], eye_offset_m: [0, 0, 1.2], range_m: 25,
  half_fov_rad: Math.PI / 3 };
const actor = (id, type, position_m, dimensions, yaw_rad = 0) => ({ id, type, valid: true, position_m, yaw_rad,
  length_m: dimensions[0], width_m: dimensions[1], height_m: dimensions[2], velocity_mps: [0, 0, 0] });
const ego = actor("ego", "car", [0, 0, 0], [4.5, 1.85, 1.5]);
const walker = actor("walker", "pedestrian", [12, 0, 0], [0.5, 0.5, 1.7]);
const box = (id, top, base = 0) => ({ id, min_m: [5, -1, base], max_m: [6, 1, top] });
const observe = (config, agents, weather, physics_objects) => compileDriverVisibility(config).sample({ tick: 0,
  time_ns: 0, agents, ...(physics_objects && { physics_objects }) }, weather)[0];

test("driver vision distinguishes partial exposure, moving blockers and an elevated road", () => {
  const partial = observe({ observers: [observer], obstacles: [box("wall", 1.1), box("upper", 7, 6)] }, [ego, walker]);
  assert.deepEqual(partial.eye_position_m, [0, 0, 1.2]);
  assert.deepEqual(partial.targets, [{ target_id: "walker", status: "visible", clear_rays: 1, visible_rays: 1,
    blocker_ids: ["wall"] }]);
  const van = actor("van", "heavy_vehicle", [6, 0, 0], [5, 2, 2.4], Math.PI / 8);
  const hidden = observe({ observers: [observer] }, [ego, walker], undefined, [van]);
  assert.deepEqual(hidden.targets, [{ target_id: "walker", status: "occluded", clear_rays: 0, visible_rays: 0, blocker_ids: ["van"] }]);
  const overpass = observe({ observers: [observer], obstacles: [box("upper", 7, 6)] }, [ego, walker]);
  assert.equal(overpass.targets[0].visible_rays, 3);
});

test("driver vision reports range, absence and fog separately from obstruction", () => {
  const fog = compileWeather({ volumes: [{ id: "fog", min_m: [2, -2, -1], max_m: [9, 2, 3], tick: 0, until_tick: 3,
    optical_extinction_per_m: 1 }] });
  const attenuated = observe({ observers: [observer] }, [ego, walker], fog);
  assert.deepEqual(attenuated.targets, [{ target_id: "walker", status: "attenuated", clear_rays: 3, visible_rays: 0, blocker_ids: [] }]);
  assert.equal(observe({ observers: [observer] }, [ego, { ...walker, position_m: [-12, 0, 0] }]).targets[0].status, "outside_view");
  assert.deepEqual(observe({ observers: [observer] }, [ego]).targets, [{ target_id: "walker", status: "target_unavailable" }]);
  assert.equal(observe({ observers: [observer] }, [walker]).status, "observer_unavailable");
  assert.throws(() => compileDriverVisibility({ observers: [{ ...observer, target_ids: ["ego"] }] }), /driver visibility/i);
});

// G27 1b (rulings 1b-AI, 1b-AL, R22): the closed-loop cases keep their pre-g27 form on "pre-g27" (the car holds at the line: it never gets near the runner in the fog) and have an "(g27-1b)" twin on
// "off", where the car brakes at capability, crosses the line and keeps rolling toward the runner: in the fog it sees the runner when it gets within range (the "visible" ticks below), and the
// radar scans of the runner differ accordingly. The runner keeps walking (ruling 1b-AL: a walker already in the band is protected, the car yields), nobody overlaps and all four road users complete.
function visibilityCases(behaviourLegacy, fogVisibleTick) {
  const { cases: { clear, occluded, fog }, reaction_delay_ticks } = compareDriverVisibility({ behaviourLegacy });
  assert.equal(clear.first_brake_tick, clear.first_cap_tick);
  assert.equal(clear.first_cap_tick - clear.first_visible_tick, reaction_delay_ticks + 1);
  assert.equal(occluded.first_visible_tick - clear.first_visible_tick, 8);
  assert(occluded.statuses.occluded > 0);
  assert.equal(occluded.first_cap_tick - occluded.first_visible_tick, reaction_delay_ticks + 1);
  assert.equal(occluded.first_brake_tick, occluded.crossing_entry_tick);
  assert(occluded.first_brake_tick < occluded.first_cap_tick);
  assert.equal(fog.first_visible_tick, fogVisibleTick);
  assert.equal(fog.first_cap_tick, null);
  assert(fog.statuses.attenuated > 0);
  assert.equal(fog.first_brake_tick, fog.crossing_entry_tick);
  for (const outcome of [clear, occluded, fog]) {
    assert.equal(outcome.completed, 4);
    assert.equal(outcome.bridge_exit_tick, clear.bridge_exit_tick);
    assert(outcome.body_comparable_frames > 0, "the trial must inspect frames with both road users present");
    assert.equal(outcome.body_overlap_frames, 0);
  }
}

test("closed-loop visibility cases distinguish driver reaction from crossing protection", () => visibilityCases("pre-g27", null));
test("closed-loop visibility cases distinguish driver reaction from crossing protection (g27-1b)", () => visibilityCases("off", 222));

function radarCases(behaviourLegacy, expected) {
  const { cases: { fog, "radar-fog": forward, "radar-blind": blind } } = compareRadarWarning({ behaviourLegacy });
  assert(forward.radar.installed);
  assert.deepEqual(forward.radar.target_present_scans, expected.forward);
  assert.equal(forward.radar.first_echo_tick, 201);
  assert.equal(forward.radar.first_echo_matches_runner, true);
  assert.equal(forward.first_cap_tick, 206);
  assert.equal(forward.first_brake_tick, forward.first_cap_tick);
  assert(forward.first_brake_tick < forward.crossing_entry_tick);
  assert(blind.radar.installed);
  assert.deepEqual(blind.radar.target_present_scans, expected.blind);
  assert.equal(blind.radar.first_echo_tick, null);
  assert.equal(fog.radar.installed, false);
  assert.deepEqual(fog.radar.target_present_scans, { unsampled: 0, empty: 0, echo: 0 });
  for (const outcome of [fog, blind]) {
    assert.equal(outcome.first_cap_tick, null);
    assert.equal(outcome.first_brake_tick, outcome.crossing_entry_tick);
  }
  for (const [outcome, visible] of [[forward, expected.visible.forward], [blind, expected.visible.blind], [fog, expected.visible.fog]]) {
    assert.equal(outcome.first_visible_tick, visible);
    assert.equal(outcome.body_overlap_frames, 0);
    assert.equal(outcome.completed, 4);
    assert.equal(outcome.bridge_exit_tick, fog.bridge_exit_tick);
  }
}

test("a forward radar echo changes braking while empty scans and absent hardware do not", () => radarCases("pre-g27", {
  forward: { unsampled: 14, empty: 0, echo: 14 }, blind: { unsampled: 14, empty: 14, echo: 0 }, visible: { forward: null, blind: null, fog: null } }));
test("a forward radar echo changes braking while empty scans and absent hardware do not (g27-1b)", () => radarCases("off", {
  forward: { unsampled: 14, empty: 2, echo: 12 }, blind: { unsampled: 14, empty: 13, echo: 1 }, visible: { forward: 226, blind: 222, fog: 222 } }));
