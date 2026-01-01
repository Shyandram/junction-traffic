import assert from "node:assert/strict";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const agent = {
  id: "bike",
  source_track_id: "source-1",
  type: "motorcycle",
  length_m: 2,
  width_m: 0.7,
  valid: true,
  position_m: [3, -5, 0],
  yaw_rad: Math.PI / 2,
  velocity_mps: [0, 2, 0],
  lane_id: "in",
  s_m: 4,
};
const map = {
  lanes: [{ id: "in", successors: ["out"] }, { id: "out", successors: [] }],
  movements: [{ id: "through", incoming_lane_id: "in", outgoing_lane_id: "out" }],
  stop_lines: [{ id: "stop", line_m: [[0, 0, 0], [3, 0, 0]] }],
  signal_groups: [{ id: "north", stop_line_ids: ["stop"], movement_ids: ["through"] }],
};
const manifest = {
  schema_version: "0.1",
  scenario_id: "test",
  site_id: "test-site",
  coordinate_frame: { axes: "ENU", origin: null },
  step_ns: 100_000_000,
  duration_ticks: 3,
  map: "map.json",
  recording: { states: "states.jsonl", signals: "signals.jsonl" },
  source: { dataset: "synthetic", release: "1", recording_id: "test" },
};
const intervals = [
  { signal_group_id: "north", tick: 0, until_tick: 1, state: "green", source: "test" },
  { signal_group_id: "north", tick: 2, until_tick: 4, state: "red", source: "test" },
];
const { position_m, yaw_rad, velocity_mps, lane_id, s_m, ...track } = agent;
const states = [
  { tick: 0, agents: [agent], events: [{ type: "spawn", agent_id: "bike" }] },
  { tick: 1, agents: [{ ...track, valid: false }] },
  { tick: 2, agents: [agent] },
  { tick: 3, agents: [], events: [{ type: "despawn", agent_id: "bike" }] },
];

async function api() {
  return import("./replay.mjs").catch(error => {
    if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
    assert.fail("The research replay API is not implemented");
  });
}

async function fixture(t, overrides = {}) {
  const directory = await mkdtemp(join(tmpdir(), "junction-replay-"));
  const values = { manifest, map, intervals, states, ...overrides };
  const lines = rows => rows.map(row => JSON.stringify(row)).join("\n");
  const files = {
    "manifest.json": JSON.stringify(values.manifest),
    "map.json": JSON.stringify(values.map),
    "signals.jsonl": lines(values.intervals),
    "states.jsonl": lines(values.states),
    ...values.sidecars,
  };
  t.after(async () => {
    for (const name of Object.keys(files)) await unlink(join(directory, name));
    await rmdir(directory);
  });
  for (const [name, data] of Object.entries(files)) {
    await writeFile(join(directory, name), values.bom ? "\uFEFF" + data : data);
  }
  return join(directory, "manifest.json");
}

test("streams replay steps, expires a signal and keeps an unobserved agent", async t => {
  const { loadReplayScenario, ReplayWorld } = await api();
  const scenario = await loadReplayScenario(await fixture(t));
  const world = new ReplayWorld();
  t.after(() => world.close());
  const initial = await world.reset(scenario);
  assert.equal(initial.tick, 0);
  assert.equal(initial.signals.north.state, "green");
  assert.deepEqual(scenario.map.signal_groups[0].stop_line_ids, ["stop"]);
  await assert.rejects(world.step({ bike: { steer: 1 } }), /empty actions/);
  const first = await world.step();
  assert.equal(first.observation.time_ns, 100_000_000);
  assert.deepEqual(first.observation.agents, [{ ...track, valid: false }]);
  assert.equal(first.observation.signals.north.state, "unknown");
  assert.deepEqual(first.events, []);
  assert.deepEqual(first.applied_actions, {});
  assert.equal((await world.step()).observation.signals.north.state, "red");
  const final = await world.step();
  assert.equal(final.done, true);
  assert.equal(final.end_reason, "duration_reached");
  assert.deepEqual(final.events, [{ type: "despawn", agent_id: "bike" }]);
  await assert.rejects(world.step(), /reset/);
  assert.deepEqual(await world.reset(scenario), initial);
});

test("marks the last valid tick of a short recording", async t => {
  const { loadReplayScenario, ReplayWorld } = await api();
  const world = new ReplayWorld();
  t.after(() => world.close());
  await world.reset(await loadReplayScenario(await fixture(t, { states: states.slice(0, 2) })));
  const final = await world.step();
  assert.equal(final.observation.tick, 1);
  assert.equal(final.done, true);
  assert.equal(final.end_reason, "recording_ended");
});

test("rejects an overlapping interval and a dangling stop line reference", async t => {
  const { loadReplayScenario } = await api();
  const overlap = await fixture(t, { intervals: [...intervals, { ...intervals[0], until_tick: 3 }] });
  await assert.rejects(loadReplayScenario(overlap), /overlap/);
  const dangling = await fixture(t, {
    map: { ...map, signal_groups: [{ ...map.signal_groups[0], stop_line_ids: ["missing"] }] },
  });
  await assert.rejects(loadReplayScenario(dangling), /stop line.*missing/);
});

