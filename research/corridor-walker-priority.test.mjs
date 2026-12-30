// Right of way at a crosswalk in the core: closed_loop.pedestrian_give_way (no signal) and pedestrian_turn_yield (walkers with the
// parallel stream). Scene: a 14 m junction movement from x = -7 to 7 with the crosswalk at x = 0. Needs JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { createRedPedestrianScenario } from "./corridor-red-pedestrian-demo.mjs";
import { CROWD_BLOCK } from "./v07/yield-scene.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const GIVE_WAY = { pedestrian_give_way: { version: "kerb-wait-v1", start_up_s: 3 } };
const TURN_YIELD = { pedestrian_turn_yield: { version: "turn-yield-v1", start_up_s: 3 } };

const car = (id, tick, entry_front_s_m, speed) => ({ id, type: "car", tick, start_lane_id: "west", end_lane_id: "east", entry_front_s_m, entry_speed_mps: speed, desired_mps: speed });
const walker = (id, tick) => ({ id, crosswalk_id: "town-crosswalk", tick, speed_mps: 1.4 });
const phase = (signal_group_id, state, tick, until_tick) => ({ signal_group_id, state, tick, until_tick, source: "synthetic" });

function scene({ arrivals, pedestrians, walk = "none", walkFrom = 0, wait }) {
  const built = createRedPedestrianScenario("compliant");
  Object.assign(built, { arrivals, pedestrians });
  const crossing = built.map.crosswalks[0];
  delete crossing.conflict_bands;
  if (wait !== undefined) crossing.movement_waits = [{ movement_id: "through", wait_s_m: wait }];
  built.signalIntervals = [phase("town", "green", 0, 601)];
  if (walk === "none") {
    delete crossing.signal_group_id;
    built.map.signal_groups = built.map.signal_groups.filter(group => group.id !== "walk");
  } else {
    if (walkFrom) built.signalIntervals.push(phase("walk", "red", 0, walkFrom));
    built.signalIntervals.push(phase("walk", "green", walkFrom, 601));
  }
  return built;
}

