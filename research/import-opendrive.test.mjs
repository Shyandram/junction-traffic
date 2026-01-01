import assert from "node:assert/strict";
import test from "node:test";

import { CorridorWorld } from "./corridor-world.mjs";
import { importOpenDrive } from "./import-opendrive.mjs";
import { createLaneNetwork } from "./road-map.mjs";

const width = (a = 3, b = 0, c = 0, d = 0) => `<width sOffset="0" a="${a}" b="${b}" c="${c}" d="${d}"/>`;
const shift = (name, a, b = 0, c = 0, d = 0) => `<${name} s="0" a="${a}" b="${b}" c="${c}" d="${d}"/>`;
const mark = (start, type, permission, color = "white") =>
  `<roadMark sOffset="${start}" type="${type}" color="${color}"${permission === undefined ? "" : ` laneChange="${permission}"`}/>`;

function lane(id, predecessor, successor, extra = "", direction = "") {
  const before = predecessor ? `<predecessor id="${predecessor}"/>` : "";
  const after = successor ? `<successor id="${successor}"/>` : "";
  const connected = before || after ? `<link>${before}${after}</link>` : "";
  return `<lane id="${id}" type="driving"${direction}>${connected}${width()}${extra}</lane>`;
}

function section(s, right, left = "", center = "") {
  return `<laneSection s="${s}">${left ? `<left>${left}</left>` : ""}` +
    `<center><lane id="0" type="none">${center}</lane></center><right>${right}</right></laneSection>`;
}

function road(id, { x = 0, y = 0, hdg = 0, length = 20, geometry = "<line/>", elevations = "", offset = "",
  sections = section(0, lane(-1)), connections = "", objects = "", signals = "", rule = "RHT" } = {}) {
  const profile = elevations ? `<elevationProfile>${elevations}</elevationProfile>` : "";
  return `<road id="${id}" length="${length}" junction="-1" rule="${rule}">${connections}` +
    `<planView><geometry s="0" x="${x}" y="${y}" hdg="${hdg}" length="${length}">${geometry}</geometry></planView>` +
    `${profile}<lanes>${offset}${sections}</lanes>${objects}${signals}</road>`;
}

function document(roads, extra = "") {
  return `<?xml version="1.0"?><OpenDRIVE><header revMajor="1" revMinor="8"/>${roads}${extra}</OpenDRIVE>`;
}

function bridgeCorridor() {
  const ramp = road("ramp", {
    elevations: shift("elevation", 0, 0.1, 0.004, 0.0003), offset: shift("laneOffset", 0.5, 0.025),
    sections: section(0, lane(-1, null, -1), lane(1, null, 1)) + section(10, lane(-1, -1, -1), lane(1, 1, 1)),
    connections: '<link><successor elementType="road" elementId="bridge" contactPoint="start"/></link>',
  });
  const bridge = road("bridge", {
    x: 20, elevations: shift("elevation", 6), offset: shift("laneOffset", 1),
    sections: section(0, lane(-1, -1), lane(1, 1)),
    connections: '<link><predecessor elementType="road" elementId="ramp" contactPoint="end"/></link>',
    objects: '<objects><bridge id="deck" s="0" length="20"/></objects>',
  });
  const lower = road("underpass", {
    x: 30, y: -10, hdg: Math.PI / 2, elevations: shift("elevation", -2),
    objects: '<objects><tunnel id="under" s="0" length="20"/></objects>',
  });
  return document(ramp + bridge + lower);
}

function sourceLane(map, roadId, sectionIndex, id) {
  return map.lanes.find(({ source }) => source.road_id === roadId && source.section_index === sectionIndex && source.lane_id === id);
}

function close(value, expected) {
  assert(Math.abs(value - expected) < 1e-9, `Expected ${value} near ${expected}`);
}

