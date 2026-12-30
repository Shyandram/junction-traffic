import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { CorridorWorld } from "./corridor-world.mjs";
import { createLaneNetwork } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";
import { importSiteOsm } from "./site-osm.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { selectSite } from "./site-selection.mjs";
import { compileTurnCalendar } from "./site-turn-calendar.mjs";

const area = selectSite("0,0", 100).area;
const node = (id, lat, lon, tags) => ({ type: "node", id, lat, lon, tags });
const way = (id, nodes, tags) => ({ type: "way", id, nodes, tags: { highway: "secondary", lanes: "2", ...tags } });

function markedRoad(tags, middle = 0.00055) {
  return { version: 0.6, elements: [node(1, 0, -0.002), node(2, 0, middle), node(3, 0, 0.002),
    way(1, [1, 2], tags), way(2, [2, 3], { oneway: "yes", lanes: "1" })] };
}

test("maps explicitly drawn footways using shared source nodes and pedestrian direction", () => {
  const source = { version: 0.6, elements: [node(1, 0, -0.0004), node(2, 0, 0, { barrier: "kerb", kerb: "flush" }), node(3, 0.0004, 0),
    node(4, 0.0004, 0.0004), node(5, -0.0004, 0), node(6, 0.0004, 0.0004), node(7, 0.0005, 0.0004),
    { type: "way", id: 10, nodes: [1, 2, 3], tags: { highway: "footway", footway: "sidewalk" } },
    { type: "way", id: 11, nodes: [3, 4], tags: { highway: "footway", "oneway:foot": "yes" } },
    { type: "way", id: 12, nodes: [2, 5], tags: { highway: "footway", footway: "crossing" } },
    { type: "way", id: 13, nodes: [6, 7], tags: { highway: "footway" } },
  ] };
  const { map, diagnostics } = importSiteOsm(source, area);
  const graph = map.pedestrian_network;
  assert.deepEqual(graph.links.map(row => [row.from_node_id, row.to_node_id]), [
    ["osm-walk:1", "osm-walk:2"], ["osm-walk:2", "osm-walk:1"], ["osm-walk:2", "osm-walk:3"],
    ["osm-walk:3", "osm-walk:2"], ["osm-walk:3", "osm-walk:4"], ["osm-walk:6", "osm-walk:7"], ["osm-walk:7", "osm-walk:6"],
  ]);
  assert(diagnostics.some(row => row.code === "osm_pedestrian_crossing_unbound" && row.way_id === 12));
});

test("selected OSM zebra splits its motor road and binds both directed crossing movements", () => {
  const source = { version: 0.6, elements: [node(1, 0, -0.002), node(2, 0, 0, { highway: "crossing", crossing: "zebra", "crossing:signals": "no" }),
    node(3, 0, 0.002), node(4, -0.00004, 0, { barrier: "kerb", kerb: "lowered" }), node(5, 0.00004, 0),
    node(6, -0.00004, 0.0002), node(7, 0.00004, 0.0002), way(10, [1, 2, 3], {}),
    { type: "way", id: 11, nodes: [4, 2, 5], tags: { highway: "footway", footway: "crossing" } },
    { type: "way", id: 12, nodes: [6, 4], tags: { highway: "footway", footway: "sidewalk" } },
    { type: "way", id: 13, nodes: [5, 7], tags: { highway: "footway", footway: "sidewalk" } },
  ] };
  const { map, diagnostics } = importSiteOsm(source, area, { walkCrossings: [11] });
  const [crosswalk] = map.crosswalks;
  assert.equal(crosswalk.source_osm_way_id, 11);
  assert.equal(crosswalk.conflict_movement_ids.length, 2);
  assert(map.movements.filter(move => crosswalk.conflict_movement_ids.includes(move.id)).every(move => move.source_node_id === 2));
  assert.equal(map.pedestrian_network.links.filter(link => link.crosswalk_id === crosswalk.id).length, 2);
  assert(!diagnostics.some(row => row.code === "osm_pedestrian_crossing_unbound"));
  source.elements.find(row => row.id === 2).tags["crossing:signals"] = "yes";
  assert.throws(() => importSiteOsm(source, area, { walkCrossings: [11] }), /unsignalized zebra/i);
  source.elements.find(row => row.id === 2).tags["crossing:signals"] = "no";
  source.elements.find(row => row.id === 4).lat = -0.000018;
  assert.throws(() => importSiteOsm(source, area, { walkCrossings: [11] }), /zebra curb within motor lanes/i);
});

test("left-hand sites keep travel-relative lane indexes and map turns from the physical edge lanes", () => {
  const four = { lanes: "4", "lanes:forward": "2", "lanes:backward": "2" };
  const source = { version: 0.6, elements: [
    node(1, 0, -0.002), node(2, 0, 0), node(3, 0, 0.002), node(4, 0.002, 0), node(5, -0.002, 0),
    way(1, [1, 2], four), way(2, [2, 3], {}), way(3, [2, 4], four), way(4, [2, 5], four),
  ] };
  const { map } = importSiteOsm(source, area, { drivingSide: "left" });
  const lanes = (wayId, direction) => map.lanes.filter(row => row.source_way_id === wayId && row.source_direction === direction);
  const [left, right] = lanes(1, "forward");
  assert(left.centerline_m[0][1] > right.centerline_m[0][1] && right.centerline_m[0][1] > 0);
  const [backLeft, backRight] = lanes(1, "backward");
  assert(backLeft.centerline_m[0][1] < backRight.centerline_m[0][1] && backRight.centerline_m[0][1] < 0);
  assert(left.successors.includes(lanes(3, "forward")[0].id));
  assert(!right.successors.includes(lanes(3, "forward")[0].id));
  assert(right.successors.includes(lanes(4, "forward")[1].id));
  assert(!left.successors.includes(lanes(4, "forward")[1].id));
  assert.equal(map.import_metadata.driving_side, "left");
  const design = [{ width_m: 3, allowed_types: ["car"], offset_m: -2.25 },
    { width_m: 2, allowed_types: ["motorcycle"], offset_m: -4.75 }];
  const designed = importSiteOsm(source, area, { drivingSide: "left", crossSections: new Map([
    [1, { directions: { forward: design, backward: design }, source_ids: ["example-design"] }],
  ]) }).map;
  assert.deepEqual(designed.lanes.filter(row => row.source_way_id === 1 && row.source_direction === "forward")
    .map(row => [row.source_lane_index, row.design_offset_m, row.allowed_types]), [[0, 4.75, ["motorcycle"]], [1, 2.25, ["car"]]]);
  assert.throws(() => importSiteOsm(source, area, { drivingSide: "unknown" }), /left or right/);
});

