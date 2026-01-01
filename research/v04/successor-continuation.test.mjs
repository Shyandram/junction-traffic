// v0.4 T10a item 3: the successor planner (native/core/world/scenario.cpp resolve_arrival_route, V-02) skipped every arrival that carries a
// missed-exit continuation. T5b gives a freeway arrival a continuation equal to its start lane (the own-lane "stay on the lane you hold"
// form, accepted only behind closed_loop.freeway), so such an arrival that needs a transfer after a successor lane was never planned.
// The maps are synthetic straight lanes (geometry only, no model value). Skipped when JUNCTION_CORE_CLI is unset
// (pattern: research/corridor-native-interaction.test.mjs:9).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeProbePackage } from "./probe.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const WIDTH = 3.5; // repo lane width (register row "3.5 m lane width")

const lane = (id, row, x0, x1, successors = []) => ({
  id, centerline_m: [[x0, row * WIDTH, 0], [x1, row * WIDTH, 0]], successors, allowed_types: ["car"], speed_limit_mps: 20,
});
const zone = { id: "BC", source: "synthetic", source_lane_id: "B", target_lane_id: "C", source_s_m: [0, 280], target_s_m: [0, 280], allowed_types: ["car"] };
const arrival = (extra = {}) => ({ id: "f0-0", type: "car", tick: 1, start_lane_id: "A", end_lane_id: "D", desired_mps: 20, entry_speed_mps: 10, ...extra });

// A to B, one transfer B to C (a successor lane of the start), then C to D.
function spec(arrivals, closed_loop) {
  return {
    manifest: {
      schema_version: "0.1", scenario_id: "v04-t10a-cont", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 900,
      closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", leader_headway_s: 1, ...closed_loop },
      source: { dataset: "synthetic", recording_id: "v04-t10a-cont" },
    },
    map: {
      topology_version: "connected-3d-v1",
      lanes: [lane("A", 0, 0, 100, ["B"]), lane("B", 0, 100, 400), lane("C", 1, 100, 400, ["D"]), lane("D", 1, 400, 500)],
      movements: [], stop_lines: [], signal_groups: [], lane_change_zones: [zone],
    },
    arrivals,
  };
}

async function pack(t, scenario) {
  const temp = await mkdtemp(join(tmpdir(), "junction-v04-cont-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const dir = join(temp, "pkg");
  await writeProbePackage(scenario, dir);
  return dir;
}

function run(dir) {
  const result = spawnSync(cli, [dir], { encoding: "utf8", maxBuffer: 64 << 20 });
  const frames = (result.stdout ?? "").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
  const events = frames.flatMap(frame => frame.events);
  const lanes = [];
  for (const frame of frames) for (const agent of frame.observation.agents) if (lanes.at(-1) !== agent.lane_id) lanes.push(agent.lane_id);
  return { status: result.status, error: `${result.stderr ?? ""}${result.error?.message ?? ""}`, events, lanes,
    count: type => events.filter(e => e.type === type).length,
    completed: events.filter(e => e.type === "despawn" && e.reason === "route_completed").length };
}

const KEY = { required_successor_transfer_routes: true };
const BLOCK = { freeway: { version: "g12-v1" } };

test("v04 an arrival that needs a successor transfer and carries an own-lane continuation is planned through the successor search", { skip: !cli }, async t => {
  const result = run(await pack(t, spec([arrival({ missed_exit_end_lane_id: "A" })], { ...KEY, ...BLOCK })));
  assert.equal(result.status, 0, result.error);
  assert.equal(result.count("missed_exit"), 0, "not abandoned at entry");
  assert.equal(result.count("lane_change_end"), 1, "the planned transfer B to C ran");
  assert.equal(result.completed, 1);
  assert.deepEqual(result.lanes, ["A", "B", "C", "D"]);
});

test("v04 the same arrival without a continuation is the ordinary successor case", { skip: !cli }, async t => {
  const result = run(await pack(t, spec([arrival()], { ...KEY, ...BLOCK })));
  assert.equal(result.status, 0, result.error);
  assert.equal(result.count("lane_change_end"), 1);
  assert.deepEqual(result.lanes, ["A", "B", "C", "D"]);
});

test("v04 a continuation on another lane still skips the successor search (the existing path)", { skip: !cli }, async t => {
  const result = run(await pack(t, spec([arrival({ missed_exit_end_lane_id: "B" })], { ...KEY, ...BLOCK })));
  assert.equal(result.status, 0, result.error);
  assert.equal(result.count("missed_exit"), 1);
});
