// v10 T2: synthetic scenes of the motorcycle lateral default (docs/superpowers/specs/2026-12-10-motorcycle-lateral-default-design.md section 5) and the runner that
// plays one on the native core. Synthetic only: every package is generated here, nothing is read from research/fixtures.
//
//   redQueue()          S1  two 3.5 m approach lanes, 45 s red, six cars a lane then eight motorcycles, a through and a left movement that conflict
//   flowStraight()      S2  300 m, two 3.5 m lanes, 600 s of 600 veh/h a lane with 30 percent motorcycles and a slow car now and then
//   seamBothSides()     D8  three lanes, a slow car in the middle one, two motorcycles close behind each other
//   longRun()               the S2 flow for 40 minutes (the stuck-offset and deadlock check)
//
// `runScene(scene, { off })` writes the package into a temp directory, runs JUNCTION_CORE_CLI on it and returns { frames, events, counts, arrivals }.
import { spawnSync } from "node:child_process";
import { closeSync, createReadStream, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const STEP_NS = 100_000_000;
const WIDTH = 3.5;

/** A small deterministic generator (mulberry32): the scenes are fixed, nothing is drawn at run time. */
function generator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const lane = (id, y, x0, x1, successors = []) =>
  ({ id, centerline_m: [[x0, y, 0], [x1, y, 0]], width_m: WIDTH, allowed_types: ["car", "motorcycle"], successors });
const arrival = (id, type, tick, from, to, desired) => ({ id, type, tick, start_lane_id: from, end_lane_id: to, desired_mps: desired });

function packageOf({ id, duration, map, arrivals, signals, closedLoop = {} }) {
  return {
    manifest: { schema_version: "0.1", scenario_id: id, site_id: "synthetic-v10", coordinate_frame: { axes: "ENU" }, step_ns: STEP_NS, duration_ticks: duration,
      closed_loop: { model: "lane-following-v1", demand: "arrivals.json", ...(signals && { signals: "signals.json" }), ...closedLoop } },
    map, arrivals, signals,
  };
}

export function redQueue({ red = 450, length = 100 } = {}) {
  const stop = (id, laneId, y) => ({ id, lane_id: laneId, line_m: [[length, y - WIDTH / 2, 0], [length, y + WIDTH / 2, 0]] });
  const map = {
    topology_version: "connected-3d-v1",
    lanes: [lane("a", 0, 0, length, ["exit-a"]), lane("b", WIDTH, 0, length, ["exit-b", "exit-left"]),
      lane("exit-a", 0, length + 10, length + 80), lane("exit-b", WIDTH, length + 10, length + 80),
      { id: "exit-left", centerline_m: [[length + 12, WIDTH + 8, 0], [length + 12, WIDTH + 70, 0]], width_m: WIDTH, allowed_types: ["car", "motorcycle"], successors: [] }],
    movements: [
      { id: "thr-a", incoming_lane_id: "a", outgoing_lane_id: "exit-a", path_m: [[length, 0, 0], [length + 10, 0, 0]], conflict_movement_ids: ["left-b"] },
      { id: "thr-b", incoming_lane_id: "b", outgoing_lane_id: "exit-b", path_m: [[length, WIDTH, 0], [length + 10, WIDTH, 0]], conflict_movement_ids: ["left-b"] },
      { id: "left-b", incoming_lane_id: "b", outgoing_lane_id: "exit-left", speed_limit_mps: 5,
        path_m: [[length, WIDTH, 0], [length + 5, WIDTH + 0.4, 0], [length + 9, WIDTH + 3, 0], [length + 11.5, WIDTH + 6, 0], [length + 12, WIDTH + 8, 0]],
        conflict_movement_ids: ["thr-a", "thr-b"] },
    ],
    stop_lines: [stop("stop-a", "a", 0), stop("stop-b", "b", WIDTH)],
    signal_groups: [{ id: "sg", stop_line_ids: ["stop-a", "stop-b"], movement_ids: ["thr-a", "thr-b", "left-b"] }],
  };
  const arrivals = [];
  for (let index = 0; index < 6; index++) {
    arrivals.push(arrival(`car-a-${index}`, "car", 1 + index * 25, "a", "exit-a", 10));
    arrivals.push(arrival(`car-b-${index}`, "car", 13 + index * 25, "b", index === 3 ? "exit-left" : "exit-b", 10));
  }
  for (let index = 0; index < 8; index++) arrivals.push(arrival(`moto-${index}`, "motorcycle", 200 + index * 14, index % 2 ? "b" : "a", index % 2 ? "exit-b" : "exit-a", 8));
  const duration = 1500;
  const signals = [{ signal_group_id: "sg", state: "red", tick: 0, until_tick: red, source: "synthetic" },
    { signal_group_id: "sg", state: "green", tick: red, until_tick: duration + 1, source: "synthetic" }];
  return { ...packageOf({ id: "v10-red-queue", duration, map, arrivals, signals }), red, length };
}

export function flowStraight({ seconds = 600, perLaneVph = 600, motoShare = 0.3, slowEvery = 7, seed = 7, length = 300, lanes = 2 } = {}) {
  const ids = Array.from({ length: lanes }, (_, index) => `s${index}`);
  const map = { topology_version: "connected-3d-v1",
    lanes: [...ids.map((id, index) => lane(id, index * WIDTH, 0, length, [`e${index}`])), ...ids.map((_, index) => lane(`e${index}`, index * WIDTH, length + 10, length + 90))],
    movements: ids.map((id, index) => ({ id: `m${index}`, incoming_lane_id: id, outgoing_lane_id: `e${index}`, path_m: [[length, index * WIDTH, 0], [length + 10, index * WIDTH, 0]] })),
    stop_lines: [], signal_groups: [] };
  const next = generator(seed);
  const arrivals = [];
  const spacing = Math.round(36000 / perLaneVph);  // ticks between arrivals of a lane
  ids.forEach((id, laneIndex) => {
    let count = 0;
    for (let tick = 1 + laneIndex * 7; tick < seconds * 10 - 1800;  // the last arrival still has the slow-car time to leave
      tick += spacing + Math.round((next() - 0.5) * spacing * 0.4)) {
      const moto = next() < motoShare;
      const slow = !moto && count % slowEvery === slowEvery - 1;
      arrivals.push(arrival(`${id}-${count}`, moto ? "motorcycle" : "car", tick, id, `e${laneIndex}`, slow ? 2.5 : moto ? 9 : 10));
      count += 1;
    }
  });
  arrivals.sort((first, second) => first.tick - second.tick || (first.id < second.id ? -1 : 1));
  return packageOf({ id: "v10-flow-straight", duration: seconds * 10, map, arrivals });
}

/** Two 3.25 m lanes that run straight for `straight` m and then bend: their derived zones end in mid-lane, well short of the junction. */
export function bentApproach({ straight = 120, seconds = 600, perLaneVph = 900, motoShare = 0.5, slowEvery = 3, seed = 3 } = {}) {
  const radius = 80, width = 3.25;
  const points = y => [[0, y, 0], [straight, y, 0], ...Array.from({ length: 6 }, (_, i) => {
    const angle = (i + 1) * 0.1;  // both lanes bend left about one centre
    return [straight + (radius - y) * Math.sin(angle), radius - (radius - y) * Math.cos(angle), 0];
  })];
  const base = flowStraight({ seconds, perLaneVph, motoShare, slowEvery, seed });
  const approach = index => ({ id: `s${index}`, centerline_m: points(index * width), width_m: width, allowed_types: ["car", "motorcycle"], successors: [`e${index}`] });
  const heading = 0.6, exit = index => {
    const end = points(index * width).at(-1), at = d => [end[0] + d * Math.cos(heading), end[1] + d * Math.sin(heading), 0];
    return { lane: { id: `e${index}`, centerline_m: [at(10), at(90)], width_m: width, allowed_types: ["car", "motorcycle"], successors: [] },
      movement: { id: `m${index}`, incoming_lane_id: `s${index}`, outgoing_lane_id: `e${index}`, path_m: [end, at(10)] } };
  };
  const map = { ...base.map, lanes: [approach(0), approach(1), exit(0).lane, exit(1).lane], movements: [exit(0).movement, exit(1).movement] };
  return { ...base, map, straight, manifest: { ...base.manifest, scenario_id: "v10-bent-approach" } };
}

export function longRun() {
  return flowStraight({ seconds: 2400, perLaneVph: 700, motoShare: 0.4, slowEvery: 5, seed: 11 });
}

export function seamBothSides() {
  const length = 200;
  const ids = ["r", "m", "l"];
  const map = { topology_version: "connected-3d-v1",
    lanes: [...ids.map((id, index) => lane(id, index * WIDTH, 0, length, [`x${id}`])), ...ids.map((id, index) => lane(`x${id}`, index * WIDTH, length + 10, length + 60))],
    movements: ids.map((id, index) => ({ id: `mv-${id}`, incoming_lane_id: id, outgoing_lane_id: `x${id}`, path_m: [[length, index * WIDTH, 0], [length + 10, index * WIDTH, 0]] })),
    stop_lines: [], signal_groups: [] };
  const arrivals = [arrival("slow-car", "car", 1, "m", "xm", 2.0), arrival("moto-1", "motorcycle", 30, "m", "xm", 9), arrival("moto-2", "motorcycle", 52, "m", "xm", 9)];
  return packageOf({ id: "v10-seam-both-sides", duration: 1800, map, arrivals });
}

/** D6: an external-flow package (arrivals come with the actions) where a motorcycle under a scripted lateral target follows a slow car in a derived zone. */
export function scriptedLateral() {
  const length = 300;
  const map = { topology_version: "connected-3d-v1",
    lanes: [lane("main", 0, 0, length), lane("adjacent", WIDTH, 0, length)], movements: [], stop_lines: [], signal_groups: [] };
  const duration = 900;
  const row = (tick, extra) => ({ target_tick: tick, ...extra });
  const vehicle = (id, type, front, speed) => ({ id, type, start_lane_id: "main", end_lane_id: "main", entry_front_s_m: front, desired_mps: speed, entry_speed_mps: speed });
  const actions = Array.from({ length: duration }, (_, index) => {
    const tick = index + 1;
    if (tick === 1) return row(tick, { arrivals: [vehicle("slow", "car", 80, 2)] });
    if (tick === 2) return row(tick, { arrivals: [vehicle("rider", "motorcycle", 20, 6)] });
    return row(tick, { lateral_targets: [{ agent_id: "rider", offset_m: 0 }] });
  });
  return { manifest: { schema_version: "0.1", scenario_id: "v10-scripted-lateral", site_id: "synthetic-v10", coordinate_frame: { axes: "ENU" }, step_ns: STEP_NS, duration_ticks: duration,
    closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", external_flow: true, boundary_exchange: "synchronous-v1", motorcycle_lateral: "on",
      interaction: { version: "g32-v1", lateral: true } }, source: { dataset: "synthetic", recording_id: "v10-scripted-lateral" } },
  map, arrivals: undefined, actions };
}