test("signed turn exceptions keep motorcycle and car paths distinct through the shared boundary", () => {
  const source = { version: 0.6, elements: [
    node(1, 0, -0.002), node(2, 0, 0, { highway: "traffic_signals" }), node(3, 0, 0.002), node(4, 0.002, 0),
    ...[[1, [1, 2]], [2, [2, 3]], [3, [2, 4]]]
      .map(([id, nodes]) => way(id, nodes, { lanes: "1", oneway: "yes", bus: "yes" })),
    { type: "relation", id: 82, tags: { type: "restriction", restriction: "no_straight_on", except: "motorcycle; psv" },
      members: [{ type: "way", ref: 1, role: "from" }, { type: "node", ref: 2, role: "via" }, { type: "way", ref: 2, role: "to" }] },
  ] };
  const { map, diagnostics } = importSiteOsm(source, area);
  assert(!diagnostics.some(row => row.level === "blocking"));
  assert(diagnostics.some(row => row.code === "turn_exception_psv_bus_only"));
  const [entry, straight, turn] = [1, 2, 3].map(way => map.lanes.find(lane => lane.source_way_id === way).id);
  const network = createLaneNetwork(map);
  assert.deepEqual(map.route_restrictions[0].except_types, ["bus", "motorcycle"]);
  assert.deepEqual(network.findRoute(entry, straight, "motorcycle"), [entry, straight]);
  assert.deepEqual(network.findRoute(entry, straight, "bus"), [entry, straight]);
  assert.equal(network.findRoute(entry, straight, "car"), null);

  map.import_metadata.controls_resolved = true;
  const world = new CorridorWorld();
  const scenario = { map, manifest: { schema_version: "0.1", scenario_id: "turn-exception", site_id: "synthetic",
    coordinate_frame: map.coordinate_frame, step_ns: 100_000_000, duration_ticks: 500,
    closed_loop: { model: "lane-following-v1", external_flow: true, boundary_exchange: "synchronous-v1" } }, arrivals: [],
    signalIntervals: map.signal_groups.flatMap(({ id }) => [
      { signal_group_id: id, tick: 0, until_tick: 200, state: "red", source: "synthetic" },
      { signal_group_id: id, tick: 200, until_tick: 501, state: "green", source: "synthetic" },
    ]),
  };
  world.reset(scenario);
  const arrival = (type, end) => ({ id: type, type, start_lane_id: entry, end_lane_id: end, route_lane_ids: [entry, end],
    desired_mps: 12, entry_front_s_m: 5 });
  assert.throws(() => world.step({ target_tick: 1, arrivals: [arrival("car", straight)] }), /route edge or restriction/i);
  const exits = new Map();
  let observation;
  let waitedForGreen = false;
  for (let tick = 1; tick <= 500 && exits.size < 2; tick++) {
    const frame = world.step({ target_tick: tick, ...(tick === 1 && { arrivals: [arrival("car", turn), arrival("motorcycle", straight)] }) });
    ({ observation } = frame);
    waitedForGreen ||= observation.agents.some(row => row.wait_reason === "signal");
    for (const row of frame.boundary.exited) exits.set(row.id, row.lane_id);
  }
  assert.deepEqual(exits, new Map([["car", turn], ["motorcycle", straight]]), JSON.stringify({
    pending: observation.pending, agents: observation.agents.map(({ id, position_m, wait_reason }) => ({ id, position_m, wait_reason })),
  }));
  assert.ok(waitedForGreen);

  source.elements.at(-1).tags.restriction = "only_straight_on";
  const only = createLaneNetwork(importSiteOsm(source, area).map);
  assert.equal(only.findRoute(entry, turn, "car"), null);
  assert.deepEqual(only.findRoute(entry, turn, "motorcycle"), [entry, turn]);

  source.elements.at(-1).tags = { type: "restriction", "restriction:motorcycle": "no_straight_on" };
  const { map: typed, diagnostics: typedDiagnostics } = importSiteOsm(source, area);
  assert(!typedDiagnostics.some(row => row.level === "blocking"));
  assert.deepEqual(typed.route_restrictions[0].applies_to_types, ["motorcycle"]);
  const typedNetwork = createLaneNetwork(typed);
  assert.equal(typedNetwork.findRoute(entry, straight, "motorcycle"), null);
  assert.deepEqual(typedNetwork.findRoute(entry, straight, "car"), [entry, straight]);

  // Resolve the posted weekday restriction through the site export's simulation clock.
  const conditionalKey = "restriction:motorcycle:conditional";
  source.elements.at(-1).tags = { type: "restriction", [conditionalKey]: "no_straight_on @ (Mo-Fr 07:00-09:00,16:00-18:00; Sa 07:00-07:05)" };
  const snapshot = Buffer.from(JSON.stringify(source));
  const endpoints = { start: entry, end: straight };
  const preview = planSiteScenario(snapshot, area, { endpoints });
  // No clock given: an assumed one, told (2026-12-26; it used to be refused, so a crash or closure could not open at Taipei).
  assert.equal(preview.canExport, true);
  assert(preview.diagnostics.some(row => row.code === "start_time_assumed" && row.time_zone === preview.turnCalendar.time_zone));
  // With demand and no clock given: the place's zone at the demand's hour, and said so (2026-12-24, place demand design).
  const demanded = planSiteScenario(snapshot, area, { endpoints, demand: "normal" });
  assert.equal(demanded.canExport, true);
  assert(demanded.diagnostics.some(row => row.code === "start_time_assumed" && row.time_zone === demanded.turnCalendar.time_zone));
  const clock = { start_time: "2026-11-23T08:59:30+08:00", time_zone: "Asia/Taipei" };
  const plan = planSiteScenario(snapshot, area, { endpoints, turnCalendar: clock });
  assert.equal(plan.canExport, true, JSON.stringify(plan.diagnostics));
  const generated = createApproximateSiteScenario(plan, { trips: 2 });
  const { calendar } = generated.map.route_restrictions[0];
  assert.deepEqual(compileTurnCalendar(clock, 100_000_000, 600)(calendar), [{ tick: 0, until_tick: 300 }]);
  const saturday = { ...clock, start_time: "2026-11-28T08:59:30+08:00" };
  assert.deepEqual(compileTurnCalendar(saturday, 100_000_000, 600)(calendar), []);
  world.reset({ ...scenario, map: generated.map, manifest: { ...scenario.manifest,
    turn_calendar: generated.manifest.turn_calendar, duration_ticks: 600 } });
  const passes = new Map();
  const finished = new Set();
  let blocked = false;
  for (let tick = 1; tick <= 600 && finished.size < 2; tick++) {
    const frame = world.step({ target_tick: tick, ...(tick === 1 && { arrivals: [arrival("car", straight), arrival("motorcycle", straight)] }) });
    blocked ||= frame.observation.agents.some(row => row.id === "motorcycle" && row.wait_reason === "turn_restriction");
    for (const event of frame.events) if (event.type === "signal_pass") passes.set(event.agent_id, event.decision_tick);
    for (const row of frame.boundary.exited) finished.add(row.id);
  }
  assert.ok(blocked && passes.get("car") < 300 && passes.get("motorcycle") >= 300, JSON.stringify([...passes]));
  assert.deepEqual(finished, new Set(["car", "motorcycle"]));

  // The repeated hour at the end of UK daylight saving has two active spans.
  source.elements.at(-1).tags = { type: "restriction", "restriction:conditional": "no_straight_on @ Su 01:35-01:45" };
  const londonCalendar = importSiteOsm(source, area).map.route_restrictions[0].calendar;
  const fold = { start_time: "2026-10-25T00:30:00Z", time_zone: "Europe/London" };
  assert.deepEqual(compileTurnCalendar(fold, 1_000_000_000, 4800)(londonCalendar),
    [{ tick: 300, until_tick: 900 }, { tick: 3900, until_tick: 4500 }]);
  source.elements.at(-1).tags = { type: "restriction", [conditionalKey]: "no_straight_on @ (Mo-Fr; PH off)" };
  const fallback = planSiteScenario(Buffer.from(JSON.stringify(source)), area, { endpoints, turnCalendar: saturday });
  assert.equal(fallback.canExport, true, JSON.stringify(fallback.diagnostics));
  assert(fallback.diagnostics.some(row =>
    row.code === "turn_condition_always_active" && row.level === "approximation" && row.relation_id === 82));
  const [always] = fallback.map.route_restrictions;
  assert.equal(always.calendar, undefined);
  assert.deepEqual(always.applies_to_types, ["motorcycle"]);
  const fallbackNetwork = createLaneNetwork(fallback.map);
  assert.equal(fallbackNetwork.findRoute(entry, straight, "motorcycle"), null);
  assert.deepEqual(fallbackNetwork.findRoute(entry, straight, "car"), [entry, straight]);
});

test("moped-only exceptions retain the turn ban for modeled traffic", () => {
  const source = { version: 0.6, elements: [
    node(1, 0, -0.002), node(2, 0, -0.0004), node(3, 0, 0.0004), node(4, 0, 0.002),
    ...[[1, [1, 2]], [2, [2, 3]], [3, [3, 4]]]
      .map(([id, nodes]) => way(id, nodes, { lanes: "1", oneway: "yes" })),
  ] };
  for (const [from, via] of [[2, { type: "node", ref: 3 }], [1, { type: "way", ref: 2 }]]) {
    const relation = { type: "relation", id: 83, tags: { type: "restriction", restriction: "no_straight_on", except: "moped" },
      members: [{ type: "way", ref: from, role: "from" }, { ...via, role: "via" }, { type: "way", ref: 3, role: "to" }] };
    const { map, diagnostics } = importSiteOsm({ ...source, elements: [...source.elements, relation] }, area);
    assert(!diagnostics.some(row => row.level === "blocking"));
    assert(diagnostics.some(row => row.code === "turn_exception_moped_unmodeled" && row.relation_id === 83));
    const network = createLaneNetwork(map);
    const lane = way => map.lanes.find(row => row.source_way_id === way).id;
    assert.equal(network.findRoute(lane(from), lane(3), "car"), null);
    assert.equal(network.findRoute(lane(from), lane(3), "motorcycle"), null);
  }
});

