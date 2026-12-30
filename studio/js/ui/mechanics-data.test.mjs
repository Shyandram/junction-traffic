import assert from "node:assert/strict";
import test from "node:test";

import { buildMechanicsData, bodyMeasures, collectFromSource, collisionCurves, compactFrame, contactEvents, hasMargin, hasWeather, involvedIds,
  riderOutcomeEvents, sensorScans, unavailableCharts, volumeContains, weatherAtPoint } from "./mechanics-data.js";

const near = (actual, expected, eps = 1e-9) => assert.ok(Math.abs(actual - expected) <= eps, `${actual} != ${expected}`);
const agent = (id, x, vx, extra = {}) => ({ id, type: "car", position_m: [x, 0, 0], velocity_mps: [vx, 0, 0], physics_state: "moving", ...extra });
const frame = (time, observation) => ({ time, observation: { tick: Math.round(time * 10), ...observation } });
const contactEvent = (over = {}) => ({ type: "contact", tick: 4, time: 0.4, agent_ids: ["a", "b"], kind: "rear_end", severity: "moderate", closing_speed_mps: 6,
  relative_speed_mps: 6, dissipated_energy_j: 1200, normal_impulse_ns: 3000, position_m: [10, 0, 0.7],
  damage: [{ zone: "front", crush_m: 0.1, energy_j: 700, delta_v_mps: 2, disabled: false }, { zone: "rear", crush_m: 0.2, energy_j: 500, delta_v_mps: 4, disabled: true }], ...over });

// Two cars, one frame per 0.1 s. a: 10 m/s until 0.4 s, then 4 m/s. b: stopped at x = 20 until 0.4, then 2 m/s.
// Hand values: a drops 6 m/s in 0.1 s = 60 m/s^2; b gains speed (negative deceleration).
function crashFrames() {
  const v = [10, 10, 10, 10, 4, 4, 4, 4];
  const frames = [];
  let x = 0;
  v.forEach((speed, index) => {
    frames.push(frame(index / 10, { agents: [agent("a", x, speed), agent("b", 20 + (index >= 4 ? (index - 4) * 0.2 : 0), index >= 4 ? 2 : 0), agent("far", 99, 5)] }));
    x += speed * 0.1;
  });
  return frames.map(item => compactFrame(item, new Set(["a", "b"])));
}

test("contactEvents reads described and raw events, keeps the in-step contact time and drops malformed rows", () => {
  const raw = contactEvent({ contact_time_ns: 0.348e9 });
  const list = contactEvents([{ raw, time: 0.4, tick: 4 }, { type: "spawn" }, { type: "contact", agent_ids: ["x"] }, contactEvent({ tick: 6, time: undefined })], { stepS: 0.1 });
  assert.equal(list.length, 2);
  near(list[0].time_s, 0.348);
  assert.deepEqual(list[0].ids, ["a", "b"]);
  assert.equal(list[0].damage[1].delta_v_mps, 4);
  assert.equal(list[0].damage[1].disabled, true);
  // No time on the event: the tick times the step; a contact_time_ns outside its step is ignored.
  near(list[1].time_s, 0.6);
  const outside = contactEvents([{ raw: contactEvent({ contact_time_ns: 9e9 }), time: 0.4 }]);
  near(outside[0].time_s, 0.4);
  assert.deepEqual(contactEvents([], {}), []);
  assert.deepEqual(contactEvents(undefined), []);
});

test("two contacts on one frame are both listed", () => {
  const list = contactEvents([contactEvent(), contactEvent({ agent_ids: ["a", "c"] })]);
  assert.equal(list.length, 2);
  assert.deepEqual(list.map(item => item.index), [0, 1]);
});

test("involvedIds covers contact parties and riders", () => {
  const ids = involvedIds([contactEvent(), { type: "rider_outcome", agent_id: "m", tick: 5, outcome: "thrown_over" }]);
  assert.deepEqual([...ids].sort(), ["a", "b", "m", "m-rider"]);
});