/** Writes the scene package into `dir` (the manifest gets `closedLoop`, and motorcycle_lateral "off" when `off`). */
export function writeScene(scene, dir, { off = false, closedLoop = {} } = {}) {
  const manifest = { ...scene.manifest, map: "map.json", closed_loop: { ...scene.manifest.closed_loop, ...closedLoop, ...(off && { motorcycle_lateral: "off" }) } };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
  writeFileSync(join(dir, "map.json"), JSON.stringify(scene.map));
  if (scene.arrivals) writeFileSync(join(dir, "arrivals.json"), JSON.stringify(scene.arrivals));
  if (scene.signals) writeFileSync(join(dir, "signals.json"), JSON.stringify(scene.signals));
  if (scene.actions) writeFileSync(join(dir, "actions.jsonl"), scene.actions.map(row => JSON.stringify(row)).join("\n"));
}

export const SCENES = { red: redQueue, flow: flowStraight, seam: seamBothSides, long: longRun, scripted: scriptedLateral };

/** Writes the scene, runs the core and gathers the frames. `off` sets closed_loop.motorcycle_lateral "off"; `actions` is an actions.jsonl path (a scene with actions writes its own). */
export function runScene(scene, { off = false, closedLoop = {}, actions, cli = process.env.JUNCTION_CORE_CLI } = {}) {
  if (!cli) throw new Error("JUNCTION_CORE_CLI is not set");
  const dir = mkdtempSync(join(tmpdir(), "v10-scene-"));
  try {
    writeScene(scene, dir, { off, closedLoop });
    if (scene.actions) actions = join(dir, "actions.jsonl");
    const run = spawnSync(cli, [dir, ...(actions ? ["--actions", actions] : [])], { encoding: "utf8", maxBuffer: 1 << 30 });
    if (run.status !== 0) throw new Error(`core exit ${run.status}: ${run.stderr.slice(0, 400)}`);
    const frames = run.stdout.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
    const events = frames.flatMap(frame => (frame.events ?? []).map(event => ({ ...event, tick: event.tick ?? frame.observation.tick })));
    const counts = {};
    for (const event of events) counts[event.type] = (counts[event.type] ?? 0) + 1;
    return { frames, events, counts, arrivals: scene.arrivals };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Trips of the arrival list that never despawned (and the ones that never spawned): the deadlock and stuck-vehicle check. */
export function unfinished(result) {
  const done = new Set(result.events.filter(event => event.type === "despawn" && event.agent_type !== "pedestrian").map(event => event.agent_id));
  return result.arrivals.filter(row => !done.has(row.id)).map(row => row.id);
}

/** Largest |lateral offset| held by each motorcycle for a run of consecutive ticks, in seconds: a stuck offset shows as a long hold. */
export function longestOffsetHold(result, id) {
  let best = 0, run = 0;
  for (const frame of result.frames) {
    const agent = frame.observation.agents.find(row => row.id === id);
    if (agent && Math.abs(agent.lateral_offset_m ?? 0) > 1e-9) { run += 1; best = Math.max(best, run); } else run = 0;
  }
  return best / 10;
}

export const nonzeroOffsets = result => result.frames.flatMap(frame => frame.observation.agents.filter(agent => Math.abs(agent.lateral_offset_m ?? 0) > 1e-9)
  .map(agent => ({ tick: frame.observation.tick, id: agent.id, type: agent.type, offset: agent.lateral_offset_m, s: agent.s_m })));

/** Like runScene for a run whose output does not fit in a string (the 40-minute run): the core writes to a file and `onFrame(frame, events)` sees every frame once. Resolves to the event counts. */
export async function streamScene(scene, onFrame, { off = false, closedLoop = {}, cli = process.env.JUNCTION_CORE_CLI } = {}) {
  if (!cli) throw new Error("JUNCTION_CORE_CLI is not set");
  const dir = mkdtempSync(join(tmpdir(), "v10-stream-"));
  try {
    writeScene(scene, dir, { off, closedLoop });
    const file = join(dir, "out.jsonl");
    const fd = openSync(file, "w");
    const run = spawnSync(cli, [dir], { stdio: ["ignore", fd, "pipe"], encoding: "utf8" });
    closeSync(fd);
    if (run.status !== 0) throw new Error(`core exit ${run.status}: ${String(run.stderr).slice(0, 400)}`);
    const counts = {};
    const done = new Set();
    for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
      if (!line) continue;
      const row = JSON.parse(line);
      if (row.type !== "frame") continue;
      const events = (row.events ?? []).map(event => ({ ...event, tick: event.tick ?? row.observation.tick }));
      for (const event of events) {
        counts[event.type] = (counts[event.type] ?? 0) + 1;
        if (event.type === "despawn" && event.agent_type !== "pedestrian") done.add(event.agent_id);
      }
      onFrame(row, events);
    }
    return { counts, unfinished: scene.arrivals.filter(arrivalRow => !done.has(arrivalRow.id)).map(arrivalRow => arrivalRow.id) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
