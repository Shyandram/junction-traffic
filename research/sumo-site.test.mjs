import assert from "node:assert/strict";
import test from "node:test";
import { parseNet } from "../cosim/sumo-net.mjs";
import { createSumoSiteWeather, exportSumoReplayMap } from "./sumo-site.mjs";
import { compileNativeReplayEnvironment, sumoActorPose } from "./sumo-native-replay.mjs";
import { compileWeather } from "./corridor-weather.mjs";
import { corridorVehicleFootprint } from "./corridor-world.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m;

test("native slope contributes to the vehicle center height and vertical velocity", () => {
  const actor = sumoActorPose(["t0", "lane", 15, 12, 0, 5, 90, 8, 30],
    { request: { id: "t0", type: "car" } }, { lane_id: "lane", start_m: 0 });
  assert(Math.abs(actor.pitch_rad - Math.PI / 6) < 1e-12);
  assert(Math.abs(actor.position_m[2] - (5 - Math.sin(Math.PI / 6) * CAR_LENGTH_M / 2)) < 1e-12); // front z 5, 30° up
  assert(Math.abs(actor.velocity_mps[2] - 4) < 1e-12);
});

test("SUMO replay geometry preserves a split connector, lane permissions, and distinct link signals", () => {
  const xml = `<!--
<connection from-edge="comment" to-edge="unused"/>
-->
<edge id="19" from="west" to="junction">
<lane id="19_0" index="0" allow="passenger motorcycle" width="3.3" speed="12" length="10" shape="0,0,4 10,0,4"/>
</edge>
<edge id="29" from="junction" to="east">
<lane id="29_0" index="0" allow="passenger" width="3.3" speed="12" length="10" shape="20,0,4 30,0,4"/>
</edge>
<edge id="39" from="junction" to="north">
<lane id="39_0" index="0" width="3.3" speed="12" length="10" shape="15,5,4 15,15,4"/>
</edge>
<edge id=":junction_0" function="internal">
<lane id=":junction_0_0" index="0" allow="passenger" speed="12" length="4" shape="10,0,4 14,0,4"/>
</edge>
<edge id=":junction_1" function="internal">
<lane id=":junction_1_0" index="0" allow="passenger" speed="12" length="6" shape="14,0,4 20,0,4"/>
</edge>
<edge id=":junction_2" function="internal">
<lane id=":junction_2_0" index="0" speed="12" length="8" shape="10,0,4 15,5,4"/>
</edge>
<connection from="19" to="29" fromLane="0" toLane="0" via=":junction_0_0" tl="S" linkIndex="0"/>
<connection from="19" to="39" fromLane="0" toLane="0" via=":junction_2_0" tl="S" linkIndex="1"/>
<connection from=":junction_0" to="29" fromLane="0" toLane="0" via=":junction_1_0"/>
<connection from=":junction_1" to="29" fromLane="0" toLane="0"/>
<connection from=":junction_2" to="39" fromLane="0" toLane="0"/>
<tlLogic id="S" type="static" programID="0">
<phase duration="20" state="Gr"/>
</tlLogic>`;
  const { map, locations, signalSnapshot } = exportSumoReplayMap(parseNet(xml),
    new Map([[19, { bridge: "yes", layer: "1" }], [29, { tunnel: "yes", layer: "-1" }]]),
    { axes: "ENU", origin: { lat: 24, lon: 121, elevation_m: 0 } });
  assert.deepEqual(map.lanes[0].successors, ["29_0", "39_0"]);
  assert.equal(map.lanes[0].structure, "bridge");
  assert.equal(map.lanes[1].structure, "tunnel");
  assert.deepEqual(map.lanes.slice(0, 2).map(lane => lane.road_class), ["bridge", "tunnel"]);
  assert.deepEqual(map.lanes[1].allowed_types, ["car"]);
  assert.deepEqual(map.movements[0].path_m, [[10, 0, 4], [14, 0, 4], [20, 0, 4]]);
  assert.equal(locations.get(":junction_1_0").start_m, 4);
  assert.equal(locations.get(":junction_1_0").movement_id, map.movements[0].id);
  const snapshot = signalSnapshot({ tls_by_id: { S: "Gr" } });
  assert.deepEqual(map.signal_groups.map(row => snapshot[row.id].state), ["green", "red"]);
});

