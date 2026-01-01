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
    node(1, 0, -0.002), node(2, 0, 0), node(3, 0, 0.002), node(4, 0.002, 0),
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
  assert.equal(preview.canExport, false);
  assert(preview.diagnostics.some(row => row.code === "turn_calendar_time_required"));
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
    assert(map.yield_rules?.length > 0);
    const byId = new Map(map.lanes.map(row => [row.id, row]));
    const movements = new Map(map.movements.map(row => [row.id, row]));
    for (const rule of map.yield_rules) {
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
  assert(map.signal_groups.some(row => row.source_node_id === 2));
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
    node(1, 0, -0.002), node(2, 0, -0.0004), node(3, 0, 0.0001), node(4, 0, 0.002),
    node(5, -0.002, -0.0007), node(6, 0.002, -0.0007),
    way(1, [1, 2], { bridge: "yes", layer: "1" }), way(2, [2, 3], { tunnel: "yes", layer: "-1" }),
    way(3, [3, 4]), way(4, [5, 6]),
  ] };
  const { map, diagnostics } = importSiteOsm(source, area);
  assert.equal(map.lanes.length, 8);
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
