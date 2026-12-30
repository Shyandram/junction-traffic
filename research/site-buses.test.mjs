import assert from "node:assert/strict";
import { test } from "node:test";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { busArrivals, loadBusData, replacedByBuses } from "./site-buses.mjs";
import { selectSite } from "./site-selection.mjs";

// Invented figures throughout: two roads crossing, a kept lane northbound, two general lanes eastbound.
const [lat, lon] = [25.0579, 121.5331];
const at = (id, dLat, dLon) => ({ type: "node", id, lat: lat + dLat, lon: lon + dLon });
const road = (id, nodes, name, lanes, extra) => ({ type: "way", id, nodes, tags: { highway: "tertiary", name, lanes: String(lanes), oneway: "yes", ...extra } });
const kept = { "bus:lanes": "designated||", "access:lanes": "no||" };
// `stub`: the western road comes in as a piece of 9 m and then the rest, as the Taipei snapshot has it.
const source = stub => Buffer.from(JSON.stringify({ version: 0.6, elements: [
  at(1, 0, -0.002), at(2, 0, 0), at(3, 0, 0.002), at(4, -0.002, 0), at(5, 0.002, 0), at(6, 0, -0.0005),
  ...(stub ? [at(7, 0, -0.0009), road(6, [1, 7], "民生東路二段", 3), road(1, [7, 2], "民生東路二段", 3)] : [road(1, [1, 2], "民生東路二段", 3)]), road(2, [2, 3], "民生東路二段", 3), road(3, [4, 2], "松江路", 3, kept), road(4, [2, 5], "松江路", 3, kept),
  { type: "way", id: 5, nodes: [6, 2], tags: { highway: "service", name: "巷", oneway: "yes" } }] }));
const route = (id, name, fromRoad, fromDir, toRoad, toDir, rate) => ({ id, go_back: 0, name,
  from: { road: fromRoad, dir: fromDir }, to: { road: toRoad, dir: toDir }, per_hour: Array(24).fill(rate) });
const busData = { junction: [lon, lat], source: "invented", licence: "none", routes: [
  route(1, "north", "松江路", "N", "松江路", "N", 30), route(2, "east", "民生東路", "E", "民生東路", "E", 12),
  route(3, "nowhere", "長安東路", "E", "民生東路", "E", 6), route(4, "idle", "松江路", "N", "松江路", "N", 0)] };
const plan = (settings, stub) => planSiteScenario(source(stub), selectSite(`${lat},${lon}`, 100).area, { trafficProfile: "mixed", demand: "normal", ...settings });
const build = (settings, seed = 1) => createApproximateSiteScenario(plan(settings), { seed });

test("with the setting off nothing changes, whether or not there is bus data", () => {
  const off = build({});
  assert.deepEqual(build({ busData }), off);
  assert.equal(off.manifest.generation.demand.buses, undefined);
  assert.ok(off.arrivals.every(arrival => arrival.type !== "bus"));
});

test("the setting needs a demand level, a known mode, and data for the place", () => {
  assert.throws(() => plan({ buses: "timetable", busData, demand: "none" }), /demand level/);
  assert.throws(() => plan({ buses: "some", busData }), /timetable/);
  assert.throws(() => plan({ buses: "timetable", busData: { ...busData, junction: [121, 24] } }), /No bus timetable/);
  assert.throws(() => loadBusData(new URL("./no-such-file.json", import.meta.url)), /not part of this copy/);
});

