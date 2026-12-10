// v0.9 T17: the G21 observer on synthetic frames (no field data). Run: node --test research/v09/g21-observer.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { CLASS_BRAKING_MPS2, DRY_BRAKING_LIMIT_MPS2, assertNoWeather, capabilityFor, alongHeadingSpeedOf, createG21Observer } from "./g21-observer.mjs";

// A straight approach: vehicles drive along +x, the stop line is x = 0, the upstream line x = -12 (the 12 m of the G15 packages).
const monitoring = {
  signal_group_id: "G",
  upstream: { id: "u", line_m: [[-12, -2, 0], [-12, 2, 0]], direction_xy: [1, 0] },
  stop: { id: "s", line_m: [[0, -2, 0], [0, 2, 0]], direction_xy: [1, 0] },
};
const STEP_NS = 1e8;
const agent = (id, frontX, speed, type = "car") => ({ id, type, valid: true, length_m: 4, width_m: 1.8, position_m: [frontX - 2, 0, 0], yaw_rad: 0, velocity_mps: [speed, 0, 0] });
const frame = (tick, state, agents) => ({ tick, agents, signals: { G: { state } } });

test("capability table: class values, override rows, sigma refusal, dry limit", () => {
  assert.equal(capabilityFor()("car"), 4.0);
  assert.equal(capabilityFor()("motorcycle"), 3.5);
  const set = { parameter_set: { entries: [{ quantity: "max_decel_mps2", level: "class", key: "car", median: 7.79, sigma: 0 }] } };
  assert.equal(capabilityFor(set)("car"), 7.79);
  assert.equal(capabilityFor(set)("motorcycle"), 3.5);
  const big = { parameter_set: { entries: [{ quantity: "max_decel_mps2", level: "class", key: "car", median: 20, sigma: 0 }] } };
  assert.equal(capabilityFor(big)("car"), DRY_BRAKING_LIMIT_MPS2);
  assert.equal(capabilityFor(set, 0.5)("car"), 0.5 * 7.79);
  assert.throws(() => capabilityFor({ parameter_set: { entries: [{ quantity: "max_decel_mps2", level: "class", key: "car", median: 7, sigma: 0.5 }] } }), /per-vehicle draw/);
  assert.throws(() => capabilityFor({ parameter_set: { entries: [{ quantity: "max_decel_mps2", sourceLevel: "class", sourceKey: "car", median: 7, sigma: 0, loadings: { z: 1 }, gamma: {} }] } }), /per-vehicle draw/);
  // the compiled shape of the frozen set (sourceLevel / sourceKey, empty loadings)
  const compiled = { parameter_set: { entries: [{ quantity: "max_decel_mps2", sourceLevel: "class", sourceKey: "car", median: 7.79, sigma: 0, loadings: {}, gamma: {}, gammaSigma: {}, delta: {} }] } };
  assert.equal(capabilityFor(compiled)("car"), 7.79);
  assert.throws(() => capabilityFor()("bus"), /no braking value/);
});

test("the class table equals profile.h corridor_profiles for car and motorcycle", () => {
  const text = readFileSync(new URL("../../native/core/world/profile.h", import.meta.url), "utf8");
  for (const [type, braking] of Object.entries(CLASS_BRAKING_MPS2)) {
    const row = text.split("\n").find(line => line.trim().startsWith(`{"${type}",`));
    assert.ok(row, type);
    const numbers = row.match(/-?\d+(\.\d+)?/g).map(Number);
    // {type, length, width, has_height, height, acceleration, braking, gap, ...}: braking is the 7th numeric field after the name
    assert.ok(numbers.includes(braking), `${type}: ${braking} in ${row}`);
  }
});

test("assertNoWeather refuses weather, drying and patches", () => {
  assertNoWeather({ model: "x" });
  for (const key of ["weather", "surface_drying", "surface_patches"]) assert.throws(() => assertNoWeather({ [key]: "w.json" }), new RegExp(key));
});