function markingMap(boundary, { length = 200, roadDirection = "RHT", innerDirection = "", geometry = "<line/>" } = {}) {
  return document(road("marked", { length, geometry, rule: roadDirection,
    sections: section(0, lane(-1, null, null, boundary, innerDirection) + lane(-2), lane(1), mark(0, "broken", "both")) }));
}

function zoning(map) {
  return map.lane_change_zones.map(row => [row.source_lane_id, row.target_lane_id, row.source_s_m, row.target_s_m]);
}

test("derives only same-direction permissions and keeps the unpainted prefix and solid intervals closed", () => {
  const xml = markingMap(mark(10, "broken") + mark(35, "broken", "both") + mark(70, "solid") +
    mark(90, "broken solid") + mark(125, "solid broken", "increase") + mark(170, "broken", "none"));
  assert.equal(importOpenDrive(xml).map.lane_change_zones, undefined);
  const { map } = importOpenDrive(xml, { derive_lane_changes: true, sample_step_m: 7 });
  const a = "xodr:marked:0:-1", b = "xodr:marked:0:-2";
  assert.deepEqual(zoning(map), [
    [a, b, [10, 70], [10, 70]], [a, b, [90, 125], [90, 125]],
    [b, a, [10, 70], [10, 70]], [b, a, [125, 170], [125, 170]],
  ]);
  assert.equal(map.lane_change_zones[0].source_road_marking.lane_id, -1);
  assert.deepEqual(map.lane_change_zones[0].source_road_marking.road_s_m, [10, 70]);
  assert.equal(sourceLane(map, "marked", 0, -1).source.road_marks[0].s_offset_m, 10);
});

test("lane ID increase is independent of travel direction and never crosses opposite traffic", () => {
  const xml = markingMap(mark(0, "solid") + mark(20, "broken", "increase") + mark(80, "solid"), { length: 120, roadDirection: "LHT" });
  const { map } = importOpenDrive(xml, { derive_lane_changes: true });
  assert.deepEqual(zoning(map), [["xodr:marked:0:-2", "xodr:marked:0:-1", [40, 100], [40, 100]]]);
  const opposing = importOpenDrive(markingMap(mark(0, "broken", "both"), { innerDirection: ' direction="reversed"' }),
    { derive_lane_changes: true });
  assert.equal(opposing.map.lane_change_zones.length, 0);
});

test("a double solid and a contradictory stripe never grant permission", () => {
  const xml = markingMap(mark(0, "solid solid", "both", "yellow") + mark(70, "broken solid", "increase") +
    mark(140, "broken", "both", "orange"));
  const { map, diagnostics } = importOpenDrive(xml, { derive_lane_changes: true });
  assert.equal(map.lane_change_zones.length, 0);
  assert(diagnostics.some(row => row.code === "lane_change_marking_conflict"));
  assert(diagnostics.some(row => row.code === "lane_change_marking_unresolved"));
});

test("marking permission still excludes an at-grade crossing and a detailed no-passing rule", () => {
  const xml = markingMap(mark(25, "broken") + mark(175, "solid"));
  const cross = z => road("cross", { length: 26, x: 85, y: -14, hdg: Math.PI / 2, elevations: shift("elevation", z) });
  const withCross = z => importOpenDrive(xml.replace("</OpenDRIVE>", `${cross(z)}</OpenDRIVE>`), { derive_lane_changes: true });
  const atGrade = withCross(0);
  assert.equal(atGrade.map.lane_change_zones.length, 0);
  assert(atGrade.diagnostics.some(row => row.code === "lane_change_geometry_unsupported"));
  assert.equal(withCross(6).map.lane_change_zones.length, 2);
  const restricted = markingMap(`<roadMark sOffset="0" type="broken" color="white" laneChange="both">
    <type name="broken" width="0.12"><line length="3" space="3" sOffset="0" tOffset="0" rule="no passing"/></type></roadMark>`);
  assert.equal(importOpenDrive(restricted, { derive_lane_changes: true }).map.lane_change_zones.length, 0);
});

