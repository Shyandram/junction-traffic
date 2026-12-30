// v0.4 Task 8: a region that contains a motorway or trunk, run on the C++ core. The fixture is a hand-written synthetic
// diamond (studio/fixtures/osm-diamond.json), not OpenStreetMap data. Titles start with "v04 " (plan Global Constraints).
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "../research/corridor-package.mjs";
import { createApproximateSiteScenario, planSiteScenario, readSiteSnapshot } from "../research/site-scenario.mjs";
import { selectSiteBounds } from "../research/site-selection.mjs";
import { runStream } from "../research/v04/probe.mjs";
import { costArrivals, fitCost, limitFrom } from "../research/v04/region-cost.mjs";
import { regionSelection } from "./core-args.mjs";
import { hasFreewayRoad, REGION_LIMIT_FREEWAY_M, REGION_LIMIT_M, regionLimitFor } from "./js/region-bounds.js";

const FIXTURE = new URL("./fixtures/osm-diamond.json", import.meta.url);
const COST = new URL("../research/v04/region-cost.json", import.meta.url);
const cli = process.env.JUNCTION_CORE_CLI;

// A rectangle about `side` metres wide and high near the equator (111,320 m per degree is the WGS84 equatorial value).
const box = side => ({ minlat: 0, minlon: 0, maxlat: side / 111_320, maxlon: side / 111_320 });

test("v04 default limit is 3000 m for every other region", async () => {
  assert.equal(REGION_LIMIT_M, 3000);
  assert.equal(regionLimitFor(), 3000);
  assert.equal(regionLimitFor({}), 3000);
  assert.equal(regionLimitFor({ engine: "cpp", hasMotorway: false }), 3000);
  assert.equal(regionLimitFor({ engine: "js", hasMotorway: true }), 3000);
  assert.equal(regionLimitFor({ engine: undefined, hasMotorway: true }), 3000);
  // regionSelection without a context keeps the 3 km rule and its message.
  assert.doesNotThrow(() => regionSelection(box(2900)));
  assert.throws(() => regionSelection(box(3100)), /不得超過 3 公里/);
  assert.throws(() => regionSelection(box(3100), { engine: "cpp", hasMotorway: false }), /不得超過 3 公里/);
  assert.throws(() => regionSelection(box(REGION_LIMIT_FREEWAY_M + 500), { engine: "js", hasMotorway: true }), /不得超過 3 公里/);
});

test("v04 a cpp region with a motorway gets the measured limit", async () => {
  const cost = JSON.parse(await readFile(COST, "utf8"));
  assert.equal(regionLimitFor({ engine: "cpp", hasMotorway: true }), cost.limit_m);
  assert.equal(REGION_LIMIT_FREEWAY_M, cost.limit_m);
  assert.ok(cost.limit_m >= REGION_LIMIT_M, "a freeway region is never limited below an ordinary one");
  // The recorded limit is the largest measured side whose extrapolated 20-minute time is within the target.
  const fits = cost.rows.filter(row => row.extrapolated_20min_s <= cost.target_s).map(row => row.side_m);
  assert.equal(cost.limit_m, Math.max(REGION_LIMIT_M, ...fits));
  // The same function, called with a region between the two limits.
  const between = (REGION_LIMIT_M + REGION_LIMIT_FREEWAY_M) / 2;
  if (REGION_LIMIT_FREEWAY_M > REGION_LIMIT_M) {
    assert.doesNotThrow(() => regionSelection(box(between), { engine: "cpp", hasMotorway: true }));
    assert.throws(() => regionSelection(box(between)), /不得超過 3 公里/);
    assert.throws(() => regionSelection(box(REGION_LIMIT_FREEWAY_M + 500), { engine: "cpp", hasMotorway: true }), /公里/);
  }
});