test("collisionCurves: speed, deceleration and displacement match the hand calculation", () => {
  const frames = crashFrames();
  const [contact] = contactEvents([contactEvent({ contact_time_ns: 0.35e9 })]);
  const curves = collisionCurves(frames, contact);
  const [a, b] = curves.participants;
  assert.equal(a.id, "a");
  assert.equal(a.speed.length, 8);
  near(a.speed[0].t_s, -0.35);
  near(a.speed[0].v, 10);
  // Seven differences; the one between 0.3 s and 0.4 s is 60 m/s^2 and sits at 0.35 s, i.e. at 0 s from the contact.
  assert.equal(a.decel.length, 7);
  const spike = a.decel.find(point => Math.abs(point.v - 60) < 1e-9);
  assert.ok(spike);
  near(spike.t_s, 0);
  near(a.peak_decel_mps2, 60);
  near(a.decel[0].v, 0);
  // b speeds up from rest: negative "deceleration"; its peak is the largest positive one (none, all <= 0 except zeros).
  assert.ok(b.decel.every(point => point.v <= 1e-9));
  // The reference frame is the last one at or before the contact time: 0.3 s (x = 3.0). Frames 0.4 s onward: displacement from there.
  near(a.disp[0].t_s, -0.05);
  near(a.disp[0].v, 0);
  // Positions: 3.0 at the reference frame (0.3 s), then 4.0, 4.4, 4.8, 5.2.
  near(a.disp.at(-1).v, 2.2);
  near(curves.ref_time_s, 0.3);
  near(a.frame_spacing_s, 0.1);
});

test("collisionCurves displacement values are exact", () => {
  const frames = crashFrames();
  const [contact] = contactEvents([contactEvent()]);
  const [a] = collisionCurves(frames, contact).participants;
  // contact at 0.4 s: reference frame is 0.4 s itself (x = 4.0). Positions after: 4.4, 4.8, 5.2 -> 0.4, 0.8, 1.2 m (speed 4 after the hit).
  const after = a.disp.filter(point => point.t_s >= -1e-9).map(point => Number(point.v.toFixed(9)));
  assert.deepEqual(after, [0, 0.4, 0.8, 1.2]);
});

test("collisionCurves: a missing frame for one party leaves a gap, never a zero", () => {
  const frames = crashFrames();
  delete frames[2].agents.a;
  const [contact] = contactEvents([contactEvent()]);
  const [a] = collisionCurves(frames, contact).participants;
  assert.equal(a.speed.length, 7);
  // The differences next to the missing frame (1->2 and 2->3) do not exist; none is invented across the gap.
  assert.equal(a.decel.length, 5);
  assert.ok(a.decel.every(point => Number.isFinite(point.v)));
});

test("collisionCurves: window limits and an agent that is not in the replay", () => {
  const frames = crashFrames();
  const [contact] = contactEvents([contactEvent()]);
  const narrow = collisionCurves(frames, contact, { beforeS: 0.15, afterS: 0.15 }).participants[0];
  assert.deepEqual(narrow.speed.map(point => Math.round(point.t_s * 10)), [-1, 0, 1]);
  const ghost = collisionCurves(frames, { ...contact, ids: ["a", "nobody"] }).participants[1];
  assert.deepEqual([ghost.speed, ghost.decel, ghost.disp], [[], [], []]);
  assert.equal(ghost.peak_decel_mps2, null);
});

