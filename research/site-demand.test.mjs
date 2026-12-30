import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { packageMap } from "./corridor-package.mjs";
import { createApproximateSiteScenario, planSiteScenario, previewSiteScenario } from "./site-scenario.mjs";
import { demandSummary, directPairs, matchCount, roadNames, roadVolume } from "./site-demand.mjs";
import { activeAt, defaultClock, parseConditionalTurn } from "./site-turn-calendar.mjs";
import { selectSite, selectSiteBounds } from "./site-selection.mjs";
import { createWgs84EnuProjector } from "./geo-enu.mjs";
import { PLACES } from "../studio/js/places.js";

import { COUNTS, SOURCES } from "./site-demand-data.mjs";

const read = path => readFile(new URL(`../${path}`, import.meta.url));

const samples = [8, 17].flatMap(hour => ["N", "S", "E", "W"].map(dir => ({
  id: "example", source: "synthetic", names: ["NS".includes(dir) ? "松江路" : "民生東路"],
  path: [[121.5331, 25.0579]], dir, hour, hourly: hour === 8 ? 1600 : 1200,
  types: { large: 40, small: hour === 8 ? 960 : 560, motorcycle: 600 },
  turns: { left: 5, through: 90, right: 5 }, buses: { left: 0, through: 3, right: 0 },
})));
function addSamples(t) {
  const start = COUNTS.length;
  COUNTS.push(...samples);
  SOURCES.synthetic = { short: "測試" };
  t.after(() => { COUNTS.splice(start); delete SOURCES.synthetic; });
}
async function place(id, settings = {}, mutate) {
  const row = PLACES.find(item => item.id === id);
  let bytes = await read(row.snapshots[0].path);
  if (mutate) bytes = Buffer.from(JSON.stringify(mutate(JSON.parse(bytes))));
  return { row, plan: planSiteScenario(bytes, selectSite(`${row.lat},${row.lon}`, row.halfSizeM).area,
    { drivingSide: row.drivingSide, trafficProfile: "mixed", ...settings }) };
}

test("without a demand level, or with a number of trips or an hourly rate, the package is the batch one", async () => {
  const { row, plan } = await place("place-london-bloomsbury");
  const { plan: asked } = await place("place-london-bloomsbury", { demand: "peak" });
  const base = createApproximateSiteScenario(plan, { mixPlace: row });
  assert.deepEqual(createApproximateSiteScenario((await place("place-london-bloomsbury", { demand: "none" })).plan, { mixPlace: row }), base);
  // Trips and an hourly rate win over the level: batch traffic, the old signal plan. The map keeps what the level infers (lane
  // counts), so it is not compared byte for byte.
  for (const explicit of [{ trips: 20 }, { vehiclesPerHour: 600 }]) {
    const scenario = createApproximateSiteScenario(asked, { mixPlace: row, ...explicit });
    assert.equal(scenario.manifest.generation.demand, undefined);
    assert.equal(scenario.arrivals.length, createApproximateSiteScenario(plan, { mixPlace: row, ...explicit }).arrivals.length);
    assert.ok(scenario.signalCycles.groups.every(group => group.source.startsWith("synthetic-")));
  }
  for (const trafficProfile of ["closure", "crash"]) {
    const { plan: event } = await place("place-london-bloomsbury", { demand: "peak", trafficProfile });
    assert.equal(createApproximateSiteScenario(event).manifest.generation.demand, undefined);
  }
});