test("native weather covers the graded tunnel lane and its internal connector up to the portal", () => {
  const lane = (id, source_way_id, structure, centerline_m) => ({ id, source_way_id, structure, centerline_m, width_m: 4 });
  const map = { lanes: [lane("first", 10, "tunnel", [[0, 0, -6], [10, 0, -5]]),
    lane("second", 20, "tunnel", [[12, 0, -5], [20, 0, -5]]), lane("above", 30, "bridge", [[0, 0, 2], [20, 0, 2]]),
    lane("road", 40, undefined, [[22, 0, -5], [30, 0, -5]])], movements: [
    { id: "inside", incoming_lane_id: "first", outgoing_lane_id: "second", path_m: [[10, 0, -5], [12, 0, -5]] },
    { id: "portal", incoming_lane_id: "second", outgoing_lane_id: "road", path_m: [[20, 0, -5], [22, 0, -5]] },
  ] };
  const weather = { ambient: { rain_mm_h: 40, grip_scale: 0.7 } };
  const result = createSumoSiteWeather(map, weather, 5, 10);
  assert.deepEqual(result.shelter.source_way_ids, [10, 20]);
  const nativeWeather = compileWeather(result.weather);
  assert.equal(nativeWeather.conditionsAt([3, 1, -5.7], 10).rain_mm_h, 0);
  assert.equal(nativeWeather.conditionsAt([11, 0, -4], 10).rain_mm_h, 0);
  assert.equal(nativeWeather.conditionsAt([3, 1, 2], 10).rain_mm_h, 40);
  assert.equal(nativeWeather.conditionsAt([21, 0, -4], 10).rain_mm_h, 40);
  assert.equal(nativeWeather.conditionsAt([11, 0, -4], 11).rain_mm_h, 40);
});

test("native observations use the same tick for configured weather, LiDAR, radar and driver visibility", () => {
  const weather = { ambient: { rain_mm_h: 40, visibility_m: 20 } };
  const range_sensors = { sensors: [{ id: "lidar", type: "lidar", position_m: [0, 0, 1], yaw_rad: 0,
    range_m: 50, period_ticks: 2, azimuths_rad: [0] }, { id: "radar", type: "radar", position_m: [0, 0, 1], yaw_rad: 0,
    range_m: 50, period_ticks: 2, rain_attenuation: { frequency_ghz: 77 } }] };
  const driver_visibility = { observers: [{ id: "driver", agent_id: "a", target_ids: ["b"], eye_offset_m: [0.5, 0, 1.2],
    range_m: 30, period_ticks: 2 }] };
  const site = { weather, range_sensors, driver_visibility };
  const observe = compileNativeReplayEnvironment(site, 2, 6);
  const agents = ["a", "b"].map((id, i) => sumoActorPose([id, "lane", 10 + 8 * i, 10 + 8 * i, 0, 0, 90, 3, 0],
    { request: { id, type: "car" } }, { lane_id: "lane", start_m: 0 }));
  const frame = { tick: 2, time_ns: 200_000_000, agents };
  observe(frame);
  assert.equal(frame.weather.ambient.rain_mm_h, 40);
  const [lidar, radar] = frame.range_measurements;
  // The LiDAR at x = 0 sees the rear of "a" (front x 10); compared to 1e-9 m since L is not a binary fraction.
  assert(Math.abs(lidar.points[0].range_m - (10 - CAR_LENGTH_M)) < 1e-9);
  assert.ok(lidar.points[0].intensity > 0 && lidar.points[0].intensity < 1);
  assert.equal(radar.detections.length, 1);
  assert.ok(radar.detections[0].rain_attenuation_db > 0);
  assert.equal(frame.driver_visibility[0].targets[0].target_id, "b");
  assert.equal(frame.driver_visibility[0].tick, 2);
  assert.throws(() => compileNativeReplayEnvironment(site, 3, 6), /sample stride/);
});

test("a phase scheduled solely at the final native tick is available with an unaligned stride", () => {
  const range_sensors = { sensors: [{ id: "final", type: "lidar", position_m: [0, 0, 1], yaw_rad: 0,
    range_m: 50, period_ticks: 8, phase_tick: 7, azimuths_rad: [0] }] };
  const observe = compileNativeReplayEnvironment({ range_sensors }, 3, 7);
  const frame = { tick: 7, time_ns: 700_000_000, agents: [] };
  observe(frame);
  assert.deepEqual(frame.range_measurements, [{ sensor_id: "final", type: "lidar", tick: 7, time_ns: 700_000_000, points: [] }]);
  assert.throws(() => compileNativeReplayEnvironment({ range_sensors }, 3, 8), /sample stride/);
});