test("gate: a braking at exactly capability passes, 38 m/s2 is a violation, the first observation has no deceleration", () => {
  const obs = createG21Observer({ monitoring, stepNs: STEP_NS, capability: capabilityFor(), watch: ["v"] });
  // v: 8 m/s, then loses 0.4 m/s per tick (4 m/s2 = capability), then loses 3.8 m/s in one tick (38 m/s2)
  let speed = 8;
  const speeds = [speed];
  for (let i = 0; i < 5; i++) { speed -= 0.4; speeds.push(speed); }
  speeds.push(speed - 3.8 > 0 ? speed - 3.8 : 0);
  speeds.forEach((v, tick) => obs.observe(frame(tick, "green", [agent("v", -30 + tick, v)])));
  const result = obs.result();
  assert.equal(result.gate.decel_observations, speeds.length - 1);
  assert.equal(result.gate.violations, 1);
  assert.equal(result.gate.passes, false);
  assert.equal(result.gate.max_decel.tick, speeds.length - 1);
  assert.ok(result.gate.max_ratio.ratio > 1);
  // without the last tick the run passes at the capability edge (ratio 1 within rounding)
  const clean = createG21Observer({ monitoring, stepNs: STEP_NS, capability: capabilityFor() });
  speeds.slice(0, 6).forEach((v, tick) => clean.observe(frame(tick, "green", [agent("v", -30 + tick, v)])));
  const ok = clean.result();
  assert.equal(ok.gate.violations, 0);
  assert.ok(Math.abs(ok.gate.max_ratio.ratio - 1) < 1e-9);
});

test("v10 T3: the along-heading option adds a second gate; the planar gate stays as it was", () => {
  // a rider that drives at 6 m/s along its heading and, on one tick, moves 0.8 m/s sideways while braking at less than capability:
  // planar speed grows with the sideways part, so the planar gate may see a deceleration the heading speed does not.
  const turned = (speed, lateral) => ({ ...agent("m", -20, 0, "motorcycle"), velocity_mps: [speed, lateral, 0] });
  assert.equal(alongHeadingSpeedOf(turned(6, 0.8)), 6);
  assert.ok(Math.abs(alongHeadingSpeedOf({ ...turned(6, 0.8), yaw_rad: Math.PI / 2 }) - 0.8) < 1e-12);
  assert.equal(alongHeadingSpeedOf({ id: "x" }), null);
  const frames = [[5.9, 0.8], [5.6, 0.0], [5.3, 0.0]].map(([speed, lateral], tick) => frame(tick, "green", [turned(speed, lateral)]));
  const plain = createG21Observer({ monitoring, stepNs: STEP_NS, capability: capabilityFor() });
  const both = createG21Observer({ monitoring, stepNs: STEP_NS, capability: capabilityFor(), alongHeading: true });
  for (const f of frames) { plain.observe(f); both.observe(f); }
  const a = plain.result(), b = both.result();
  assert.equal(a.gate_along_heading, undefined, "no option, no extra key");
  const { gate_along_heading: extra, ...rest } = b;
  assert.deepEqual(rest, a, "the default output is unchanged by the option");
  assert.equal(extra.decel_observations, 2);
  assert.equal(extra.violations, 0);
  // tick 0 -> 1: planar speed hypot(5.9, 0.8) = 5.954 -> 5.6 reads 3.54 m/s2 against the 3.5 of a motorcycle (a violation of the planar measure only);
  // along the heading the same step is 5.9 -> 5.6 = 3.0 m/s2
  assert.equal(a.gate.violations, 1);
  assert.ok(Math.abs(extra.max_ratio.decel_mps2 - 3.0) < 1e-9);
  // a real hard braking is a violation on both measures
  const hard = createG21Observer({ monitoring, stepNs: STEP_NS, capability: capabilityFor(), alongHeading: true });
  hard.observe(frame(0, "green", [agent("v", -30, 8)]));
  hard.observe(frame(1, "green", [agent("v", -29, 3)]));
  assert.equal(hard.result().gate.violations, 1);
  assert.equal(hard.result().gate_along_heading.violations, 1);
});

test("a gap in the tracking (previous tick missing) is not a deceleration", () => {
  const obs = createG21Observer({ monitoring, stepNs: STEP_NS, capability: capabilityFor() });
  obs.observe(frame(0, "green", [agent("v", -20, 10)]));
  obs.observe(frame(1, "green", []));
  obs.observe(frame(2, "green", [agent("v", -20, 0)]));
  assert.equal(obs.result().gate.decel_observations, 0);
});