test("v04 region-cost fills 28 veh/km/lane, fits a slope and takes the largest side within the target", () => {
  const { arrivals, initial, fill_s } = costArrivals(["a", "b", "c"], 1000, 0);
  assert.equal(initial, 3 * 28);
  assert.equal(fill_s, 2.8);
  assert.equal(arrivals.length, 84, "no feed for a zero-second horizon");
  // The core admits one car per lane per tick: population ticks are all different within a lane, front-most first.
  const lane = arrivals.filter(row => row.start_lane_id === "a");
  assert.deepEqual(lane.map(row => row.tick), lane.map((_, i) => i + 1));
  assert.ok(lane[0].entry_front_s_m > lane.at(-1).entry_front_s_m);
  assert.ok(lane.every(row => row.entry_front_s_m >= 5 && row.entry_front_s_m <= 1000));
  const fit = fitCost([{ horizon_s: 20, wall_s: 3 }, { horizon_s: 10, wall_s: 1 }]);
  assert.equal(fit.wall_per_sim_s, 0.2);
  assert.equal(fit.extrapolated_20min_s, 3 + 0.2 * 1180);
  const rows = [{ side_m: 5000, extrapolated_20min_s: 20 }, { side_m: 20000, extrapolated_20min_s: 119.9 }, { side_m: 25000, extrapolated_20min_s: 120.1 }];
  assert.equal(limitFrom(rows), 20000);
  assert.equal(limitFrom(rows, { target_s: 10 }), 3000, "never below the ordinary limit");
});

test("v04 hasFreewayRoad reads motorway and trunk ways, links included, from a snapshot", async () => {
  const snapshot = JSON.parse(await readFile(FIXTURE, "utf8"));
  assert.equal(hasFreewayRoad(snapshot.elements), true);
  assert.equal(hasFreewayRoad(snapshot.elements.filter(row => row.tags?.highway === "secondary")), false);
  assert.equal(hasFreewayRoad([{ type: "way", id: 1, nodes: [], tags: { highway: "trunk_link" } }]), true);
  assert.equal(hasFreewayRoad([{ type: "way", id: 1, nodes: [], tags: { highway: "primary" } }]), false);
  assert.equal(hasFreewayRoad([{ type: "node", id: 1, tags: { highway: "motorway" } }]), false);
  assert.equal(hasFreewayRoad(undefined), false);
});

async function importDiamond(options = {}) {
  const bytes = await readSiteSnapshot(FIXTURE.pathname);
  const bounds = JSON.parse(bytes).bounds;
  const plan = planSiteScenario(bytes, selectSiteBounds(bounds).area, { trafficProfile: "mixed" });
  return { plan, bounds, scenario: createApproximateSiteScenario(plan, { seed: 42, ...options }) };
}

