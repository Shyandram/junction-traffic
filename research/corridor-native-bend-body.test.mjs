// A body is one rigid box. On a bend its corners stand further from its path than half its width, and a path that turns off lies at an
// angle to the one beside it: whoever is asked for room beside a body must be shown the box that is there. Needs JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { caseInput } from "./site-demand-case.mjs";
import { planSiteScenario } from "./site-scenario.mjs";
import { inRidersWay } from "./site-stop-clearance.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const vehicle = (id, type, route, front, speed, more = {}) => ({ id, type, tick: 1, start_lane_id: route[0], end_lane_id: route.at(-1), route_lane_ids: route,
  entry_front_s_m: front, entry_speed_mps: speed, desired_mps: speed, ...more });

async function run(map, arrivals, { ticks = 300, held = {}, signalIntervals, closedLoop = {} } = {}) {
  const temp = await mkdtemp(join(tmpdir(), "bend-body-"));
  try {
    const directory = join(temp, "package");
    // held: id -> [from, until], the ticks in which it is kept standing
    const actions = Array.from({ length: ticks }, (_, i) => ({ target_tick: i + 1, accelerations: Object.entries(held)
      .filter(([, [from, until]]) => i >= from && i < until).map(([agent_id]) => ({ agent_id, acceleration_mps2: -3 })) }));
    await writeCorridorPackage({ manifest: { schema_version: "0.1", scenario_id: "bend-body", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: ticks, closed_loop: { model: "lane-following-v1", ...closedLoop }, source: { dataset: "synthetic", recording_id: "bend-body" } },
    map, arrivals, actions, ...(signalIntervals && { signalIntervals }) }, directory);
    const done = spawnSync(cli, [directory, "--actions", join(directory, "actions.jsonl")], { encoding: "utf8", maxBuffer: 1 << 29 });
    assert.equal(done.status, 0, done.stderr);
    return done.stdout.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
  } finally { await rm(temp, { recursive: true, force: true }); }
}
const contactsOf = frames => frames.flatMap(frame => frame.events).filter(event => event.type === "contact").map(event => `${event.tick} ${event.agent_ids.join(" ")}`);

// Taipei, node 656132906, with the short turns mended (site-turn-mend.mjs): a car held at the end of the side road's last piece stands on
// a bend. The importer puts it where a rider along the edge of the through lane has his 0.15 m; the core laid the car on the rider's path
// as if it were bent along its own, 0.13 m nearer than it stands, so the rider stopped for the car and the car for the rider.
test("a rider passes a car held on a bend exactly where the importer says there is room for him", { skip: !cli }, async () => {
  const { bytes, area, settings } = await caseInput("place-taipei-songjiang", "normal");
  const { map } = planSiteScenario(bytes, area, { ...settings, mendShortTurns: true });
  const ids = { side: "osm:51393060:1:0:forward:0", piece: "osm:51393060:3:0:forward:0", through: "osm:265736009:2:0:forward:2", exit: "osm:265736009:3:0:forward:2" };
  const lane = id => map.lanes.find(row => row.id === id), move = (a, b) => map.movements.find(row => row.incoming_lane_id === a && row.outgoing_lane_id === b);
  const movements = [move(ids.side, ids.piece), move(ids.piece, ids.exit), move(ids.through, ids.exit)];
  assert.ok(movements.every(Boolean));
  const kept = new Set(movements.map(row => row.id));
  const local = width => ({ topology_version: map.topology_version,
    lanes: Object.values(ids).map(id => ({ ...lane(id), successors: lane(id).successors.filter(next => Object.values(ids).includes(next)), ...(id === ids.through && { width_m: width }) })),
    movements: movements.map(row => ({ ...row, conflict_movement_ids: (row.conflict_movement_ids ?? []).filter(id => kept.has(id)) })), stop_lines: [], signal_groups: [],
    yield_rules: map.yield_rules.filter(row => row.movement_id === movements[1].id).map(row => ({ ...row, priority_movement_ids: [movements[2].id] })) });
  const length = line => line.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - line[i][0], p[1] - line[i][1]), 0);
  const line = length(lane(ids.through).centerline_m), said = [];
  for (const width of [3.05, 3.25, 3.35, 3.4, 3.5, 3.6]) {
    // The rider passes one who all but stands at the line along the edge of the lane: half the lane less 0.1 m less half his own width.
    const frames = await run(local(width), [vehicle("side", "car", [ids.side, ids.piece, ids.exit], length(lane(ids.side).centerline_m) - 3, 3),
      vehicle("standing", "motorcycle", [ids.through, ids.exit], line - 0.05, 0, { desired_mps: 0.01 }),
      vehicle("rider", "motorcycle", [ids.through, ids.exit], 4, 1, { tick: 60, desired_mps: 8 })], { ticks: 400 });
    const seen = id => frames.flatMap(frame => frame.observation.agents).filter(agent => agent.id === id), aside = width / 2 - 0.1 - 0.35;
    const car = seen("side").find(agent => Math.hypot(...agent.velocity_mps) < 1e-3); // as it is held for those on the through lane
    const offsets = seen("rider").map(agent => agent.lateral_offset_m ?? 0);
    assert.ok(Math.abs(Math.min(...offsets) + aside) < 1e-6, `he rode at the edge: ${Math.min(...offsets)}`);
    assert.deepEqual(contactsOf(frames), []);
    const stand = { x: car.position_m[0], y: car.position_m[1], c: Math.cos(car.yaw_rad), s: Math.sin(car.yaw_rad) };
    said.push({ width, importer: !inRidersWay(stand, lane(ids.through), movements[2].path_m, lane(ids.exit), aside), core: seen("rider").some(agent => agent.lane_id === ids.exit) });
  }
  assert.deepEqual(said.map(row => [row.width, row.core]), said.map(row => [row.width, row.importer]));
  assert.ok(said.find(row => row.width === 3.25).core && said.some(row => !row.core), JSON.stringify(said));
});

