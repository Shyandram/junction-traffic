import { readFileSync } from "node:fs";
// Junctions with no mapped signal get no invented one: side road gives way to main road, then each country's rule (user, 2026-12-23).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { junctionInterior } from "../studio/js/render/junction-paint.js";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { importSiteOsm } from "./site-osm.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { selectSite } from "./site-selection.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const skip = cli ? false : "JUNCTION_CORE_CLI is needed";
const AT = { TW: [25, 121.3], GB: [51.5, -0.12], US: [40, -100], unknown: [0, 0] };
const ARMS = { west: [0, -1], east: [0, 1], south: [-1, 0], north: [1, 0] };

// A junction at the origin of the site: each arm is one two-way road of one lane per direction. An arm is a compass name or "b<degrees>".
function junction(country, arms, { tags = {}, extra = [], centre } = {}) {
  const [lat, lon] = AT[country];
  const area = selectSite(`${lat},${lon}`, 100).area;
  const node = (id, [north, east], nodeTags) => ({ type: "node", id, lat: lat + north * 0.0008, lon: lon + east * 0.0008, tags: nodeTags });
  const towards = name => ARMS[name] ?? [Math.cos(name.slice(1) * Math.PI / 180), Math.sin(name.slice(1) * Math.PI / 180) / Math.cos(lat * Math.PI / 180)];
  const names = Object.keys(arms);
  const source = { version: 0.6, elements: [node(1, [0, 0], centre), ...names.map((name, index) => node(index + 2, towards(name))),
    ...names.map((name, index) => ({ type: "way", id: index + 10, nodes: [index + 2, 1],
      tags: { highway: arms[name], lanes: "2", ...tags[name] } })), ...extra] };
  return { area, source };
}
const cross = (ew, ns = ew) => ({ west: ew, east: ew, south: ns, north: ns });
const imported = (country, arms, options) => {
  const { source, area } = junction(country, arms, options);
  return importSiteOsm(source, area);
};
// Ways are numbered from 10 in the order of the arms (cross() lists them as ARMS does).
const armOf = (map, laneId, names = Object.keys(ARMS)) => names[map.lanes.find(row => row.id === laneId).source_way_id - 10];
const move = (map, from, to, names) => map.movements.find(row => armOf(map, row.incoming_lane_id, names) === from && armOf(map, row.outgoing_lane_id, names) === to);

test("Taiwan: no invented signal, the side road is minor by road class, and only crossing paths conflict", () => {
  const { map, diagnostics } = imported("TW", cross("primary", "residential"));
  assert.equal(map.signal_groups.length, 0);
  assert.equal(map.stop_lines.length, 0, "a yield needs no line, so none is invented");
  const [row] = map.unsignalized_junctions;
  assert.equal(row.rule, "tw_article_102");
  assert.equal(row.min_gap_s, 3);
  assert.equal(row.priority_lookahead_m, 30);
  const rank = arm => row.approaches.find(approach => armOf(map, approach.lane_ids[0]) === arm).road_rank;
  assert(rank("west") > rank("south") && rank("west") === rank("east") && rank("south") === rank("north"));
  const conflicts = (a, b) => a.conflict_movement_ids?.includes(b.id) ?? false;
  assert(!conflicts(move(map, "west", "east"), move(map, "east", "west")), "opposite through paths pass each other");
  assert(conflicts(move(map, "west", "east"), move(map, "south", "north")));
  assert(diagnostics.some(entry => entry.code === "junction_priority_unverified" && entry.rule === "tw_article_102"));
});

test("each country gets its own rule, and unknown countries are marked as assumed", () => {
  const rule = (country, arms) => {
    const { map, diagnostics } = imported(country, arms);
    assert.equal(map.signal_groups.length, 0);
    const entry = diagnostics.find(row => row.code === "junction_priority_unverified");
    assert.equal(entry.assumed ?? false, country === "unknown");
    return map.unsignalized_junctions?.[0].rule ?? null;
  };
  const classed = cross("primary", "residential"), equal = cross("residential");
  assert.deepEqual(["TW", "US", "GB", "unknown"].map(country => rule(country, classed)),
    ["tw_article_102", "us_uvc_11_401", "give_way_by_class", "stop_by_class"]);
  assert.deepEqual(["TW", "US", "GB", "unknown"].map(country => rule(country, equal)),
    ["tw_article_102", "us_uvc_11_401", "give_way_by_class", "give_way_by_class"]);
  const { map } = imported("GB", equal);
  assert.equal(map.stop_lines.length + (map.stop_controls?.length ?? 0), 0, "equal roads take turns without an invented stop or line");
});

