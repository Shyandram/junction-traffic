// A change of the driven car that runs on over consecutive pieces of one road (research/drawn-lane-zones.mjs): a made one-way road
// of two lanes cut into three pieces of 22 m, none long enough for a change by itself.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { drivenZones } from "./driven-zones.mjs";

const PIECE = 22, GAP = 2;
// Lanes l<lane><piece>, going east: lane 0 on the left (north).
function road({ stopAtEnd = false } = {}) {
  const lanes = [], movements = [];
  for (const piece of [0, 1, 2]) for (const index of [0, 1]) {
    const x = piece * (PIECE + GAP), y = index ? -1.75 : 1.75, id = `l${index}${piece}`;
    lanes.push({ id, source_way_id: 7 + piece, source_segment_id: `${7 + piece}:0`, source_direction: "forward", source_lane_index: index,
      source_lane_count: 2, source_highway: "primary", allowed_types: ["car"], width_m: 3.5, successors: piece < 2 ? [`l${index}${piece + 1}`] : [],
      centerline_m: [[x, y, 0], [x + PIECE, y, 0]] });
    if (piece < 2) movements.push({ id: `join:${id}`, incoming_lane_id: id, outgoing_lane_id: `l${index}${piece + 1}`, source_node_id: 100 + piece,
      path_m: [[x + PIECE, y, 0], [x + PIECE + GAP, y, 0]], conflict_movement_ids: [] });
  }
  const end = 3 * PIECE + 2 * GAP;
  return { lanes, movements, stop_lines: stopAtEnd ? [0, 1].map(index => ({ id: `s${index}`, lane_id: `l${index}2`,
    line_m: [[end, 3.5 - 3.5 * index, 0], [end, -3.5 * index, 0]] })) : [], coordinate_frame: { origin: { lat: 25, lon: 121.5 } } };
}
const ways = new Map([7, 8, 9].map(id => [id, { highway: "primary", name: "made road" }]));
const osm = (extra = []) => [...[7, 8, 9].map((id, piece) => ({ type: "way", id, nodes: [99 + piece, 100 + piece], tags: ways.get(id) })), ...extra];
const across = zones => zones.filter(zone => zone.source_then);

test("one zone from each piece the run is long enough from, over the joints", () => {
  const zones = drivenZones(road(), ways, osm());
  assert.deepEqual(across(zones).map(zone => [zone.source_lane_id, zone.target_lane_id, zone.source_then, zone.target_then]).sort(),
    [["l00", "l10", ["l01", "l02"], ["l11", "l12"]], ["l01", "l11", ["l02"], ["l12"]],
      ["l10", "l00", ["l11", "l12"], ["l01", "l02"]], ["l11", "l01", ["l12"], ["l02"]]]);
  assert.equal(zones.length, 4);
  const first = across(zones).find(zone => zone.source_lane_id === "l00");
  assert.deepEqual(first.source_s_m, [5, 3 * PIECE + 2 * GAP - 5]);
  assert.equal(across(zones).find(zone => zone.source_lane_id === "l01").source_s_m[0], 0);
});

test("none without the OSM elements, as before", () => {
  assert.deepEqual(drivenZones(road(), ways), []);
});

test("a run ends at a signal, a sign or another road at the joint, and at another road's name", () => {
  const signal = osm([{ type: "node", id: 100, tags: { highway: "traffic_signals" } }]);
  const sideRoad = osm([{ type: "way", id: 50, nodes: [100, 500], tags: { highway: "residential" } }]);
  for (const elements of [signal, sideRoad]) {
    // Joint 100 is between pieces 0 and 1: what is left, pieces 1 and 2, is 46 m.
    assert.deepEqual(across(drivenZones(road(), ways, elements)).map(zone => zone.source_lane_id).sort(), ["l01", "l11"]);
  }
  const footway = osm([{ type: "way", id: 50, nodes: [100, 500], tags: { highway: "footway" } }]);
  assert.equal(across(drivenZones(road(), ways, footway)).length, 4);
  const renamed = new Map([...ways, [8, { highway: "primary", name: "other" }]]);
  assert.deepEqual(drivenZones(road(), renamed, osm()), []);
});