test("a counted road enters at its count, others at their class, and vehicles keep arriving", async () => {
  const { row, plan } = await place("place-london-hammersmith", { demand: "normal" });
  const scenario = createApproximateSiteScenario(plan, { seed: 7, mixPlace: row });
  const { demand } = scenario.manifest.generation;
  assert.equal(scenario.manifest.duration_ticks, 7800);
  assert.equal(scenario.manifest.closed_loop.admission, "adaptive-queued-v1");
  assert.equal(demand.warmup_s, 180);
  const counted = demand.entries.filter(entry => entry.basis === "count");
  assert.ok(counted.length, JSON.stringify(demand.entries));
  // DfT 2025 daily flow of each direction (site-demand-data.mjs), 6.18 % of it in a daytime hour.
  for (const entry of counted.filter(item => item.count === "DfT 48146")) assert.ok([810, 1009].includes(entry.vehicles_per_hour), `${entry.vehicles_per_hour}`);
  assert.match(demand.text, /交通量統計（英國交通部 DfT 2025）/);
  // Poisson: the number that arrived is within four standard deviations of the rate over 13 minutes.
  const expected = demand.vehicles_per_hour * 780 / 3600;
  assert.ok(Math.abs(scenario.arrivals.length - expected) < 4 * Math.sqrt(expected) + 2, `${scenario.arrivals.length} of ${expected}`);
  assert.ok(scenario.arrivals.at(-1).tick > 7000, "arrivals run to the end");
  assert.ok(scenario.arrivals.every(arrival => arrival.entry_speed_mps === arrival.desired_mps && arrival.route_lane_ids.length));
  assert.deepEqual(createApproximateSiteScenario(plan, { seed: 7, mixPlace: row }).arrivals, scenario.arrivals);
  assert.notDeepEqual(createApproximateSiteScenario(plan, { seed: 8, mixPlace: row }).arrivals, scenario.arrivals);
  const preview = previewSiteScenario(plan, { seed: 7, mixPlace: row });
  assert.equal(preview.canRun, true);
  assert.equal(preview.traffic.trips, scenario.arrivals.length);
  assert.equal(preview.traffic.demand.text, demand.text);
});

test("a road cut to a stub at the edge, or clipping a corner of the area, still gets its vehicles", async () => {
  const bridge = await place("place-bridge-tunnel", { demand: "normal" });
  const { demand } = createApproximateSiteScenario(bridge.plan, { mixPlace: bridge.row }).manifest.generation;
  assert.ok(demand.entries.some(entry => entry.road === "蘇花公路"), JSON.stringify(demand.roads_without_exit));
  const { area } = selectSiteBounds(JSON.parse(await read("studio/fixtures/hsinchu-bounds.json")));
  const plan = planSiteScenario(await read("studio/fixtures/hsinchu-station-800x600.json"), area, { trafficProfile: "mixed", demand: "normal" });
  const corner = createApproximateSiteScenario(plan).manifest.generation.demand;
  assert.ok(corner.entries.some(entry => entry.road === "東大陸橋"), JSON.stringify(corner.roads_without_exit));
});

test("a road in with no way out keeps its volume in the summary and the line says so", () => {
  const row = { road: "A", vehicles_per_hour: 100, basis: "class", source: "dft-tra0301" };
  const summary = demandSummary("normal", [row], { interior: { entries: 0, exits: 0 }, unserved: [{ road: "B", vehicles_per_hour: 50 }] });
  assert.deepEqual(summary.roads_without_exit, [{ road: "B", vehicles_per_hour: 50 }]);
  assert.match(summary.text, /B，每小時約 50 輛）在範圍內沒有通到出口的路線/);
});

test("counts are matched by name, direction of travel and distance", () => {
  const project = ({ lon, lat }) => [lon * 1000, lat * 1000];
  const counts = [{ names: ["Oak Park Ave"], path: [[0, 0], [0, 1]], dir: null, daily: 1000, source: "synthetic", id: "a" },
    { names: ["A420"], path: [[5, 0]], dir: "E", daily: 2000, source: "dft-aadf", id: "b" }];
  assert.equal(matchCount(counts, roadNames({ name: "North Oak Park Avenue" }), [100, 500], 90, project).id, "a");
  assert.equal(matchCount(counts, roadNames({ name: "North Oak Park Avenue" }), [900, 500], 90, project), null);
  assert.equal(matchCount(counts, roadNames({ ref: "A420" }), [4500, 0], 10, project).id, "b");
  assert.equal(matchCount(counts, roadNames({ ref: "A420" }), [4500, 0], 180, project), null);
  assert.deepEqual([...roadNames({ name: "民生東路二段" })], ["民生東路"]);
  const road = { highway: "primary", names: new Set(), oneway: false, lanes: 2, point: [0, 0], heading: 0 };
  // TRA0301 urban A road, both ways 18,000 a day.
  assert.equal(Math.round(roadVolume(road, "normal", "GB", project, []).vph), Math.round(18000 * 0.0618 / 2));
  // Each half of a divided road carries half of the road's total, as a two-way road's direction does.
  const half = roadVolume({ ...road, oneway: true, paired: true }, "normal", "GB", project, []);
  assert.equal(Math.round(half.vph), Math.round(18000 * 0.0618 / 2));
});