test("curved marking intervals retain distinct arc-length stations and run through CorridorWorld", () => {
  const xml = markingMap(mark(20, "broken", "both") + mark(170, "solid"), { geometry: '<arc curvature="0.006"/>' });
  const { map } = importOpenDrive(xml, { derive_lane_changes: true });
  assert.equal(map.lane_change_zones.length, 2);
  const [zone] = map.lane_change_zones;
  assert(zone.station_pairs_m.length > 2);
  assert.notEqual(zone.source_s_m[0], zone.target_s_m[0]);
  const simulation = new CorridorWorld();
  assert.doesNotThrow(() => simulation.reset({ map, manifest: { schema_version: "0.1", scenario_id: "arc-marks", site_id: "test",
    coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 1, closed_loop: { model: "lane-following-v1" } }, arrivals: [] }));
});

test("a middle lane with two legal directions can use the reachable alternative when one target is closed", () => {
  const xml = document(road("three", { length: 160,
    sections: section(0, lane(-1, null, null, mark(0, "broken")) + lane(-2, null, null, mark(0, "broken")) + lane(-3)) }));
  const { map } = importOpenDrive(xml, { derive_lane_changes: true });
  const laneIds = [-1, -2, -3].map(id => sourceLane(map, "three", 0, id).id);
  const [closed, center, open] = laneIds;
  map.destination_groups = [{ id: "exit", lane_ids: laneIds }];
  const simulation = new CorridorWorld();
  simulation.reset({ map, manifest: { schema_version: "0.1", scenario_id: "three-marks", site_id: "test",
    coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 250, closed_loop: { model: "lane-following-v1" } },
  closures: [{ lane_id: closed, tick: 0, until_tick: 251 }], arrivals: [{ id: "car", type: "car", tick: 1,
    start_lane_id: center, end_lane_id: center, destination_group_id: "exit", desired_mps: 8, entry_speed_mps: 8, entry_front_s_m: 75 }] });
  let result;
  const events = [];
  do {
    result = simulation.step();
    events.push(...result.events);
  } while (!result.done);
  assert.equal(events.find(event => event.type === "lane_change_end")?.target_lane_id, open);
  assert.equal(events.find(event => event.type === "despawn")?.end_lane_id, open);
});

test("the same two trips obey the imported broken, solid and mixed markings", async () => {
  const { compareOpenDriveMarkings } = await import("./corridor-marking-demo.mjs");
  const { cases } = compareOpenDriveMarkings();
  assert.deepEqual(Object.values(cases).map(row => row.completed), [2, 2, 2]);
  assert.deepEqual(cases.broken.transfers.map(event => event.agent_id), ["inner-car", "outer-car"]);
  assert.deepEqual(cases.solid.transfers, []);
  assert.deepEqual(cases["one-way"].transfers.map(event => event.agent_id), ["outer-car"]);
  for (const { transfers } of Object.values(cases)) {
    assert(transfers.every(row => row.start_s_m > 30 && row.end_s_m < 110));
  }
});