async function run(t, built, rules) {
  const root = await mkdtemp(join(tmpdir(), "walker-priority-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = await writeCorridorPackage(built, join(root, "scene"));
  const manifest = JSON.parse(await readFile(path, "utf8"));
  Object.assign(manifest.closed_loop, { pedestrian_crowd: CROWD_BLOCK }, rules);
  await writeFile(path, JSON.stringify(manifest));
  const result = spawnSync(cli, [join(root, "scene")], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (result.status !== 0) return { status: result.status, stderr: result.stderr };
  const rows = result.stdout.split("\n").filter(Boolean).map(JSON.parse).filter(row => row.type === "frame");
  const events = rows.flatMap(row => row.events.map(event => ({ ...event, at: row.observation.tick })));
  const of = (row, id) => row.observation.agents.find(agent => agent.id === id);
  return { status: 0, stdout: result.stdout.slice(result.stdout.indexOf("\n") + 1), rows, events, of,
    at: (type, id) => events.find(event => event.type === type && event.agent_id === id)?.at,
    cars: id => rows.map(row => of(row, id)).filter(Boolean).map(agent => ({ x: agent.position_m[0], front: agent.position_m[0] + agent.length_m / 2, speed: Math.hypot(...agent.velocity_mps) })) };
}

// No walker's body inside a vehicle's box (vehicles drive along x here).
function noOverlap(result) {
  for (const row of result.rows) {
    for (const person of row.observation.agents.filter(agent => agent.type === "pedestrian")) {
      for (const vehicle of row.observation.agents.filter(agent => agent.type !== "pedestrian" && agent.position_m[2] < 1)) {
        assert(Math.abs(person.position_m[0] - vehicle.position_m[0]) >= vehicle.length_m / 2 + 0.25 ||
          Math.abs(person.position_m[1] - vehicle.position_m[1]) >= vehicle.width_m / 2 + 0.25, `tick ${row.observation.tick}: ${person.id} inside ${vehicle.id}`);
      }
    }
  }
}

const stream = () => Array.from({ length: 30 }, (_, i) => car(`car-${i}`, 10 + i * 14, 20, 8));

test("give way: a walker at an unsignalled crosswalk gets across a steady stream of cars", { skip: !cli }, async t => {
  const result = await run(t, scene({ arrivals: stream(), pedestrians: [walker("w", 100)] }), GIVE_WAY);
  assert.equal(result.status, 0, result.stderr);
  assert(result.at("spawn", "w") <= 100 + 80, `stepped off at ${result.at("spawn", "w")}`);
  assert(result.rows.some(row => row.observation.agents.some(agent => agent.wait_reason === "pedestrian_crossing")), "a car gives way");
  assert.equal(result.events.filter(event => /overrun|contact/.test(event.type)).length, 0);
  noOverlap(result);
});

test("give way: a car that cannot stop comfortably goes first and is not braked for the walker", { skip: !cli }, async t => {
  // 8 m before the entry at 12 m/s: 2 m/s2 needs 36 m.
  const result = await run(t, scene({ arrivals: [car("fast", 5, 50, 12)], pedestrians: [walker("w", 8)] }), GIVE_WAY);
  assert.equal(result.status, 0, result.stderr);
  assert(result.cars("fast").every(row => row.speed > 11.5), `not braked: ${result.cars("fast").map(row => row.speed.toFixed(1)).join()}`);
  assert(result.at("pedestrian_wait_vehicle", "w") !== undefined);
  assert(result.at("spawn", "w") > 8 && result.at("spawn", "w") < 50);
  noOverlap(result);
});

test("turn yield: a turning car waits inside the junction before the crosswalk, and walkers go on past it", { skip: !cli }, async t => {
  const built = scene({ walk: "green", wait: 5, arrivals: [car("turner", 10, 30, 6)], pedestrians: [walker("first", 20), walker("second", 60)] });
  const result = await run(t, built, TURN_YIELD);
  assert.equal(result.status, 0, result.stderr);
  const rows = result.cars("turner"), stopped = rows.filter(row => row.speed < 0.1);
  assert(stopped.length > 0, "it waits");
  assert(stopped.every(row => row.front <= -2 + 0.05 && row.front > -5), `waits at x=-2, stopped at ${stopped[0]?.front}`);
  assert(result.at("spawn", "second") <= 70, "a car held for walkers does not keep them off");
  assert(rows.at(-1).x > 20, "and it goes on afterwards");
  noOverlap(result);
});

test("turn yield: a car too long to wait inside the junction waits at its entry", { skip: !cli }, async t => {
  const result = await run(t, scene({ walk: "green", wait: 2, arrivals: [car("turner", 10, 30, 6)], pedestrians: [walker("w", 20)] }), TURN_YIELD);
  const stopped = result.cars("turner").filter(row => row.speed < 0.1);
  assert(stopped.length > 0 && stopped.every(row => row.front <= -7 + 0.05), "at the entry");
  assert(result.cars("turner").at(-1).x > 20);
  noOverlap(result);
});

test("turn yield: at the start of the walk a car that cannot stop goes through before the walker", { skip: !cli }, async t => {
  const built = scene({ walk: "green", walkFrom: 30, wait: 5, arrivals: [car("turner", 10, 37, 12)], pedestrians: [walker("w", 10)] });
  const result = await run(t, built, TURN_YIELD);
  assert.equal(result.status, 0, result.stderr);
  assert(result.cars("turner").every(row => row.speed > 11.5), "not braked");
  assert(result.at("spawn", "w") >= 30);
  assert.equal(result.events.filter(event => /overrun|contact/.test(event.type)).length, 0);
  noOverlap(result);
});

test("walker rules absent: movement_waits change nothing; a bad block is refused", { skip: !cli }, async t => {
  const built = wait => scene({ walk: "green", wait, arrivals: stream(), pedestrians: [walker("w", 100)] });
  assert.equal((await run(t, built(5), {})).stdout, (await run(t, built(undefined), {})).stdout);
  const bad = await run(t, built(5), { pedestrian_turn_yield: { version: "turn-yield-v1" } });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /pedestrian_turn_yield: missing parameter start_up_s/);
});

const FOOTWAY = { pedestrian_footway: { version: "social-force-v1" } };
// A 30 m footway line along y = 10, walked both ways, with `room` metres free on each side of it.
function footway(room, pairs = 6) {
  const built = scene({ arrivals: [], pedestrians: [] });
  built.map.pedestrian_network = {
    nodes: [{ id: "a", position_m: [-15, 10, 0] }, { id: "b", position_m: [15, 10, 0] }],
    links: [["ab", "a", "b"], ["ba", "b", "a"]].map(([id, from_node_id, to_node_id]) => ({ id, from_node_id, to_node_id, room_left_m: room, room_right_m: room })),
  };
  built.pedestrians = Array.from({ length: pairs }, (_, i) => [
    { id: `east-${i}`, tick: 1 + i * 12, speed_mps: 1.3, origin_node_id: "a", destination_node_id: "b" },
    { id: `west-${i}`, tick: 1 + i * 12, speed_mps: 1.3, origin_node_id: "b", destination_node_id: "a" },
  ]).flat();
  return built;
}
function closest(result) {
  let least = Infinity;
  for (const row of result.rows) {
    const people = row.observation.agents;
    for (const [i, a] of people.entries()) for (const b of people.slice(i + 1)) least = Math.min(least, Math.hypot(a.position_m[0] - b.position_m[0], a.position_m[1] - b.position_m[1]));
  }
  return least;
}
const finished = result => result.events.filter(event => event.type === "despawn").length;

test("footway: two streams pass each other without walking through, inside the room there is", { skip: !cli }, async t => {
  assert(closest(await run(t, footway(0.8), {})) < 0.1, "without the rule they walk through each other");
  const result = await run(t, footway(0.8), FOOTWAY);
  assert.equal(result.status, 0, result.stderr);
  assert(closest(result) > 0.3, `closest ${closest(result)}`);
  assert(result.rows.every(row => row.observation.agents.every(agent => Math.abs(agent.position_m[1] - 10) <= 0.8 + 1e-6)), "inside the walls");
  assert.equal(finished(result), 12);
});

test("footway: where there is no room to pass nobody stands for ever", { skip: !cli }, async t => {
  const result = await run(t, footway(0, 2), FOOTWAY);
  assert.equal(finished(result), 4);
});

for (const setback of [0, 1.2]) test(`footway: those waiting at a kerb queue beside the crosswalk's mouth, ${setback} m back from its end`, { skip: !cli }, async t => {
  const built = scene({ arrivals: [], pedestrians: [], walk: "green", walkFrom: 200 });
  built.map.pedestrian_network = {
    nodes: [-6.5, -3.5, 3.5, 6.5].map((y, i) => ({ id: `n${i}`, position_m: [0, y, 0] })),
    links: [{ id: "in", from_node_id: "n0", to_node_id: "n1" }, { id: "over", from_node_id: "n1", to_node_id: "n2", crosswalk_id: "town-crosswalk" },
      { id: "out", from_node_id: "n2", to_node_id: "n3" }],
  };
  built.pedestrians = Array.from({ length: 8 }, (_, i) => ({ id: `w-${i}`, tick: 1 + i * 8, speed_mps: 1.4, origin_node_id: "n0", destination_node_id: "n3" }));
  if (setback) built.map.crosswalks[0].kerb_room_m = [[2.4, 2.4, 2.4, setback], [2.4, 2.4, 2.4, setback]];
  const result = await run(t, built, FOOTWAY);
  assert.equal(result.status, 0, result.stderr);
  // Nobody walks out past the kerb on the way to the queue and back.
  for (const row of result.rows.filter(row => row.observation.tick < 195)) {
    for (const agent of row.observation.agents) assert(agent.position_m[1] <= -3.5 - setback + 0.2, `${agent.id} at ${agent.position_m} before the walk, tick ${row.observation.tick} ${agent.walk_link_id ?? ""} ${agent.crosswalk_id ?? ""} ${agent.wait_reason ?? ""} trail ${result.rows.filter(r => r.observation.tick > row.observation.tick - 6 && r.observation.tick < row.observation.tick + 4).map(r => result.of(r, agent.id)?.position_m.slice(0, 2).map(v => v.toFixed(2)).join()).join(" ")}`);
  }
  const waiting = result.rows.find(row => row.observation.tick === 190).observation.agents.filter(agent => agent.wait_reason);
  assert.equal(waiting.length, 8);
  for (const [i, a] of waiting.entries()) {
    assert(Math.abs(a.position_m[0]) > 0.6 && a.position_m[1] <= -3.5 - setback + 1e-6, `${a.id} beside the mouth, off the road: ${a.position_m}`);
    for (const b of waiting.slice(i + 1)) assert(Math.hypot(a.position_m[0] - b.position_m[0], a.position_m[1] - b.position_m[1]) > 0.5);
  }
  assert.equal(finished(result), 8);
  // A walker steps off from its own place in the queue: on the crosswalk it is where its velocity takes it, with nothing to catch up.
  for (const [n, row] of result.rows.slice(1).entries()) {
    for (const agent of row.observation.agents.filter(agent => agent.crosswalk_id && !agent.wait_reason)) {
      const before = result.of(result.rows[n], agent.id);
      const moved = before && Math.hypot(agent.position_m[0] - before.position_m[0], agent.position_m[1] - before.position_m[1]);
      if (before) assert(Math.abs(moved - Math.hypot(...agent.velocity_mps) / 10) < 0.02, `${agent.id} moves ${moved} at ${Math.hypot(...agent.velocity_mps)} m/s, tick ${row.observation.tick}`);
    }
  }
  // Queue places shuffle and the walk starts on the centre line: a walker gets there on foot, never in one jump.
  for (const [n, row] of result.rows.slice(1).entries()) {
    for (const agent of row.observation.agents) {
      const before = result.of(result.rows[n], agent.id);
      if (before) assert(Math.hypot(agent.position_m[0] - before.position_m[0], agent.position_m[1] - before.position_m[1]) <= 0.29, `${agent.id} jumps at ${row.observation.tick}`);
    }
  }
});