test("loads a connected 3D map from disk and rejects disconnected connector geometry", async t => {
  const { loadReplayScenario } = await api();
  const layered = {
    ...map,
    topology_version: "connected-3d-v1",
    lanes: [
      { ...map.lanes[0], centerline_m: [[3, -9, 0], [3, 0, 0]], allowed_types: ["motorcycle"] },
      { ...map.lanes[1], centerline_m: [[3, 24, 3], [3, 48, 3]], allowed_types: ["motorcycle"] },
    ],
    movements: [{ ...map.movements[0], path_m: [[3, 0, 0], [3, 24, 3]] }],
  };
  assert.deepEqual((await loadReplayScenario(await fixture(t, { map: layered }))).map, layered);
  layered.movements[0].path_m[1][2] = 0;
  await assert.rejects(loadReplayScenario(await fixture(t, { map: layered })), /Disconnected movement path: through/);
});

test("rejects a waiting area's phase when it controls a different movement", async t => {
  const { loadReplayScenario } = await api();
  const manifestPath = await fixture(t, {
    map: {
      ...map,
      signal_groups: [...map.signal_groups, { id: "wrong", stop_line_ids: [], movement_ids: [] }],
      waiting_areas: [{
        id: "box", polygon_m: [[2, 1, 0], [3, 1, 0], [3, 2, 0], [2, 2, 0]],
        entry_movement_id: "through", exit_movement_id: "through",
        entry_signal_group_id: "north", exit_signal_group_id: "wrong",
      }],
    },
  });
  await assert.rejects(loadReplayScenario(manifestPath), /waiting area.*controls.*through/);
});

test("accepts UTF-8 BOMs in Windows-generated scene files", async t => {
  const { loadReplayScenario, ReplayWorld } = await api();
  const world = new ReplayWorld();
  t.after(() => world.close());
  const manifestPath = await fixture(t, { bom: true });
  const initial = await world.reset(await loadReplayScenario(manifestPath));
  assert.equal(initial.agents[0].id, "bike");
  assert.equal(initial.signals.north.state, "green");
});

test("replay loads local weather and mounted sensor sidecars without reusing a lost pose", async t => {
  const { loadReplayScenario, ReplayWorld } = await api();
  const sensors = { sensors: [{ id: "bike-roof", type: "lidar", mount: { agent_id: "bike", position_m: [0, 0, 1] },
    range_m: 15, period_ticks: 1, azimuths_rad: [0] }],
  obstacles: [{ id: "wall", min_m: [2, 1, 0], max_m: [4, 2, 3] }] };
  const weather = { volumes: [{ id: "fog", min_m: [2, -4, 0], max_m: [4, 0, 3], tick: 0, until_tick: 2,
    optical_extinction_per_m: 0.1 }] };
  const manifestPath = await fixture(t, {
    manifest: { ...manifest, recording: { ...manifest.recording, range_sensors: "sensors.json", weather: "weather.json" } },
    sidecars: { "sensors.json": JSON.stringify(sensors), "weather.json": JSON.stringify(weather) },
  });
  const scenario = await loadReplayScenario(manifestPath);
  const world = new ReplayWorld();
  t.after(() => world.close());
  const initial = await world.reset(scenario);
  assert.deepEqual(initial.range_measurements[0].pose.position_m, [3, -5, 1]);
  assert.equal(initial.range_measurements[0].points[0].range_m, 6);
  assert(Math.abs(initial.range_measurements[0].points[0].intensity - Math.exp(-0.8)) < 1e-12);
  assert.equal((await world.step()).observation.range_measurements[0].status, "mount_unavailable");
  const clear = (await world.step()).observation;
  assert.deepEqual(clear.weather.volumes, []);
  assert.equal(clear.range_measurements[0].points[0].intensity, 1);
  assert.deepEqual(await world.reset(scenario), initial);
});

test("rejects an unexplained disappearance and missing time step", async t => {
  const { loadReplayScenario, ReplayWorld } = await api();
  const world = new ReplayWorld();
  t.after(() => world.close());
  await world.reset(await loadReplayScenario(await fixture(t, { states: [states[0], { tick: 1, agents: [] }] })));
  await assert.rejects(world.step(), /despawn/);
  await world.reset(await loadReplayScenario(await fixture(t, { states: [states[0], states[2]] })));
  await assert.rejects(world.step(), /expected tick 1/);
});

test("releases the source when reset or explicitly closed", async t => {
  const { loadReplayScenario, ReplayWorld } = await api();
  const scenario = await loadReplayScenario(await fixture(t));
  let releases = 0;
  const tracked = {
    ...scenario,
    async *frames() {
      try {
        yield* scenario.frames();
      } finally {
        releases++;
      }
    },
  };
  const world = new ReplayWorld();
  t.after(() => world.close());
  await world.reset(tracked);
  await world.reset(tracked);
  assert.equal(releases, 1);
  await world.close();
  assert.equal(releases, 2);
  await assert.rejects(world.step(), /reset/);
});