test("a via-way restriction rejects only the matching approach history", () => {
  const source = { version: 0.6, elements: [
    node(1, 0, -0.002), node(2, 0, -0.0004), node(3, 0, 0.0004), node(4, 0, 0.002),
    node(5, 0.002, -0.0004), node(6, 0.002, 0.0004),
    ...[[1, [1, 2]], [2, [2, 3]], [3, [3, 4]], [4, [5, 2]], [5, [3, 6]]]
      .map(([id, nodes]) => way(id, nodes, { lanes: "1", oneway: "yes" })),
    { type: "relation", id: 81, tags: { type: "restriction", restriction: "no_straight_on" },
      members: [{ type: "way", ref: 1, role: "from" }, { type: "way", ref: 2, role: "via" }, { type: "way", ref: 3, role: "to" }] },
  ] };
  for (const restriction of ["no_straight_on", "only_straight_on"]) {
    source.elements.at(-1).tags.restriction = restriction;
    const { map, diagnostics } = importSiteOsm(source, area);
    assert(!diagnostics.some(row => row.level === "blocking"));
    const network = createLaneNetwork(map);
    const id = way => map.lanes.find(lane => lane.source_way_id === way).id;
    const via = [id(1), id(2), id(3)];
    const only = restriction.startsWith("only");
    assert.deepEqual(network.findRoute(id(1), id(3), "car"), only ? via : null);
    assert.deepEqual(network.findRoute(id(4), id(3), "car"), [id(4), id(2), id(3)]);
    assert.deepEqual(network.findRoute(id(2), id(3), "car", { prefixLanes: [id(1)] }), only ? via.slice(1) : null);
    assert.equal(network.allowsRoute(via, "car"), only);
    assert.equal(network.allowsRoute([id(1), id(2), id(5)], "car"), !only);
    if (!only) {
      map.import_metadata.controls_resolved = true;
      const world = new CorridorWorld();
      world.reset({ map, manifest: { schema_version: "0.1", scenario_id: "via-site", site_id: "synthetic",
        coordinate_frame: map.coordinate_frame, step_ns: 100_000_000, duration_ticks: 200,
        closed_loop: { model: "lane-following-v1", external_flow: true, boundary_exchange: "synchronous-v1" } }, arrivals: [] });
      const request = { id: "car", type: "car", end_lane_id: id(3), desired_mps: 5, entry_front_s_m: 5 };
      assert.throws(() => world.step({ target_tick: 1, arrivals: [{ ...request, start_lane_id: id(1), route_lane_ids: via }] }),
        /route edge or restriction/);
      const admitted = world.step({ target_tick: 1, arrivals: [
        { ...request, start_lane_id: id(4), route_lane_ids: [id(4), id(2), id(3)] },
      ] });
      assert.deepEqual(admitted.boundary.entered, ["car"]);
    }
  }
  source.elements.at(-1).tags = { type: "restriction", restriction: "no_straight_on", except: "motorcycle" };
  const { map } = importSiteOsm(source, area);
  const [entry, via, exit] = [1, 2, 3].map(way => map.lanes.find(lane => lane.source_way_id === way).id);
  const network = createLaneNetwork(map);
  assert.equal(network.findRoute(via, exit, "car", { prefixLanes: [entry] }), null);
  assert.deepEqual(network.findRoute(via, exit, "motorcycle", { prefixLanes: [entry] }), [via, exit]);
  source.elements.at(-1).tags = { type: "restriction:motorcycle", restriction: "no_straight_on" };
  const typed = createLaneNetwork(importSiteOsm(source, area).map);
  assert.equal(typed.findRoute(via, exit, "motorcycle", { prefixLanes: [entry] }), null);
  assert.deepEqual(typed.findRoute(via, exit, "car", { prefixLanes: [entry] }), [via, exit]);
});

test("directional lane arrows control physical successor lanes in left-hand traffic", () => {
  const four = { lanes: "4", "lanes:forward": "2", "lanes:backward": "2" };
  const source = { version: 0.6, elements: [
    node(1, 0, -0.002), node(2, 0, 0), node(3, 0, 0.002), node(4, 0.002, 0), node(5, -0.002, 0),
    way(1, [1, 2], { ...four, "turn:lanes:forward": "through|left;right" }),
    way(2, [2, 3], four), way(3, [2, 4], four), way(4, [2, 5], four),
  ] };
  const { map, diagnostics } = importSiteOsm(source, area, { drivingSide: "left" });
  assert(!diagnostics.some(row => row.level === "blocking"));
  const lanes = (wayId, direction = "forward") => map.lanes.filter(row => row.source_way_id === wayId && row.source_direction === direction);
  const [left, right] = lanes(1);
  assert.deepEqual(new Set(left.successors), new Set([lanes(2)[0].id]));
  assert.deepEqual(new Set(right.successors), new Set([lanes(3)[0].id, lanes(4)[1].id]));
  assert.deepEqual(right.source_osm_turn, { way_id: 1, key: "turn:lanes:forward", indications: ["left", "right"] });
  assert.equal(lanes(1, "backward")[0].source_osm_turn, undefined);

  source.elements.push({ type: "relation", id: 82, tags: { type: "restriction", restriction: "no_right_turn" },
    members: [{ type: "way", ref: 1, role: "from" }, { type: "node", ref: 2, role: "via" }, { type: "way", ref: 4, role: "to" }] });
  const incomingWay = source.elements.find(row => row.type === "way" && row.id === 1);
  incomingWay.nodes.reverse();
  delete incomingWay.tags["turn:lanes:forward"];
  incomingWay.tags["turn:lanes:backward"] = "through|left;right";
  const backwards = importSiteOsm(source, area, { drivingSide: "left" }).map;
  const marked = backwards.lanes.find(row => row.source_way_id === 1 && row.source_direction === "backward" && row.source_lane_index === 1);
  assert.deepEqual(marked.successors, [lanes(3)[0].id]);
  assert.equal(marked.source_osm_turn.key, "turn:lanes:backward");

  incomingWay.tags["turn:lanes:backward"] = "left";
  assert(importSiteOsm(source, area, { drivingSide: "left" }).diagnostics.some(row =>
    row.code === "osm_turn_lanes_unresolved" && row.level === "blocking"));
});

// More lanes into a straight-on junction than out of it and no turn:lanes: neighbours share, as evenly as they go, the odd one outermost.
test("lanes of a straight-on move with fewer lanes beyond pair up evenly unless turn:lanes says otherwise", () => {
  const road = (into, beyond, tags = {}) => ({ version: 0.6, elements: [
    node(1, 0, -0.002), node(2, 0, 0), node(3, 0, 0.002), node(4, -0.002, 0), node(5, 0.002, 0),
    way(1, [1, 2], { oneway: "yes", lanes: String(into), ...tags }), way(2, [2, 3], { oneway: "yes", lanes: String(beyond) }),
    way(3, [4, 2, 5], { lanes: "2" }),
  ] });
  const onward = (source, drivingSide = "right") => {
    const { map } = importSiteOsm(source, area, { drivingSide });
    const lanes = id => map.lanes.filter(row => row.source_way_id === id && row.source_direction === "forward")
      .sort((a, b) => a.source_lane_index - b.source_lane_index);
    const out = lanes(2).map(row => row.id);
    return lanes(1).map(lane => lane.successors.map(id => out.indexOf(id)).filter(index => index >= 0));
  };
  assert.deepEqual(onward(road(4, 2)), [[0], [0], [1], [1]]);
  assert.deepEqual(onward(road(4, 2), "left"), [[0], [0], [1], [1]]);
  assert.deepEqual(onward(road(5, 2)), [[0], [0], [1], [1], [1]], "right-hand traffic: the odd lane is the outer one, on the right");
  assert.deepEqual(onward(road(5, 2), "left"), [[0], [0], [0], [1], [1]], "left-hand traffic: on the left");
  assert.deepEqual(onward(road(3, 2)), [[0], [1], [1]], "as before");
  assert.deepEqual(onward(road(2, 2)), [[0], [1]]);
  assert.deepEqual(onward(road(4, 2, { "turn:lanes": "through|through|through|through" })), [[0], [1], [1], [1]], "a tagged approach is left as before");
});