test("imports lane widths, offsets, cubic elevation and directed connected ramps without joining a lower tunnel", () => {
  const { map, diagnostics } = importOpenDrive(bridgeCorridor(), { sample_step_m: 2 });
  assert.equal(map.topology_version, "connected-3d-v1");
  assert.equal(map.import_metadata.controls_resolved, true);
  assert(!diagnostics.some(row => row.severity === "blocking"));
  const rampStart = sourceLane(map, "ramp", 0, -1);
  const rampEnd = sourceLane(map, "ramp", 1, -1);
  const bridge = sourceLane(map, "bridge", 0, -1);
  const tunnel = sourceLane(map, "underpass", 0, -1);
  const upLeft = sourceLane(map, "bridge", 0, 1);
  const downLeft = sourceLane(map, "ramp", 0, 1);
  assert.deepEqual(rampStart.centerline_m[0], [0, -1, 0]);
  assert.deepEqual(rampStart.left_boundary_m[0], [0, 0.5, 0]);
  assert.deepEqual(rampStart.right_boundary_m[0], [0, -2.5, 0]);
  const [x, y, z] = rampStart.centerline_m.find(point => point[0] === 6);
  close(x, 6);
  close(y, -0.85);
  close(z, 0.8088);
  assert.deepEqual(bridge.centerline_m[0], [20, -0.5, 6]);
  assert.equal(upLeft.centerline_m[0][0], 40);
  assert(bridge.centerline_m.every(point => point[2] === 6));
  assert(tunnel.centerline_m.every(point => point[2] === -2));
  assert.equal(bridge.road_class, "bridge");
  assert.equal(tunnel.road_class, "tunnel");
  const network = createLaneNetwork(map);
  assert.deepEqual(network.findRoute(rampStart.id, bridge.id, "motorcycle"), [rampStart.id, rampEnd.id, bridge.id]);
  assert.equal(network.findRoute(bridge.id, tunnel.id, "car"), null);
  assert(network.findRoute(upLeft.id, downLeft.id, "car"));
  assert.equal(network.findRoute(downLeft.id, upLeft.id, "car"), null);

  const world = new CorridorWorld();
  world.reset({
    map,
    manifest: { schema_version: "0.1", scenario_id: "imported-bridge", site_id: "synthetic-import",
      coordinate_frame: { axes: "ENU", origin: null }, step_ns: 100_000_000, duration_ticks: 200,
      closed_loop: { model: "lane-following-v1" } },
    arrivals: [{ id: "rider", type: "motorcycle", tick: 1, desired_mps: 7, start_lane_id: rampStart.id, end_lane_id: bridge.id }],
  });
  let last;
  let usedBridge = false;
  do {
    last = world.step();
    usedBridge ||= last.observation.agents.some(agent => agent.lane_id === bridge.id && agent.position_m[2] === 6);
  } while (!last.done);
  assert(usedBridge);
  assert.equal(last.observation.agents.length, 0);
});

test("applies arc curvature and LHT driving direction with travel-relative lane boundaries", () => {
  const { map } = importOpenDrive(document(road("arc", {
    length: Math.PI * 5, geometry: '<arc curvature="0.1"/>', sections: section(0, lane(-1), lane(1)), rule: "LHT",
  })));
  const left = sourceLane(map, "arc", 0, 1);
  const right = sourceLane(map, "arc", 0, -1);
  assert.deepEqual(left.centerline_m[0], [0, 1.5, 0]);
  close(left.centerline_m.at(-1)[0], 8.5);
  close(left.centerline_m.at(-1)[1], 10);
  close(right.centerline_m[0][0], 11.5);
  close(right.centerline_m[0][1], 10);
  assert.deepEqual(right.centerline_m.at(-1), [0, -1.5, 0]);
  assert.deepEqual(right.left_boundary_m.at(-1), [0, -3, 0]);
  assert.deepEqual(right.right_boundary_m.at(-1), [0, 0, 0]);
});

test("end-to-end reference links reverse lane signs, and a header offset preserves the joined seam", () => {
  const west = road("west", { sections: section(0, lane(-1, null, 1), lane(1, null, -1)),
    connections: '<link><successor elementType="road" elementId="east" contactPoint="end"/></link>' });
  const east = road("east", { x: 40, hdg: Math.PI, sections: section(0, lane(-1, null, 1), lane(1, null, -1)),
    connections: '<link><successor elementType="road" elementId="west" contactPoint="end"/></link>' });
  const xml = document(west + east).replace('<header revMajor="1" revMinor="8"/>',
    `<header revMajor="1" revMinor="8"><geoReference><![CDATA[+proj=utm +zone=51 +datum=WGS84 +units=m]]></geoReference>` +
    `<offset x="100" y="200" z="50" hdg="${Math.PI / 2}"/></header>`);
  const { map, diagnostics } = importOpenDrive(xml);
  const from = sourceLane(map, "west", 0, -1);
  const to = sourceLane(map, "east", 0, 1);
  assert.deepEqual(createLaneNetwork(map).findRoute(from.id, to.id, "car"), [from.id, to.id]);
  assert.deepEqual(from.centerline_m[0], [101.5, 200, 50]);
  from.centerline_m.at(-1).forEach((coordinate, index) => close(coordinate, to.centerline_m[0][index]));
  assert.equal(map.import_metadata.georeference, "+proj=utm +zone=51 +datum=WGS84 +units=m");
  assert(diagnostics.some(row => row.code === "georeference_not_projected" && row.severity === "warning"));
});