// Two connectors leave one lane at a small angle. A rider stands on one of them in the middle of his path; another comes along the other,
// out to that side. He stands across the second rider's way, not where his offset from his own path says (Taipei, seed 2, 1500 s).
const fork = angle => {
  const bend = Array.from({ length: 9 }, (_, i) => { const a = angle * i / 8, r = 10 / angle; return [r * Math.sin(a), r * (1 - Math.cos(a)), 0]; });
  const [x, y] = bend.at(-1), far = [x + 60 * Math.cos(angle), y + 60 * Math.sin(angle), 0];
  const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, width_m: 3.25, allowed_types: ["car", "motorcycle"], successors });
  return { topology_version: "connected-3d-v1", stop_lines: [], signal_groups: [], lanes: [lane("in", [[-60, 0, 0], [0, 0, 0]], ["on", "off"]), lane("on", [[10, 0, 0], [70, 0, 0]]), lane("off", [bend.at(-1), far])],
    movements: [{ id: "straight", incoming_lane_id: "in", outgoing_lane_id: "on", path_m: [[0, 0, 0], [10, 0, 0]] },
      { id: "bend", incoming_lane_id: "in", outgoing_lane_id: "off", path_m: bend, curve_min_radius_m: 10 / angle }] };
};
for (const [angle, from] of [[0.2, 38], [0.2, 41], [0.25, 36]]) {
  test(`a rider standing on the other way out of the lane is seen where he stands: ${angle} rad, held from ${from / 10} s`, { skip: !cli }, async () => {
    // "slow" makes the second rider ride at the right-hand edge of the lane; the one standing is on the way that goes straight on.
    const frames = await run(fork(angle), [vehicle("stands", "motorcycle", ["in", "on"], 57, 3), vehicle("slow", "motorcycle", ["in", "off"], 52, 1),
      vehicle("rider", "motorcycle", ["in", "off"], 25, 4, { desired_mps: 8 })], { ticks: 250, held: { stands: [from, 251] } });
    const rider = frames.flatMap(frame => frame.observation.agents).filter(agent => agent.id === "rider");
    assert.ok(Math.min(...rider.map(agent => agent.lateral_offset_m ?? 0)) < -1.1, "he is out to the side");
    assert.deepEqual(contactsOf(frames), []);
  });
}