test("bodyMeasures: a struck pedestrian", () => {
  // Person p stands at x = 10, is hit at 0.4 s (closing 10 m/s; the 0.4 s frame is the reference, x = 10.5) and slides to x = 13 (settled at 0.8 s).
  const frames = [];
  const speeds = [0, 0, 0, 0, 8, 5, 3, 1, 0, 0];
  const xs = [10, 10, 10, 10, 10.5, 11.5, 12.5, 13, 13, 13];
  speeds.forEach((v, index) => {
    const settled = index >= 8;
    frames.push(compactFrame(frame(index / 10, {
      agents: [{ id: "p", type: "pedestrian", position_m: [xs[index], 0, 0], velocity_mps: [v, 0, 0], physics_state: settled ? "settled" : "moving" }, agent("car", 0, 10)],
      ragdolls: index >= 4 ? [{ id: "p", physics_state: settled ? "settled" : "moving", peak_speed_mps: index === 4 ? 8 : 8.5 }] : [],
    }), new Set(["p", "car"])));
  });
  const contacts = contactEvents([contactEvent({ agent_ids: ["p", "car"], kind: "pedestrian", closing_speed_mps: 10, tick: 4, time: 0.4,
    damage: [null, { zone: "front", crush_m: 0.05, energy_j: 4000, delta_v_mps: 0.7, disabled: false }] })]);
  const [person] = bodyMeasures(frames, contacts, []);
  assert.equal(person.kind, "pedestrian");
  assert.equal(person.id, "p");
  assert.equal(person.struck_by, "car");
  near(person.closing_speed_mps * 3.6, 36);
  near(person.body_peak_speed_mps, 8.5);
  near(person.moved_m, 2.5);
  near(person.rest_s, 0.4);
  near(person.vehicle_delta_v_mps, 0.7);
  assert.equal(person.curve[0].v, 8);
  assert.equal(person.vehicle_severity, "moderate");
  // Nobody hit: no entries.
  assert.deepEqual(bodyMeasures(frames, [], []), []);
});

test("bodyMeasures: a pedestrian who never settles has no rest time", () => {
  const frames = [0, 1, 2, 3].map(i => compactFrame(frame(i / 10, { agents: [{ id: "p", type: "pedestrian", position_m: [i, 0, 0], velocity_mps: [5, 0, 0], physics_state: "moving" }] }), new Set(["p", "c"])));
  const contacts = contactEvents([contactEvent({ agent_ids: ["p", "c"], kind: "pedestrian", tick: 1, time: 0.1 })]);
  const [person] = bodyMeasures(frames, contacts, []);
  assert.equal(person.rest_s, null);
  near(person.moved_m, 2);
});

test("bodyMeasures: riders, with and without leaving the bike", () => {
  const outcomes = riderOutcomeEvents([{ type: "rider_outcome", agent_id: "m1", tick: 4, outcome: "thrown_over", position_m: [5, 0, 1] },
    { type: "rider_outcome", agent_id: "m2", tick: 4, outcome: "stayed", position_m: [9, 9, 0] }]);
  assert.equal(outcomes.length, 2);
  const frames = [];
  for (let i = 0; i < 8; i++) {
    const rows = i >= 4 ? [{ source_vehicle_id: "m1", id: "m1-rider", position_m: [5 + i - 4, 0, 0], velocity_mps: [6, 0, 8], phase: i >= 6 ? "rest" : "airborne", outcome: "thrown_over", airtime_s: Math.min(0.2 * (i - 3), 0.5) }] : [];
    frames.push(compactFrame(frame(i / 10, { agents: [agent("m1", 5, 1, { type: "motorcycle" }), agent("m2", 9, 1, { type: "motorcycle" })], riders: rows }), new Set(["m1", "m2", "m1-rider"])));
  }
  const contacts = contactEvents([contactEvent({ agent_ids: ["ov", "m1"], kind: "side", tick: 4, time: 0.4, closing_speed_mps: 15,
    damage: [{ zone: "front", crush_m: 0, energy_j: 1, delta_v_mps: 2, disabled: false }, { zone: "left", crush_m: 0.3, energy_j: 2, delta_v_mps: 11, disabled: true }] })]);
  const people = bodyMeasures(frames, contacts, outcomes);
  const thrown = people.find(item => item.bike_id === "m1");
  assert.equal(thrown.outcome_label, "Thrown over");
  near(thrown.airtime_s, 0.5);
  near(thrown.moved_m, 2);
  near(thrown.rest_s, 0.2);
  assert.equal(thrown.struck_by, "ov");
  near(thrown.vehicle_delta_v_mps, 2);
  assert.equal(thrown.separated, true);
  const stayed = people.find(item => item.bike_id === "m2");
  assert.equal(stayed.separated, false);
  assert.equal(stayed.airtime_s, null);
  assert.deepEqual(stayed.curve, []);
});

