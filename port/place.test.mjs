// Driving one car at a real place through junction-av-v1 (design 2026-12-25-drive-real-places-design.md). Needs the C++ core:
// JUNCTION_CORE_CLI=<junction_core_cli> node --test port/place.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";

import { createLaneNetwork } from "../research/road-map.mjs";
import { canonicalJson } from "../studio/lab/provenance.mjs";
import { NativeEpisode } from "./native-backend.mjs";
import { createPlaceInformer } from "./place-observation.mjs";
import { buildPlace } from "./place.mjs";
import { visibilityScene } from "./visibility.mjs";
import { handleMessage, initialState } from "./protocol.mjs";
import { needsPlaces } from "../research/private-places.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const skip = cli ? false : "needs JUNCTION_CORE_CLI";
const PILSEN = { id: "place-chicago-pilsen", seed: 3, traffic: "normal", duration_s: 120, entry_time_s: 20 };

// The frames of the place run by the core alone, without the port: the package files and nothing but the tick numbers.
async function alone(build, ticks, args = ["--stdin-actions"], raw = false) {
  const directory = await mkdtemp(join(tmpdir(), "junction-place-"));
  try {
    for (const [name, text] of build.files) await writeFile(join(directory, name), text);
    const child = spawn(cli, [directory, ...args], { stdio: ["pipe", "pipe", "inherit"] });
    child.stdin.on("error", () => {});
    if (args.includes("--stdin-actions")) {
      child.stdin.end(Array.from({ length: build.limits.durationTicks }, (_, i) => `{"target_tick":${i + 1}}\n`).join(""));
    }
    const frames = [];
    for await (const line of createInterface({ input: child.stdout })) {
      const row = JSON.parse(line);
      if (row.type === "frame") frames.push(raw ? line : row);
      if (frames.length > ticks) break;
    }
    child.kill();
    return frames; // frames[0] is tick 0
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const open = (options, actionLevel) => {
  const episode = new NativeEpisode({ backend: "cpp", cliPath: cli, build: buildPlace(options), ...(actionLevel && { actionLevel }) });
  return { episode, first: episode.reset() };
};
const run = (episode, action = null, most = 3000) => {
  const results = [];
  while (!episode.ended && results.length < most) results.push(episode.step(action));
  return results;
};

test("before the car's entry tick the core works ahead of the reader; from that tick on it waits for the car's action", { skip }, async () => {
  // Between the port and the core: a tick before the entry tick is passed on only once the one after it has come too, and no tick
  // from the entry tick on may come before the frame of the one before it has gone out.
  const directory = await mkdtemp(join(tmpdir(), "junction-ahead-")), between = join(directory, "between");
  const build = buildPlace(PILSEN), entry = build.ego.entryTick;
  await writeFile(between, `#!${process.execPath}
const { spawn } = require("node:child_process"), { createInterface } = require("node:readline");
const core = spawn(${JSON.stringify(cli)}, process.argv.slice(2), { stdio: ["pipe", "pipe", "inherit"] });
let held = null, out = 0;
createInterface({ input: process.stdin }).on("line", line => {
  const tick = JSON.parse(line).target_tick;
  if (tick >= ${entry} && out < tick - 1) { process.stderr.write("tick " + tick + " came early"); process.exit(1); }
  if (held !== null) core.stdin.write(held + "\\n");
  held = tick < ${entry - 1} ? line : null;
  if (held === null) core.stdin.write(line + "\\n");
});
createInterface({ input: core.stdout }).on("line", line => { if (line.startsWith('{"type":"driven"')) out = JSON.parse(line).tick; process.stdout.write(line + "\\n"); });
`, { mode: 0o755 });
  const through = new NativeEpisode({ backend: "cpp", cliPath: between, build }), plain = new NativeEpisode({ backend: "cpp", cliPath: cli, build });
  try {
    through.reset();
    plain.reset();
    for (let i = 0; i < 20; i++) assert.deepEqual(through.step({ max_speed_mps: 5 }), plain.step({ max_speed_mps: 5 }));
    assert.deepEqual(through.record(), plain.record());
  } finally {
    through.close();
    plain.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("with no action the core drives, and the run is the place run without the port, frame for frame", { skip }, async () => {
  const build = buildPlace(PILSEN);
  const episode = new NativeEpisode({ backend: "cpp", cliPath: cli, build });
  try {
    episode.reset();
    for (let i = 0; i < 300 && !episode.ended; i++) episode.step(null);
    const ticks = episode.worldTick;
    const hash = createHash("sha256");
    for (const frame of (await alone(build, ticks)).slice(1, ticks + 1)) hash.update(`${canonicalJson(frame)}\n`);
    assert.equal(episode.record().frames_sha256, hash.digest("hex"));
    // And against a plain batch run of the package (which sends signals as changes only): the same vehicles and events.
    const batch = await alone(build, ticks, []);
    assert.deepEqual(episode.latest.observation.agents, batch[ticks].observation.agents);
    assert.deepEqual(episode.latest.events, batch[ticks].events);
  } finally {
    episode.close();
  }
});

test("the same at a signalled place, and --driven leaves every frame line's bytes", { skip }, async () => {
  const build = buildPlace({ id: "place-london-bloomsbury", seed: 3, traffic: "normal", duration_s: 200, entry_time_s: 20 });
  const episode = new NativeEpisode({ backend: "cpp", cliPath: cli, build });
  try {
    episode.reset();
    for (let i = 0; i < 900 && !episode.ended; i++) episode.step(null);
    const ticks = episode.worldTick;
    const plain = (await alone(build, ticks, ["--stdin-actions"], true)).slice(0, ticks + 1);
    const flagged = (await alone(build, ticks, ["--stdin-actions", "--driven", "ego"], true)).slice(0, ticks + 1);
    assert.equal(plain.length, ticks + 1);
    assert.deepEqual(flagged, plain);
    const hash = createHash("sha256");
    for (const line of plain.slice(1)) hash.update(`${canonicalJson(JSON.parse(line))}\n`);
    assert.equal(episode.record().frames_sha256, hash.digest("hex"));
  } finally {
    episode.close();
  }
});

test("reset tells the driver the route, the stop, who goes first and the limit", { skip }, () => {
  const { episode, first } = open(PILSEN);
  try {
    const { obs, map, place } = first;
    const { route } = obs;
    assert.equal(place.entry_lane_id, route.route_lane_ids[0]);
    assert.equal(route.destination_lane_id, place.exit_lane_id);
    assert.ok(route.remaining_route_m > 0 && obs.ego.remaining_route_m === route.remaining_route_m);
    assert.ok(route.junction.distance_m > 0 && route.stop_line.distance_m > 0);
    assert.ok(route.speed_limit_mps > 0 && ["map", "assumed"].includes(route.speed_limit_basis));
    assert.ok(Array.isArray(route.lanes_beside));
    assert.ok(map.all_way_stops.length);
    let last = route.remaining_route_m, closest = route.stop_line.distance_m, stopAhead = null;
    const results = run(episode);
    for (const result of results.slice(0, -1)) {
      const next = result.obs.route;
      assert.ok(next.remaining_route_m <= last + 1e-6, "remaining route grows");
      last = next.remaining_route_m;
      if (next.stop_line) closest = Math.min(closest, next.stop_line.distance_m);
      if (next.junction?.control === "all_way_stop" && !next.junction.inside) stopAhead ??= next;
    }
    // At the all-way stop the stop line is the junction's own.
    assert.ok(stopAhead, "no all-way stop on the route");
    assert.ok(stopAhead.stop_line.distance_m <= stopAhead.junction.distance_m + 0.5);
    assert.ok(closest < 3, `the core stops near the line, closest ${closest}`);
    assert.equal(results.at(-1).end_reason, "goal_reached");
  } finally {
    episode.close();
  }
});

test("on an empty road the driver's actions move the car", { skip }, () => {
  const spec = { ...PILSEN, traffic: "none" };
  const speed = result => result.obs.ego.speed_mps;
  const { episode, first } = open(spec);
  try {
    assert.equal(first.obs.objects.length, 0);
    let result;
    for (let i = 0; i < 30; i++) result = episode.step({ target_speed_mps: 3 });
    assert.ok(Math.abs(speed(result) - 3) < 0.5, `target speed, got ${speed(result)}`);
    for (let i = 0; i < 20; i++) result = episode.step({ acceleration_mps2: -2 });
    assert.ok(speed(result) < 0.1, `braking, got ${speed(result)}`);
    result = episode.step({ acceleration_mps2: 1 });
    assert.equal(result.applied.requested_acceleration_mps2, 1);
    assert.ok(speed(result) > 0);
  } finally {
    episode.close();
  }
});

test("signals show their colour; end times only with signal_timing", { skip }, () => {
  const find = () => {
    for (const id of ["place-london-hammersmith", "place-london-bloomsbury", "place-bridge-tunnel"]) {
      const build = buildPlace({ id, traffic: "none" });
      const movements = new Set((build.scenario.map.signal_groups ?? []).flatMap(row => row.movement_ids));
      if (movements.size) return id;
    }
    return null;
  };
  const id = find();
  assert.ok(id, "no signalled place among the three");
  const rows = obs => Object.values(obs.signals);
  const plain = open({ id, traffic: "none" });
  const timed = open({ id, traffic: "none", signal_timing: true });
  try {
    assert.ok(rows(plain.first.obs).length && rows(plain.first.obs).every(row => typeof row.state === "string" &&
      !("until_tick" in row) && !("tick" in row)));
    assert.ok(rows(timed.first.obs).every(row => row.remaining_s >= 0));
    assert.equal(plain.first.obs.route.countdown_shown_s, null);
  } finally {
    plain.episode.close();
    timed.episode.close();
  }
});

test("whenever the next stop line has a light, the driver is told its colour", { skip }, () => {
  for (const id of ["place-london-bloomsbury", "place-london-hammersmith"]) {
    const { episode, first } = open({ id, seed: 3, traffic: "none" });
    try {
      const map = first.map;
      const lit = new Set(map.signal_groups.filter(row => row.movement_ids.length).flatMap(row => row.stop_line_ids));
      let checked = 0;
      for (const obs of [first.obs, ...run(episode).map(result => result.obs)]) {
        const route = obs.route;
        if (!route?.stop_line || !lit.has(route.stop_line.stop_line_id)) continue;
        checked++;
        assert.ok(route.signal, `${id}: no signal for ${route.stop_line.stop_line_id}`);
        assert.ok(typeof route.signal.state === "string" && !("until_tick" in route.signal));
        assert.ok(Math.abs(route.signal.distance_m - route.stop_line.distance_m) < 3, `${id}: ${route.signal.distance_m} vs ${route.stop_line.distance_m}`);
      }
      assert.ok(checked, `${id}: no lit stop line on the route`);
    } finally {
      episode.close();
    }
  }
});

test("vehicles coming into the junction from other lanes are listed; no list of priority reads as null", { skip }, () => {
  const { episode, first } = open({ ...PILSEN, ground_truth: true });
  try {
    let listed = 0, unlisted = 0;
    for (const obs of [first.obs, ...run(episode).map(result => result.obs)]) {
      const junction = obs.route?.junction;
      if (!junction) continue;
      if (junction.priority_basis !== "yield_rules") {
        assert.equal(junction.give_way_to, null);
        unlisted++;
      }
      for (const row of junction.traffic) {
        const other = obs.objects.find(object => object.id === row.id);
        assert.ok(other && (other.movement_id ? other.movement_id === row.movement_id : other.lane_id === row.lane_id));
        assert.notEqual(row.lane_id, obs.ego.lane_id);
        listed++;
      }
    }
    assert.ok(listed > 0 && unlisted > 0, `listed ${listed}, unlisted ${unlisted}`);
  } finally {
    episode.close();
  }
});

test("with pedestrians: crossings on the route and the people on them; without, crosswalks is null", { skip }, () => {
  const bare = open({ id: "place-london-bloomsbury", seed: 3, traffic: "none" });
  assert.equal(bare.first.obs.route.crosswalks, null);
  bare.episode.close();
  let crossings = 0, walking = 0, people = 0;
  for (const id of ["place-london-bloomsbury", "place-london-hammersmith", "place-chicago-pilsen"]) {
    const { episode, first } = open({ id, seed: 3, traffic: "quiet", pedestrians: "many", visibility: true, duration_s: 200, entry_time_s: 60 });
    try {
      for (const obs of [first.obs, ...run(episode).map(result => result.obs)]) {
        for (const walk of obs.route?.crosswalks ?? []) {
          assert.ok(walk.distance_m >= 0 && walk.distance_m <= 100);
          for (const person of walk.pedestrians) { // the same mark as the objects carry
            assert.equal(typeof person.visible, "boolean");
            const object = obs.objects.find(row => row.id === person.id);
            if (object) assert.deepEqual([person.visible, person.hidden_by], [object.visible, object.hidden_by]);
          }
          crossings++;
          walking += walk.pedestrians.length;
        }
        for (const object of obs.objects.filter(row => row.type === "pedestrian")) {
          assert.ok(object.length_m > 0 && object.width_m > 0, JSON.stringify(object)); // the core gives a walker no height
          assert.equal(typeof object.visible, "boolean");
          people++;
        }
      }
    } finally {
      episode.close();
    }
  }
  assert.ok(crossings && walking && people, `crossings ${crossings}, people on them ${walking}, pedestrian objects ${people}`);
});

// What a driver cannot know about others, by the name the core's frame gives it.
const UNSEEN = ["movement_id", "from_lane_id", "to_lane_id", "lane_change", "wait_reason", "required_lane_change_zone_id",
  "waiting_area_id", "physics_state", "damage", "vehicle_failure"];

test("by default the driver is told only what a driver could know; ground_truth: true gives the rest", { skip }, () => {
  for (const spec of [PILSEN, { id: "place-london-bloomsbury", seed: 3, traffic: "normal", pedestrians: "many", duration_s: 200, entry_time_s: 60 }]) {
    const plain = open(spec), full = open({ ...spec, ground_truth: true });
    try {
      let hidden = 0, inside = 0, heads = 0, a = plain.first.obs, b = full.first.obs;
      for (let i = 0; i < 1500 && !plain.episode.ended; i++) {
        for (const object of a.objects) {
          assert.deepEqual(UNSEEN.filter(key => key in object), [], `${spec.id} ${object.id}`);
          if (object.lane_id === undefined) assert.equal(object.s_m, undefined);
        }
        for (const row of a.route?.junction?.traffic ?? []) assert.deepEqual([row.movement_id, row.movement_known], [null, false]);
        const faced = a.route?.next_signal_group_id;
        assert.deepEqual(Object.keys(a.signals), faced ? [faced] : []);
        for (const walk of a.route?.crosswalks ?? []) if (walk.signal && walk.signal_group_id !== faced) assert.fail(`${walk.id}: an unfaced light`);
        // The same world: the same vehicles at the same places.
        assert.deepEqual(a.objects.map(row => [row.id, row.position_m, row.velocity_mps]), b.objects.map(row => [row.id, row.position_m, row.velocity_mps]));
        hidden += b.objects.filter(row => UNSEEN.some(key => row[key] !== undefined)).length;
        inside += b.objects.filter(row => row.movement_id !== undefined).length;
        heads = Math.max(heads, Object.keys(b.signals).length);
        [a, b] = [plain.episode.step(null).obs, full.episode.step(null).obs];
      }
      assert.equal(plain.episode.record().frames_sha256, full.episode.record().frames_sha256);
      assert.ok(hidden > 0 && inside > 0, `${spec.id}: nothing to hide (${hidden}, ${inside})`);
      if (spec.id === "place-london-bloomsbury") assert.ok(heads > 1, `only ${heads} heads in the ground truth`);
    } finally {
      plain.episode.close();
      full.episode.close();
    }
  }
});

test("a lidar mounted on the driven car hands out points", { skip }, () => {
  const lidar = { id: "roof-lidar", type: "lidar", mount: { position_m: [0, 0, 1.8] }, period_ticks: 5, range_m: 80,
    azimuths_rad: Array.from({ length: 72 }, (_, i) => -Math.PI + i * Math.PI / 36), elevations_rad: [-0.05, 0] };
  const { episode, first } = open({ ...PILSEN, range_sensors: [lidar] });
  try {
    let points = 0, obs = first.obs;
    for (let i = 0; i < 400 && !episode.ended; i++) { // the first return comes after many seconds: beams hit vehicles only
      for (const scan of obs.range_measurements ?? []) {
        assert.deepEqual([scan.sensor_id, scan.type, scan.mount_agent_id], ["roof-lidar", "lidar", "ego"]);
        for (const point of scan.points) assert.ok(point.range_m > 0 && point.range_m <= 80 && point.position_m.length === 3);
        points += scan.points.length;
      }
      obs = episode.step(null).obs;
    }
    assert.ok(points > 0, "the lidar never hit anything");
  } finally {
    episode.close();
  }
});

test("of the signal faults the driver is told the faced light's only, without its end", () => {
  const lane = (id, from, to) => ({ id, centerline_m: [[from, 0, 0], [to, 0, 0]] });
  const map = { lanes: [lane("a", 0, 50), lane("b", 60, 100)], signal_groups: [{ id: "g", movement_ids: ["m"] }, { id: "h", movement_ids: [] }],
    movements: [{ id: "m", incoming_lane_id: "a", outgoing_lane_id: "b", path_m: [[50, 0, 0], [60, 0, 0]] }] };
  const inform = createPlaceInformer({ map, egoId: "ego", stepS: 0.1 });
  const ego = { id: "ego", type: "car", position_m: [5, 0, 0], velocity_mps: [0, 0, 0], yaw_rad: 0, lane_id: "a", s_m: 5, length_m: 4 };
  const fault = group => ({ fault_id: group, signal_group_id: group, kind: "dark", tick: 1, until_tick: 9, displayed_state: "off" });
  const signals = { g: { state: "off" }, h: { state: "green" } };
  const told = inform({ ego: {}, objects: [], signals, signal_faults: [fault("h"), fault("g")], route: null },
    { observation: { tick: 2, signals, agents: [ego] } },
    { on_road: true, station_m: 5, length_m: 4, route_length_m: 100, lane_ids: ["a", "b"],
      transitions: [{ movement_id: "m", next_lane_id: "b", entry_m: 50, exit_m: 60 }] });
  assert.deepEqual(told.signal_faults, [{ fault_id: "g", signal_group_id: "g", kind: "dark", displayed_state: "off" }]);
  assert.deepEqual(Object.keys(told.signals), ["g"]);
});

// Hsinchu has timed turn rules, so it also shows that a run without traffic still gets a clock; "trips" is the importer's batch.
test("empty roads and the fixed batch of trips can be opened", { skip }, () => {
  for (const spec of [{ id: "hsinchu", traffic: "none", duration_s: 60 }, { id: "place-chicago-pilsen", traffic: "trips" }]) {
    const { episode, first } = open(spec);
    try {
      assert.ok(first.obs.route.remaining_route_m > 0, spec.id);
      for (let i = 0; i < 50 && !episode.ended; i++) episode.step(null);
    } finally {
      episode.close();
    }
  }
});

test("visibility marks every object and leaves the ground truth", { skip }, () => {
  const plain = open(PILSEN);
  const marked = open({ ...PILSEN, visibility: true });
  try {
    let a, b;
    // Until somebody is in sight: how much traffic "normal" is differs in a copy without the unlicensed counts.
    for (let i = 0; i < 100 || (i < 600 && !b.obs.objects.length); i++) [a, b] = [plain.episode.step(null), marked.episode.step(null)];
    assert.ok(b.obs.visibility.buildings > 0);
    assert.ok(b.obs.objects.length && b.obs.objects.every(row => typeof row.visible === "boolean"));
    assert.deepEqual(b.obs.objects.map(({ visible, hidden_by, ...row }) => row), a.obs.objects);
    assert.equal(a.obs.objects[0].visible, undefined);
  } finally {
    plain.episode.close();
    marked.episode.close();
  }
});

test("a sensor mounted on the driven car hands out its measurements", { skip }, () => {
  const radar = { id: "front-radar", type: "radar", mount: { position_m: [2, 0, 0.6] }, period_ticks: 1, range_m: 100,
    half_fov_rad: 1, half_vertical_fov_rad: 0.2 };
  const { episode, first } = open({ ...PILSEN, range_sensors: [radar] });
  try {
    let found = first.obs.range_measurements?.flatMap(row => row.detections ?? []).length ?? 0, result;
    for (let i = 0; i < 300 && !episode.ended; i++) {
      result = episode.step(null);
      assert.ok(result.obs.range_measurements?.every(row => row.sensor_id === "front-radar" && row.mount_agent_id === "ego"));
      found += result.obs.range_measurements.flatMap(row => row.detections).length;
    }
    assert.ok(found > 0, "the radar never saw anything");
  } finally {
    episode.close();
  }
});

test("over the protocol: reset with a place, step, and clear errors", { skip }, () => {
  let state = initialState({ engine: {} });
  const send = message => {
    const result = handleMessage(state, message);
    state = result.state;
    return result.reply;
  };
  send({ type: "hello", id: 1, protocol_version: "1.0" });
  const bad = send({ type: "reset", id: 2, place: { ...PILSEN, entry: "nowhere" } });
  assert.equal(bad.code, "invalid_request");
  assert.match(bad.message, /entries: /);
  assert.equal(send({ type: "reset", id: 3, place: { id: "atlantis" } }).code, "invalid_request");
  assert.equal(send({ type: "reset", id: 4, place: PILSEN, scenario_id: "x" }).code, "invalid_request");
  const reply = send({ type: "reset", id: 5, place: PILSEN });
  assert.equal(reply.type, "observation", reply.message);
  assert.ok(reply.action_space.fields.target_speed_mps && reply.action_space.fields.lateral_target_m);
  assert.equal(reply.place.id, PILSEN.id);
  const step = send({ type: "step", id: 6, tick: 1, action: { max_speed_mps: 2 } });
  assert.equal(step.type, "step_result", step.message);
  assert.equal(step.applied.requested_speed_cap_mps, 2);
  state.episode.close();
});

// The same place given as an area with a local snapshot (the Taipei snapshot of research/site-demand-measure.mjs).
test("an area with a local snapshot", { skip: skip || (process.env.JUNCTION_SNAPSHOTS ? false : "needs JUNCTION_SNAPSHOTS") }, () => {
  const { episode, first } = open({ area: { lat: 25.058, lon: 121.5332, half_size_m: 150,
    snapshot: join(process.env.JUNCTION_SNAPSHOTS, "taipei-150.json") }, traffic: "quiet", duration_s: 60, entry_time_s: 10 });
  try {
    assert.ok(first.obs.route.remaining_route_m > 0);
    run(episode, null, 100);
  } finally {
    episode.close();
  }
});

// Lane change and offset for the driven car only (package key driven_lane_change_zones and --driven).
const bodiesOf = frame => new Map(frame.observation.agents.map(row => [row.id, row]));
async function raw(build, lines, args = ["--stdin-actions", "--driven", "ego"], files = build.files) {
  const directory = await mkdtemp(join(tmpdir(), "junction-driven-"));
  try {
    for (const [name, text] of files) await writeFile(join(directory, name), text);
    const child = spawn(cli, [directory, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    let error = "";
    child.stderr.on("data", data => { error += data; });
    child.stdin.on("error", () => {});
    child.stdin.end(lines.map(line => `${JSON.stringify(line)}\n`).join(""));
    let text = "";
    for await (const chunk of child.stdout) text += chunk;
    const code = child.exitCode ?? await new Promise(resolve => child.on("close", resolve));
    return { code, error, text };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
const zonesOf = build => JSON.parse(new Map(build.files).get("map.json")).driven_lane_change_zones ?? [];
const ticks = (n, extra = () => ({})) => Array.from({ length: n }, (_, i) => ({ target_tick: i + 1, ...extra(i + 1) }));
const without = files => files.map(([name, text]) => {
  if (name !== "map.json") return [name, text];
  const { driven_lane_change_zones: _, ...map } = JSON.parse(text);
  return [name, `${JSON.stringify(map, null, 2)}\n`];
});

test("with the driven car asking for nothing, the zones and --driven change no frame", { skip }, async () => {
  for (const id of ["place-chicago-pilsen", "place-london-bloomsbury", "place-london-hammersmith", "place-bridge-tunnel", "place-oxford-the-plain", "place-a05", "hsinchu"]) {
    const build = buildPlace({ id, seed: 3, traffic: "normal", duration_s: 120, entry_time_s: 20 });
    // Zones exist where a piece of road with two lanes one way is long enough: of these places, the last two.
    if (id === "hsinchu") assert.ok(zonesOf(build).length, `${id}: no zones for the driven car`);
    // Every change offered keeps the car's exit reachable without the lane it leaves.
    const network = createLaneNetwork(JSON.parse(new Map(build.files).get("map.json")));
    for (const zone of zonesOf(build)) {
      assert.ok(network.findRoute(zone.target_lane_id, build.place.exit, "car", { excludedLanes: new Set([zone.source_lane_id]) }), `${id}: ${zone.id}`);
    }
    const all = ticks(build.limits.durationTicks);
    const [with_, plain] = [await raw(build, all), await raw(build, all, ["--stdin-actions"], without(build.files))];
    assert.equal(with_.code, 0, with_.error);
    const frames = text => text.split("\n").filter(line => line.includes('"type":"frame"'));
    assert.equal(frames(with_.text).length, frames(plain.text).length);
    assert.ok(frames(with_.text).every((line, i) => line === frames(plain.text)[i]), `${id}: a frame differs`);
  }
});

test("a second car asking for a lane change or an offset is refused", { skip }, async () => {
  const build = buildPlace({ id: "hsinchu", seed: 3, traffic: "quiet", duration_s: 60, entry_time_s: 1 });
  const zone = zonesOf(build)[0].id;
  for (const extra of [{ lateral_targets: [{ agent_id: "site-trip-1", offset_m: 1 }] },
    { lane_change_requests: [{ agent_id: "site-trip-1", zone_id: zone }] }]) {
    const run = await raw(build, ticks(5, tick => (tick === 3 ? extra : {})));
    assert.notEqual(run.code, 0);
    assert.match(run.error, /only the driven car/);
  }
});

// The car is put at the start of a lane with a zone, one zone after another, and asks until a change has been made.
test("the driven car changes lane where the port offers it, and nobody else does", { skip }, () => {
  const spec = { id: "hsinchu", seed: 3, traffic: "quiet", duration_s: 200, entry_time_s: 30 };
  let done = null;
  const tried = [];
  for (const zone of zonesOf(buildPlace(spec))) {
    if (done) break;
    let episode, obs;
    try {
      ({ episode, first: { obs } } = open({ ...spec, entry: zone.source_lane_id }));
    } catch (error) {
      tried.push(`${zone.id}: ${error.message.slice(0, 60)}`);
      continue;
    }
    try {
      let started = null, last = "not offered";
      for (let i = 0; i < 600 && !episode.ended && !done; i++) {
        const option = obs.route?.lane_change_options?.[0];
        const result = episode.step(option && !started ? { lane_change_zone_id: option.zone_id } : null);
        const changes = episode.latest.events.filter(event => event.type.startsWith("lane_change"));
        assert.deepEqual(changes.filter(event => event.agent_id !== "ego"), [], "another car changed lane");
        const asked = result.applied.lane_change_request;
        if (asked) last = `${asked.status} ${asked.reason ?? ""}`;
        if (asked?.status === "started") started ??= option;
        obs = result.obs;
        if (started && changes.some(event => event.type === "lane_change_end")) {
          assert.equal(obs.ego.lane_id, started.target_lane_id);
          assert.equal(obs.route.route_lane_ids[0], started.target_lane_id);
          assert.ok(obs.route.remaining_route_m > 0);
          done = started.zone_id;
        }
      }
      tried.push(`${zone.id}: ${last}`);
    } finally {
      episode.close();
    }
  }
  assert.ok(done, `no lane change was completed: ${tried.join("; ")}`);
});

// The page offers a change only where the core itself says it would take it (lane_change_options[].accepted).
test("each lane change listed says whether the core takes it now, and one it says it takes starts", { skip }, () => {
  const spec = { id: "hsinchu", seed: 3, traffic: "quiet", duration_s: 200, entry_time_s: 30 };
  const zone = zonesOf(buildPlace(spec)).find(row => row.source_lane_id === "osm:289048414:4:0:backward:1") ?? zonesOf(buildPlace(spec))[0];
  let refusedInside = 0, started = false;
  for (const ask of [false, true]) {
    const { episode, first: { obs: first } } = open({ ...spec, entry: zone.source_lane_id });
    let obs = first;
    try {
      for (let i = 0; i < 600 && !episode.ended && !started; i++) {
        const options = obs.route?.lane_change_options ?? [];
        for (const option of options) {
          assert.equal(typeof option.accepted, "boolean", `${option.zone_id} says whether it would be taken`);
          if (!option.accepted) assert.ok(option.refusal, `${option.zone_id} says why not`);
          const s = obs.ego.s_m;
          if (!option.accepted && option.refusal === "no_room_left" && s >= option.source_s_m[0] && s <= option.source_s_m[1]) refusedInside++;
        }
        const taken = ask ? options.find(option => option.accepted) : undefined;
        const result = episode.step(taken ? { lane_change_zone_id: taken.zone_id } : null);
        if (taken) {
          assert.equal(result.applied.lane_change_request.status, "started", JSON.stringify(result.applied.lane_change_request));
          started = true;
        }
        obs = result.obs;
      }
    } finally {
      episode.close();
    }
  }
  assert.ok(started, "no change was ever said to be taken");
  assert.ok(refusedInside, "near the end of the dashes the core says no, and so does the list");
});

test("an offset keeps the body inside its lane and returns to the middle", { skip }, () => {
  const { episode, first } = open({ ...PILSEN, traffic: "none" });
  try {
    const widths = new Map(first.map.lanes.map(lane => [lane.id, lane.width_m]));
    let most = 0, obs = first.obs;
    for (let i = 0; i < 150 && !episode.ended; i++) {
      obs = episode.step({ lateral_target_m: 5, target_speed_mps: 6 }).obs;
      if (obs.ego.lane_id === undefined) continue;
      const bound = (widths.get(obs.ego.lane_id) - obs.ego.width_m) / 2;
      assert.ok(obs.ego.lateral_offset_m <= bound + 1e-3, `${obs.ego.lateral_offset_m} beyond ${bound} on ${obs.ego.lane_id}`);
      most = Math.max(most, obs.ego.lateral_offset_m);
    }
    assert.ok(most > 0.3, `it never moved over: ${most}`);
    for (let i = 0; i < 100 && !episode.ended; i++) obs = episode.step({ target_speed_mps: 6 }).obs;
    assert.ok(episode.ended || Math.abs(obs.ego.lateral_offset_m) < 0.1, `${obs.ego.lateral_offset_m}`);
  } finally {
    episode.close();
  }
});

test("at every junction the driver is told whether it gives way, also from inside it and where nothing is posted", { skip }, () => {
  const seen = new Set();
  let inside = 0;
  for (const id of ["place-chicago-pilsen", "place-london-bloomsbury", "place-london-hammersmith", "place-oxford-the-plain"]) {
    const { episode, first } = open({ id, seed: 3, traffic: "none" });
    try {
      for (const obs of [first.obs, ...run(episode).map(result => result.obs)]) {
        const junction = obs.route?.junction;
        if (!junction) continue;
        assert.ok([null, "has", "yields", "unknown"].includes(junction.priority), `${junction.priority}`);
        assert.ok(junction.priority === null ? junction.basis === null : ["signal", "sign", "road_rank", "core_rule"].includes(junction.basis));
        if (junction.control === "signal") assert.equal(junction.basis, "signal");
        if (["stop", "all_way_stop"].includes(junction.control)) assert.deepEqual([junction.priority, junction.basis], ["yields", "sign"]);
        if (junction.control === "unsignalized") assert.ok(junction.priority !== null, `${id} ${junction.movement_id}`);
        seen.add(`${junction.control} ${junction.priority} ${junction.basis}`);
        if (junction.inside) inside++;
      }
    } finally {
      episode.close();
    }
  }
  assert.ok(inside > 0 && [...seen].some(row => row.startsWith("unsignalized")), [...seen].join("; "));
});

test("a listed place without a separate surroundings file takes its buildings from its own snapshot", { skip: needsPlaces("place-cishan") }, () => {
  // What hides a car from the driver (visibility.mjs) is the buildings; the measured places keep them in the road snapshot.
  const built = buildPlace({ id: "place-cishan", traffic: "none", visibility: true });
  const at = built.scenario.map.coordinate_frame.origin;
  const drawn = visibilityScene(built.place.surroundings, at, built.place.country).buildings?.length;
  assert.ok(drawn > 0);
  // With the second snapshot of footprints (scenery/footprints.js), its houses hide cars too (as outlined there: the Studio's
  // last cut against the drawn carriageway is not repeated here).
  assert.ok(visibilityScene(built.place.surroundings, at, built.place.country, built.place.footprints).buildings.length > drawn);
});

// action_level "pedals": the car's own steering wheel, throttle and brake.
const PEDALS = { id: "hsinchu", seed: 3, traffic: "none", duration_s: 60 };
function drive(spec, policy, ticks) {
  const { episode, first } = open(spec, "pedals");
  const results = [];
  try {
    let obs = first.obs;
    for (let tick = 0; tick < ticks && !episode.ended; tick++) {
      const result = episode.step(policy(obs, tick));
      results.push(result);
      obs = result.obs;
    }
    return { first, results, episode };
  } finally {
    episode.close();
  }
}

test("pedals: the throttle moves the car off, the brake stops it within the friction, and nothing else brakes it", { skip }, () => {
  const { first, results } = drive(PEDALS, (obs, tick) => tick < 60 ? { throttle: 0.4, brake: 0 } : { throttle: 0, brake: 1 }, 140);
  const speed = obs => Math.hypot(...obs.ego.velocity_mps);
  const top = speed(results[59].obs);
  assert.ok(top > speed(first.obs) + 1, `${speed(first.obs)} -> ${top}`);
  for (let index = 61; index < 140; index++) {
    // 9.81 m/s^2 times the dry road's friction of 1, and drag.
    assert.ok((speed(results[index - 1].obs) - speed(results[index].obs)) / 0.1 < 11.5);
  }
  assert.ok(speed(results.at(-1).obs) < 0.05, `still moving at ${speed(results.at(-1).obs)}`);
});

test("pedals: a bad field is refused, and pedals are for a real place", { skip }, () => {
  const { episode } = open(PEDALS, "pedals");
  try {
    for (const action of [{ acceleration_mps2: 1 }, { throttle: 2 }, { steer_rad: "left" }]) {
      assert.throws(() => episode.step(action), /pedals|throttle|steer_rad/);
    }
  } finally {
    episode.close();
  }
});

test("pedals: steering turns the car off its road, which is reported and does not end the run", { skip }, () => {
  const { results } = drive(PEDALS, (obs, tick) => ({ throttle: tick < 30 ? 0.3 : 0, steer_rad: 0.15 }), 80);
  const last = results.at(-1);
  assert.ok(last.obs.ego.off_road.distance_m > 0 && last.obs.ego.off_road.duration_s > 0, JSON.stringify(last.obs.ego.off_road));
  assert.ok(last.obs.ego.steer_rad > 0.1);
  assert.ok(!["goal_reached", "engine_error"].includes(last.end_reason), `${last.end_reason}`);
});

test("pedals: a line passed without stopping is reported, and the core brakes for none of it", { skip }, () => {
  const { results } = drive(PEDALS, () => ({ throttle: 0.3, steer_rad: 0 }), 60);
  assert.ok(results.some(result => result.events.some(event => event.type === "stop_sign_violation")));
  // full pedals gain speed through the line: nothing held it back
  assert.ok(Math.hypot(...results[40].obs.ego.velocity_mps) > Math.hypot(...results[25].obs.ego.velocity_mps));
});

test("pedals: the same controls give the same run, and a small steering angle turns at the wheelbase's rate", { skip }, () => {
  const policy = (obs, tick) => ({ throttle: tick < 20 ? 0.3 : 0.05, steer_rad: 0.05 });
  const [one, two] = [0, 1].map(() => drive(PEDALS, policy, 40));
  assert.deepEqual(one.results.at(-1).obs.ego.position_m, two.results.at(-1).obs.ego.position_m);
  const [before, after] = [one.results[30].obs.ego, one.results[31].obs.ego];
  const turned = Math.atan2(after.velocity_mps[1], after.velocity_mps[0]) - Math.atan2(before.velocity_mps[1], before.velocity_mps[0]);
  const rate = Math.atan2(Math.sin(turned), Math.cos(turned)) / 0.1;
  // v * tan(angle) / wheelbase, with the slip of the tyres at this small angle and speed taking off a little.
  const wheeled = Math.hypot(...after.velocity_mps) * Math.tan(after.steer_rad) / 2.7;
  assert.ok(rate > 0.6 * wheeled && rate < 1.2 * wheeled, `${rate} rad/s against ${wheeled}`);
});

test("pedals: a red light run is reported", { skip }, () => {
  const policy = obs => {
    const off = (obs.ego.off_road?.beyond_edge_m ?? 0) > 0;
    return { throttle: 0.25, steer_rad: off ? 0 : Math.max(-0.1, Math.min(0.1, -0.03 * (obs.ego.lateral_offset_m ?? 0))) };
  };
  const { results } = drive({ id: "place-london-hammersmith", seed: 3, traffic: "none", duration_s: 120, entry_time_s: 10 }, policy, 100);
  assert.ok(results.some(result => result.events.some(event => event.type === "vehicle_signal_violation")));
});

test("pedals: a car that leaves its route takes its station, lines and arrival no further", { skip }, () => {
  // the blocked rule asks for 180 s without progress along the route
  const { results } = drive({ ...PEDALS, duration_s: 400 }, (obs, tick) => ({ throttle: tick < 100 ? 0.3 : 0, brake: tick < 100 ? 0 : 0.3 }), 2400);
  const left = results.findIndex(result => result.obs.ego && !result.obs.ego.on_route);
  assert.ok(left > 0, "straight ahead leaves the route");
  const station = results[left].obs.ego.route_s_m;
  let after = left + 1;
  for (; after < results.length && !results[after].obs.ego.on_route; after++) {
    assert.equal(results[after].obs.ego.route_s_m, station);
    assert.equal(results[after].obs.route.junction, null);
    assert.ok(!results[after].events.some(event => /_violation$/.test(event.type)), JSON.stringify(results[after].events));
  }
  assert.equal(after, results.length, "it does not come back");
  assert.equal(results.at(-1).end_reason, "ego_blocked");
});
