import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildAnkengRamps } from "./ankeng-ramp-model.mjs";
import { parseFreewayVdInventory } from "./freeway-vd.mjs";
import { createWgs84EnuProjector } from "./geo-enu.mjs";
import { createLaneNetwork } from "./road-map.mjs";
import { compileRoutes, poseAt } from "./route-geometry.mjs";
import { createSimVdObserver } from "./sim-vd.mjs";

const source = new URL("./fixtures/ankeng-vd/", import.meta.url);
const topology = JSON.parse(readFileSync(new URL("field-map-source/osm-topology.json", source), "utf8"));
const inventory = parseFreewayVdInventory(readFileSync(new URL("VD.xml", source), "utf8"));
const project = createWgs84EnuProjector({ lon: 121.5205, lat: 24.9743, elevation_m: 24 });
const receiver = {
  lane_id: "receiver",
  position_m: [-1.5, 3, 20],
  point_upstream(distance_m, extra_right_m) {
    const diagonal = Math.SQRT1_2;
    return [this.position_m[0] + (distance_m + extra_right_m) * diagonal,
      this.position_m[1] + (extra_right_m - distance_m) * diagonal, this.position_m[2]];
  },
};

function build() {
  const ramps = buildAnkengRamps({ topology, inventory, project, receiver });
  const map = {
    topology_version: "connected-3d-v1",
    lanes: [...ramps.lanes, {
      id: receiver.lane_id,
      centerline_m: [receiver.position_m, [-40, 45, 20]],
      width_m: 3.5,
      road_class: "highway",
      successors: [],
      allowed_types: ["car"],
    }],
    movements: [], stop_lines: [], signal_groups: [], merge_zones: ramps.mergeZones,
  };
  return { ...ramps, map };
}

test("routes each observed approach lane through the mapped common connector to the receiver", () => {
  const { lanes, routes, map, mergeZones, diagnostics } = build();
  const network = createLaneNetwork(map);
  assert.equal(routes.length, 3);
  const paths = routes.map(route => network.findRoute(route.start_lane_id, receiver.lane_id, "car"));
  assert(paths.every(path => path.length === 3 && path.at(-1) === receiver.lane_id));
  assert.equal(paths[0][1], paths[2][1], "WS joins the right ES lane from the right");
  assert.notEqual(paths[1][1], paths[2][1], "left ES reaches the left connector lane");
  assert.deepEqual(mergeZones.map(zone => zone.target_lane_id), [paths[0][1], receiver.lane_id]);
  assert.deepEqual(new Set(mergeZones[0].approach_lane_ids), new Set([paths[0][0], paths[2][0]]));
  assert.deepEqual(new Set(mergeZones[1].approach_lane_ids), new Set([paths[1][1], paths[2][1]]));
  for (const lane of lanes) {
    const next = map.lanes.find(candidate => candidate.id === lane.successors[0]);
    assert.deepEqual(lane.centerline_m.at(-1), next.centerline_m[0]);
    assert(lane.centerline_m.every(point => point[2] === receiver.position_m[2]));
  }
  assert.deepEqual(diagnostics.connector.way_ids, [200015407]);
  assert(diagnostics.connector.length_m > 310 && diagnostics.connector.length_m < 340);
  assert.deepEqual(diagnostics.approaches.map(approach => approach.way_ids), [
    [106304895, 106304960], [106304952, 106304944, 106304878],
  ]);
  assert(diagnostics.approaches.every(approach => approach.detector_along_m > 6 && approach.detector_along_m < 9));
});

test("registers a valid directed detector crossing on each source lane", () => {
  const { detectorBindings, diagnostics, map, routes } = build();
  assert.deepEqual(detectorBindings.map(row => [row.id, row.lanes.map(lane => lane.id)]), [
    ["ramp-ws", ["0"]], ["ramp-es", ["0", "1"]],
  ]);
  for (const route of routes) {
    const binding = detectorBindings.find(row => row.id === route.detector_id);
    assert.equal(binding.lanes.find(lane => lane.id === route.lane_id).lane_id, route.start_lane_id);
  }
  assert(diagnostics.approaches.every(approach => approach.detector_offset_m < 4));
  const observer = createSimVdObserver({ manifest: { step_ns: 1e9, duration_ticks: 60 }, map }, detectorBindings);
  const agents = delta => detectorBindings.flatMap(binding => binding.lanes.map(lane => {
    const [a, b] = lane.line_m;
    const [dx, dy] = lane.direction_xy;
    return {
      id: lane.lane_id, lane_id: lane.lane_id, type: "car", valid: true,
      position_m: [(a[0] + b[0]) / 2 + dx * delta, (a[1] + b[1]) / 2 + dy * delta, a[2]],
      yaw_rad: Math.atan2(dy, dx), length_m: 4, velocity_mps: [5 * dx, 5 * dy, 0],
    };
  }));
  observer.step({ tick: 0, time_ns: 0, agents: agents(-4) });
  observer.step({ tick: 1, time_ns: 1e9, agents: agents(1) });
  for (let tick = 2; tick <= 60; tick++) observer.step({ tick, time_ns: tick * 1e9, agents: [] });
  const [bin] = observer.result();
  assert.deepEqual(bin.detectors.map(row => row.lanes.map(lane => lane.volume)), [[1], [1, 1]]);
});

test("cars held upstream of the WS and ES confluence have separated footprints", () => {
  const { map, mergeZones } = build();
  const { approach_lane_ids, hold_distance_m } = mergeZones.find(zone => zone.target_lane_id !== receiver.lane_id);
  const routeFor = compileRoutes(map);
  const halfLength = 4.5 / 2;
  const halfWidth = 1.85 / 2;
  const [west, east] = approach_lane_ids.map(laneId => {
    const route = routeFor([laneId]);
    return poseAt(route, route.length - hold_distance_m - halfLength, 0);
  });
  const [westX, westY] = west.position_m;
  const [eastX, eastY] = east.position_m;
  const lateralSeparation = Math.abs((eastY - westY) * Math.cos(west.yaw_rad) -
    (eastX - westX) * Math.sin(west.yaw_rad));
  const angle = east.yaw_rad - west.yaw_rad;
  const eastExtent = Math.abs(Math.sin(angle)) * halfLength + Math.abs(Math.cos(angle)) * halfWidth;
  assert(lateralSeparation > halfWidth + eastExtent, "WS and ES each need room to hold a car at the guard");
});

test("rejects an inventoried detector far from its corresponding ramp", () => {
  const moved = inventory.map(row => row.id.includes("31-I-WS") ? { ...row, position_lat: row.position_lat + 0.01 } : row);
  assert.throws(() => buildAnkengRamps({ topology, inventory: moved, project, receiver }), /outside the horizontal registration radius/);
});