test("preserves lane marking and signal validity annotations and flags unresolved controls", () => {
  const marking = '<roadMark sOffset="0" type="solid" color="white" laneChange="none"/>';
  const signals = '<signals><signal id="light" s="18" t="-2" orientation="+" dynamic="yes" country="TW" type="100">' +
    '<validity fromLane="-1" toLane="-1"/></signal></signals>';
  const { map, diagnostics } = importOpenDrive(document(road("urban", { sections: section(0, lane(-1, null, null, marking)), signals })));
  assert.equal(map.import_metadata.controls_resolved, false);
  assert(diagnostics.some(row => row.code === "unresolved_signals" && row.severity === "blocking"));
  assert.deepEqual(map.stop_lines, []);
  assert.deepEqual(map.signal_groups, []);
  assert.equal(map.lanes[0].source.road_marks[0].type, "solid");
  assert.equal(map.lanes[0].source.road_marks[0].lane_change, "none");
  const signal = map.import_metadata.signals[0];
  assert.equal(signal.road_id, "urban");
  assert.deepEqual(signal.position_m, [18, -2, 0]);
  assert.deepEqual(signal.validity, [{ from_lane_id: -1, to_lane_id: -1 }]);
});

test("source lane rules block unverified actuation, and stand-alone signal coordinates can extend outside the curve footprint", () => {
  const sections = section(0, lane(-1, null, null, '<rule sOffset="0" value="no stopping at any time"/>'));
  const signals = '<signals><signal id="sign" s="5" t="20" orientation="+" dynamic="no" country="TW" type="100"/></signals>';
  const { map, diagnostics } = importOpenDrive(document(road("curve", { sections, signals, geometry: '<arc curvature="0.1"/>' })));
  assert.equal(map.import_metadata.controls_resolved, false);
  assert(diagnostics.some(row => row.code === "unresolved_lane_rules" && row.severity === "blocking"));
  assert.deepEqual(map.lanes[0].source.rules, [{ s_offset_m: 0, value: "no stopping at any time" }]);
  assert(map.import_metadata.signals[0].position_m.every(Number.isFinite));
});

test("rejects geometry, junctions and links outside the supported, unambiguous subset", () => {
  assert.throws(() => importOpenDrive(document(road("spiral", { geometry: '<spiral curvStart="0" curvEnd="0.1"/>' }))), /geometry.*spiral/i);
  assert.throws(() => importOpenDrive(document(road("junction"), '<junction name="crossing" id="1"/>')), /junction/i);
  assert.throws(() => importOpenDrive(bridgeCorridor().replace('x="20"', 'x="20.1"')), /seam/i);
  assert.throws(() => importOpenDrive(bridgeCorridor().replace('elementId="ramp"', 'elementId="missing"')), /road link/i);
  assert.throws(() => importOpenDrive(document(road("narrow").replace(width(), width(3, -4, 0.2)))), /width/i);
  assert.throws(() => importOpenDrive(document(road("banked")).replace("</planView>", '</planView><lateralProfile><shape s="0"/></lateralProfile>')), /lateral/i);
  assert.throws(() => importOpenDrive(document(road("limit")).replace('revMinor="8"', 'revMinor="9"')), /version/i);
});