test("a mapped give-way sign comes first, and a junction with one entering arm has nothing to give way to", () => {
  const { source, area } = junction("TW", cross("residential"));
  source.elements.find(row => row.id === 2).lon -= 0.0004;
  source.elements.push({ type: "node", id: 20, lat: AT.TW[0], lon: AT.TW[1] - 0.00012, tags: { highway: "give_way", direction: "forward" } });
  source.elements.find(row => row.id === 10).nodes = [2, 20, 1];
  const signed = importSiteOsm(source, area).map;
  assert(signed.yield_rules.length > 0);
  assert.equal(signed.unsignalized_junctions, undefined);
  const out = { oneway: "yes", lanes: "1" };
  const split = imported("TW", { west: "residential", east: "residential", north: "residential" },
    { tags: { east: { ...out, oneway: "-1" }, north: { ...out, oneway: "-1" } } }).map;
  assert.equal(split.signal_groups.length, 0);
  assert.equal(split.unsignalized_junctions, undefined);
  assert.equal(split.stop_lines.length, 0);
});

test("the view still treats these junctions as junctions", () => {
  const piece = (id, from, to) => ({ id, source_start_node: from, source_end_node: to, source_segment_id: `${from}-${to}`,
    source_direction: "forward", centerline_m: [[0, from * 10, 0], [0, to * 10, 0]] });
  const lanes = [piece("a", 1, 2), piece("in", 2, 3), piece("b", 3, 4),
    piece("e", 3, 7), piece("f", 3, 8)];
  const rows = [2, 3].map(source_node_id => ({ source_node_id }));
  assert.deepEqual(junctionInterior({ lanes, unsignalized_junctions: rows }), junctionInterior({ lanes, signal_groups: rows }));
  assert(junctionInterior({ lanes, unsignalized_junctions: rows }).has("in"));
});

