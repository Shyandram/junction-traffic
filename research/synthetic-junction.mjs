import { createWriteStream } from "node:fs";
import { mkdir, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const STEP_SECONDS = 0.1;
const CYCLE = 300;
const DURATION = 12_000;
const ROAD_HALF_WIDTH = 8.2;
const STOP = 9;
const APPROACH = 76;
const EXIT = 56;
const WAITING_AREA = "scooter-hook-box";
const directions = [
  ["northbound", 0, 1, "ns"],
  ["southbound", 0, -1, "ns"],
  ["eastbound", 1, 0, "ew"],
  ["westbound", -1, 0, "ew"],
];

export function createSyntheticJunctionMap() {
  const map = { lanes: [], stop_lines: [], signal_groups: [], movements: [], waiting_areas: [], crosswalks: [] };
  const roadUsers = ["car", "motorcycle"];
  for (const [name, dx, dy, axis] of directions) {
    const point = (along, lateral) => [dx * along + dy * lateral, dy * along - dx * lateral, 0];
    const oppositeAxis = directions.filter(direction => direction[3] !== axis);
    const ingress = `${name}-in`;
    const egress = `${name}-out`;
    for (const [id, start, end, successors] of [
      [ingress, -APPROACH, -STOP, name === "northbound" ? [egress, "waiting-box"] : [egress]],
      [egress, STOP, EXIT, []],
    ]) {
      map.lanes.push({
        id, successors, allowed_types: roadUsers, width_m: ROAD_HALF_WIDTH,
        centerline_m: [point(start, ROAD_HALF_WIDTH / 2), point(end, ROAD_HALF_WIDTH / 2)],
        left_boundary_m: [point(start, 0), point(end, 0)],
        right_boundary_m: [point(start, ROAD_HALF_WIDTH), point(end, ROAD_HALF_WIDTH)],
      });
    }
    map.stop_lines.push({ id: `stop-${name}`, line_m: [point(-STOP, 0), point(-STOP, ROAD_HALF_WIDTH)] });
    map.movements.push({
      id: `${name}-through`, incoming_lane_id: ingress, outgoing_lane_id: egress,
      path_m: [point(-STOP, ROAD_HALF_WIDTH / 2), point(STOP, ROAD_HALF_WIDTH / 2)],
      conflict_movement_ids: oppositeAxis.map(([opposite]) => `${opposite}-through`),
    });
  }
  map.lanes.push({
    id: "waiting-box", successors: ["westbound-out"], allowed_types: ["motorcycle"], width_m: 1.4,
    centerline_m: [[7.5, 1.2, 0], [7.5, 3.6, 0]],
  });
  map.stop_lines.push({ id: "stop-scooter-hook", line_m: [[6.8, 3.6, 0], [8.2, 3.6, 0]] });
  map.movements.push(
    { id: "scooter-hook-entry", incoming_lane_id: "northbound-in", outgoing_lane_id: "waiting-box",
      path_m: [[5.5, -9, 0], [6.6, -5, 0], [7.5, 2.5, 0]],
      conflict_movement_ids: ["eastbound-through", "westbound-through"] },
    { id: "scooter-hook-exit", incoming_lane_id: "waiting-box", outgoing_lane_id: "westbound-out",
      path_m: [[7.5, 2.5, 0], [6.1, 5.8, 0], [-9, 7, 0]],
      conflict_movement_ids: ["northbound-through", "southbound-through"] },
  );
  map.signal_groups.push(
    { id: "ns", stop_line_ids: ["stop-northbound", "stop-southbound"],
      movement_ids: ["northbound-through", "southbound-through", "scooter-hook-entry"] },
    { id: "ew", stop_line_ids: ["stop-eastbound", "stop-westbound", "stop-scooter-hook"],
      movement_ids: ["eastbound-through", "westbound-through", "scooter-hook-exit"] },
    { id: "ped-south", stop_line_ids: [], movement_ids: [] },
  );
  map.waiting_areas.push({
    id: WAITING_AREA, allowed_types: ["motorcycle"],
    polygon_m: [[6.8, 1.2, 0], [8.2, 1.2, 0], [8.2, 3.6, 0], [6.8, 3.6, 0]],
    entry_movement_id: "scooter-hook-entry", exit_movement_id: "scooter-hook-exit",
    entry_signal_group_id: "ns", exit_signal_group_id: "ew",
  });
  map.crosswalks.push({
    id: "south-crosswalk", signal_group_id: "ped-south",
    polygon_m: [[-10, -13.5, 0], [10, -13.5, 0], [10, -10.5, 0], [-10, -10.5, 0]],
    conflict_movement_ids: ["northbound-through", "southbound-through", "scooter-hook-entry"],
  });
  return map;
}

function createSignals() {
  const programs = {
    ns: [[0, 108, "green"], [108, 120, "yellow"], [123, 130, "yellow"], [130, 300, "red"]],
    ew: [[0, 145, "red"], [145, 266, "green"], [266, 285, "yellow"], [285, 300, "red"]],
    "ped-south": [[0, 145, "red"], [145, 269, "green"], [269, 300, "red"]],
  };
  const rows = [];
  for (let offset = 0; offset < DURATION; offset += CYCLE) {
    for (const [signal_group_id, program] of Object.entries(programs)) {
      for (const [start, end, state] of program) {
        const until = offset + end;
        rows.push({
          signal_group_id, tick: offset + start, until_tick: until === DURATION ? until + 1 : until,
          state, source: "synthetic",
        });
      }
    }
  }
  return rows;
}

function laneAt(route, progress) {
  if (progress <= -STOP) return { lane_id: `${route}-in`, s_m: progress + APPROACH };
  if (progress >= STOP) return { lane_id: `${route}-out`, s_m: progress - STOP };
  return {};
}

function northbound(y, tick) {
  const progress = y + 0.7 * tick;
  return {
    position_m: [2.2, progress, 0], yaw_rad: Math.PI / 2, velocity_mps: [0, 7, 0],
    ...laneAt("northbound", progress),
  };
}

function eastbound(tick) {
  const progress = -50 + 0.75 * (tick - 145);
  return {
    position_m: [progress, -4.1, 0], yaw_rad: 0, velocity_mps: [7.5, 0, 0],
    ...laneAt("eastbound", progress),
  };
}

function smoothProgress(tick, start, end) {
  const ratio = Math.max(0, Math.min(1, (tick - start) / (end - start)));
  return ratio * ratio * (3 - 2 * ratio);
}

function scooterPosition(tick) {
  if (tick <= 152) {
    const progress = smoothProgress(tick, 10, 100);
    const lateral = smoothProgress(progress, 0.6, 1);
    return [5.5 + 2 * lateral, -30 + 32.5 * progress, 0];
  }
  const progress = smoothProgress(tick, 152, 256);
  return [7.5 - 54 * progress ** 2, 2.5 + 4.5 * (2 * progress - progress ** 2), 0];
}

function scooter(tick) {
  const position_m = scooterPosition(tick);
  const before = scooterPosition(tick - 0.1);
  const after = scooterPosition(tick + 0.1);
  const waiting = tick >= 100 && tick <= 152;
  const velocity_mps = waiting ? [0, 0, 0] : after.map((value, i) => (value - before[i]) / (0.2 * STEP_SECONDS));
  const lane = tick < 100 && position_m[1] <= -STOP
    ? laneAt("northbound", position_m[1]) : tick > 152 && position_m[0] <= -STOP
      ? laneAt("westbound", -position_m[0]) : {};
  return {
    position_m,
    yaw_rad: waiting ? Math.PI / 2 : Math.atan2(velocity_mps[1], velocity_mps[0]),
    velocity_mps,
    ...(waiting ? { waiting_area_id: WAITING_AREA } : lane),
  };
}

const tracks = [
  { name: "car-lead", type: "car", length: 4.5, width: 1.85, first: 0, last: 124, sample: tick => northbound(-46, tick) },
  { name: "car-follow", type: "car", length: 4.5, width: 1.85, first: 0, last: 150, sample: tick => northbound(-64, tick) },
  { name: "car-cross", type: "car", length: 4.5, width: 1.85, first: 145, last: 277, sample: eastbound },
  { name: "scooter", type: "motorcycle", length: 1.9, width: 0.7, first: 10, last: 257, sample: scooter },
  { name: "pedestrian", type: "pedestrian", length: 0.5, width: 0.5, first: 155, last: 268,
    sample: tick => ({ position_m: [-11 + 0.196 * (tick - 155), -12, 0], yaw_rad: 0, velocity_mps: [1.96, 0, 0] }) },
];

async function* frames() {
  for (let tick = 0; tick <= DURATION; tick++) {
    const agents = [];
    const events = [];
    if (tick < DURATION) {
      const phase = tick % CYCLE;
      const cycle = Math.floor(tick / CYCLE);
      for (const track of tracks) {
        const id = `${track.name}-${cycle}`;
        if (phase === track.first) events.push({ type: "spawn", agent_id: id });
        if (phase === track.last) events.push({ type: "despawn", agent_id: id });
        if (phase < track.first || phase >= track.last) continue;
        const valid = track.type !== "pedestrian" || phase < 180 || phase >= 182;
        agents.push({
          id, source_track_id: id, type: track.type, length_m: track.length, width_m: track.width, valid,
          ...(valid ? track.sample(phase) : {}),
        });
      }
    }
    yield { tick, agents, events };
  }
}

export function createSyntheticJunction() {
  return {
    manifest: {
      schema_version: "0.1", scenario_id: "synthetic-junction-01", site_id: "synthetic-site-01",
      coordinate_frame: { axes: "ENU", origin: null },
      step_ns: 100_000_000, duration_ticks: DURATION, map: "map.json",
      recording: { states: "states.jsonl", signals: "signals.jsonl" },
      source: { dataset: "synthetic", release: "1", recording_id: "01" },
    },
    map: createSyntheticJunctionMap(),
    signalIntervals: createSignals(),
    frames,
  };
}

export async function writeSyntheticJunction(directory) {
  const { manifest, map, signalIntervals, frames } = createSyntheticJunction();
  const manifestPath = join(directory, "manifest.json");
  const mapPath = join(directory, manifest.map);
  const statePath = join(directory, manifest.recording.states);
  const signalPath = join(directory, manifest.recording.signals);
  await mkdir(directory);
  try {
    await writeFile(mapPath, JSON.stringify(map, null, 2) + "\n", { flag: "wx" });
    await writeFile(signalPath, signalIntervals.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
    const stateLines = async function* () {
      for await (const row of frames()) yield JSON.stringify(row) + "\n";
    };
    await pipeline(Readable.from(stateLines()), createWriteStream(statePath, { flags: "wx" }));
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
    return manifestPath;
  } catch (error) {
    await Promise.all([manifestPath, mapPath, signalPath, statePath].map(path => rm(path, { force: true })));
    await rmdir(directory);
    throw error;
  }
}