test("OSM approach stop and give-way signs bind only the signed direction and yield at the downstream junction", () => {
  const signed = node(6, -0.00012, 0, { highway: "stop", direction: "forward" });
  const source = { version: 0.6, elements: [
    node(1, 0, -0.002), node(2, 0, 0), node(3, 0, 0.002), node(4, -0.002, 0), node(5, 0.002, 0),
    signed, way(1, [1, 2, 3], {}), way(2, [4, 6, 2, 5], {}),
  ] };
  for (const kind of ["stop", "give_way"]) {
    signed.tags.highway = kind;
    const { map } = importSiteOsm(source, area);
    assert.equal(map.signal_groups.length, 0);
    assert.equal(map.stop_controls?.length ?? 0, kind === "stop" ? 1 : 0);
    if (kind === "stop") assert.equal(map.stop_controls[0].source_osm_sign.node_id, 6);
    // No source gives a standing time, so none is asked beyond the full stop (G27 batch 6, signed 2026-12-09).
    if (kind === "stop") assert.equal(map.stop_controls[0].min_stop_s, 0);
    const byId = new Map(map.lanes.map(row => [row.id, row]));
    const movements = new Map(map.movements.map(row => [row.id, row]));
    // besides the signed side road's rules, each turn across from the priority road gives way to the oncoming
    const turns = map.yield_rules.filter(row => row.id.startsWith("osm-turn-yield:"));
    assert.equal(turns.length, 2);
    const signedRules = map.yield_rules.filter(row => !turns.includes(row));
    assert(signedRules.length > 0);
    for (const rule of signedRules) {
      const movement = movements.get(rule.movement_id);
      assert.equal(movement.source_node_id, 2);
      assert.equal(byId.get(movement.incoming_lane_id).source_direction, "forward");
      assert.equal(byId.get(movement.incoming_lane_id).source_start_node, 6);
    }
    const inbound = map.lanes.find(row => row.source_way_id === 2 && row.source_direction === "forward" && row.source_end_node === 6);
    const outbound = map.lanes.find(row => row.source_way_id === 2 && row.source_direction === "forward" && row.source_start_node === 2);
    const majorIn = map.lanes.find(row => row.source_way_id === 1 && row.source_direction === "forward" && row.source_end_node === 2);
    const majorOut = map.lanes.find(row => row.source_way_id === 1 && row.source_direction === "forward" && row.source_start_node === 2);
    const world = new CorridorWorld();
    map.import_metadata.controls_resolved = true;
    world.reset({ map, manifest: { schema_version: "0.1", scenario_id: "signed", site_id: "synthetic",
      coordinate_frame: map.coordinate_frame, step_ns: 100_000_000, duration_ticks: 500, closed_loop: { model: "lane-following-v1" } },
    arrivals: [{ id: "minor", tick: 1, type: "car", start_lane_id: inbound.id, end_lane_id: outbound.id,
      desired_mps: 8, entry_front_s_m: 75, entry_speed_mps: 8 },
    { id: "major", tick: 1, type: "car", start_lane_id: majorIn.id, end_lane_id: majorOut.id,
      desired_mps: 8, entry_front_s_m: 70, entry_speed_mps: 8 }] });
    const events = Array.from({ length: 500 }, () => world.step().events).flat();
    assert.equal(events.filter(event => event.type === "stop_sign_full_stop").length, kind === "stop" ? 1 : 0);
    assert.equal(events.filter(event => event.type === "yield_pass").length, 1);
    const priority = events.find(event => event.type === "movement_enter" && event.agent_id === "major");
    const crossing = events.find(event => event.type === "yield_pass");
    assert(priority.tick < crossing.tick);
    assert.equal(events.filter(event => event.type === "despawn" && event.reason === "route_completed").length, 2);
  }
});

test("an explicit all-way OSM stop becomes one core stop group without synthetic signals", () => {
  const source = { version: 0.6, elements: [
    node(1, 0, -0.002), node(2, 0, 0, { highway: "stop", stop: "all" }), node(3, 0, 0.002),
    node(4, -0.002, 0), node(5, 0.002, 0), way(1, [1, 2, 3], {}), way(2, [4, 2, 5], {}),
  ] };
  const { map } = importSiteOsm(source, area);
  assert.equal(map.signal_groups.length, 0);
  const [group] = map.all_way_stops;
  assert.equal(group.source_osm_sign.node_id, 2);
  assert.equal(group.movement_ids.length, map.stop_controls.length);
  assert.deepEqual([...new Set(map.stop_controls.map(row => row.min_stop_s))], [0]);
  assert.equal(new Set(map.stop_lines.map(line => line.lane_id)).size, 4);
});

test("OSM single-lane roundabouts let the mapped circulating direction pass before entries", () => {
  for (const side of ["left", "right"]) {
    const ringNodes = [[0.0002, 0], [0, 0.0002], [-0.0002, 0], [0, -0.0002]];
    const loop = side === "left" ? [1, 2, 3, 4, 1] : [1, 4, 3, 2, 1];
    const source = { version: 0.6, elements: [
      ...ringNodes.flatMap(([lat, lon], i) => [node(i + 1, lat, lon), node(i + 11, lat * 10, lon * 10)]),
      way(10, loop, { junction: "roundabout", lanes: "1" }),
      ...ringNodes.map((_, i) => way(i + 20, [i + 1, i + 11], {})),
    ] };
    const { map } = importSiteOsm(source, area, { drivingSide: side });
    assert.equal(map.signal_groups.length, 0);
    assert.equal(map.yield_rules.length, 4);
    const byId = new Map(map.lanes.map(row => [row.id, row]));
    const movements = new Map(map.movements.map(row => [row.id, row]));
    const atNorth = map.yield_rules.find(row => row.source_osm_roundabout.node_id === 1);
    const entry = movements.get(atNorth.movement_id);
    const [priorityId] = atNorth.priority_movement_ids;
    const priority = movements.get(priorityId);
    assert.equal(byId.get(priority.incoming_lane_id).source_start_node, loop.at(-2));
    assert.equal(byId.get(entry.incoming_lane_id).source_way_id, 20);
    assert.equal(entry.outgoing_lane_id, priority.outgoing_lane_id);
    // They end in one lane, so the two are declared conflicting: one is not taken for room beside the other.
    assert(entry.conflict_movement_ids?.includes(priority.id), side);
    assert(priority.conflict_movement_ids?.includes(entry.id), side);
    const build = compileRoutes(map);
    const scene = { map, manifest: { schema_version: "0.1", scenario_id: "ring", site_id: "synthetic",
      coordinate_frame: map.coordinate_frame, step_ns: 100_000_000, duration_ticks: 250, closed_loop: { model: "lane-following-v1" } },
    arrivals: [["entering", entry], ["circulating", priority]].map(([id, move]) => ({
      id, type: "car", tick: 1, start_lane_id: move.incoming_lane_id, end_lane_id: move.outgoing_lane_id,
      entry_front_s_m: build([move.incoming_lane_id]).length - 5, entry_speed_mps: 6, desired_mps: 6,
    })) };
    scene.map.import_metadata.controls_resolved = true;
    const world = new CorridorWorld();
    world.reset(scene);
    const events = Array.from({ length: 250 }, () => world.step().events).flat();
    assert.deepEqual(events.filter(row => row.type === "movement_enter").map(row => row.agent_id), ["circulating", "entering"]);
    assert(events.some(row => row.type === "yield_pass" && row.agent_id === "entering"));
    assert.equal(events.filter(row => row.type === "despawn" && row.reason === "route_completed").length, 2);

    source.elements.find(row => row.type === "node" && row.id === 1).tags = { highway: "traffic_signals" };
    const signal = importSiteOsm(source, area, { drivingSide: side }).map;
    assert(signal.signal_groups.some(row => row.source_node_id === 1));
    assert(!signal.yield_rules.some(row => row.source_osm_roundabout?.node_id === 1));
    source.elements.find(row => row.type === "way" && row.id === 10).tags.junction = "circular";
    const circular = importSiteOsm(source, area, { drivingSide: side }).map;
    assert(!circular.yield_rules?.some(row => row.source_osm_roundabout));
  }
});