test("the solid stretch before a stop line reaches back over a joint", () => {
  // Taiwan: solid for the last 30 m, so some of the piece before the last one too.
  const zones = across(drivenZones(road({ stopAtEnd: true }), ways, osm()));
  assert.ok(zones.length);
  for (const zone of zones) {
    const start = { "0": 0, "1": PIECE + GAP }[zone.source_lane_id.at(-1)];
    assert.ok(start + zone.source_s_m[1] <= 3 * PIECE + 2 * GAP - 30 + 0.01, `${zone.source_lane_id} ${zone.source_s_m}`);
  }
});

// A folder for one made road, gone again when the file's tests are done.
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "junction-pieces-"));
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// End to end on the core: the same road as OSM ways, with a single lane after it where both lanes lead.
const LAT = 25, LON = 121, M = 111_195;
function snapshot() {
  const ys = [-80, -55, -30, -5, 60], path = join(scratch(), "osm.json");
  const elements = ys.map((y, i) => ({ type: "node", id: i + 1, lat: LAT + y / M, lon: LON }));
  for (let i = 0; i < 4; i++) elements.push({ type: "way", id: 10 + i, nodes: [i + 1, i + 2],
    tags: { highway: "primary", name: "made road", oneway: "yes", lanes: i < 3 ? "2" : "1" } });
  writeFileSync(path, JSON.stringify({ version: 0.6, elements }));
  return path;
}

const skip = process.env.JUNCTION_CORE_CLI ? false : "no junction_core_cli";

test("the driven car changes lane over a joint, and ends on the other lane of a later piece", { skip }, async () => {
  const { NativeEpisode } = await import("./native-backend.mjs");
  const { buildPlace } = await import("./place.mjs");
  const build = buildPlace({ area: { lat: LAT, lon: LON, half_size_m: 120, snapshot: snapshot(), driving_side: "right" }, seed: 3,
    traffic: "none", duration_s: 60 });
  const map = JSON.parse(build.files[0][1]);
  const zones = across(map.driven_lane_change_zones ?? []);
  const zone = zones.find(row => row.source_lane_id === build.ego.route.start_lane_id);
  assert.ok(zone, JSON.stringify(zones.map(row => row.source_lane_id)));
  const episode = new NativeEpisode({ backend: "cpp", build, actionLevel: "L0" });
  const seen = [];
  try {
    let obs = episode.reset().obs;
    for (let tick = 0; tick < 300 && !episode.ended; tick++) {
      const option = obs.route?.lane_change_options?.find(row => row.zone_id === zone.id);
      const result = episode.step(obs.ego ? { max_speed_mps: 8, ...(option && !seen.length && { lane_change_zone_id: zone.id }) } : null);
      obs = result.obs;
      for (const event of result.events) if (event.type.startsWith("lane_change")) seen.push({ type: event.type, to: event.target_lane_id, lane: obs.ego?.lane_id });
    }
  } finally { episode.close?.(); }
  const end = seen.find(row => row.type === "lane_change_end");
  assert.ok(end, JSON.stringify(seen));
  // It ends past the joint, and names the lane the car is on, not the zone's first target lane.
  assert.ok(zone.target_then.includes(end.to) && end.to === end.lane, JSON.stringify([seen, zone]));
});