// Native closed loop: every vehicle starts 40 m short of the junction at 8 m/s, the same tick unless given; lane is the incoming lane index.
async function drive(country, arms, trips, options) {
  const { source, area } = junction(country, arms, options);
  const plan = planSiteScenario(Buffer.from(JSON.stringify(source)), area, {});
  const scenario = createApproximateSiteScenario(plan, { seed: 1 });
  const { map } = scenario;
  scenario.arrivals = trips.map(([from, to, tick = 1, laneIndex = 0], index) => {
    const names = Object.keys(arms), movement = map.movements.find(row => armOf(map, row.incoming_lane_id, names) === from &&
      armOf(map, row.outgoing_lane_id, names) === to && map.lanes.find(lane => lane.id === row.incoming_lane_id).source_lane_index === laneIndex), lane = map.lanes.find(row => row.id === movement.incoming_lane_id);
    const [[x, y], [u, v]] = [lane.centerline_m[0], lane.centerline_m.at(-1)];
    return { id: `${from}-${to}-${index}`, tick, type: "car", start_lane_id: lane.id, end_lane_id: movement.outgoing_lane_id,
      route_lane_ids: [lane.id, movement.outgoing_lane_id], desired_mps: 8, entry_front_s_m: Math.hypot(u - x, v - y) - 40, entry_speed_mps: 8 };
  });
  return run(scenario, 900);
}
async function run(scenario, ticks) {
  scenario.manifest = { ...scenario.manifest, duration_ticks: ticks };
  const directory = await mkdtemp(join(tmpdir(), "priority-"));
  try {
    const manifest = await writeCorridorPackage(scenario, join(directory, "package"));
    const child = spawnSync(cli, [manifest], { encoding: "utf8", maxBuffer: 1 << 29 });
    assert.equal(child.status, 0, child.stderr);
    const events = child.stdout.trim().split("\n").map(line => JSON.parse(line)).filter(row => row.type === "frame").flatMap(row => row.events);
    const tickOf = (type, id) => events.find(row => row.type === type && row.agent_id === id)?.tick;
    return { events, ids: scenario.arrivals.map(row => row.id), tickOf };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
function allThrough({ events, ids, tickOf }) {
  assert.deepEqual(events.filter(row => row.type === "contact"), []);
  assert.deepEqual(ids.filter(id => tickOf("despawn", id) === undefined), [], "every vehicle leaves: no deadlock");
}

for (const country of ["TW", "US", "GB", "unknown"]) {
  test(`${country}: four equal-road vehicles arriving together all get through`, { skip }, async () => {
    allThrough(await drive(country, cross("residential"), [["west", "east"], ["east", "west"], ["south", "north"], ["north", "south"]]));
  });
}

test("two opposite left turns both get through", { skip }, async () => {
  for (const country of ["TW", "US", "GB", "unknown"]) allThrough(await drive(country, cross("residential"), [["west", "north"], ["east", "south"]]));
});

test("T-junction: the side road stops in Taiwan and gives way to the main road, and only gives way in Britain", { skip }, async () => {
  const arms = { west: "primary", east: "primary", south: "residential" };
  for (const [country, stops] of [["TW", 1], ["GB", 0], ["US", 0]]) {
    const run = await drive(country, arms, [["south", "west"], ["west", "east"], ["east", "west"]]);
    allThrough(run);
    const [minor, major] = [run.ids[0], run.ids[1]];
    assert.equal(run.events.filter(row => row.type === "junction_stop").length, stops, country);
    assert(run.tickOf("movement_enter", major) < run.tickOf("movement_enter", minor), `${country}: the main road goes first`);
  }
});

test("equal roads in Taiwan and the United States: left gives way to right", { skip }, async () => {
  for (const country of ["TW", "US"]) {
    // Northbound has the westbound vehicle on its right (east), so it goes second.
    const run = await drive(country, cross("residential"), [["south", "north"], ["east", "west"]]);
    allThrough(run);
    assert(run.tickOf("movement_enter", run.ids[1]) < run.tickOf("movement_enter", run.ids[0]), country);
  }
});

test("United States: an oncoming left turn gives way to straight, but a crossing turn from the right does not", { skip }, async () => {
  const oncoming = await drive("US", cross("residential"), [["west", "north"], ["east", "west"]]);
  allThrough(oncoming);
  assert(oncoming.tickOf("movement_enter", oncoming.ids[1]) < oncoming.tickOf("movement_enter", oncoming.ids[0]));
  const right = await drive("US", cross("residential"), [["south", "north"], ["east", "south"]]);
  allThrough(right);
  assert(right.tickOf("movement_enter", right.ids[1]) < right.tickOf("movement_enter", right.ids[0]));
});

test("equal roads under a queue on every arm: all vehicles get through by taking turns", { skip }, async () => {
  const ways = [["west", "east"], ["east", "north"], ["south", "north"], ["north", "east"]];
  for (const country of ["TW", "US", "GB"]) {
    allThrough(await drive(country, cross("residential"), [0, 1, 2, 3].flatMap(round => ways.map(([from, to]) => [from, to, 1 + 40 * round]))));
  }
});

test("two lanes of one road that merge inside such a junction give way like any lane merge", () => {
  const out = { oneway: "yes", lanes: "1" };
  const { map } = imported("GB", { west: "primary", east: "primary", north: "primary" },
    { tags: { west: { oneway: "yes", lanes: "2" }, east: { ...out, oneway: "-1" }, north: out } });
  const merging = [...Map.groupBy(map.movements, row => row.outgoing_lane_id).values()].filter(group => group.length > 1);
  assert(merging.length > 0);
  for (const group of merging) {
    assert(map.yield_rules.some(rule => group.some(row => row.id === rule.movement_id)));
    // A yield rule alone does not keep two movements out of the junction together.
    for (const row of group) assert(row.conflict_movement_ids?.some(id => group.some(other => other.id === id)), row.id);
  }
});

test("a main-road vehicle still on the previous lane piece is seen across the join", { skip }, async () => {
  // The west arm is split 8 m short of the junction, as OSM ways are at every node. Britain: the side road gives way without stopping.
  const split = { extra: [{ type: "node", id: 40, lat: AT.GB[0], lon: AT.GB[1] - 0.00008 }] };
  const { source, area } = junction("GB", { west: "primary", east: "primary", south: "residential" }, split);
  source.elements.find(row => row.id === 10).nodes = [2, 40];
  // Another limit keeps the two pieces apart: a piece this short with nothing to tell it apart is joined to its neighbour.
  source.elements.push({ type: "way", id: 50, nodes: [40, 1], tags: { highway: "primary", lanes: "2", maxspeed: "30 mph" } });
  const plan = planSiteScenario(Buffer.from(JSON.stringify(source)), area, {});
  const scenario = createApproximateSiteScenario(plan, { seed: 1 });
  const { map } = scenario;
  const lane = (way, direction) => map.lanes.find(row => row.source_way_id === way && row.source_direction === direction);
  const trip = (id, from, to, front, lanes) => ({ id, tick: 1, type: "car", start_lane_id: from.id, end_lane_id: to.id,
    route_lane_ids: lanes.map(row => row.id), desired_mps: 8, entry_front_s_m: front, entry_speed_mps: 8 });
  const [outer, inner, side, exit] = [lane(10, "forward"), lane(50, "forward"), lane(12, "forward"), lane(11, "backward")];
  const left = map.lanes.find(row => row.source_way_id === 10 && row.source_direction === "backward");
  const length = row => Math.hypot(row.centerline_m.at(-1)[0] - row.centerline_m[0][0], row.centerline_m.at(-1)[1] - row.centerline_m[0][1]);
  const sideExit = side.successors.map(id => map.lanes.find(row => row.id === id)).find(row => row.source_way_id === 50);
  scenario.arrivals = [trip("minor", side, left, length(side) - 12, [side, sideExit, left]),
    trip("major", outer, exit, length(outer) - 8, [outer, inner, exit])];
  const directory = await mkdtemp(join(tmpdir(), "priority-"));
  try {
    const run = spawnSync(cli, [await writeCorridorPackage(scenario, join(directory, "package"))], { encoding: "utf8", maxBuffer: 1 << 28 });
    assert.equal(run.status, 0, run.stderr);
    const events = run.stdout.trim().split("\n").map(line => JSON.parse(line)).filter(row => row.type === "frame").flatMap(row => row.events);
    const entered = (id, node) => events.find(row => row.type === "movement_enter" && row.agent_id === id &&
      map.movements.find(move => move.id === row.movement_id).source_node_id === node)?.tick;
    assert.deepEqual(events.filter(row => row.type === "contact"), []);
    assert(entered("major", 1) < entered("minor", 1), `${entered("major", 1)} ${entered("minor", 1)}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// Each rule below is checked in a case where the rules after it would give the opposite order.
const goesFirst = (result, first, second, label) => {
  allThrough(result);
  assert(result.tickOf("movement_enter", result.ids[first]) < result.tickOf("movement_enter", result.ids[second]), label);
};

test("Taiwan: the road with more lanes goes first, although it is on the left", { skip }, async () => {
  const wide = { tags: { south: { lanes: "4" }, north: { lanes: "4" } } };
  // Northbound (four-lane road) has the westbound vehicle on its right: by left/right alone it would give way.
  goesFirst(await drive("TW", cross("residential"), [["south", "north"], ["east", "west"]], wide), 0, 1);
});

test("Taiwan: the turning vehicle gives way to the one going straight, although it is on the right", { skip }, async () => {
  goesFirst(await drive("TW", cross("residential"), [["south", "north"], ["east", "south"]]), 0, 1);
});

test("two lanes of the only entering arm that meet on one exit cannot be in the junction together", () => {
  const out = { oneway: "yes", lanes: "1" };
  const { map } = imported("GB", { west: "primary", east: "primary", north: "primary" },
    { tags: { west: { oneway: "yes", lanes: "2" }, east: { ...out, oneway: "-1" }, north: { ...out, oneway: "-1" } } });
  assert.equal(map.unsignalized_junctions, undefined);
  const merging = [...Map.groupBy(map.movements, row => row.outgoing_lane_id).values()].filter(group => group.length > 1);
  assert(merging.length > 0);
  for (const group of merging) for (const row of group) assert(row.conflict_movement_ids?.some(id => group.some(other => other.id === id)), row.id);
});

test("Taiwan: a queue counted as congestion does not release a turning vehicle into one still approaching", { skip }, async () => {
  // Review case 2026-12-23: congestion alternation let the left turn (which must give way) go while the straight one came at 7 m/s.
  const four = Object.fromEntries(["west", "east", "south", "north"].map(name => [name, { lanes: "4" }]));
  allThrough(await drive("TW", cross("residential"), [["south", "north", 223], ["west", "east", 222, 1], ["west", "north", 208],
    ["south", "east", 203, 1], ["east", "west", 240]], { tags: four }));
});

// Twenty cars with a seeded draw of movement and arrival tick.
function random(seed) {
  let s = seed * 2654435761 >>> 0 || 1;
  return () => (s = (s ^ s << 13) >>> 0, s = (s ^ s >>> 17) >>> 0, s = (s ^ s << 5) >>> 0, s / 2 ** 32);
}
for (const [count, country, seeds] of [[5, "TW", [3, 5]], [5, "GB", [10]], [6, "GB", [1, 5]], [6, "US", [19, 24]]]) {
  test(`${count} arms, ${country}: seeded arrivals never touch`, { skip }, async () => {
    const arms = Object.fromEntries(Array.from({ length: count }, (_, i) => [`b${i * 360 / count}`, "residential"]));
    const { source, area } = junction(country, arms);
    const plan = planSiteScenario(Buffer.from(JSON.stringify(source)), area, {});
    for (const seed of seeds) {
      const scenario = createApproximateSiteScenario(plan, { seed: 1 }), { map } = scenario, draw = random(seed);
      const lane = id => map.lanes.find(row => row.id === id), length = row => Math.hypot(...[0, 1].map(k => row.centerline_m.at(-1)[k] - row.centerline_m[0][k]));
      scenario.arrivals = Array.from({ length: 20 }, (_, index) => {
        const movement = map.movements[Math.floor(draw() * map.movements.length)], from = lane(movement.incoming_lane_id);
        return { id: `v${index}`, tick: 1 + Math.floor(draw() * 300), type: "car", start_lane_id: from.id, end_lane_id: movement.outgoing_lane_id,
          route_lane_ids: [from.id, movement.outgoing_lane_id], desired_mps: 8, entry_front_s_m: length(from) - 40, entry_speed_mps: 8 };
      }).sort((a, b) => a.tick - b.tick);
      const result = await run(scenario, 2400);
      assert.deepEqual(result.events.filter(row => row.type === "contact"), [], `seed ${seed}`);
      assert.equal(result.events.filter(row => row.type === "despawn").length, 20, `seed ${seed}: all leave`);
    }
  });
}

// A second priority junction `offset` metres up the main road (a side road from the north).
async function upstream(country, offset, trips) {
  const [, lon] = AT[country], west = lon - offset / 111320 / Math.cos(AT[country][0] * Math.PI / 180);
  const { source, area } = junction(country, { west: "primary", east: "primary", south: "residential" });
  source.elements.push({ type: "node", id: 40, lat: AT[country][0], lon: west }, { type: "node", id: 41, lat: AT[country][0] + 0.0008, lon: west },
    { type: "way", id: 50, nodes: [40, 1], tags: { highway: "primary", lanes: "2" } },
    { type: "way", id: 51, nodes: [41, 40], tags: { highway: "residential", lanes: "2" } });
  source.elements.find(row => row.id === 10).nodes = [2, 40];
  const plan = planSiteScenario(Buffer.from(JSON.stringify(source)), area, {});
  const scenario = createApproximateSiteScenario(plan, { seed: 1 }), { map } = scenario;
  assert.equal(map.unsignalized_junctions.length, 2);
  const lane = (way, direction) => map.lanes.find(row => row.source_way_id === way && row.source_direction === direction);
  const next = (from, way) => from.successors.map(id => map.lanes.find(row => row.id === id)).find(row => row.source_way_id === way);
  const length = row => Math.hypot(...[0, 1].map(k => row.centerline_m.at(-1)[k] - row.centerline_m[0][k]));
  const side = lane(12, "forward"), outer = lane(10, "forward"), inner = lane(50, "forward"), north = lane(51, "forward");
  const routes = { minor: [side, next(side, 11)], major: [outer, inner, next(inner, 11)], north: [north, next(north, 50), next(next(north, 50), 11)] };
  scenario.arrivals = trips.map(([name, short, tick = 1], index) => {
    const lanes = routes[name];
    return { id: `${name}-${index}`, tick, type: "car", start_lane_id: lanes[0].id, end_lane_id: lanes.at(-1).id,
      route_lane_ids: lanes.map(row => row.id), desired_mps: 8, entry_front_s_m: length(lanes[0]) - short, entry_speed_mps: 8 };
  });
  return run(scenario, 2400);
}

test("a main-road vehicle held behind another priority junction is still seen", { skip }, async () => {
  for (const [country, offset, late] of [["GB", 10, 4], ["GB", 14, 8], ["US", 10, 4]]) {
    for (let shift = -10; shift <= 10; shift += 2) {  // the review case is shift 0: both 40 m short of the junction
      const result = await upstream(country, offset, [["minor", 40, 100], ["major", 40 - offset, 100 + late + shift]]);
      assert.deepEqual(result.events.filter(row => row.type === "contact"), [], `${country} ${offset} m shift ${shift}`);
    }
  }
});

test("two priority junctions close together with vehicles waiting at both do not lock each other", { skip }, async () => {
  for (const country of ["TW", "GB", "US"]) {
    for (const offset of [10, 14]) {
      const trips = [0, 1, 2, 3].flatMap(round => ["minor", "major", "north"].map(name => [name, 30 - (name === "major" ? offset : 0), 1 + 40 * round]));
      allThrough(await upstream(country, offset, trips));
    }
  }
});

test("at a signal only movements that can meet, or leave one lane, exclude each other", () => {
  const { map } = imported("TW", cross("primary"), { centre: { highway: "traffic_signals" } });
  assert(map.signal_groups.length, "the node is signalled");
  const excluded = (a, b) => a.conflict_movement_ids.includes(b.id);
  const through = move(map, "west", "east");
  assert(!excluded(through, move(map, "east", "west")), "opposite through paths pass each other");
  assert(excluded(through, move(map, "south", "north")));
  assert(excluded(move(map, "west", "north"), move(map, "east", "west")), "a left turn crosses the opposing through");
  assert(excluded(through, move(map, "west", "north")), "movements off one lane, as before");
  assert(!excluded(move(map, "west", "south"), move(map, "east", "west")), "a right turn never reaches the opposing lane");
});

// Hammersmith node 299479: a one-way road of four lanes parts into a one-lane and a two-lane one-way road on short mapped pieces.
// Joined at one node the branches' lanes start where the middle of the road was, and the connectors swerve across each other.
function fork(country) {
  const [lat, lon] = AT[country];
  const area = selectSite(`${lat},${lon}`, 100).area;
  const side = country === "GB" ? 1 : -1; // the two-lane branch is on the right in left-hand traffic; mirrored for right-hand
  const node = (id, east, north) => ({ type: "node", id, lat: lat + north / 111320, lon: lon + side * east / (111320 * Math.cos(lat * Math.PI / 180)) });
  const way = (id, nodes, lanes, extra) => ({ type: "way", id, nodes, tags: { highway: "primary", oneway: "yes", lanes, ...extra } });
  const source = { version: 0.6, elements: [node(1, 0, -60), node(2, 0, -9), node(3, 0, 0), node(4, 6.5, 6.8), node(5, 43, 45),
    node(6, -4.8, 7.7), node(7, -32, 51),
    way(10, [1, 2], "4", { maxspeed: "20 mph" }), way(11, [2, 3], "4", { "turn:lanes": "slight_left|slight_left|slight_right|slight_right" }),
    way(12, [3, 4], "2"), way(13, [4, 5], "2", { maxspeed: "20 mph" }), way(14, [3, 6], "1"), way(15, [6, 7], "1", { maxspeed: "20 mph" })] };
  return { area, source };
}
// The turns of a path, degrees, signed; their sum is the change of heading, the sum of their sizes more where it swerves.
const swerve = path => {
  const yaws = path.slice(1).map((p, i) => Math.atan2(p[1] - path[i][1], p[0] - path[i][0]));
  const turns = yaws.slice(1).map((yaw, i) => Math.atan2(Math.sin(yaw - yaws[i]), Math.cos(yaw - yaws[i])) * 180 / Math.PI);
  return turns.reduce((sum, t) => sum + Math.abs(t), 0) - Math.abs(turns.reduce((sum, t) => sum + t, 0));
};
for (const country of ["GB", "US"]) {
  test(`${country}: at a fork the branches' lanes carry on from the lanes that feed them`, () => {
    const { source, area } = fork(country);
    const { map } = importSiteOsm(source, area);
    // the two lanes that go to the two-lane branch: the right-hand two here, the left-hand two in the mirror image
    const pair = country === "GB" ? [2, 3] : [0, 1];
    const at = pair.map(index => map.movements.filter(row => row.incoming_lane_id === `osm:11:0:0:forward:${index}`));
    assert.deepEqual(at.map(rows => rows.length), [1, 1]);
    const [a, b] = at.map(rows => rows[0]);
    for (const row of [a, b]) assert(swerve(row.path_m) < 5, `${row.id} swerves ${swerve(row.path_m)}`);
    // side by side all the way: they neither conflict nor give way, because they do not meet
    assert(!a.conflict_movement_ids?.includes(b.id) && !b.conflict_movement_ids?.includes(a.id), "no exclusion");
    for (const rule of map.yield_rules) {
      assert(!(rule.movement_id === a.id && rule.priority_movement_ids.includes(b.id)) &&
        !(rule.movement_id === b.id && rule.priority_movement_ids.includes(a.id)), rule.id);
    }
    // The neighbours that part here, the second and third lane, stay a car's width apart. One of them also merges into the single
    // lane, half a lane over in a few metres: whether their bodies meet depends on the angles; the real fork is tested below.
    const [c, d] = [1, 2].map(index => map.movements.find(row => row.incoming_lane_id === `osm:11:0:0:forward:${index}`).path_m);
    assert(c.every(p => d.every(q => Math.hypot(p[0] - q[0], p[1] - q[1]) > 3)), "a lane apart all the way");
    // lanes keep their order and a lane's width from one another into the branch
    const line = id => map.lanes.find(lane => lane.id === id).centerline_m;
    const [p, q] = [line(a.outgoing_lane_id)[0], line(b.outgoing_lane_id)[0]];
    assert(Math.hypot(p[0] - q[0], p[1] - q[1]) > 3, "a lane apart where they start");
  });
  test(`${country}: two cars abreast through a fork both get through without touching`, { skip }, async () => {
    const { source, area } = fork(country);
    const scenario = createApproximateSiteScenario(planSiteScenario(Buffer.from(JSON.stringify(source)), area, {}), { seed: 1 });
    const at = (country === "GB" ? [2, 3] : [0, 1]).map(index => scenario.map.movements.find(row => row.incoming_lane_id === `osm:11:0:0:forward:${index}`));
    for (const speed of [2, 5]) for (const lag of [-6, -3, 0, 3, 6]) {
      const trip = (index, tick) => ({ id: `v${index}`, tick, type: "car", start_lane_id: at[index].incoming_lane_id,
        end_lane_id: at[index].outgoing_lane_id, route_lane_ids: [at[index].incoming_lane_id, at[index].outgoing_lane_id],
        desired_mps: speed, entry_front_s_m: 4.7, entry_speed_mps: speed });
      scenario.arrivals = [trip(0, 20), trip(1, 20 + lag)].sort((a, b) => a.tick - b.tick);
      const result = await run(scenario, 600);
      assert.deepEqual(result.events.filter(row => row.type === "contact"), [], `${speed} m/s, lag ${lag}`);
      assert.equal(result.events.filter(row => row.type === "despawn").length, 2, `${speed} m/s, lag ${lag}: both leave`);
    }
  });
}

// Hammersmith node 299479 itself: lanes 0 and 1 of Queen Caroline Street go on into King Street's one lane, 2 and 3 into the
// Broadway. Only the two that merge may still meet.
test("GB: at Hammersmith's fork only the lanes that merge still meet", () => {
  const source = JSON.parse(readFileSync(new URL("./fixtures/place-london-hammersmith/osm.json", import.meta.url)));
  const { map } = importSiteOsm(source, selectSite("51.4927889,-0.2248026", 80).area);
  const rows = [0, 1, 2, 3].map(index => map.movements.filter(row => row.incoming_lane_id === `osm:40286225:2:0:forward:${index}`));
  assert.deepEqual(rows.map(list => list.length), [1, 1, 1, 1]);
  const [ids, met] = [rows.map(list => list[0].id), []];
  for (const [i, id] of ids.entries()) {
    for (const [j, other] of ids.entries()) {
      if (rows[i][0].conflict_movement_ids?.includes(other) ||
        map.yield_rules.some(rule => rule.movement_id === id && rule.priority_movement_ids.includes(other))) met.push(`${i}-${j}`);
    }
  }
  assert.deepEqual(met.sort(), ["0-1", "1-0"]);
});

// King Street leaves at 35 degrees, a degree inside what "left" allows: moving its line aside must not lose the marked turn.
test("a marked turn onto a branch is kept when the branch is moved aside", () => {
  const [lat, lon] = AT.GB, area = selectSite(`${lat},${lon}`, 100).area;
  const node = (id, east, north) => ({ type: "node", id, lat: lat + north / 111320, lon: lon + east / (111320 * Math.cos(lat * Math.PI / 180)) });
  const way = (id, nodes, lanes, extra) => ({ type: "way", id, nodes, tags: { highway: "primary", oneway: "yes", lanes, ...extra } });
  const at = (degrees, long) => [long * Math.cos(degrees * Math.PI / 180), long * Math.sin(degrees * Math.PI / 180)];
  const source = { version: 0.6, elements: [node(1, 0, -60), node(3, 0, 0), node(4, ...at(46, 60)), node(6, ...at(125, 60)),
    way(11, [1, 3], "4", { "turn:lanes": "left|left|slight_right|slight_right" }), way(12, [3, 4], "2"), way(14, [3, 6], "1")] };
  const { map } = importSiteOsm(source, area);
  for (const index of [0, 1]) {
    assert.equal(map.movements.filter(row => row.incoming_lane_id === `osm:11:0:0:forward:${index}`).length, 1, `lane ${index}`);
  }
});

test("a one-way road that a side street leaves at a right angle is not moved aside", () => {
  const way = (id, nodes, lanes) => ({ type: "way", id, nodes, tags: { highway: "primary", oneway: "yes", lanes } });
  const [lat, lon] = AT.GB, area = selectSite(`${lat},${lon}`, 100).area;
  const node = (id, east, north) => ({ type: "node", id, lat: lat + north / 111320, lon: lon + east / (111320 * Math.cos(lat * Math.PI / 180)) });
  const source = { version: 0.6, elements: [node(1, -60, 0), node(2, 0, 0), node(3, 60, 0), node(4, 0, 60),
    way(10, [1, 2], "2"), way(11, [2, 3], "2"), way(12, [2, 4], "1")] };
  const { map } = importSiteOsm(source, area);
  for (const lane of map.lanes.filter(lane => lane.source_way_id === 11)) {
    assert(Math.abs(Math.abs(lane.centerline_m[0][1]) - 1.625) < 0.05, String(lane.centerline_m[0]));
  }
});