test("a roundabout entrance with multiple circulating exit lanes keeps an unresolved diagnostic", () => {
  const source = { version: 0.6, elements: [node(1, 0, -0.0005), node(2, 0, 0), node(3, 0, 0.0005), node(4, -0.0005, 0),
    way(10, [1, 2], { junction: "roundabout", lanes: "2" }),
    way(11, [2, 3], { junction: "roundabout", lanes: "2" }),
    way(12, [4, 2], { oneway: "yes", lanes: "1" }),
  ] };
  const { map, diagnostics } = importSiteOsm(source, area);
  assert(diagnostics.some(row => row.code === "osm_roundabout_entry_unresolved" && row.node_id === 2));
  // No signal is mapped, so none is invented (2026-12-23): the ring goes first and the entry gives way.
  assert.equal(map.signal_groups.length, 0);
  assert.equal(map.unsignalized_junctions[0].rule, "give_way_by_class");
  assert(!map.yield_rules?.some(row => row.source_osm_roundabout?.node_id === 2));
});

test("uses an explicit one-way crossing permission to execute a same-lane-origin strategic transfer", () => {
  const { map } = importSiteOsm(markedRoad({ oneway: "yes", "change:lanes": "not_left|no" }), area);
  const [left, right, exit] = map.lanes;
  assert.equal(map.lane_change_zones.length, 1);
  const [zone] = map.lane_change_zones;
  assert.deepEqual([zone.source_lane_id, zone.target_lane_id], [left.id, right.id]);
  assert.deepEqual(zone.source_osm_change, { way_id: 1, key: "change:lanes", value: "not_left|no" });
  assert(!left.successors.includes(right.id));
  const world = new CorridorWorld();
  map.import_metadata.controls_resolved = true;
  world.reset({ map, manifest: { schema_version: "0.1", scenario_id: "marked-site", site_id: "synthetic", coordinate_frame: map.coordinate_frame,
    step_ns: 100_000_000, duration_ticks: 540, closed_loop: { model: "lane-following-v1" } }, arrivals: [
    { id: "car", type: "car", tick: 1, start_lane_id: left.id, end_lane_id: exit.id, desired_mps: 5, entry_speed_mps: 5 },
  ] });
  const first = world.step();
  assert.equal(first.observation.agents[0].lane_id, left.id);
  const events = Array.from({ length: 539 }, () => world.step()).flatMap(frame => frame.events);
  assert.deepEqual(events.filter(row => row.type === "lane_change_end").map(row => row.target_lane_id), [right.id]);
  assert(events.some(row => row.type === "despawn" && row.reason === "route_completed"));
});

test("reads directional lane lists from the left in travel direction and diagnoses unsupported permissions", () => {
  const read = (tags, drivingSide) => importSiteOsm(markedRoad(tags), area, { drivingSide });
  for (const side of ["left", "right"]) {
    const { map } = read({ lanes: "4", "lanes:forward": "2", "lanes:backward": "2", "change:lanes:backward": "no|not_right" }, side);
    const byId = new Map(map.lanes.map(row => [row.id, row]));
    assert.deepEqual(map.lane_change_zones.map(({ source_lane_id, target_lane_id }) => [byId.get(source_lane_id), byId.get(target_lane_id)]
      .map(row => [row.source_direction, row.source_lane_index])), [[["backward", 1], ["backward", 0]]]);
  }
  for (const input of [{ oneway: "yes", "change:lanes": "yes" }, { oneway: "yes", "change:lanes": "yes|no", "change:lanes:conditional": "no|no @ (wet)" },
    { lanes: "4", "lanes:forward": "2", "lanes:backward": "2", "change:lanes": "yes|no" }]) {
    const output = read(input);
    assert.equal(output.map.lane_change_zones, undefined);
    assert(output.diagnostics.some(row => row.code === "osm_lane_change_tag_unresolved"));
  }
  assert.equal(read({ oneway: "yes" }).map.lane_change_zones, undefined);
  const short = importSiteOsm(markedRoad({ oneway: "yes", "change:lanes": "yes|no" }, -0.00075), area);
  assert.equal(short.map.lane_change_zones, undefined);
  assert(short.diagnostics.some(row => row.code === "osm_lane_change_window_unresolved"));
});

test("clips actual connected nodes to the site and preserves a bridge, tunnel and open-road route", () => {
  const source = { version: 0.6, elements: [
    node(1, 0, -0.002), node(2, 0, -0.0004), node(3, 0, 0.0008), node(4, 0, 0.002),
    node(5, -0.002, -0.0007), node(6, 0.002, -0.0007),
    way(1, [1, 2], { bridge: "yes", layer: "1" }), way(2, [2, 3], { tunnel: "yes", layer: "-1" }),
    way(3, [3, 4]), way(4, [5, 6]),
    // What the tunnel passes under, and room for its ramps: an underpass with nothing mapped above it and no room for its
    // depth stays level.
    node(7, -0.002, 0.0002), node(8, 0.002, 0.0002), way(5, [7, 8]),
  ] };
  const { map, diagnostics } = importSiteOsm(source, area);
  assert.equal(map.lanes.length, 10);
  assert(map.lanes.every(lane => lane.centerline_m.every(([x, y]) => Math.max(Math.abs(x), Math.abs(y)) <= 102)));
  const lane = value => map.lanes.find(row => row.source_way_id === value && row.source_direction === "forward");
  const network = createLaneNetwork(map);
  assert.deepEqual(network.findRoute(lane(1).id, lane(3).id, "car"), [lane(1).id, lane(2).id, lane(3).id]);
  assert.equal(network.findRoute(lane(1).id, lane(4).id, "car"), null);
  assert(map.lanes.some(row => row.road_class === "bridge" && row.centerline_m.some(point => point[2] > 3)));
  assert(map.lanes.some(row => row.road_class === "tunnel" && row.centerline_m.some(point => point[2] < -3)));
  assert(diagnostics.some(row => row.code === "estimated_vertical_profile"));
  assert.deepEqual(importSiteOsm({ ...source, elements: source.elements.toReversed() }, area), { map, diagnostics });
});

test("binds synthetic conflict control at shared approach nodes and obeys node-via turn restrictions", () => {
  const source = { version: 0.6, elements: [
    node(1, 0, -0.002), node(2, 0, 0, { highway: "traffic_signals" }), node(3, 0, 0.002), node(4, 0.002, 0),
    way(1, [1, 2]), way(2, [2, 3]), way(3, [2, 4]),
    { type: "relation", id: 100, tags: { type: "restriction", restriction: "no_left_turn" }, members: [
      { type: "way", ref: 1, role: "from" }, { type: "node", ref: 2, role: "via" }, { type: "way", ref: 3, role: "to" },
    ] },
  ] };
  const { map, diagnostics } = importSiteOsm(source, area);
  const find = (wayId, direction) => map.lanes.find(row => row.source_way_id === wayId && row.source_direction === direction);
  assert(map.signal_groups.some(group => group.source_node_id === 2));
  assert(find(1, "forward").successors.includes(find(2, "forward").id));
  assert(!find(1, "forward").successors.includes(find(3, "forward").id));
  assert(diagnostics.some(issue => issue.code === "traffic_signals_without_timing"));
  assert(map.movements.some(movement => movement.conflict_movement_ids?.length > 0));
});

test("does not stitch outside re-entry pieces or invent two lanes on a shared single lane", () => {
  const source = { version: "0.6", elements: [
    node(1, 0, 0), node(2, 0, 0.003), node(3, 0.00045, 0.003), node(4, 0.00045, 0),
    node(5, -0.00045, 0), way(1, [1, 2, 3, 4], { oneway: "yes", lanes: "1" }),
    way(2, [1, 5], { oneway: "no", lanes: "1" }),
  ] };
  const { map, diagnostics } = importSiteOsm(source, area);
  assert.deepEqual(map.lanes.map(lane => lane.source_way_id), [1, 1]);
  assert.equal(createLaneNetwork(map).findRoute(map.lanes[0].id, map.lanes[1].id, "car"), null);
  assert(diagnostics.some(row => row.code === "shared_single_lane_omitted" && row.way_id === 2));
});

