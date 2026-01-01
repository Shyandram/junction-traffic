import assert from "node:assert/strict";
import test from "node:test";

import { CorridorWorld } from "./corridor-world.mjs";
import { importLanelet2 } from "./import-lanelet2.mjs";
import { createLaneNetwork } from "./road-map.mjs";

const origin = { lat: 25, lon: 121, elevation_m: 12 };
const nodes = [
  [1, 25.00002, 120.9997, 12], [2, 24.99998, 120.9997, 12],
  [3, 25.00002, 121, 12], [4, 24.99998, 121, 12],
  [5, 25.00002, 121.0003, 12], [6, 24.99998, 121.0003, 12],
  [7, 24.9997, 120.99998, 18], [8, 24.9997, 121.00002, 18],
  [9, 25.0003, 120.99998, 18], [10, 25.0003, 121.00002, 18],
  [11, 25.00002, 120.99985, 12],
];
const ways = [[100, 1, 11, 3], [101, 4, 2], [102, 3, 5], [103, 4, 6], [104, 7, 9], [105, 8, 10]];
const tagsXml = tags => Object.entries(tags).map(([key, value]) => `<tag k="${key}" v="${value}"/>`).join("");
const nodeXml = ([id, lat, lon, ele]) => `<node id="${id}" lat="${lat}" lon="${lon}">${ele === undefined ? "" : tagsXml({ ele })}</node>`;
const wayXml = ([id, ...pointIds]) => `<way id="${id}">${pointIds.map(node => `<nd ref="${node}"/>`).join("")}</way>`;

function laneXml(id, left, right, tags = {}, extra = "") {
  return `<relation id="${id}"><member type="way" ref="${left}" role="left"/><member type="way" ref="${right}" role="right"/>${extra}${tagsXml({ type: "lanelet", subtype: "road", ...tags })}</relation>`;
}

function fixture({ points = nodes, lines = ways, lanes = [laneXml(20, 100, 101), laneXml(21, 102, 103), laneXml(22, 104, 105, { bridge: "yes" })], other = "" } = {}) {
  return `<osm version="0.6">${points.map(nodeXml).join("")}${lines.map(wayXml).join("")}${lanes.join("")}${other}</osm>`;
}

function parallelMarking(mark, { reverse = false, duplicateBoundary = false, opposing = false, explicit = false } = {}) {
  const points = [[1, 25.000032, 121, 12], [2, 25.000032, 121.0018, 12], [3, 25, 121, 12], [4, 25, 121.0018, 12],
    [5, 24.999968, 121, 12], [6, 24.999968, 121.0018, 12], [7, 25.000016, 121, 12], [8, 25.000018, 121.0009, 12],
    [9, 25.000016, 121.0018, 12]];
  const lines = [[100, 1, 2], [101, ...(reverse ? [4, 3] : [3, 4])], [102, 5, 6], [103, 3, 4], [104, 7, 8, 9]];
  const shared = duplicateBoundary ? 103 : 101;
  const center = explicit ? '<member type="way" ref="104" role="centerline"/>' : "";
  const lanes = [laneXml(20, 100, 101, {}, center), opposing ? laneXml(21, 102, shared) : laneXml(21, shared, 102)];
  return fixture({ points, lines, lanes }).replace('<way id="101">', `<way id="101">${tagsXml(mark)}`);
}

const transferPairs = map => map.lane_change_zones.map(zone => [zone.source_lane_id, zone.target_lane_id]);

test("derives only same-direction changes across a shared Lanelet2 boundary", () => {
  const marking = { type: "line_thin", subtype: "dashed" };
  const xml = parallelMarking(marking);
  assert.equal(importLanelet2(xml, { origin }).map.lane_change_zones, undefined);
  const { map } = importLanelet2(xml, { origin, derive_lane_changes: true });
  assert.deepEqual(transferPairs(map), [["20", "21"], ["21", "20"]]);
  assert.equal(map.lane_change_zones[0].source_road_marking.way_id, "101");
  assert.deepEqual(map.lanes.map(lane => lane.successors), [[], []]);
  for (const options of [{ duplicateBoundary: true }, { opposing: true }]) {
    assert.equal(importLanelet2(parallelMarking(marking, options), { origin, derive_lane_changes: true }).map.lane_change_zones.length, 0);
  }
});

test("interprets mixed paint and explicit directional override in the original way direction", () => {
  const paint = { type: "line_thick", subtype: "dashed_solid" };
  const read = (marking, reverse) => transferPairs(importLanelet2(parallelMarking(marking, { reverse }),
    { origin, derive_lane_changes: true }).map);
  assert.deepEqual(read(paint, false), [["20", "21"]]);
  assert.deepEqual(read(paint, true), [["21", "20"]]);
  const override = { ...paint, "lane_change:left": "yes", "lane_change:right": "no" };
  assert.deepEqual(read(override, false), [["21", "20"]]);
  assert.deepEqual(read(override, true), [["20", "21"]]);
  assert.deepEqual(read({ ...paint, lane_change: "no" }, false), []);
});

