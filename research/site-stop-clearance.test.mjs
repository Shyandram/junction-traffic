// A vehicle waits with its front at the lane end, so a car standing there must be clear of every car crossing or turning from another road.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { importSiteOsm } from "./site-osm.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { CAR_TURN_M, dubins, junctionPath } from "./site-junction-paths.mjs";
import { carriageway, moveLaneEnds } from "./site-stop-clearance.mjs";
import { selectSite } from "./site-selection.mjs";
import { offsetSiteRoad, smoothBends } from "./site-geometry.mjs";
import { reachEntries } from "./site-osm.mjs";

const HALF_L = 4.63 / 2, HALF_W = 1.78 / 2; // the core's car (native/core/world/profile.h)
// [x, y, cos, sin] of a car's centre `station` along [lane, connector, lane], as the core poses it: the heading of a lane is its
// chord's; in a curved connector it turns evenly between vertices, from the one lane's to the other's. Straight on past either end.
const chords = line => line.slice(1).map((p, i) => Math.atan2(p[1] - line[i][1], p[0] - line[i][0]));
const turn = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const at = (parts, station) => {
  const spans = parts.flatMap((line, k) => chords(line).map((yaw, i, all) => {
    if (!(k === 1 && line.length > 2)) return [line[i], line[i + 1], yaw, yaw];
    const mean = j => all[j] + turn(all[j], all[j + 1]) / 2;
    return [line[i], line[i + 1], i ? mean(i - 1) : chords(parts[0]).at(-1), i < all.length - 1 ? mean(i) : chords(parts[2])[0]];
  })).filter(([p, q]) => Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-6);
  let s = station, i = 0;
  for (; i < spans.length - 1 && s > Math.hypot(spans[i][1][0] - spans[i][0][0], spans[i][1][1] - spans[i][0][1]); i++)
    s -= Math.hypot(spans[i][1][0] - spans[i][0][0], spans[i][1][1] - spans[i][0][1]);
  const [p, q, from, to] = spans[i], n = Math.hypot(q[0] - p[0], q[1] - p[1]);
  const yaw = from + turn(from, to) * Math.max(0, Math.min(1, s / n));
  return [p[0] + (q[0] - p[0]) / n * s, p[1] + (q[1] - p[1]) / n * s, Math.cos(yaw), Math.sin(yaw)];
};
const box = ([x, y, c, s]) => [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([a, b]) => [x + a * HALF_L * c - b * HALF_W * s, y + a * HALF_L * s + b * HALF_W * c]);
const overlap = (A, B) => [A, B].every(P => P.every((p, i) => {
  const q = P[(i + 1) % 4], n = [q[1] - p[1], p[0] - q[0]], project = R => R.map(r => r[0] * n[0] + r[1] * n[1]);
  const a = project(A), b = project(B);
  return Math.max(...a) > Math.min(...b) && Math.max(...b) > Math.min(...a);
}));
const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 2 * Math.hypot(HALF_L, HALF_W);
const length = path => path.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - path[i][0], p[1] - path[i][1]), 0);
const total = parts => parts.reduce((sum, line) => sum + length(line), 0);

// Lanes whose standing car is inside another approach's path at the same node.
function blocked(map, diagnostics, step = 0.005) { // far finer than the importer's samples: a graze of millimetres is one too
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane])), approach = id => lanes.get(id).source_segment_id + lanes.get(id).source_direction;
  const excused = new Set(diagnostics.filter(row => row.code === "stop_position_not_clear").flatMap(row => row.lane_ids));
  const sweeps = new Map(map.movements.map(move => {
    const lane = lanes.get(move.incoming_lane_id).centerline_m, parts = [lane, move.path_m, lanes.get(move.outgoing_lane_id).centerline_m], out = [];
    for (let s = length(lane) - HALF_L; s <= length(lane) + length(move.path_m) + 2 * HALF_L; s += step) out.push([at(parts, s)]);
    return [move.id, out];
  }));
  const found = new Set();
  for (const move of map.movements) {
    const lane = lanes.get(move.incoming_lane_id);
    if (excused.has(lane.id)) continue;
    // The junction at the lane end, and the one after it where the next piece is too short to keep its turns away.
    const ahead = map.movements.filter(row => row.incoming_lane_id === lane.id).map(row => row.outgoing_lane_id);
    const next = map.movements.filter(row => ahead.includes(row.incoming_lane_id)).map(row => row.source_node_id);
    const nodes = new Set([move.source_node_id, ...next]), exits = new Set(ahead.map(approach));
    const own = new Set([approach(lane.id), ...exits.size > 1 ? [] : exits]);
    const behind = map.movements.filter(row => row.outgoing_lane_id === lane.id);
    const stands = (behind.length ? behind.map(row => [lanes.get(row.incoming_lane_id).centerline_m, row.path_m, lane.centerline_m])
      : [[lane.centerline_m]]).map(parts => at(parts, total(parts) - HALF_L));
    for (const other of map.movements) if (nodes.has(other.source_node_id) && !own.has(approach(other.incoming_lane_id)) &&
      stands.some(stand => sweeps.get(other.id).some(swept => near(stand, swept[0]) && overlap(box(stand), box(swept[0]))))) found.add(`${lane.id} by ${other.id}`);
  }
  return [...found];
}