function narrowBridge(extra = []) {
  const source = JSON.parse(readFileSync(new URL("./fixtures/site-single-lane-synthetic.json", import.meta.url), "utf8"));
  source.elements.push(...extra);
  return source;
}

test("imports a mapped single-lane bridge as one shared physical section for opposing traffic", () => {
  const plan = planSiteScenario(Buffer.from(JSON.stringify(narrowBridge())), area);
  const { map, manifest } = createApproximateSiteScenario(plan, { trips: 2 });
  const { diagnostics } = plan;
  assert(plan.canExport);
  assert.deepEqual(plan.route.road_classes, ["road", "bridge"]);
  assert(plan.route.source_way_ids.includes(20));
  assert.equal(map.lanes.length, 4);
  assert.equal(map.single_lane_sections.length, 1);
  const [section] = map.single_lane_sections;
  const [east, west] = section.movement_ids.map(id => map.movements.find(move => move.id === id));
  assert.deepEqual(east.path_m, west.path_m.toReversed());
  assert.equal(east.source_osm_way_id, 20);
  assert.equal(east.road_class, "bridge");
  assert.equal(east.width_m, 3.2);
  assert.equal(east.speed_limit_mps, 20 / 3.6);
  assert(diagnostics.some(row => row.code === "shared_single_lane_controls_unverified" && row.way_id === 20));

  const arrivals = [east, west].map((move, i) => ({ id: `car-${i}`, tick: 1, type: i === 0 ? "car" : "motorcycle",
    start_lane_id: move.incoming_lane_id, end_lane_id: move.outgoing_lane_id, desired_mps: 8 }));
  const world = new CorridorWorld();
  world.reset({ manifest, map, arrivals });
  const entries = [];
  const completed = new Set();
  let waits = 0;
  for (let i = 0; i < manifest.duration_ticks; i++) {
    const frame = world.step();
    const occupants = new Set(frame.observation.agents.map(agent => agent.movement_id).filter(id => section.movement_ids.includes(id)));
    assert(occupants.size <= 1);
    waits += frame.observation.agents.filter(agent => agent.wait_reason === "single_lane_yield").length;
    entries.push(...frame.events.filter(event => event.type === "single_lane_enter"));
    for (const event of frame.events) if (event.type === "despawn" && event.reason === "route_completed") completed.add(event.agent_id);
  }
  assert.equal(entries.length, 2);
  assert(waits > 0);
  assert.deepEqual(completed, new Set(arrivals.map(row => row.id)));
});

test("a shared section with an interior branch or a marked passing place stays unresolved", () => {
  const branch = narrowBridge([node(6, 0.0005, 0), way(40, [3, 6], { highway: "service" })]);
  const bay = narrowBridge();
  bay.elements.find(row => row.type === "node" && row.id === 3).tags = { highway: "passing_place" };
  const signed = narrowBridge();
  signed.elements.find(row => row.type === "node" && row.id === 2).tags = { highway: "traffic_signals" };
  for (const source of [branch, bay, signed]) {
    const { map, diagnostics } = importSiteOsm(source, area);
    assert.equal(map.single_lane_sections, undefined);
    assert(diagnostics.some(row => row.code === "shared_single_lane_omitted" && row.way_id === 20));
  }
});

test("handles a plain bidirectional single lane with left-hand approaches and no unmarked turnarounds", () => {
  const source = narrowBridge();
  const road = source.elements.find(row => row.type === "way" && row.id === 20);
  road.tags.oneway = "no";
  road.nodes.reverse();
  const { map } = importSiteOsm(source, area, { drivingSide: "left" });
  const [section] = map.single_lane_sections;
  const [forward, backward] = section.movement_ids.map(id => map.movements.find(move => move.id === id));
  const [approach, departure] = [forward.incoming_lane_id, backward.outgoing_lane_id].map(id => map.lanes.find(lane => lane.id === id));
  assert.equal(approach.source_way_id, 30);
  assert(approach.centerline_m[0][1] < 0);
  assert(departure.centerline_m.at(-1)[1] > 0);
  const network = createLaneNetwork(map);
  assert.equal(network.findRoute(approach.id, departure.id, "car"), null);
  assert.deepEqual(network.findRoute(approach.id, forward.outgoing_lane_id, "car"), [approach.id, forward.outgoing_lane_id]);
  road.tags["motorcycle:backward"] = "no";
  const restricted = importSiteOsm(source, area);
  assert.equal(restricted.map.single_lane_sections, undefined);
  assert(restricted.diagnostics.some(row => row.way_id === 20 && row.cause === "incompatible_access"));
});

test("imports explicitly mapped busways and connectors without routing ordinary traffic onto them", () => {
  const source = { version: "0.6", elements: [node(1, 0, -0.002), node(2, 0, 0), node(3, 0, 0.002),
    node(4, -0.0001, -0.002), node(5, -0.0001, 0.002),
    way(10, [1, 2], { highway: "busway", lanes: "1", oneway: "yes", access: "no" }),
    way(11, [2, 3], { highway: "service", lanes: "1", oneway: "yes", access: "no", bus: "designated" }),
    way(12, [4, 5], { highway: "primary", lanes: "2" }),
  ] };
  const { map } = importSiteOsm(source, area);
  const busLanes = map.lanes.filter(lane => lane.allowed_types.includes("bus"));
  assert.deepEqual(busLanes.map(lane => lane.source_way_id), [10, 11]);
  assert(busLanes.every(lane => lane.allowed_types.length === 1));
  const [first, last] = busLanes;
  const network = createLaneNetwork(map);
  assert.deepEqual(network.findRoute(first.id, last.id, "bus"), [first.id, last.id]);
  assert.equal(network.findRoute(first.id, last.id, "car"), null);
  assert.equal(network.findRoute(first.id, last.id, "motorcycle"), null);
  source.elements.find(row => row.type === "way" && row.id === 10).tags.bus = "no";
  assert(!importSiteOsm(source, area).map.lanes.some(lane => lane.source_way_id === 10));
});

test("a two-way road parting into its carriageways has no give-way; a slip road off a road that goes on keeps its junction", () => {
  const at = (id, east, north) => node(id, north / 110574, east / 111320);
  const one = { oneway: "yes", lanes: "1" };
  const parted = { version: 0.6, elements: [at(1, -80, 0), at(2, 0, 0), at(3, 12, -1.5), at(4, 30, -5), at(5, 80, -6), at(6, 12, 1.5), at(7, 30, 5), at(8, 80, 6),
    way(1, [1, 2], {}), way(2, [2, 3, 4, 5], one), way(3, [8, 7, 6, 2], one)] };
  const { map } = importSiteOsm(parted, area);
  assert.equal(map.movements.length, 2);
  assert.equal(map.unsignalized_junctions, undefined);
  assert(map.movements.every(movement => !movement.conflict_movement_ids?.length));

  const slip = { version: 0.6, elements: [at(1, -80, 0), at(2, 0, 0), at(3, 80, 0), at(4, 30, 12), at(5, 60, 40),
    way(1, [1, 2], {}), way(2, [2, 3], {}), way(3, [2, 4, 5], one)] };
  assert(importSiteOsm(slip, area).map.unsignalized_junctions?.length, "the slip road's node stays a junction");
});

test("a lane dropped between two mapped ways gives way to the lane it joins", () => {
  // two lanes into one at a node that is no junction, with no reviewed cross-section
  const source = { version: 0.6, elements: [node(1, 0, -0.002), node(2, 0, 0), node(3, 0, 0.002),
    way(1, [1, 2], { oneway: "yes" }), way(2, [2, 3], { oneway: "yes", lanes: "1" })] };
  for (const drivingSide of ["right", "left"]) {
    const { map } = importSiteOsm(source, area, { drivingSide });
    const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
    const movements = new Map(map.movements.map(movement => [movement.id, movement]));
    assert.equal(map.movements.length, 2);
    assert.equal(new Set(map.movements.map(movement => movement.outgoing_lane_id)).size, 1);
    const [one, other] = map.movements;
    assert.deepEqual([one.conflict_movement_ids, other.conflict_movement_ids], [[other.id], [one.id]], drivingSide);
    assert.equal(map.yield_rules?.length, 1, drivingSide);
    const [rule] = map.yield_rules, index = id => lanes.get(movements.get(id).incoming_lane_id).source_lane_index;
    // the lane by the road's middle goes first: index 0 where traffic keeps right, the last where it keeps left
    assert.deepEqual([index(rule.movement_id), index(rule.priority_movement_ids[0])], drivingSide === "right" ? [1, 0] : [0, 1]);
  }
});