test("keeps construction, dividers and ambiguous overrides closed with an import diagnostic", () => {
  for (const tags of [{ temporary: "yes" }, { color: "yellow" }, { "lane_change:left": "yes" },
    { "lane_change:conditional": "yes @ (Mo-Fr)" }, { type: "curbstone", subtype: "low", lane_change: "yes" }]) {
    const xml = parallelMarking({ type: "line_thin", subtype: "dashed", ...tags });
    const { map, diagnostics } = importLanelet2(xml, { origin, derive_lane_changes: true });
    assert.equal(map.lane_change_zones.length, 0);
    assert(diagnostics.some(row => row.code === "lanelet2_lane_change_marking_unresolved" && row.way_id === "101"));
  }
  const solid = importLanelet2(parallelMarking({ type: "line_thin", subtype: "solid" }), { origin, derive_lane_changes: true });
  assert.equal(solid.map.lane_change_zones.length, 0);
});

test("curved neighbor stations retain unequal arc lengths while an authored centerline stays in place", () => {
  const points = [];
  const lines = [3.6, 0, -3.6].map((offset, side) => [100 + side, ...Array.from({ length: 25 }, (_, index) => {
    const id = 1 + 30 * side + index;
    const angle = index * 5 / 180;
    const x = (180 - offset) * Math.sin(angle), y = 180 - (180 - offset) * Math.cos(angle);
    points.push([id, 25 + y / 110775, 121 + x / 100950, 12]);
    return id;
  })]);
  const mark = { type: "line_thin", subtype: "dashed_solid" };
  const xml = fixture({ points, lines, lanes: [laneXml(20, 100, 101), laneXml(21, 101, 102)] })
    .replace('<way id="101">', `<way id="101">${tagsXml(mark)}`);
  const curved = importLanelet2(xml, { origin, derive_lane_changes: true });
  assert.deepEqual(transferPairs(curved.map), [["20", "21"]]);
  const [zone] = curved.map.lane_change_zones;
  assert(zone.station_pairs_m.length > 20);
  assert(zone.target_s_m[1] - zone.source_s_m[1] > 1);
  const authored = importLanelet2(parallelMarking(mark, { explicit: true }), { origin, derive_lane_changes: true });
  assert.deepEqual(transferPairs(authored.map), [["20", "21"]]);
  assert.equal(authored.map.lanes[0].source.centerline_way_id, "104");
  assert.equal(authored.map.lane_change_zones[0].station_pairs_m.length, 3);
});

test("the paired Lanelet2 demo moves only the allowed vehicle within the marked lanelet", async () => {
  const { compareMarkings } = await import("./corridor-marking-demo.mjs");
  const { cases } = compareMarkings("lanelet2");
  assert.deepEqual(Object.values(cases).map(row => row.completed), [2, 2, 2]);
  assert.deepEqual(cases.broken.transfers.map(row => row.agent_id), ["inner-car", "outer-car"]);
  assert.deepEqual(cases.solid.transfers, []);
  assert.deepEqual(cases["one-way"].transfers.map(row => row.agent_id), ["outer-car"]);
  assert.deepEqual(cases["one-way"].lane_change_zones.map(row => row.source_road_marking.way_id), ["111"]);
  const reversed = compareMarkings("lanelet2", { reverseBoundary: true });
  assert.deepEqual(reversed.cases["one-way"].transfers.map(row => row.agent_id), ["inner-car"]);
});