test("a clock is chosen from the place when none is given, and a given one is kept", async () => {
  assert.deepEqual(defaultClock({ lat: 25.04, lon: 121.53 }, 11), { start_time: "2026-06-10T03:00:00.000Z", time_zone: "Asia/Taipei" });
  assert.deepEqual(defaultClock({ lat: 51.75, lon: -0.34 }, 8), { start_time: "2026-06-10T07:00:00.000Z", time_zone: "Europe/London" });
  assert.equal(defaultClock({ lat: 41.89, lon: -87.79 }, 8).time_zone, "America/Chicago");
  const bytes = await read("studio/fixtures/hsinchu-station-800x600.json");
  const { area } = selectSiteBounds(JSON.parse(await read("studio/fixtures/hsinchu-bounds.json")));
  const plan = planSiteScenario(bytes, area, { trafficProfile: "mixed", demand: "normal" });
  assert.equal(plan.canExport, true);
  assert.deepEqual(plan.turnCalendar, { start_time: "2026-06-10T03:00:00.000Z", time_zone: "Asia/Taipei" });
  assert.ok(plan.diagnostics.some(row => row.code === "start_time_assumed"));
  const given = planSiteScenario(bytes, area, { turnCalendar: { start_time: "2026-12-07T08:00:00+08:00", time_zone: "Asia/Taipei" } });
  assert.equal(given.turnCalendar.start_time, "2026-12-07T00:00:00.000Z");
  assert.ok(!given.diagnostics.some(row => row.code === "start_time_assumed"));
});

test("a timed turn ban is read at the counted hour, where the roads were imported for the hour of the level and nothing else is timed", async t => {
  addSamples(t);
  // Songjiang is counted at 08:00; the everyday level is planned at 11:00.
  const at = async (hours, settings) => (await place("place-taipei-songjiang", { demand: "normal", ...settings }, osm => {
    const rules = osm.elements.filter(row => row.tags?.["restriction:conditional"]);
    assert.ok(rules.length);
    for (const rule of rules) rule.tags["restriction:conditional"] = `${rule.tags["restriction:conditional"].split("@")[0]}@ (${hours})`;
    return osm;
  })).plan;
  const eight = { start_time: "2026-06-10T08:00:00+08:00", time_zone: "Asia/Taipei" };
  for (const [hours, holds] of [["07:00-09:00", true], ["10:00-12:00", false]]) {
    const plan = await at(hours), named = await at(hours, { turnCalendar: eight }); // named: imported at 08:00 in the first place
    assert.equal(plan.countedHour, 8);
    assert.equal(plan.turnCalendar.start_time, new Date(eight.start_time).toISOString());
    assert.ok(!plan.diagnostics.some(row => row.code.startsWith("conditional_access")));
    assert.deepEqual(plan.map, named.map);
    assert.deepEqual(plan.routes, named.routes);
    assert.deepEqual(plan.diagnostics.filter(row => row.code !== "start_time_assumed"), named.diagnostics);
    const { route_restrictions: rules = [] } = packageMap(createApproximateSiteScenario(plan, { seed: 1, durationSeconds: 600 }));
    assert.equal(rules.some(rule => rule.source_condition), holds, hours);
  }
});