// signedTurnYields (on by default; approved by the user 2026-12-24): at a signed junction a turner on the priority road that crosses oncoming traffic gives way.
function signedCross(split, mirrored) {
  // the priority road west to east, a signed side road at x = 0; with `split` a second one opposite, 1.7 m east. Where the two are,
  // is such that each turner's oncoming traffic passes the other node before it reaches him.
  const far = split ? 0.000015 : 0, south = mirrored ? far : 0, north = mirrored ? 0 : far;
  const at = lon => split && lon === far ? 7 : 2;
  return { version: 0.6, elements: [node(1, 0, -0.002), node(2, 0, 0), ...split ? [node(7, 0, far)] : [], node(3, 0, 0.002),
    node(4, -0.002, south), node(5, 0.002, north), node(6, -0.00012, south, { highway: "give_way", direction: "forward" }),
    ...split ? [node(8, 0.00012, north, { highway: "give_way", direction: "backward" })] : [],
    way(1, split ? [1, 2, 7, 3] : [1, 2, 3], {}),
    ...split ? [way(2, [4, 6, at(south)], {}), way(3, [at(north), 8, 5], {})] : [way(2, [4, 6, 2, 5], {})] ] };
}

for (const split of [false, true]) {
  test(`signed turn yields: by default, and not when turned off, a turn across oncoming gives way${split ? " across split nodes" : ""}`, () => {
    for (const drivingSide of ["right", "left"]) {
      const source = signedCross(split, split && drivingSide === "left");
      const off = importSiteOsm(source, area, { drivingSide, signedTurnYields: false }).map;
      const on = importSiteOsm(source, area, { drivingSide }).map;
      const gives = new Map(on.yield_rules.map(rule => [rule.movement_id, rule.priority_movement_ids]));
      for (const [mine, theirs] of gives) for (const id of theirs) assert.ok(!gives.get(id)?.includes(mine), `${mine} and ${id} each give way`);
      const { yield_rules, ...rest } = on, { yield_rules: before, ...plain } = off;
      assert.deepEqual(rest, plain);
      const lanes = new Map(on.lanes.map(lane => [lane.id, lane])), movements = new Map(on.movements.map(row => [row.id, row]));
      const road = id => lanes.get(movements.get(id).incoming_lane_id).source_way_id;
      const added = yield_rules.filter(rule => road(rule.movement_id) === 1);
      assert.equal(before.filter(rule => road(rule.movement_id) === 1).length, 0);
      for (const rule of added) {
        const mine = movements.get(rule.movement_id);
        // only the turn across: to the left where traffic keeps right, to the right where it keeps left
        assert.notEqual(lanes.get(mine.outgoing_lane_id).source_way_id, 1);
        for (const id of rule.priority_movement_ids) {
          assert.equal(road(id), 1);
          assert.notEqual(lanes.get(movements.get(id).incoming_lane_id).source_direction, lanes.get(mine.incoming_lane_id).source_direction);
        }
      }
      // a side road on each side gives each way of the priority road one turn across
      assert.equal(added.length, 2, `${drivingSide}: ${JSON.stringify(added.map(rule => rule.movement_id))}`);
      if (split) for (const rule of added) {
        const node = movements.get(rule.movement_id).source_node_id;
        assert.ok(rule.priority_movement_ids.some(id => movements.get(id).source_node_id !== node), "the oncoming is seen at the other node");
      }
    }
  });
}

test("signed turn yields: nothing changes at an all-way stop or where no road has priority", () => {
  const cross = signs => ({ version: 0.6, elements: [node(1, 0, -0.002), node(2, 0, 0, signs), node(3, 0, 0.002),
    node(4, -0.002, 0), node(5, 0.002, 0), way(1, [1, 2, 3], {}), way(2, [4, 2, 5], {})] });
  for (const source of [cross({ highway: "stop", stop: "all" }), cross()]) for (const drivingSide of ["right", "left"])
    assert.deepEqual(importSiteOsm(source, area, { drivingSide }).map, importSiteOsm(source, area, { drivingSide, signedTurnYields: false }).map);
});

// In Britain a junction approach counts as line-placed (a give-way line at the mouth): a piece inside the junction has none.
for (const [place, origin] of [["", null], [" in Britain", { lat: 51.752, lon: -0.34 }]]) test(`a turn whose exit starts behind the short piece between two nodes of one junction starts at the first node${place}`, () => {
  // the road runs south to north with a side road at each of two nodes 1.7 m apart; the western one leaves 11 degrees north
  // of west from the farther node, so its lane starts behind the end of the piece between them
  for (const [drivingSide, east] of origin ? [["left", 1]] : [["left", 1], ["right", -1]]) {
    const source = { version: 0.6, elements: [node(1, -0.002, 0), node(2, 0, 0), node(7, 0.000015, 0), node(3, 0.002, 0),
      node(9, 0.0004, -0.002 * east), node(10, 0, 0.002 * east),
      way(1, [1, 2, 7, 3], {}), way(2, [7, 9], {}), way(3, [2, 10], {})] };
    // the same scene moved to the origin asked for, the longitudes stretched to keep its shape in metres
    if (origin) for (const e of source.elements) if (e.type === "node") Object.assign(e, { lat: e.lat + origin.lat, lon: e.lon / Math.cos(origin.lat * Math.PI / 180) + origin.lon });
    const { map } = importSiteOsm(source, origin ? selectSite(`${origin.lat},${origin.lon}`, 100).area : area, { drivingSide });
    const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
    let turns = 0;
    for (const movement of map.movements) {
      const a = lanes.get(movement.incoming_lane_id), b = lanes.get(movement.outgoing_lane_id);
      if (a.source_way_id !== 1 || b.source_way_id !== 2) continue;
      const [p, q] = a.centerline_m.slice(-2), long = Math.hypot(q[0] - p[0], q[1] - p[1]), to = b.centerline_m[0];
      const ahead = ((to[0] - q[0]) * (q[0] - p[0]) + (to[1] - q[1]) * (q[1] - p[1])) / long;
      assert.ok(ahead > -0.01, `${drivingSide} ${movement.id}: the exit starts ${-ahead} m behind`);
      assert.ok((movement.curve_min_radius_m ?? Infinity) > 0.1, `${drivingSide} ${movement.id}: radius ${movement.curve_min_radius_m}`);
      turns++;
    }
    assert.ok(turns > 0);
  }
});

// Lake Street at Oak Park Avenue: one lane becomes two ("left|") at a node where nothing else meets the road. The added lane had
// no way in, so every vehicle had to turn left at the junction ahead.
for (const drivingSide of ["right", "left"]) test(`a lane added where a road just carries on is fed from the lane beside it (${drivingSide}-hand)`, () => {
  const source = { version: 0.6, elements: [node(1, 0, -0.002), node(2, 0, 0), node(3, 0, 0.002),
    way(1, [1, 2], {}), way(2, [2, 3], { lanes: "3", "lanes:forward": "2", "lanes:backward": "1", "turn:lanes:forward": "left|" })] };
  const { map } = importSiteOsm(source, area, { drivingSide });
  const lanes = (wayId, direction) => map.lanes.filter(row => row.source_way_id === wayId && row.source_direction === direction);
  const [into] = lanes(1, "forward"), out = lanes(2, "forward");
  assert.equal(out.length, 2);
  assert.deepEqual([...into.successors].sort(), out.map(lane => lane.id).sort());
});