test("normalizes opposite boundary order and shares only directed endpoint pairs across stacked roads", () => {
  const { map, diagnostics } = importLanelet2(fixture(), { origin });
  const [west, east, bridge] = map.lanes;
  assert.deepEqual(map.coordinate_frame, { axes: "ENU", origin, projection: "WGS84-ECEF-ENU" });
  assert.equal(map.import_metadata.controls_resolved, true);
  assert(!diagnostics.some(item => item.severity === "blocking"));
  assert.deepEqual(map.lanes.map(lane => lane.id), ["20", "21", "22"]);
  assert.deepEqual(west.source.boundary_way_ids, { left: "100", right: "101" });
  assert.deepEqual(west.source.boundary_node_ids, { left: ["1", "11", "3"], right: ["2", "4"] });
  assert.equal(west.centerline_m.length, 3);
  assert(west.right_boundary_m[0][0] < west.right_boundary_m.at(-1)[0]);
  assert(west.left_boundary_m[0][1] > west.right_boundary_m[0][1]);
  assert.deepEqual(west.centerline_m.at(-1), east.centerline_m[0]);
  assert.deepEqual(west.successors, ["21"]);
  assert.deepEqual(east.successors, []);
  assert.deepEqual(bridge.successors, []);
  assert.equal(bridge.road_class, "bridge");
  for (const position of bridge.centerline_m) assert(Math.abs(position[2] - 6) < 0.001);
  assert(Math.abs(west.centerline_m[0][0] + 30.285) < 0.02);
  const road = createLaneNetwork(map);
  assert.deepEqual(road.findRoute("20", "21", "motorcycle"), ["20", "21"]);
  assert.equal(road.findRoute("20", "22", "car"), null);

  const scenario = {
    manifest: { schema_version: "0.1", scenario_id: "lanelet-check", site_id: "synthetic", coordinate_frame: map.coordinate_frame,
      step_ns: 100_000_000, duration_ticks: 500, closed_loop: { model: "lane-following-v1" } },
    map, arrivals: [{ id: "below", type: "car", tick: 1, start_lane_id: "20", end_lane_id: "21", desired_mps: 7 },
      { id: "above", type: "motorcycle", tick: 1, start_lane_id: "22", end_lane_id: "22", desired_mps: 8 }],
  };
  const world = new CorridorWorld();
  world.reset(scenario);
  const completed = new Set();
  let result;
  do {
    result = world.step();
    for (const event of result.events) if (event.type === "despawn") completed.add(event.agent_id);
  } while (!result.done);
  assert.deepEqual(completed, new Set(["below", "above"]));
});

test("preserves the default origin deterministically and does not join different node IDs at coincident coordinates", () => {
  const points = [...nodes, [15, 25.00002, 121, 12], [16, 24.99998, 121, 12]];
  const lines = ways.map(way => way[0] === 102 ? [102, 15, 5] : way[0] === 103 ? [103, 16, 6] : way);
  const normal = importLanelet2(fixture({ points, lines }));
  const reversed = importLanelet2(fixture({ points: [...points].reverse(), lines: [...lines].reverse() }));
  assert.deepEqual(normal, reversed);
  assert.deepEqual(normal.map.lanes[0].successors, []);
  assert.deepEqual(normal.map.coordinate_frame.origin, { lat: nodes[0][1], lon: nodes[0][2], elevation_m: 12 });
});

test("uses explicit Lanelet2 vehicle group and per-participant access without broadening access", () => {
  const lanes = [laneXml(20, 100, 101, { "participant:vehicle": "yes" }),
    laneXml(21, 102, 103, { "participant:vehicle:motorcycle": "yes" }),
    laneXml(22, 104, 105, { "participant:pedestrian": "yes" })];
  const { map } = importLanelet2(fixture({ lanes }), { origin });
  assert.deepEqual(map.lanes.map(lane => lane.allowed_types), [["car", "motorcycle"], ["motorcycle"], []]);
  assert.equal(createLaneNetwork(map).findRoute("20", "21", "car"), null);
  assert.throws(() => importLanelet2(fixture({ lanes: [laneXml(20, 100, 101, {
    "participant:vehicle": "yes", "participant:vehicle:motorcycle": "no",
  })] })), /overlapping participant/i);
});

test("imports a directed bicycle lane into a runnable mixed route without granting motor access", () => {
  const lanes = [laneXml(20, 100, 101, { "participant:bicycle": "yes", "participant:vehicle": "yes" }),
    laneXml(21, 102, 103, { subtype: "bicycle_lane" })];
  const { map } = importLanelet2(fixture({ lanes }), { origin });
  assert.deepEqual(map.lanes.map(row => row.allowed_types), [["car", "motorcycle", "bicycle"], ["bicycle"]]);
  const network = createLaneNetwork(map);
  assert.equal(network.findRoute("20", "21", "car"), null);
  assert.deepEqual(network.findRoute("20", "21", "bicycle"), ["20", "21"]);
  const world = new CorridorWorld();
  world.reset({ manifest: { schema_version: "0.1", scenario_id: "bike-import", site_id: "synthetic", coordinate_frame: map.coordinate_frame,
    step_ns: 100_000_000, duration_ticks: 250, closed_loop: { model: "lane-following-v1" } }, map,
  arrivals: [{ id: "bike", type: "bicycle", tick: 1, start_lane_id: "20", end_lane_id: "21", desired_mps: 5 }] });
  const first = world.step().observation.agents[0];
  assert.equal(first.type, "bicycle");
  assert.equal(first.length_m, 1.8);
  assert.equal(first.height_m, 1.7);
  assert(Array.from({ length: 249 }, () => world.step()).some(frame => frame.events.some(row => row.type === "despawn" && row.agent_id === "bike")));
});