test("conditional access is read at the start time, and an unreadable rule that may forbid closes the road", async () => {
  const morning = parseConditionalTurn("delivery @ (07:00-11:00)").calendar;
  assert.equal(activeAt({ start_time: "2026-06-10T07:00:00Z", time_zone: "Europe/London" }, morning), true);
  assert.equal(activeAt({ start_time: "2026-06-10T10:00:00Z", time_zone: "Europe/London" }, morning), false);
  const tag = value => osm => {
    for (const way of osm.elements) if (way.type === "way" && way.tags?.highway === "residential") way.tags["motor_vehicle:conditional"] = value;
    return osm;
  };
  const lanes = async (value, demand, settings) => (await place("place-chicago-pilsen", { demand, ...settings }, value && tag(value))).plan;
  const base = (await lanes()).map.lanes.length;
  // 11:00 (normal) is outside the hours, 08:00 named for the run inside them.
  assert.equal((await lanes("delivery @ (07:00-11:00)", "normal")).map.lanes.length, base);
  const morningPlan = await lanes("delivery @ (07:00-11:00)", "normal", { turnCalendar: { start_time: "2026-06-10T08:00:00-05:00", time_zone: "America/Chicago" } });
  // Without demand it is read at the same assumed 11:00, and at the hour named for the run.
  const fixed = await lanes("delivery @ (07:00-11:00)");
  assert.ok(!fixed.diagnostics.some(row => row.level === "blocking"));
  assert.ok(fixed.diagnostics.some(row => row.code === "conditional_access_evaluated" && !row.active));
  assert.ok(fixed.diagnostics.some(row => row.code === "start_time_assumed"));
  const named = await lanes("delivery @ (07:00-11:00)", undefined, { turnCalendar: { start_time: "2026-06-10T08:00:00-05:00", time_zone: "America/Chicago" } });
  assert.ok(named.map.lanes.length < fixed.map.lanes.length);
  assert.ok(!named.diagnostics.some(row => ["start_time_assumed", "conditional_access_unresolved"].includes(row.code)));
  assert.ok(morningPlan.map.lanes.length < base);
  assert.ok(morningPlan.diagnostics.some(row => row.code === "conditional_access_evaluated" && row.active));
  const unread = await lanes("no @ (PH)", "normal");
  assert.ok(unread.map.lanes.length < base);
  assert.ok(unread.diagnostics.some(row => row.code === "conditional_access_assumed" && row.closed));
  assert.equal((await lanes("no @ (weight>7.5)", "normal")).map.lanes.length, base);
});

test("both editions keep only the open British counts in the default table", () => {
  assert.deepEqual([...new Set(COUNTS.map(row => row.source))], ["dft-aadf"]);
});