test("v04 the synthetic diamond fixture imports, routes the ramp to the motorway and runs on the C++ core to completion",
  { skip: cli ? false : "JUNCTION_CORE_CLI is not set", timeout: 120_000 }, async t => {
    const { plan, scenario } = await importDiamond();
    assert.equal(plan.canExport, true, JSON.stringify(plan.diagnostics.filter(row => row.level === "blocking")));
    const byId = new Map(plan.map.lanes.map(lane => [lane.id, lane]));
    const highways = laneIds => laneIds.map(id => byId.get(id).source_highway);
    // A route from the motorway, down the off-ramp, over the crossing road and up the on-ramp to the other carriageway.
    const ramped = plan.routes.filter(route => {
      const classes = highways(route.lane_ids);
      return classes[0] === "motorway" && classes.at(-1) === "motorway" && classes.filter(c => c === "motorway_link").length >= 2;
    });
    assert.ok(ramped.length >= 1, JSON.stringify(plan.routes.map(route => highways(route.lane_ids))));
    // Every arrival route is a connected lane path of the map.
    assert.ok(scenario.arrivals.length >= 12);
    assert.ok(scenario.arrivals.some(arrival => highways(arrival.route_lane_ids).includes("motorway_link")));

    const directory = await mkdtemp(join(tmpdir(), "v04-t8-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const dir = join(directory, "pkg");
    await writeCorridorPackage(scenario, dir);
    const { code, stderr, started, out } = await runStream(dir, cli);
    assert.equal(code, 0, stderr);
    assert.ok(started, "the C++ loader accepted the package");
    assert.equal(out.spawned, scenario.arrivals.length, JSON.stringify(out.despawn_by_reason));
    assert.equal(out.completed, out.spawned, JSON.stringify({ despawn: out.despawn_by_reason, stalls: out.stalls.length, active: out.active_at_end }));
    assert.equal(out.active_at_end, 0);
    assert.equal(out.teleports.length, 0);
  });

test("v04 a vehicle on a motorway route drives at the lane's posted speed, not the 50 km/h urban cap", async () => {
  const { plan, scenario } = await importDiamond();
  const byId = new Map(plan.map.lanes.map(lane => [lane.id, lane]));
  const motorwayOnly = plan.routes.find(route => route.lane_ids.every(id => byId.get(id).source_highway === "motorway"));
  assert.ok(motorwayOnly);
  assert.equal(motorwayOnly.desired_mps, 100 / 3.6);
  // v04 T8c: a route with a freeway lane desires the highest lane limit on its path (the ramp's 50 km/h caps the ramp lane
  // only, via lane speed_limit_mps); any other route keeps the ordinary 13.89 m/s cap.
  for (const route of plan.routes) {
    const lanes = route.lane_ids.map(id => byId.get(id));
    const freeway = lanes.some(lane => lane.source_highway === "motorway" || lane.source_highway === "trunk");
    assert.equal(route.desired_mps, freeway ? Math.max(...lanes.map(lane => lane.speed_limit_mps))
      : Math.min(13.89, ...lanes.map(lane => lane.source_speed_mps ?? 11.11)));
  }
  assert.ok(scenario.arrivals.some(arrival => arrival.desired_mps === 100 / 3.6));
});

test("v04 a motorway diverge or merge gets no signal phase and no stop line", async () => {
  const { plan } = await importDiamond();
  const byId = new Map(plan.map.lanes.map(lane => [lane.id, lane]));
  const moves = new Map(plan.map.movements.map(move => [move.id, move]));
  const motorwayMoves = plan.map.movements.filter(move => byId.get(move.incoming_lane_id).source_highway === "motorway" ||
    byId.get(move.outgoing_lane_id).source_highway === "motorway");
  assert.ok(motorwayMoves.length >= 8, "the diverge and merge joins exist");
  const grouped = new Set(plan.map.signal_groups.flatMap(group => group.movement_ids));
  for (const move of motorwayMoves) assert.ok(!grouped.has(move.id), `signal phase on motorway movement ${move.id}`);
  // The two ramp terminals on the crossing road have no mapped signal: they give way by road class instead (2026-12-23).
  assert.equal(plan.map.signal_groups.length, 0);
  assert.ok(plan.map.unsignalized_junctions.length > 0);
  for (const row of plan.map.unsignalized_junctions) for (const { movement_id: id } of row.movements) {
    const move = moves.get(id);
    assert.ok(![byId.get(move.incoming_lane_id), byId.get(move.outgoing_lane_id)].some(lane => lane.source_highway === "motorway"), id);
  }
  // Only the two terminals of the crossing road remain "priority unverified"; the six motorway nodes are not.
  assert.equal(plan.diagnostics.filter(row => row.code === "junction_priority_unverified").length, 2);
});

test("v04 motorcycles are excluded from the motorway lanes", async () => {
  // research/site-osm.mjs:87: motorway and trunk (and their links) admit a motorcycle only with an explicit motorcycle tag.
  const { plan } = await importDiamond();
  const lanesOf = highway => plan.map.lanes.filter(lane => lane.source_highway === highway);
  for (const highway of ["motorway", "motorway_link"]) {
    assert.ok(lanesOf(highway).length > 0);
    for (const lane of lanesOf(highway)) assert.deepEqual(lane.allowed_types, ["car"], `${highway} ${lane.id}`);
  }
  assert.ok(lanesOf("secondary").every(lane => lane.allowed_types.includes("motorcycle")));
  // No route that uses a motorway lane is offered to a motorcycle.
  for (const route of plan.routes) {
    const onMotorway = route.lane_ids.some(id => ["motorway", "motorway_link"].includes(plan.map.lanes.find(lane => lane.id === id).source_highway));
    if (onMotorway) assert.equal(route.motorcycle_allowed, false);
  }
  // An explicit tag admits them (the rule is the tag, not the class).
  const bytes = JSON.parse(await readFile(FIXTURE, "utf8"));
  for (const row of bytes.elements) if (row.type === "way" && row.tags.highway === "motorway") row.tags.motorcycle = "yes";
  const open = planSiteScenario(new TextEncoder().encode(JSON.stringify(bytes)), selectSiteBounds(bytes.bounds).area, { trafficProfile: "mixed" });
  assert.ok(open.map.lanes.filter(lane => lane.source_highway === "motorway").every(lane => lane.allowed_types.includes("motorcycle")));
});