test("only the lanes of the routes admit a bus; a kept lane is used where there is one; what cannot be routed is named", () => {
  const off = plan({}), on = plan({ buses: "timetable", busData });
  const lanes = new Map(on.map.lanes.map(lane => [lane.id, lane]));
  const [north, east] = on.buses.routes;
  assert.ok(north.lanes.every(id => lanes.get(id).allowed_types.join() === "bus"), "northbound keeps to the bus lane");
  assert.ok(east.lanes.every(id => lanes.get(id).allowed_types.includes("bus")));
  assert.ok(east.lanes.every(id => lanes.get(id).source_lane_index > 0), "not the inner of three lanes (article 98)");
  const added = on.map.lanes.filter((lane, i) => lane.allowed_types.join() !== off.map.lanes[i].allowed_types.join());
  assert.deepEqual(added.map(lane => lane.id).sort(), [...east.lanes].sort());
  assert.deepEqual({ ...on.map, lanes: null }, { ...off.map, lanes: null });
  assert.deepEqual(on.buses.left_out.map(row => [row.name, row.why.split(" ")[0]]), [["nowhere", "no"], ["idle", "no"]]);
});

test("buses come evenly at their rate, and the seed moves only the phase", () => {
  const routes = [{ id: 1, go_back: 0, per_hour: Array(24).fill(30), lanes: ["a", "b"], desired_from: [] }];
  const run = draw => busArrivals(routes, { hour: 8, ticks: 7800, phase: () => draw, desiredMps: () => 10 });
  assert.deepEqual(run(0.25).map(row => row.tick), [300, 1500, 2700, 3900, 5100, 6300, 7500]);
  assert.deepEqual(run(0.5).map(row => row.tick), [600, 1800, 3000, 4200, 5400, 6600, 7800]);
  const one = build({ buses: "timetable", busData }, 1), two = build({ buses: "timetable", busData }, 2);
  for (const scenario of [one, two]) {
    const ticks = scenario.arrivals.filter(row => row.id.startsWith("site-bus-1-")).map(row => row.tick);
    assert.ok(ticks.length > 3 && ticks.slice(1).every((tick, i) => Math.abs(tick - ticks[i] - 1200) <= 1), `${ticks}`);
  }
});

test("cars make way for the buses of a counted road: a car keeps its name, motorcycles stay", () => {
  assert.deepEqual(replacedByBuses({ counted: { left: 4, through: 10 }, inserted: { left: 0, through: 99, right: 0 }, scale: 0.5, large: 50 }),
    { left: 2, through: 5, right: 0 });
  // Without a column of its own the buses are among the large vehicles: no more are taken out than there were.
  assert.deepEqual(replacedByBuses({ inserted: { left: 0, through: 30, right: 10 }, scale: 1, large: 20 }), { left: 0, through: 15, right: 5 });
  const off = build({}), on = build({ buses: "timetable", busData });
  const buses = on.arrivals.filter(row => row.type === "bus");
  assert.ok(buses.length > 0);
  const rest = new Map(off.arrivals.map(row => [row.id, row]));
  for (const row of on.arrivals.filter(row => row.type !== "bus")) assert.deepEqual([row.tick, row.start_lane_id, row.end_lane_id, row.type],
    ["tick", "start_lane_id", "end_lane_id", "type"].map(key => rest.get(row.id)[key]));
  const gone = off.arrivals.filter(row => !on.arrivals.some(other => other.id === row.id));
  assert.equal(gone.length, on.manifest.generation.demand.buses.cars_taken_out);
  assert.ok(gone.every(row => row.type === "car"));
  assert.equal(on.manifest.generation.demand.buses.arrivals, buses.length);
  assert.match(on.manifest.generation.demand.text, /公車/);
});

test("a bus is not put on a way in shorter than itself, and still stands for the buses of that road", () => {
  const on = plan({ buses: "timetable", busData }, true);
  const east = on.buses.routes.find(row => row.name === "east");
  const lanes = new Map(on.map.lanes.map(lane => [lane.id, lane]));
  const length = lane => lane.centerline_m.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - lane.centerline_m[i][0], p[1] - lane.centerline_m[i][1]), 0);
  assert.ok(length(lanes.get(east.entry)) < 12 && east.entry !== east.lanes[0]);
  assert.ok(length(lanes.get(east.lanes[0])) >= 12);
  assert.ok(createApproximateSiteScenario(on, { seed: 1 }).arrivals.some(row => row.id.startsWith("site-bus-2-")));
});