test("volumeContains and weatherAtPoint follow the core's rain rule", () => {
  const shelter = { id: "s", min_m: [0, 0, 0], max_m: [10, 10, 5], tick: 0, until_tick: 100, optical_extinction_per_m: 0, rain_mm_h: 0, shelter_from_ambient: true };
  const fog = { id: "f", min_m: [20, 0, 0], max_m: [30, 10, 5], tick: 10, until_tick: 50, optical_extinction_per_m: 0.12, rain_mm_h: 3 };
  const weather = { volumes: [shelter, fog], ambient: { condition: "heavy_rain", rain_mm_h: 100 } };
  assert.equal(volumeContains(shelter, [5, 5, 1]), true);
  assert.equal(volumeContains(shelter, [10, 5, 1]), false); // the upper bound is exclusive for a box
  assert.deepEqual(weatherAtPoint(weather, [5, 5, 1], 20), { rain_mm_h: 0, fog_per_m: 0 }); // inside the shelter: no ambient rain
  assert.deepEqual(weatherAtPoint(weather, [50, 5, 1], 20), { rain_mm_h: 100, fog_per_m: 0 }); // outside everything: ambient
  assert.deepEqual(weatherAtPoint(weather, [25, 5, 1], 20), { rain_mm_h: 100, fog_per_m: 0.12 }); // fog volume: max(3, ambient)
  assert.deepEqual(weatherAtPoint(weather, [25, 5, 1], 5), { rain_mm_h: 100, fog_per_m: 0 }); // before the volume starts
  assert.deepEqual(weatherAtPoint(weather, [25, 5, 1], 50), { rain_mm_h: 100, fog_per_m: 0 }); // at until_tick it is over
  assert.deepEqual(weatherAtPoint({ volumes: [fog] }, [25, 5, 1], 20), { rain_mm_h: 3, fog_per_m: 0.12 }); // no ambient block
  assert.deepEqual(weatherAtPoint(null, [1, 1, 1], 0), { rain_mm_h: null, fog_per_m: null });
  // A volume with a floor triangle (a sloping base) and a height.
  const sloped = { min_m: [0, 0, 0], max_m: [10, 10, 3], floor_triangle_m: [[0, 0, 0], [10, 0, 0], [0, 10, 1]], height_m: 2 };
  assert.equal(volumeContains(sloped, [1, 1, 0.5]), true);
  assert.equal(volumeContains(sloped, [1, 9, 0.5]), false); // below the sloped floor there (floor z = 0.9)
  assert.equal(volumeContains(sloped, [9, 9, 0.5]), false); // outside the triangle (u + v > 1)
});