// The tick the change starts and ends when the driven car asks from `ready` on, where the other car was then, and how fast it went.
async function start(build, ready) {
  const { NativeEpisode } = await import("./native-backend.mjs");
  const episode = new NativeEpisode({ backend: "cpp", build, actionLevel: "L0" });
  let seen = null, ended = null, others = [], speeds = [], contacts = 0;
  try {
    let obs = episode.reset().obs;
    for (let tick = 0; tick < 200 && !episode.ended && !ended; tick++) {
      const option = obs.ego && ready(obs.ego) && obs.route?.lane_change_options?.[0];
      const other = (obs.objects ?? []).find(row => row.id === "other");
      const result = episode.step(obs.ego ? { max_speed_mps: 8, ...(option && !seen && { lane_change_zone_id: option.zone_id }) } : null);
      if (option && !seen) others.push({ tick, ego: obs.ego.position_m[1], other: other?.position_m[1] });
      if (other) speeds.push({ tick, mps: other.speed_mps ?? Math.hypot(...other.velocity_mps) });
      obs = result.obs;
      if (result.events.some(event => event.type === "lane_change_start")) seen = result.world_tick;
      if (result.events.some(event => event.type === "lane_change_end")) ended = { tick: result.world_tick, y: obs.ego.position_m[1] };
      contacts += result.events.filter(event => /crash|contact|collision/.test(event.type)).length;
    }
  } finally { episode.close?.(); }
  return { tick: seen, end: ended, asked: others, speeds, contacts };
}

// The first piece of the road ends 20.2 m after it starts, at y = -59.8 (the ways above).
const FIRST_PIECE_END_Y = -59.8, HALF_CAR_M = 2.4;
async function run(car, ready) {
  const { buildPlace } = await import("./place.mjs");
  const { withCar } = await import("./driven-others.fixture.mjs");
  const build = buildPlace({ area: { lat: LAT, lon: LON, half_size_m: 120, snapshot: snapshot(), driving_side: "right" }, seed: 3,
    traffic: "none", duration_s: 60 });
  return start(car ? withCar(build, { id: "other", from: "osm:10:0:0:forward:0", to: "osm:13:0:0:forward:0", ...car }) : build, ready);
}

// A faster car in the other lane, one piece behind when the driven car first asks: nothing of it is on the driven car's piece, so
// only a zone that looks back along the run sees it.
test("the change over a joint waits for a faster car one piece behind in the other lane", { skip }, async () => {
  const ready = ego => ego.lane_id?.startsWith("osm:11:");
  const alone = await run(null, ready), beside = await run({ tick: 48, mps: 13 }, ready);
  const first = beside.asked[0];
  assert.ok(first.other !== undefined && first.other < first.ego - 8, `the other car is behind: ${JSON.stringify(first)}`);
  assert.ok(beside.tick === null || beside.tick > alone.tick, JSON.stringify([alone.tick, beside.tick, first]));
});

// A slow car already past the joint when the driven car asks, still on its first piece. The core's route-ahead checks hold this one
// too, without the zone's look along the run (tried by switching it off).
test("the change over a joint waits for a slow car already past the joint in the other lane", { skip }, async () => {
  const ready = ego => ego.lane_id?.startsWith("osm:10:") && ego.s_m > 16;
  const alone = await run(null, ready), beside = await run({ tick: 1, mps: 5 }, ready);
  const first = beside.asked[0];
  assert.ok(first.ego < FIRST_PIECE_END_Y && first.other - HALF_CAR_M > FIRST_PIECE_END_Y, `nothing of it on the first piece: ${JSON.stringify(first)}`);
  assert.ok(alone.tick !== null && beside.tick === null, JSON.stringify([alone.tick, beside.tick, first]));
});

// A faster car that arrives behind once the change is under way: it sees the driven car's reservation on the target route. That is
// the core's existing reservation along a route, not the zone's look (it passes with the look switched off).
test("a faster car behind slows for the change over a joint", { skip }, async () => {
  const beside = await run({ tick: 50, mps: 13 }, ego => ego.s_m > 5);
  assert.ok(beside.tick !== null && beside.end && beside.end.y > FIRST_PIECE_END_Y, JSON.stringify([beside.tick, beside.end]));
  const during = beside.speeds.filter(row => row.tick <= beside.end.tick);
  assert.ok(during.length > 5 && during.at(-1).mps < during[0].mps - 0.5, JSON.stringify([during[0], during.at(-1)]));
  assert.equal(beside.contacts, 0);
});
