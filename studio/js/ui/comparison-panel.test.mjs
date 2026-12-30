import assert from "node:assert/strict";
import { test } from "node:test";

import { ReplaySource } from "../sources/replay.js";
import { compareReplays, playbackForComparison } from "./comparison-panel.js";

const SHA = "a".repeat(64);
const STEP = 1000000000;
const event = (type, agent_id, reason) => ({ type, agent_id, ...(reason && { reason }) });

function recording({ site = "site-a", sha = SHA, origin = 25, start = 0, span = 10, endLane = "out", endPoint = 6,
  seed = 42, profile = "mixed", trips = 24, model = "lane-following-v1", missingEvents = false, events = [],
  reversed = false } = {}) {
  const source = new ReplaySource("run.jsonl");
  const frame = reversed ? { origin: { lon: 121, lat: origin }, axes: "ENU" } : { axes: "ENU", origin: { lat: origin, lon: 121 } };
  source.ingest(JSON.stringify({ type: "scene", protocol_version: 1,
    manifest: { site_id: site, coordinate_frame: frame, source: { provider: "OpenStreetMap", sha256: sha },
      step_ns: STEP, closed_loop: { model, ...(profile === "crash" && { external_flow: true, boundary_exchange: "synchronous-v1" }) },
      generation: { version: "site-osm-v1", seed, traffic_profile: profile, trips,
        routes: [{ lane_ids_by_type: { car: ["in", endLane] } }] } },
    map: { coordinate_frame: frame, lanes: [{ id: "in", centerline_m: [[0, 0, 0], [1, 0, 0]] },
      { id: endLane, centerline_m: [[5, 0, 0], [endPoint, 0, 0]] }] } }));
  for (let tick = start; tick <= start + span; tick++) {
    source.ingest(JSON.stringify({ type: "frame", observation: { tick, time_ns: STEP * tick, agents: [] },
      ...(missingEvents && tick === start ? {} : { events: events.filter(row => row.tick === tick) }) }));
  }
  source.seek(start);
  return source;
}

test("only replays with the same recorded site, coordinate frame and snapshot can share a view", () => {
  const a = recording();
  assert.equal(compareReplays(a, recording({ reversed: true })).compatible, true);
  for (const settings of [{ site: "other" }, { sha: "b".repeat(64) }, { origin: 26 }, { sha: null }]) {
    assert.equal(compareReplays(a, recording(settings)).compatible, false);
  }
});

test("only recorded background spawns and route completions count within the shared window", () => {
  const admitted = (id, tick) => ({ ...event("spawn", id), tick });
  const departed = (id, tick, reason = "route_completed") => ({ ...event("despawn", id, reason), tick });
  const events = [admitted("site-trip-1", 1), admitted("site-trip-2", 2), admitted("site-crash-lead", 2),
    departed("site-trip-1", 4), departed("site-trip-1", 4), departed("site-trip-2", 3, "disabled_vehicle_cleared"),
    departed("site-crash-lead", 4), departed("site-trip-2", 6)];
  const a = recording({ events });
  const b = recording({ profile: "crash", span: 5 });
  const result = compareReplays(a, b);
  assert.equal(result.demandDiffers, false);
  assert.deepEqual(result.countsAt(2), { arrivals: [2, 0], completions: [0, 0] });
  assert.deepEqual(result.countsAt(10), { arrivals: [2, 0], completions: [1, 0] });
  assert.equal(compareReplays(a, recording({ seed: 43 })).seedDiffers, true);
  assert.equal(compareReplays(a, recording({ trips: 12 })).demandDiffers, true);
});

test("unmatched endpoint definitions and absent event records suppress the corresponding metrics", () => {
  const a = recording();
  for (const settings of [{ endLane: "another" }, { endPoint: 9 }]) {
    const result = compareReplays(a, recording(settings));
    assert.equal(result.compatible, true);
    assert.deepEqual(result.countsAt(0), { arrivals: [0, 0], completions: null });
  }
  for (const settings of [{ missingEvents: true }, { model: "external" }]) {
    assert.deepEqual(compareReplays(a, recording(settings)).countsAt(10), { arrivals: null, completions: null });
  }
});

test("internal accident-run boundary transfers count only at the declared background route exits", () => {
  const baseline = recording({ events: [{ ...event("despawn", "site-trip-1", "route_completed"), tick: 3 }] });
  const exit = { ...event("despawn", "site-trip-1", "boundary_transfer"), tick: 3, agent_type: "car", position_m: [6, 0, 0] };
  const atExit = recording({ profile: "crash", events: [exit] });
  assert.deepEqual(compareReplays(baseline, atExit).countsAt(5).completions, [1, 1]);
  for (const other of [{ ...exit, position_m: [5, 0, 0] }, { ...exit, boundary_external: true }]) {
    assert.equal(compareReplays(baseline, recording({ profile: "crash", events: [other] })).countsAt(5).completions, null);
  }
});

test("switching replays seeks to the same elapsed time despite different start timestamps", () => {
  const a = recording();
  const b = recording({ start: 30, span: 6 });
  a.seek(4);
  a.setRate(2);
  a.play();
  assert.equal(playbackForComparison(a, b, 6), 4);
  assert.equal(b.time, 34);
  assert.equal(b.rate, 2);
  assert.equal(b.playing, true);
  a.seek(9);
  assert.equal(playbackForComparison(a, b, 6), 6);
  assert.equal(b.time, 36);
  assert.equal(b.playing, false);
});

test("counts of zero at the start say how they move", async () => {
  const { clockText } = await import("./comparison-panel.js");
  assert.match(clockText(0), /開頭.*拖曳下面的時間/);
  assert.equal(clockText(12), "統計至經過時間 12.0 s");
});

test("the counts are read where one looks: the whole shared range until a time is played to or dragged to", async () => {
  const { countingTime } = await import("./comparison-panel.js");
  const state = { at: null, followed: null };
  assert.equal(countingTime(state, { viewed: null, syncing: false, end: 30 }), 30);
  assert.equal(countingTime(state, { viewed: 0, syncing: false, end: 30 }), 30); // a replay just loaded stands at its start
  assert.equal(countingTime(state, { viewed: 12, syncing: false, end: 30 }), 12); // it was played
  state.at = 20; // dragged in the panel
  assert.equal(countingTime(state, { viewed: 12, syncing: false, end: 30 }), 20);
  assert.equal(countingTime(state, { viewed: 0, syncing: true, end: 30 }), 0); // 查看 took it to the start
  assert.equal(countingTime(state, { viewed: 40, syncing: true, end: 30 }), 30);
});