test("retains bicycle exclusions and diagnoses a two-way lane it cannot convert to two directed lanes", () => {
  const denied = laneXml(20, 100, 101, { subtype: "bicycle_lane", "participant:bicycle": "no" });
  assert.deepEqual(importLanelet2(fixture({ lanes: [denied] }), { origin }).map.lanes[0].allowed_types, []);
  const bidirectional = laneXml(20, 100, 101, { subtype: "bicycle_lane", "one_way:bicycle": "no" });
  const { map, diagnostics } = importLanelet2(fixture({ lanes: [bidirectional] }), { origin });
  assert.equal(map.import_metadata.controls_resolved, false);
  assert(diagnostics.some(row => row.code === "lanelet2_unsupported_bidirectional"));
});

test("blocks an unsupported regulatory reference and bidirectional motor traffic while retaining source geometry", () => {
  const regulated = laneXml(20, 100, 101, {}, '<member type="relation" ref="40" role="regulatory_element"/>');
  const bidirectional = laneXml(21, 102, 103, { one_way: "no" });
  const other = `<relation id="40">${tagsXml({ type: "regulatory_element", subtype: "traffic_light" })}</relation>`;
  const { map, diagnostics } = importLanelet2(fixture({ lanes: [regulated, bidirectional], other }), { origin });
  assert.equal(map.import_metadata.controls_resolved, false);
  assert.deepEqual(map.lanes.map(lane => lane.allowed_types), [[], []]);
  assert.equal(map.lanes[0].source.regulatory_element_ids[0], "40");
  assert(diagnostics.some(diagnostic => diagnostic.code === "lanelet2_unsupported_regulatory_element" && diagnostic.severity === "blocking"));
  assert(diagnostics.some(diagnostic => diagnostic.code === "lanelet2_unsupported_bidirectional" && diagnostic.severity === "blocking"));
  assert.throws(() => importLanelet2(fixture({ lanes: [regulated] })), /missing regulatory element 40/i);
});

test("reports default elevation and blocks ambiguous missing elevations for mapped structures", () => {
  const points = nodes.map(node => node.slice(0, 3));
  const output = importLanelet2(fixture({ points, lanes: [laneXml(20, 100, 101)] }), { origin });
  assert(output.diagnostics.some(diagnostic => diagnostic.code === "lanelet2_elevation_defaulted" && diagnostic.severity === "warning"));
  assert(Math.abs(output.map.lanes[0].centerline_m[0][2]) < 0.001);
  const layered = importLanelet2(fixture({ points }), { origin });
  assert.equal(layered.map.import_metadata.controls_resolved, false);
  assert(layered.diagnostics.some(diagnostic => diagnostic.code === "lanelet2_unknown_structure_elevation"));
});

test("rejects broken references and crossed boundaries before publishing geometry", () => {
  assert.throws(() => importLanelet2(fixture({ lines: ways.slice(1) })), /missing left way 100/i);
  assert.throws(() => importLanelet2(fixture({ lines: [[100, 1, 4], [101, 2, 3]], lanes: [laneXml(20, 100, 101)] })), /boundary alignment/i);
  assert.throws(() => importLanelet2(fixture({ points: [...nodes, nodes[0]] })), /duplicate node ID 1/i);
  assert.throws(() => importLanelet2(fixture(), { origin: { lat: 95, lon: 121 } }), /origin latitude/i);
});

test("preserves centerline and marking references while keeping imported seam coordinates exact", () => {
  const points = [...nodes, [12, 25, 120.9997, 12], [13, 25.00001, 120.99985, 12], [14, 25, 121, 12],
    [17, 25.00003, 120.99985, 12]];
  const lanes = [laneXml(20, 100, 101, {}, '<member type="way" ref="106" role="centerline"/>'), laneXml(21, 102, 103)];
  const xml = fixture({ points, lanes, lines: [...ways, [106, 14, 13, 12]] })
    .replace('<way id="101">', `<way id="101">${tagsXml({ type: "line_thin", subtype: "dashed" })}`);
  const [before, after] = importLanelet2(xml, { origin }).map.lanes;
  assert.deepEqual(before.centerline_m.at(-1), after.centerline_m[0]);
  assert(Math.abs(before.centerline_m[1][1] - 1.108) < 0.01);
  assert.equal(before.source.centerline_way_id, "106");
  assert.equal(before.source.boundary_tags.right.subtype, "dashed");
  assert.equal(before.source.boundary_reversed.right, true);
  assert.throws(() => importLanelet2(xml.replace('<nd ref="13"/>', '<nd ref="17"/>'), { origin }), /explicit centerline/i);
});