test("yellow onset: stationary vehicles before the line are counted, others are not", () => {
  const obs = createG21Observer({ monitoring, stepNs: STEP_NS, capability: capabilityFor(), watch: ["w", "absent"] });
  const cars = [
    agent("w", -0.01, 0), // stationary, front 0.01 m before the line: counted, on the line (< 0.05 m)
    agent("q", -6, 0.3), // stationary in the queue: counted, not on the line
    agent("m", -3, 4), // moving: in the window, not stationary
    agent("far", -14, 0), // upstream of the 12 m window: not counted
    agent("past", 2, 0), // already over the line: not counted
    { ...agent("ped", -1, 0), type: "pedestrian" },
  ];
  obs.observe(frame(0, "green", cars));
  obs.observe(frame(1, "green", cars));
  obs.observe(frame(2, "yellow", cars));
  obs.observe(frame(3, "yellow", cars)); // still yellow: no second onset
  obs.observe(frame(4, "red", cars));
  obs.observe(frame(5, "green", cars));
  obs.observe(frame(6, "yellow", cars)); // second onset
  const { yellow, watched } = obs.result();
  assert.equal(yellow.onsets, 2);
  assert.equal(yellow.in_window, 6);
  assert.equal(yellow.stationary, 4);
  assert.equal(yellow.strictly_zero, 2);
  assert.equal(yellow.on_line, 2);
  assert.equal(yellow.distinct_vehicles, 2);
  assert.deepEqual(yellow.stationary_vehicle_ids, ["q", "w"]);
  const w = watched.find(row => row.agent_id === "w");
  assert.equal(w.present, true);
  assert.equal(w.first_stationary_tick, 0);
  assert.equal(w.first_stationary_signal, "green");
  assert.equal(w.at_yellow_onset.length, 2);
  assert.equal(watched.find(row => row.agent_id === "absent").present, false);
});

test("a run that starts in yellow has no onset (there is no previous state)", () => {
  const obs = createG21Observer({ monitoring, stepNs: STEP_NS, capability: capabilityFor() });
  obs.observe(frame(0, "yellow", [agent("q", -5, 0)]));
  obs.observe(frame(1, "yellow", [agent("q", -5, 0)]));
  assert.equal(obs.result().yellow.onsets, 0);
});

test("event capability cross-check: a matching value passes, a different one is listed", () => {
  const obs = createG21Observer({ monitoring, stepNs: STEP_NS, capability: capabilityFor() });
  const events = [{ type: "queue_overrun", agent_id: "v", capability_mps2: 4.0 }, { type: "red_overrun", agent_id: "v", capability_mps2: 7.79 }, { type: "spawn", agent_id: "v" }];
  obs.observe(frame(0, "green", [agent("v", -20, 5)]), events);
  const check = obs.result().capability_event_check;
  assert.equal(check.checked, 2);
  assert.equal(check.mismatches.length, 1);
  assert.equal(check.mismatches[0].event_capability_mps2, 7.79);
});

test("no signal_group_id is refused", () => {
  assert.throws(() => createG21Observer({ monitoring: { ...monitoring, signal_group_id: undefined }, stepNs: STEP_NS, capability: capabilityFor() }), /signal_group_id/);
});

// ---- onFrame on the real C++ core with a synthetic package (no field data) ------------------------------------------------------------------
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildAmitThroughGeometry } from "../amit-corridor-geometry.mjs";
import { junctionCppRun } from "../../parity/amit-run-cpp.mjs";
import { SYNTHETIC_RUN as synthetic, markings, syntheticPackage } from "../../parity/test-support.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
test("onFrame sees every frame and its absence changes no byte of the run; the observer runs on the core's frames", { skip: !cli }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "v09-g21-"));
  try {
    const { observation } = buildAmitThroughGeometry(markings());
    const arrivals = [1, 5, 9, 13].map((tick, i) => ({ id: `q${i}`, type: "car", tick, start_lane_id: "approach", end_lane_id: "departure",
      desired_mps: 13, entry_speed_mps: 6, entry_front_s_m: observation.entry_front_s_m }));
    const manifestPath = await syntheticPackage(dir, { arrivals });
    const plain = await junctionCppRun(manifestPath, { ...synthetic, cli });
    let frames = 0;
    let lastTick = -1;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const observer = createG21Observer({ monitoring: manifest.closed_loop.study.monitoring, stepNs: manifest.step_ns, capability: capabilityFor() });
    const seen = await junctionCppRun(manifestPath, { ...synthetic, cli, onFrame: (frame, events) => { frames++; lastTick = frame.tick; assert.ok(Array.isArray(events)); observer.observe(frame, events); } });
    assert.equal(seen.frames_sha256, plain.frames_sha256);
    assert.equal(frames, manifest.duration_ticks + 1);
    assert.equal(lastTick, manifest.duration_ticks);
    const result = observer.result();
    assert.equal(result.frames, frames);
    assert.ok(result.gate.decel_observations > 0);
    assert.equal(result.gate.violations, 0, JSON.stringify(result.gate.violation_rows));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