test("sensorScans keeps only real targets as detection range and counts clutter and unavailable scans apart", () => {
  const rain = { volumes: [{ id: "shelter", min_m: [0, -2, -1], max_m: [100, 2, 3], tick: 0, until_tick: 100, optical_extinction_per_m: 0, rain_mm_h: 0, shelter_from_ambient: true }],
    ambient: { condition: "heavy_rain", rain_mm_h: 100 } };
  const scan = (sensor_id, tick, echoes, extra = {}) => ({ sensor_id, type: "radar", tick, ...extra, detections: echoes });
  const frames = [
    frame(0.0, { range_measurements: [scan("open", 0, [{ range_m: 80, detection_margin_db: 3, rain_attenuation_db: 0 }]), scan("tun", 0, [{ range_m: 60 }])], weather: rain }),
    frame(0.1, { range_measurements: [
      scan("open", 1, [{ range_m: 80, detection_margin_db: 1, rain_attenuation_db: 2 }, { range_m: 95, return_kind: "rain_clutter" }, { range_m: 40, return_kind: "hard_target" }]),
      scan("tun", 1, [], { status: "mount_damaged" })], weather: rain }),
    frame(0.2, { range_measurements: [scan("open", 2, [{ range_m: 90, return_kind: "fog_backscatter" }])], weather: rain }),
  ].map(item => compactFrame(item, new Set()));
  // `open` is mounted far from the shelter, `tun` inside it (pose or the scene's fixed position).
  frames[0].scans[0].pos = [50, 20, 1];
  frames[0].scans[1].pos = [50, 0, 1];
  frames[1].scans[0].pos = [50, 20, 1];
  frames[2].scans[0].pos = [50, 20, 1];
  const sensors = sensorScans(frames, [{ id: "open", range_m: 100 }, { id: "tun", range_m: 100 }]);
  const open = sensors.find(item => item.id === "open");
  const tun = sensors.find(item => item.id === "tun");
  assert.equal(open.rated_range_m, 100);
  assert.deepEqual(open.scans.map(item => item.farthest_m), [80, 80, null]); // the 95 m rain clutter is not a target; the third scan saw no target
  assert.deepEqual(open.scans.map(item => item.clutter), [0, 1, 1]);
  assert.deepEqual(open.scans.map(item => item.targets), [1, 2, 0]);
  assert.deepEqual(open.scans.map(item => item.rain_mm_h), [100, 100, 100]);
  assert.equal(open.scans[1].margin_db, 1);
  assert.equal(tun.scans.length, 1);
  assert.equal(tun.scans[0].rain_mm_h, 0);
  assert.equal(tun.unavailable, 1);
  assert.equal(hasMargin(sensors), true);
  assert.equal(hasWeather(sensors), true);
  assert.equal(hasMargin(sensorScans([], [])), false);
  assert.deepEqual(sensorScans([], []), []);
});

test("buildMechanicsData of a replay without contacts, people or sensors is empty, not broken", () => {
  const frames = [0, 1, 2].map(i => compactFrame(frame(i / 10, { agents: [agent("a", i, 5)] }), new Set()));
  const data = buildMechanicsData({ frames, events: [{ raw: { type: "spawn", tick: 0 }, time: 0 }], stepS: 0.1 });
  assert.deepEqual([data.contacts, data.curves, data.people, data.sensors], [[], [], [], []]);
  assert.equal(data.frameCount, 3);
  const none = buildMechanicsData({ frames: [], events: [], stepS: 0.1 });
  assert.equal(none.frameCount, 0);
  assert.equal(none.duration_s, 0);
});

test("collectFromSource reads a ReplaySource-shaped object and keeps only the involved agents", async () => {
  const frames = crashFrames().length ? [0, 1, 2, 3, 4, 5, 6, 7].map(i => ({ time: i / 10 })) : [];
  const observations = [10, 10, 10, 10, 4, 4, 4, 4].map((v, i) => ({ tick: i, agents: [agent("a", i, v), agent("b", 20, i >= 4 ? 2 : 0), agent("far", 99, 5)] }));
  const source = { frames, frame: index => observations[index], stepSeconds: 0.1, scenes: [{ range_sensors: { sensors: [{ id: "s", range_m: 50 }] } }],
    events: [{ raw: contactEvent(), time: 0.4, tick: 4 }] };
  const progress = [];
  const data = await collectFromSource(source, { onProgress: (done, total) => progress.push([done, total]), chunk: 3 });
  assert.equal(data.contacts.length, 1);
  assert.equal(data.curves[0].participants.length, 2);
  assert.equal(data.curves[0].participants[0].speed.length, 8);
  assert.deepEqual(progress.at(-1), [8, 8]);
  // A cancelled read gives nothing.
  assert.equal(await collectFromSource(source, { chunk: 2, isCancelled: () => true }), null);
});

test("the unavailable list names the missing core output and has no entry that could be drawn", () => {
  const all = unavailableCharts();
  assert.ok(all.length >= 4);
  for (const item of all) {
    assert.match(item.reason, /unavailable|not recorded|No injury/u);
    assert.match(item.needs, /required/u);
  }
  assert.equal(unavailableCharts("tyre_slip").title.includes("Wheel slip"), true);
  assert.equal(unavailableCharts("nothing"), null);
});