// Upper Dagnall Street, St Albans: its two lanes are the importer's inference (no lanes tag), not mapped ones. Nothing is added
// to feed those: the connector there would be tighter than a car turns.
test("a lane count that is only inferred gets no added connector", () => {
  const oneway = { oneway: "yes" };
  const road = (id, nodes, lanes) => ({ type: "way", id, nodes, tags: { highway: "secondary", ...oneway, ...(lanes && { lanes }) } });
  const source = { version: 0.6, elements: [node(1, 0, -0.002), node(2, 0, -0.0005), node(3, 0, 0.0005), node(4, 0, 0.002),
    // way 1 is another class of road, so the count comes from way 3 alone
    { type: "way", id: 1, nodes: [1, 2], tags: { highway: "tertiary", ...oneway, lanes: "1" } }, road(2, [2, 3]), road(3, [3, 4], "2")] };
  const { map } = importSiteOsm(source, area, { inferLanes: true });
  const lanes = wayId => map.lanes.filter(row => row.source_way_id === wayId);
  assert.equal(lanes(2).length, 2);
  assert.equal(lanes(1)[0].successors.length, 1);
});

// A straight road through a four-way junction, west to east, with a minor road up and one down. `before` and `after` are the
// lane tags of the two halves; each movement of a lane reads "<way>:<lane>><way>:<lane>".
function keptCross(before, after, { drivingSide = "right", type, side = {} } = {}) {
  const at = (id, east, north) => node(id, north / 110574, east / 111320);
  const source = { version: 0.6, elements: [at(1, -80, 0), at(2, 0, 0), at(3, 80, 0), at(4, 0, 80), at(5, 0, -80),
    way(1, [1, 2], { oneway: "yes", lanes: "3", ...before }), way(2, [2, 3], { oneway: "yes", lanes: "3", ...after }),
    way(3, [2, 4], { highway: "residential", ...side }), way(4, [5, 2], { highway: "residential", ...side })] };
  const { map, diagnostics } = importSiteOsm(source, area, { drivingSide });
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const name = lane => `${lane.source_way_id}:${lane.source_lane_index}`;
  const open = lane => lane.allowed_types.includes(type ?? "car");
  return { map, diagnostics, types: way => map.lanes.filter(lane => lane.source_way_id === way).map(lane => lane.allowed_types.join("+")),
    moves: from => map.movements.filter(move => lanes.get(move.incoming_lane_id).source_way_id === from && open(lanes.get(move.incoming_lane_id)) &&
      open(lanes.get(move.outgoing_lane_id))).map(move => `${name(lanes.get(move.incoming_lane_id))}>${name(lanes.get(move.outgoing_lane_id))}`).sort() };
}
const inner = { "access:lanes": "no||", "bus:lanes": "designated||" };
const outer = { "access:lanes": "||no", "bus:lanes": "||designated" };

test("a lane the map keeps for buses carries no car or motorcycle, and general lanes pair with general lanes", () => {
  const road = keptCross(inner, inner);
  assert.deepEqual(road.types(1), ["bus", "car+motorcycle", "car+motorcycle"]);
  assert(!road.diagnostics.some(row => row.code === "bus_lane_unplaced"));
  // left from the general lane nearest that side (the map marks no lane for it), right from the outer one, straight on in line
  assert.deepEqual(road.moves(1), ["1:1>2:1", "1:1>3:0", "1:2>2:2", "1:2>4:0"]);
  assert(road.diagnostics.some(row => row.code === "turn_across_bus_lane" && row.way_id === 1));
  // the minor road turning into it takes the first lane it may use
  assert(road.moves(3).includes("3:0>2:1") || road.moves(4).includes("4:0>2:1"));
  assert(![...road.moves(3), ...road.moves(4)].some(move => move.endsWith(">2:0")));
  // the bus stays on its own lane, and two bus lanes keep their order
  assert(keptCross(inner, inner, { type: "bus" }).moves(1).includes("1:0>2:0"));
  const two = { "access:lanes": "no|no|", "bus:lanes": "designated|designated|" };
  const straight = keptCross(two, two, { type: "bus" }).moves(1).filter(move => /^1:\d>2:/.test(move));
  assert.deepEqual(straight, ["1:0>2:0", "1:1>2:1"]);
});

test("a kept lane on the outer side, and on the left of the road in left-hand traffic", () => {
  const road = keptCross(outer, outer);
  assert.deepEqual(road.types(1), ["car+motorcycle", "car+motorcycle", "bus"]);
  assert.deepEqual(road.moves(1), ["1:0>2:0", "1:0>3:0", "1:1>2:1", "1:1>4:0"]);
  const left = keptCross(inner, inner, { drivingSide: "left" });
  assert.deepEqual(left.moves(1).filter(move => /^1:\d>2:/.test(move)), ["1:1>2:1", "1:2>2:2"]);
  assert(left.moves(1).includes("1:1>3:0") && left.moves(1).includes("1:2>4:0"));
});

test("a kept lane that ends or begins at the junction leaves no general lane without a way in or out", () => {
  const straight = road => road.moves(1).filter(move => /^1:\d>2:/.test(move));
  assert.deepEqual(straight(keptCross(inner, {})), ["1:1>2:0", "1:1>2:1", "1:2>2:2"]);
  assert.deepEqual(straight(keptCross({}, inner)), ["1:0>2:1", "1:1>2:2", "1:2>2:2"]);
  assert.deepEqual(straight(keptCross(outer, {}, { drivingSide: "left" })), ["1:0>2:0", "1:1>2:1", "1:1>2:2"]);
});

test("turn:lanes is counted over all lanes as mapped, the kept one among them", () => {
  const marked = keptCross({ ...inner, "turn:lanes": "left|left;through|right" }, inner);
  assert.deepEqual(marked.moves(1), ["1:1>2:1", "1:1>3:0", "1:2>4:0"]);
});

test("reads the other forms of a kept lane, and leaves those it cannot place", () => {
  const types = (tags, side = "right") => keptCross(tags, {}, { drivingSide: side }).types(1);
  assert.deepEqual(types({ "vehicle:lanes": "yes|yes|no", "bus:lanes": "yes|yes|designated" }), ["car+motorcycle", "car+motorcycle", "bus"]);
  assert.deepEqual(types({ "lanes:psv": "1", "busway:left": "lane" }), ["bus", "car+motorcycle", "car+motorcycle"]);
  assert.deepEqual(types({ "lanes:psv": "1", "cycleway:right": "share_busway" }), ["car+motorcycle", "car+motorcycle", "bus"]);
  for (const tags of [{ "lanes:psv": "1" }, { "access:lanes": "no|" }, { "access:lanes": "no|no|no" }]) {
    const road = keptCross(tags, {});
    assert.deepEqual(road.types(1), Array(3).fill("car+motorcycle"));
    assert(road.diagnostics.some(row => row.code === "bus_lane_unplaced" && row.way_id === 1), JSON.stringify(tags));
  }
});

test("a bus road parting from a road leaves every general lane beyond with a way in", () => {
  const at = (id, east, north) => node(id, north / 110574, east / 111320);
  const source = { version: 0.6, elements: [at(1, -80, 0), at(2, 0, 0), at(3, 80, 0), at(4, 40, 17),
    way(1, [1, 2], { oneway: "yes", lanes: "3", ...inner }), way(2, [2, 3], { oneway: "yes", lanes: "3" }),
    way(3, [2, 4], { highway: "busway", oneway: "yes", lanes: "1" })] };
  const { map } = importSiteOsm(source, area);
  const lanes = map.lanes.filter(lane => lane.source_way_id === 1);
  const next = lane => lane.successors.map(id => id.replace(/^osm:(\d+):.*:(\d+)$/, "$1:$2"));
  assert.deepEqual(next(lanes[1]).sort(), ["2:0", "2:1"]);
  assert.deepEqual(next(lanes[2]), ["2:2"]);
  assert(next(lanes[0]).includes("3:0"));
});

test("a turn into a road of several lanes takes one of them, kept lane or not", () => {
  const two = [{ "access:lanes": "no|no|", "bus:lanes": "designated|designated|" },
    { "access:lanes": "|no|no", "bus:lanes": "|designated|designated" }];
  for (const lanes of two) {
    const moves = keptCross(lanes, lanes, { side: { lanes: "6" } }).moves(1);
    for (const way of [3, 4]) assert.equal(moves.filter(move => move.includes(`>${way}:`)).length, 1, moves.join(" "));
  }
});