// Also check the copy without any private data.
test("without the file of counts that have no open licence, the places it covered take their road class and say so", async t => {
  const root = await mkdtemp(join(tmpdir(), "no-counts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const here = new URL("../", import.meta.url);
  for (const name of (await readdir(new URL("research/", here))).filter(name => /\.(mjs|json)$/.test(name))) await cp(new URL(`research/${name}`, here), join(root, "research", name));
  for (const dir of ["studio/js/", "library/", "physics/"]) await cp(new URL(dir, here), join(root, dir), { recursive: true });
  // Oak Park is not a built-in place with a snapshot: its counted road is asked for directly.
  const script = `
    import { readFile } from "node:fs/promises";
    import { planSiteScenario, createApproximateSiteScenario } from "./research/site-scenario.mjs";
    import { roadNames, roadVolume } from "./research/site-demand.mjs";
    import { selectSite } from "./research/site-selection.mjs";
    import { PLACES } from "./studio/js/places.js";
    const row = PLACES.find(item => item.id === "place-chicago-pilsen");
    const plan = planSiteScenario(await readFile(process.argv[1]), selectSite(row.lat + "," + row.lon, row.halfSizeM).area, { drivingSide: row.drivingSide, demand: "normal" });
    const { demand } = createApproximateSiteScenario(plan, { mixPlace: row }).manifest.generation;
    const oak = roadVolume({ highway: "secondary", names: roadNames({ name: "North Oak Park Avenue" }), oneway: false, lanes: 1, point: [-87.7944, 41.895], heading: 0 },
      "normal", "US", ({ lon, lat }) => [lon * 83000, lat * 111000]);
    console.log(JSON.stringify({ bases: [...new Set(demand.entries.map(entry => entry.basis))], text: demand.text, oak }));`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script, new URL("research/fixtures/place-chicago-pilsen/osm.json", here).pathname],
    { cwd: root, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const { bases, text, oak } = JSON.parse(run.stdout);
  assert.deepEqual(bases, ["class"]);
  assert.match(text, /依道路等級推定（美國 FHWA 2023/);
  assert.doesNotMatch(text, /IDOT/);
  assert.deepEqual([oak.basis, oak.source], ["class", "fhwa-fc2023"]);
});

test("a trip does not start in a lane it has to go round the block from, unless every lane has to", () => {
  const nodes = (start, end) => ({ "left>ahead": [1, 2, 3, 1], "kerb>ahead": [1], "left>back": [1, 2, 1], "kerb>back": [1, 4, 1] })[`${start}>${end}`];
  assert.deepEqual(directPairs([["left", "ahead"], ["kerb", "ahead"]], nodes), [["kerb", "ahead"]]);
  assert.deepEqual(directPairs([["left", "back"], ["kerb", "back"]], nodes), [["left", "back"], ["kerb", "back"]]);
});

// Synthetic turning counts for both editions.
test("a place counted by the hour runs at the count's hour, unscaled, with the count's motorcycle share", async t => {
  addSamples(t);
  const at = (id, dLat, dLon) => ({ type: "node", id, lat: 25.0579 + dLat, lon: 121.5331 + dLon });
  const road = (id, nodes, name, extra) => ({ type: "way", id, nodes, tags: { highway: "tertiary", name, lanes: "3", oneway: "yes", ...extra } });
  const source = { version: 0.6, elements: [at(1, 0, -0.002), at(2, 0, 0), at(3, 0, 0.002), at(4, -0.002, 0), at(5, 0.002, 0),
    road(1, [1, 2], "民生東路二段"), road(2, [2, 3], "民生東路二段"), road(3, [4, 2], "松江路"), road(4, [2, 5], "松江路")] };
  const run = demand => {
    const plan = planSiteScenario(Buffer.from(JSON.stringify(source)), selectSite("25.0579,121.5331", 100).area, { trafficProfile: "mixed", demand });
    return { plan, scenario: createApproximateSiteScenario(plan, { seed: 1 }) };
  };
  const row = samples.find(item => item.id === "example" && item.dir === "E" && item.hour === 8);
  const { large, small, motorcycle } = row.types, counted = motorcycle / (large + small + motorcycle);
  const { plan, scenario } = run("normal");
  const summary = scenario.manifest.generation.demand;
  const east = summary.entries.find(entry => entry.road.startsWith("民生") && entry.count === "example");
  assert.equal(east.vehicles_per_hour, row.hourly);
  assert.equal(summary.hour, row.hour);
  assert.equal(Math.round(east.motorcycle_percent), Math.round(100 * counted));
  assert.match(summary.text, /08:00/);
  assert.match(summary.text, /機車比例/);
  const own = scenario.arrivals.filter(arrival => east.lane_ids.includes(arrival.start_lane_id));
  const share = own.filter(arrival => arrival.type === "motorcycle").length / own.length;
  assert.ok(Math.abs(share - counted) < 0.05, `${share} of ${own.length}`);
  assert.equal(run("quiet").scenario.manifest.generation.demand.hour, 20, "a level with no count of its hour is scaled as before");
  // The sample includes 17:00 too, and the flows turn round: the peak level takes that hour's row.
  const evening = samples.find(item => item.id === "example" && item.dir === "E" && item.hour === 17);
  assert.ok(evening, "the file holds the 17:00 count");
  const peak = run("peak").scenario.manifest.generation.demand, pm = peak.entries.find(entry => entry.road.startsWith("民生") && entry.count === "example");
  assert.equal(peak.hour, 17);
  assert.equal(pm.vehicles_per_hour, evening.hourly);
  assert.equal(Math.round(pm.motorcycle_percent), Math.round(100 * evening.types.motorcycle / evening.hourly));
  assert.ok(plan.canExport);
});

// A count's turn shares are in passenger-car units with the buses in them: where a turn is banned to all but buses at the run's
// clock, that share is no car's or motorcycle's, and they are not to be sent round the block to make it.
test("a counted turn that is banned at the clock gets no car or motorcycle, and nothing else changes", async t => {
  addSamples(t);
  const run = async (hour, settings = {}) => {
    const { row, plan } = await place("place-taipei-songjiang", { demand: "normal",
      turnCalendar: { start_time: `2026-06-10T${hour}:00:00+08:00`, time_zone: "Asia/Taipei" }, ...settings });
    const scenario = createApproximateSiteScenario(plan, { seed: 1, mixPlace: row, durationSeconds: 1800 });
    const way = id => id.split(":")[1];
    const node = new Map(scenario.map.movements.map(move => [`${move.incoming_lane_id}>${move.outgoing_lane_id}`, move.source_node_id]));
    const twice = lanes => { const nodes = lanes.map((id, i) => node.get(`${id}>${lanes[i + 1]}`)).filter(n => n !== undefined); return new Set(nodes).size < nodes.length; };
    const south = scenario.manifest.generation.demand.entries.find(entry => entry.lane_ids.some(id => way(id) === "593840517"));
    const own = scenario.arrivals.filter(arrival => arrival.type !== "bus" && south.lane_ids.includes(arrival.start_lane_id));
    const direct = own.filter(a => a.route_lane_ids.some((id, i) => way(id) === "1068439969" && ["334835603", "265736010"].includes(way(a.route_lane_ids[i + 1] ?? "::"))));
    return { south, own, direct, round: own.filter(a => twice(a.route_lane_ids)), arrivals: scenario.arrivals, demand: scenario.manifest.generation.demand };
  };
  const day = await run("08");
  assert.equal(day.direct.length, 0);
  assert.equal(day.round.length, 0, `${day.round.length} of ${day.own.length} go round the block`);
  assert.deepEqual(day.south.turns_not_made, ["left"]);
  const night = await run("03");
  assert.ok(night.direct.length > 0, "before 05:00 the left turn is open");
  assert.equal(night.south.turns_not_made, undefined);
  // Only the trips that would have gone round are sent elsewhere: the rest are the same vehicle, at the same tick, on the same route.
  assert.equal(day.arrivals.length, night.arrivals.length);
  const same = new Map(night.arrivals.map(a => [a.id, a]));
  const changed = day.arrivals.filter(a => JSON.stringify(a) !== JSON.stringify(same.get(a.id)));
  assert.ok(changed.length > 0 && changed.every(a => day.south.lane_ids.includes(a.start_lane_id)), `${changed.length} changed`);
  assert.ok(changed.every(a => a.tick === same.get(a.id).tick && a.type === same.get(a.id).type));
  // A redirected trip still stands for a counted bus of the turn it was drawn under: as many cars are taken out as with the turn open.
  if (!existsSync(new URL("./fixtures/demand-counts/taipei-bus-routes.json", import.meta.url))) return;
  const [on, open] = [(await run("08", { buses: "timetable" })).demand.buses, (await run("03", { buses: "timetable" })).demand.buses];
  assert.equal(on.cars_taken_out, open.cars_taken_out);
  assert.deepEqual(on.fewer_cars_than_counted_buses, open.fewer_cars_than_counted_buses);
});

// A turning count is of the turns made at the counted junction (Songjiang at Minsheng): a car counted as turning right turns there, and
// does not go straight on and leave westwards by a lane behind the block.
test("counted turn shares are the turns made at the counted junction", async t => {
  addSamples(t);
  const { row, plan } = await place("place-taipei-songjiang", { demand: "normal" });
  const scenario = createApproximateSiteScenario(plan, { seed: 1, mixPlace: row, durationSeconds: 1800 });
  const at = createWgs84EnuProjector(scenario.map.import_metadata.area.origin)({ lon: 121.5331, lat: 25.0579 });
  const lanes = new Map(scenario.map.lanes.map(lane => [lane.id, lane]));
  const moves = new Map(scenario.map.movements.map(move => [`${move.incoming_lane_id}>${move.outgoing_lane_id}`, move]));
  const bearing = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
  // the turn between the road into the counted junction and the road out of it
  const turned = route => {
    const here = route.slice(1).map((id, i) => [route[i], id]).filter(([from, to]) => { const move = moves.get(`${from}>${to}`);
      return move?.path_m.some(point => Math.hypot(point[0] - at[0], point[1] - at[1]) < 30); });
    if (!here.length) return "elsewhere";
    const into = lanes.get(here[0][0]).centerline_m, out = lanes.get(here.at(-1)[1]).centerline_m;
    const by = ((bearing(...out.slice(0, 2)) - bearing(...into.slice(-2)) + 540) % 360) - 180;
    return Math.abs(by) <= 45 ? "through" : by > 0 ? "left" : "right";
  };
  const south = scenario.manifest.generation.demand.entries.find(entry => entry.lane_ids.some(id => id.split(":")[1] === "593840517"));
  const own = scenario.arrivals.filter(arrival => arrival.type !== "bus" && south.lane_ids.includes(arrival.start_lane_id));
  const made = Map.groupBy(own, arrival => turned(arrival.route_lane_ids));
  const share = turn => (made.get(turn)?.length ?? 0) / own.length * 100;
  // 5 in 100 counted right, the banned left's 5 sent to the others by their shares: 5.3 right, 94.7 through
  assert.ok(share("right") > 3.5 && share("right") < 7.5, `${share("right").toFixed(1)}% of ${own.length} turn right at the junction`);
  assert.equal(share("left"), 0);
});