// The core itself: the first contacts of these peak runs were a turning car clipping one that waited, or a car turning round in a cusp.
const cli = process.env.JUNCTION_CORE_CLI;
for (const [name, coords, half, ticks, place] of [["place-london-bloomsbury", "51.5238,-0.1295", 80, 600, [-15, 11]], ["place-oxford-the-plain", "51.7500,-1.2440", 100, 400, [42, 42]]]) {
  test(`${name}: no contact at its known place in the first ${ticks} ticks of the peak run`, { skip: cli ? false : "JUNCTION_CORE_CLI is needed" }, async () => {
    const plan = planSiteScenario(await readFile(`research/fixtures/${name}/osm.json`), selectSite(coords, half).area, { trafficProfile: "peak", drivingSide: "left" });
    const scenario = createApproximateSiteScenario(plan, { seed: 42 });
    scenario.arrivals = scenario.arrivals.filter(arrival => arrival.tick < ticks);
    scenario.manifest = { ...scenario.manifest, duration_ticks: ticks };
    const directory = await mkdtemp(join(tmpdir(), "stop-"));
    try {
      const run = spawnSync(cli, [await writeCorridorPackage(scenario, join(directory, "p"))], { encoding: "utf8", maxBuffer: 1 << 28 });
      assert.equal(run.status, 0, run.stderr);
      assert.deepEqual(run.stdout.trim().split("\n").map(line => JSON.parse(line)).filter(row => row.type === "frame")
        .flatMap(row => row.events).filter(event => event.type === "contact" && Math.hypot(event.position_m[0] - place[0], event.position_m[1] - place[1]) < 10)
        .map(event => `${event.tick} ${event.agent_ids.join(" ")}`), []);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
}

const AT = [51.5, -0.12];
// Two junctions `gap` metres apart, the side roads at `degrees`: the link between their paths is a few metres long.
function shortLink(gap = 10, degrees = 90, options = {}) {
  const [lat, lon] = AT, area = selectSite(`${lat},${lon}`, 100).area, angle = degrees * Math.PI / 180;
  const dx = 89 * Math.cos(angle), dy = 89 * Math.sin(angle);
  const node = (id, east, north) => ({ type: "node", id, lat: lat + north / 111320, lon: lon + east / 111320 / Math.cos(lat * Math.PI / 180) });
  const way = (id, nodes, highway) => ({ type: "way", id, nodes, tags: { highway, lanes: "2" } });
  return { area, source: { version: 0.6, elements: [node(1, 0, 0), node(2, -89, 0), node(3, 89, 0), node(4, -dx, -dy), node(40, -gap, 0), node(41, dx - gap, dy),
    way(10, [2, 40], "primary"), way(11, [3, 1], "primary"), way(12, [4, 1], "residential"), way(50, [40, 1], "primary"), way(51, [41, 40], "residential")] },
    ...options };
}

test("a car standing at the end of a short link is clear of the turns in the junction ahead", () => {
  const { source, area } = shortLink(), { map, diagnostics } = importSiteOsm(source, area);
  assert.deepEqual(blocked(map, diagnostics), []);
  assert.equal(diagnostics.some(row => row.code === "stop_position_not_clear"), false, "this link has room to stand in");
});

test("a car that fitted on its lane is not pushed back off it: the walk route's 6 m start stays long enough to be chosen", async () => {
  const source = JSON.parse(await readFile("research/fixtures/place-a05-walk/osm.json", "utf8"));
  const { map } = importSiteOsm(source, selectSite("25.006206,121.312167", 150).area,
    { walkSignals: new Map([[953095691, [6936369387]]]) });
  const lane = map.lanes.find(row => row.id === "osm:1296958153:1:0:forward:1");
  assert(length(lane.centerline_m) >= 2 * HALF_L); // a controlled entrance must hold the car (corridor-world.mjs)
});

for (const [name, coords, half, drivingSide] of [["place-london-bloomsbury", "51.5238,-0.1295", 80, "left"],
  ["place-oxford-the-plain", "51.7500,-1.2440", 100, "left"], ["place-a05", "25.006206,121.312167", 150, "right"]]) {
  test(`${name}: every lane end is a clear place to stand, or is reported`, async () => {
    const source = JSON.parse(await readFile(`research/fixtures/${name}/osm.json`, "utf8"));
    const { map, diagnostics } = importSiteOsm(source, selectSite(coords, half).area, { drivingSide });
    assert.deepEqual(blocked(map, diagnostics), []);
  });
}

// Lane ends cut too close to a sharp bend, or past each other, give connectors in which a body swings round (Bloomsbury, Oxford).
for (const [name, coords, half, drivingSide] of [["place-london-bloomsbury", "51.5238,-0.1295", 80, "left"],
  ["place-oxford-the-plain", "51.7500,-1.2440", 100, "left"], ["place-a05", "25.006206,121.312167", 150, "right"]]) {
  test(`${name}: no connector goes backwards, and the two directions of a road pass each other`, async () => {
    const source = JSON.parse(await readFile(`research/fixtures/${name}/osm.json`, "utf8"));
    const { map, diagnostics } = importSiteOsm(source, selectSite(coords, half).area, { drivingSide });
    const lanes = new Map(map.lanes.map(lane => [lane.id, lane])), road = id => lanes.get(id).source_segment_id;
    const excused = new Set(diagnostics.filter(row => row.code === "junction_path_folded").flatMap(row => row.movement_ids));
    const heading = (line, i) => [line.at(i)[0] - line.at(i - 1)[0], line.at(i)[1] - line.at(i - 1)[1]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
    const swept = move => {
      const lane = lanes.get(move.incoming_lane_id).centerline_m, parts = [lane, move.path_m, lanes.get(move.outgoing_lane_id).centerline_m], out = [];
      for (let s = length(lane) - HALF_L; s <= length(lane) + length(move.path_m) + HALF_L; s += 0.1) out.push(box(at(parts, s)));
      return out;
    };
    const found = [];
    for (const move of map.movements) {
      if (excused.has(move.id) || road(move.incoming_lane_id) === road(move.outgoing_lane_id)) continue;
      const a = lanes.get(move.incoming_lane_id).centerline_m, b = lanes.get(move.outgoing_lane_id).centerline_m;
      const h0 = heading(a, -1), h1 = heading(b, 1), chord = [b[0][0] - a.at(-1)[0], b[0][1] - a.at(-1)[1]];
      if (Math.hypot(...chord) > 1e-4 && dot(h0, h1) > 0 && dot(chord, h0) < 0 && dot(chord, h1) < 0) found.push(`${move.id} goes backwards`);
      for (const other of map.movements) {
        if (other.source_node_id !== move.source_node_id || other.id <= move.id || road(other.incoming_lane_id) !== road(move.outgoing_lane_id) ||
          road(other.outgoing_lane_id) !== road(move.incoming_lane_id) || move.conflict_movement_ids?.includes(other.id)) continue; // told to wait
        const theirs = swept(other);
        if (swept(move).some(mine => theirs.some(pose => overlap(mine, pose)))) found.push(`${move.id} into ${other.id}`);
      }
    }
    assert.deepEqual(found, []);
  });
}

// A short link between two junctions must not lose the room it has to the pass that opens folded turns: where three roads meet, the
// turns of the two directions are declared conflicting. Chicago, peak: 3.4 -> 2.0 m of link gave three times the contacts.
test("Chicago Pilsen: the short link keeps its length", async () => {
  const source = JSON.parse(await readFile("research/fixtures/place-chicago-pilsen/osm.json", "utf8"));
  const { map } = importSiteOsm(source, selectSite("41.8560622,-87.6612638", 65).area, { drivingSide: "right" });
  for (const lane of map.lanes.filter(row => row.id.startsWith("osm:24102441:12:"))) assert(length(lane.centerline_m) > 3, `${lane.id} ${length(lane.centerline_m)}`);
});

// A leader that goes on to the second junction turns past the car waiting at the lane end to go the other way.
// With follow_in_junction (as imported) too: the car behind takes the other way out of the lane, and only those of its own
// movement may be in the junction ahead of it.
for (const follow of [false, true]) test(`7 m between junctions at 60 degrees${follow ? ", following in junctions" : ""}: no contact in the peak run`, { skip: cli ? false : "JUNCTION_CORE_CLI is needed" }, async () => {
  const { source, area } = shortLink(7, 60), plan = planSiteScenario(Buffer.from(JSON.stringify(source)), area, { trafficProfile: "peak", drivingSide: "left" });
  const scenario = createApproximateSiteScenario(plan, { seed: 1, trips: 20, vehiclesPerHour: 1800, followInJunction: follow });
  const directory = await mkdtemp(join(tmpdir(), "stop-"));
  try {
    const run = spawnSync(cli, [await writeCorridorPackage(scenario, join(directory, "p"))], { encoding: "utf8", maxBuffer: 1 << 29 });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.stdout.trim().split("\n").map(line => JSON.parse(line)).filter(row => row.type === "frame")
      .flatMap(row => row.events).filter(event => event.type === "contact").map(event => `${event.tick} ${event.agent_ids.join(" ")}`), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

// Turning right, a path that first swings left crosses what runs beside it (Hsinchu, a car turning right ran back over the lane
// its follower went on along). Where no arc fits without that, the one that swings least is taken, never below the car's circle.
test("of the paths a car can follow, the one that turns least against its own turn is taken", () => {
  const h = (p, q) => Math.atan2(q[1] - p[1], q[0] - p[0]), turn = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
  const path = junctionPath("t", [0, 0, 0], 0, [4, -22, 0], -Math.PI / 2, () => true);
  const headings = [0, ...path.path_m.slice(1).map((q, i) => h(path.path_m[i], q)), -Math.PI / 2];
  const left = headings.slice(1).reduce((sum, next, i) => sum + Math.max(0, turn(headings[i], next)), 0) * 180 / Math.PI;
  assert.ok(left < 10 && path.min_radius_m >= CAR_TURN_M - 1e-3, `turns ${left} degrees left at radius ${path.min_radius_m}`);
});

test("a turn tighter than a passenger car can follow is opened where the lanes have room, and listed where they have not", () => {
  const turn = (approach, exit, options) => {
    const lane = (id, line) => ({ id, source_segment_id: id, source_direction: "forward", centerline_m: line, allowed_types: ["car"] });
    const lanes = [lane("a", [[-2 - approach, 0, 0], [-2, 0, 0]]), lane("b", [[0, 2, 0], [0, 2 + exit, 0]])], found = [];
    const heading = (line, end) => { const [p, q] = end ? line.slice(-2) : line.slice(0, 2); return Math.atan2(q[1] - p[1], q[0] - p[0]); };
    moveLaneEnds(lanes, [{ node: 1, from: "a", to: "b" }], heading, (...row) => found.push(row), options);
    const [a, b] = lanes.map(row => row.centerline_m);
    return { radius: junctionPath("t", a.at(-1), 0, b[0], Math.PI / 2).min_radius_m, ends: [-a.at(-1)[0], b[0][1]],
      listed: found.some(([, code]) => code === "junction_turn_below_design_vehicle"),
      why: found.find(([, code]) => code === "junction_turn_below_design_vehicle")?.[2].reasons };
  };
  assert.ok(Math.abs(CAR_TURN_M - 5.62) < 0.01);
  const wide = turn(30, 30);
  assert.ok(wide.radius >= CAR_TURN_M - 1e-3 && !wide.listed && wide.ends.every(end => end > 5 && end < 7), JSON.stringify(wide));
  const short = turn(5, 5);
  assert.ok(short.listed && short.radius < CAR_TURN_M && short.ends.every(end => end === 2), JSON.stringify(short));
  // An approach whose line a marking rule places is not moved back: the turn stays, and says so.
  const held = turn(30, 30, { ruled: new Set(["a"]) });
  assert.ok(held.ends[0] === 2 && held.listed, JSON.stringify(held));
  assert.deepEqual(held.why, ["stop_line"]);
  // A line with a limit goes back no farther than it, turns and waiting room together.
  const limited = turn(30, 30, { limits: new Map([["a", 1.5]]) });
  assert.ok(limited.ends[0] <= 2 + 1.5 + 1e-6 && limited.listed, JSON.stringify(limited));
});

test("offset ends a fillet cannot join are joined by arcs and a straight, on the carriageway and without a loop", () => {
  const half = 8, roads = [{ points: [[-60, 0], [60, 0]], half }];
  const a = [-6, -2, 0], b = [6, 4, 0];
  assert.ok(!(junctionPath("t", a, 0, b, 0).min_radius_m >= CAR_TURN_M));
  const shaped = junctionPath("t", a, 0, b, 0, carriageway(roads, []));
  assert.ok(shaped.min_radius_m >= CAR_TURN_M - 1e-3 && shaped.kink_rad === undefined, JSON.stringify(shaped));
  assert.deepEqual([shaped.path_m[0], shaped.path_m.at(-1)], [a, b]);
  const sweep = shaped.path_m.slice(1).map((q, i) => Math.atan2(q[1] - shaped.path_m[i][1], q[0] - shaped.path_m[i][0]));
  assert.ok(sweep.slice(1).reduce((sum, h, i) => sum + Math.abs(h - sweep[i]), 0) < Math.PI * 1.1);
  // A road too narrow for it, or a car waiting in the way, leaves the path as it was.
  assert.ok(!(junctionPath("t", a, 0, b, 0, carriageway([{ points: [[-60, -2], [60, -2]], half: 1.8 }], [])).min_radius_m >= CAR_TURN_M));
  const stand = [{ x: 0, y: 1, c: -1, s: 0 }];
  assert.ok(!(junctionPath("t", a, 0, b, 0, carriageway(roads, stand)).min_radius_m >= CAR_TURN_M));
  // Ends side by side and level would need a loop: no such path is offered.
  assert.deepEqual(dubins([0, 0, 0], 0, [0, 3, 0], 0, CAR_TURN_M), []);
});

test("a bend a car cannot follow is rounded within the lane, and listed where the road is too short for the curve", () => {
  const corner = [[0, 0, 0], [20, 0, 1], [20 + 20 * Math.cos(0.47), 20 * Math.sin(0.47), 2]];
  const { points, tight } = smoothBends(corner, 7, 0.7);
  assert.deepEqual([tight, points[0], points.at(-1)], [[], corner[0], corner[2]]);
  const headings = points.slice(1).map((q, i) => Math.atan2(q[1] - points[i][1], q[0] - points[i][0]));
  assert.ok(headings.slice(1).every((h, i) => Math.abs(h - headings[i]) <= 6.001 * Math.PI / 180) && points.length > 5);
  const off = points.slice(1).map((q, i) => {
    const p = points[i], ux = q[0] - p[0], uy = q[1] - p[1], at = Math.max(0, Math.min(1, ((20 - p[0]) * ux - p[1] * uy) / (ux * ux + uy * uy)));
    return Math.hypot(p[0] + ux * at - 20, p[1] + uy * at);
  });
  assert.ok(Math.abs(Math.min(...off) - 0.7) < 0.01 && points.every(p => p[2] >= 0 && p[2] <= 2), `${Math.min(...off)}`);
  // A right angle between two 3 m pieces would need a radius under what a car turns: left as mapped.
  const sharp = [[0, 0], [3, 0], [3, 3]];
  assert.deepEqual(smoothBends(sharp, 7, 0.7), { points: sharp, tight: [3] });
});

test("a line with a limit stops there when the waiting car is moved back clear, and the lane is listed", () => {
  // South to north across the end of the eastbound lane "a": a car waiting at its end is hit, and would move back.
  const lane = (id, line) => ({ id, source_segment_id: id, source_direction: "forward", source_end_node: 1, source_start_node: 0, centerline_m: line, allowed_types: ["car"] });
  const heading = (line, end) => { const [p, q] = end ? line.slice(-2) : line.slice(0, 2); return Math.atan2(q[1] - p[1], q[0] - p[0]); };
  const moved = limits => {
    const lanes = [lane("a", [[-30, 0], [-0.5, 0]]), lane("b", [[6, 0], [40, 0]]), lane("c", [[0, -30], [0, -6]]), lane("d", [[0, 6], [0, 40]])], found = [];
    moveLaneEnds(lanes, [{ node: 1, from: "a", to: "b" }, { node: 1, from: "c", to: "d" }], heading, (...row) => found.push(row), { limits });
    return { back: -0.5 - lanes[0].centerline_m.at(-1)[0], unclear: found.find(([, code]) => code === "stop_position_not_clear")?.[2].lane_ids ?? [] };
  };
  const free = moved(new Map()), held = moved(new Map([["a", 0.2]]));
  assert.ok(free.back > 0.3 && !free.unclear.includes("a"), JSON.stringify(free));
  assert.ok(held.back <= 0.2 + 1e-6 && held.unclear.includes("a"), JSON.stringify(held));
});

// St Albans 2026-12-25: a car stood 18 mm clear of a turn as this pass poses it, and the core's turning car touched it (trips 405/423).
test("a standing car is moved back with room to spare, not to the first step that does not touch", () => {
  const lane = (id, line) => ({ id, source_segment_id: id, source_direction: "forward", source_end_node: 1, source_start_node: 0, centerline_m: line, allowed_types: ["car"] });
  const heading = (line, end) => { const [p, q] = end ? line.slice(-2) : line.slice(0, 2); return Math.atan2(q[1] - p[1], q[0] - p[0]); };
  // the car on "a" comes to where the one going north, 4.63 by 1.78, passes: its front must be left of -0.89
  const moved = limit => {
    const lanes = [lane("a", [[-30, 0], [-0.5, 0]]), lane("b", [[6, 0], [40, 0]]), lane("c", [[0, -30], [0, -6]]), lane("d", [[0, 6], [0, 40]])], found = [];
    moveLaneEnds(lanes, [{ node: 1, from: "a", to: "b" }, { node: 1, from: "c", to: "d" }], heading, (...row) => found.push(row),
      { limits: new Map(limit ? [["a", limit]] : []) });
    return { front: lanes[0].centerline_m.at(-1)[0], unclear: found.find(([, code]) => code === "stop_position_not_clear")?.[2].lane_ids ?? [] };
  };
  const free = moved();
  assert.ok(free.front <= -HALF_W - 0.1 + 1e-6 && !free.unclear.includes("a"), JSON.stringify(free));
  // where the line may not go far enough for the room to spare, it still goes where the car is not touched
  const short = moved(0.45);
  assert.ok(short.front <= -HALF_W + 1e-6 && !short.unclear.includes("a"), JSON.stringify(short));
});

// Hsinchu 1240705578: a turn ran beside a lane within 0.1 m and the line went 7.7 m back for that.
test("a standing car keeps its line where room to spare would cost metres of lane", () => {
  const lane = (id, line) => ({ id, source_segment_id: id, source_direction: "forward", source_end_node: 1, source_start_node: 0, centerline_m: line, allowed_types: ["car"] });
  const heading = (line, end) => { const [p, q] = end ? line.slice(-2) : line.slice(0, 2); return Math.atan2(q[1] - p[1], q[0] - p[0]); };
  // westbound, 5 cm clear of a car on "a" all the way to 8 m behind the line
  const aside = 2 * HALF_W + 0.05, found = [];
  const lanes = [lane("a", [[-30, 0], [-0.5, 0]]), lane("b", [[6, 0], [40, 0]]), lane("c", [[60, aside], [10, aside]]), lane("d", [[-8, aside], [-60, aside]])];
  moveLaneEnds(lanes, [{ node: 1, from: "a", to: "b" }, { node: 1, from: "c", to: "d" }], heading, (...row) => found.push(row), {});
  assert.equal(lanes[0].centerline_m.at(-1)[0], -0.5);
  assert.ok(!found.some(([, code, row]) => code === "stop_position_not_clear" && row.lane_ids.includes("a")), JSON.stringify(found));
});

test("an offset lane of a rounded road never turns back on itself", () => {
  // Bends with short and long pieces between them, as a service road has them.
  const road = [[0, 0], [12, 0], [20, 3], [20.4, 3.3], [24, 9], [24.2, 16], [23, 17], [12, 18]];
  const { points } = smoothBends(road, 7, 0.735);
  assert.ok(points.slice(1).every((p, i) => Math.hypot(p[0] - points[i][0], p[1] - points[i][1]) > 7 * Math.PI / 60), "no crumbs between arcs");
  for (const aside of [-1.625, 1.625]) {
    const line = offsetSiteRoad(points, aside, { preserveVertices: true }), h = line.slice(1).map((q, i) => Math.atan2(q[1] - line[i][1], q[0] - line[i][0]));
    const plain = offsetSiteRoad(road, aside, { preserveVertices: true }), k = plain.slice(1).map((q, i) => Math.atan2(q[1] - plain[i][1], q[0] - plain[i][0]));
    const sharpest = list => Math.max(...list.slice(1).map((v, i) => Math.abs(Math.atan2(Math.sin(v - list[i]), Math.cos(v - list[i])))));
    assert.ok(sharpest(h) <= Math.max(sharpest(k), 0.2) + 1e-6, `${aside} ${sharpest(h)} ${sharpest(k)}`);
  }
});

test("an entry lane the move shortened takes its road back past the selection's edge, with the piece's other lanes", () => {
  const projected = new Map([[1, [-30, 0, 0]], [2, [20, 0, 0]]]), bound = [[-10, -10], [10, 10]];
  const segments = [{ key: "s", points: [[-10, 0, 0], [10, 0, 0]], road: { way: { nodes: [1, 2] } } }];
  const lanes = [{ id: "in", source_segment_id: "s", source_direction: "forward", centerline_m: [[-10, -1.6, 0], [6, -1.6, 0]] },
    { id: "out", source_segment_id: "s", source_direction: "backward", centerline_m: [[10, 1.6, 0], [-10, 1.6, 0]] }];
  reachEntries(segments, lanes, [{ lane: lanes[0], by: 4 }], projected, bound);
  assert.deepEqual([lanes[0].centerline_m[0], lanes[1].centerline_m.at(-1)], [[-14, -1.6, 0], [-14, 1.6, 0]]);
  // No further than the next mapped node.
  reachEntries(segments, lanes, [{ lane: lanes[0], by: 50 }], projected, bound);
  assert.equal(lanes[0].centerline_m[0][0], -34);
});

// A rider filtering along the outer edge of a lane passes nearer what stands beside that lane than a car in its middle does (Taipei,
// lane 51364294:4: a car held there clears the through lane's cars by 0.2 m and the riders not at all).
test("a standing car is clear of a rider along the edge of the lane it waits beside, and says so where the lane is too short", () => {
  const lane = (id, line, types) => ({ id, source_segment_id: id, source_direction: "forward", centerline_m: line, width_m: 3.25, allowed_types: types });
  const heading = (line, end) => { const [p, q] = end ? line.slice(-2) : line.slice(0, 2); return Math.atan2(q[1] - p[1], q[0] - p[0]); };
  // The through road runs south along x = 0; the side road ends 1 m from its middle, on its right, which is where riders keep.
  const run = (length, types, through = 30) => {
    const lanes = [lane("m1", [[0, through, 0], [0, 0, 0]], types), lane("m2", [[0, -12, 0], [0, -40, 0]], types),
      lane("s1", [[-1 - length, -6, 0], [-1, -6, 0]], ["car"]), lane("s2", [[5, -6, 0], [30, -6, 0]], ["car"])], found = [];
    moveLaneEnds(lanes, [{ node: 1, from: "m1", to: "m2" }, { node: 1, from: "s1", to: "s2" }], heading, (...row) => found.push(row), {});
    return { end: lanes[2].centerline_m.at(-1)[0], codes: found.map(row => row[1]) };
  };
  assert.equal(run(20, ["car"]).end, -1);
  // The rider's side reaches the lane's edge less the core's 0.1 m: 1.525 m from the middle.
  const clear = run(20, ["car", "motorcycle"]);
  assert.ok(clear.end <= -1.525 && clear.end > -2, JSON.stringify(clear));
  // And the core lets a rider by a body only with 0.15 m between them (moto_lateral.cpp kLateralClearance): nearer, he stops, and a car
  // that waits for him waits for good (Taipei, way 51393060).
  assert.ok(clear.end <= -1.525 - 0.15 + 1e-9, `room for the rider: ${clear.end}`);
  // A through lane too short for the core to let riders off its middle moves nothing.
  assert.equal(run(20, ["car", "motorcycle"], 10).end, -1);
  const short = run(4.9, ["car", "motorcycle"]); // a lane routes start on keeps a car's length: 0.27 m to give, 0.53 m needed
  assert.ok(short.end === -1 && short.codes.includes("stop_position_not_clear_of_riders"), JSON.stringify(short));
});
