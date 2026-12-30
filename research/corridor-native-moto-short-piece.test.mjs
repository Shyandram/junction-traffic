// A road piece shorter than the 15 m a derived filtering zone needs (place 民生東路／松江路: 10 and 13 m between a stop line and the
// crossing road). A rider carries its offset over the lane line onto it, so its body is in both lanes and the riders of the other
// lane have to see it. Needs JUNCTION_CORE_CLI; skipped without it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const WIDTH = 3.25;
// Two lanes side by side, each in three pieces: 60 m (zones derived), 12 m (none), 60 m.
const PIECES = [[0, 60], [60.5, 72.5], [73, 133]];

function scene(arrivals) {
  const lanes = [], movements = [];
  for (const [side, y] of [["right", 0], ["left", WIDTH]]) {
    PIECES.forEach(([from, to], i) => {
      const next = i + 1 < PIECES.length;
      lanes.push({ id: `${side}${i}`, centerline_m: [[from, y, 0], [to, y, 0]], width_m: WIDTH, allowed_types: ["car", "motorcycle"],
        successors: next ? [`${side}${i + 1}`] : [] });
      if (next) movements.push({ id: `join:${side}${i}>${side}${i + 1}`, incoming_lane_id: `${side}${i}`, outgoing_lane_id: `${side}${i + 1}`,
        path_m: [[to, y, 0], [PIECES[i + 1][0], y, 0]] });
    });
  }
  return { manifest: { schema_version: "0.1", scenario_id: "moto-short-piece", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
    step_ns: 100_000_000, duration_ticks: 600, closed_loop: { model: "lane-following-v1" }, source: { dataset: "synthetic", recording_id: "moto-short-piece" } },
  map: { topology_version: "connected-3d-v1", lanes, movements, stop_lines: [], signal_groups: [] }, arrivals };
}

const arrival = (id, type, side, from, front, speed, desired) => ({ id, type, tick: 1, start_lane_id: `${side}${from}`, end_lane_id: `${side}2`,
  route_lane_ids: PIECES.slice(from).map((_, i) => `${side}${from + i}`), entry_front_s_m: front, entry_speed_mps: speed, desired_mps: desired });

test("a rider on a short piece without a zone is seen by the rider of the next lane", { skip: !cli }, async t => {
  // A car standing in each lane before the junction makes both riders filter to the line between the lanes, and one on each short piece keeps
  // them there; the slow one is caught on the short piece.
  const arrivals = [...["right", "left"].flatMap(side => [arrival(`car-${side}`, "car", side, 1, 7.5, 0, 0.01), arrival(`queue-${side}`, "car", side, 0, 59.9, 0, 0.01)]),
    arrival("slow", "motorcycle", "left", 0, 44, 1, 1.2), { ...arrival("fast", "motorcycle", "right", 0, 2, 4, 8), tick: 90 }];
  const temp = await mkdtemp(join(tmpdir(), "moto-short-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const directory = join(temp, "package");
  await writeCorridorPackage(scene(arrivals), directory);
  const run = spawnSync(cli, [directory], { encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(run.status, 0, run.stderr);
  const frames = run.stdout.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
  let straddled = false;
  for (const frame of frames) {
    const [slow, fast] = ["slow", "fast"].map(id => frame.observation.agents.find(a => a.id === id));
    if (slow && slow.position_m[0] > 60.5 && slow.position_m[0] < 72.5 && Math.abs(slow.position_m[1] - WIDTH) > 1.2) straddled = true;
  }
  assert.ok(straddled, "the scene must put the slow rider on the short piece at the lane line");
  assert.deepEqual(frames.flatMap(frame => frame.events).filter(event => event.type === "contact").map(event => [event.tick, event.agent_ids]), []);
});
