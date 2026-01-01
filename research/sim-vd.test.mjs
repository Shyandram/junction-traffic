import assert from "node:assert/strict";
import test from "node:test";

import { createSimVdObserver } from "./sim-vd.mjs";

const second = 1e9;
const lane = (id, y, z) => ({ id, successors: [], centerline_m: [[-40, y, z], [40, y, z]] });
const scene = {
  manifest: { step_ns: second, duration_ticks: 120 },
  map: { lanes: [lane("lower", 0, 0), lane("upper", 0, 6), lane("side", 4, 0)],
    movements: [], stop_lines: [], signal_groups: [] },
};
const detectorLane = { id: "1", lane_id: "lower", line_m: [[0, -1, 0], [0, 1, 0]], direction_xy: [1, 0] };
const bindings = [{ id: "detector", lanes: [detectorLane] }];

function actor(id, frontX, props = {}) {
  return { id, lane_id: "lower", valid: true, type: "car", position_m: [frontX - 1, 0, 0],
    yaw_rad: 0, length_m: 2, velocity_mps: [10, 0, 0], ...props };
}

const laneRow = bin => bin.detectors[0].lanes[0];

test("attributes a crossing during a tracked lane change by geometry exactly once per detector", () => {
  const street = { ...scene, map: { ...scene.map, lanes: [lane("lower", 0, 0), lane("side", 2, 0)] } };
  const side = { ...detectorLane, id: "2", lane_id: "side", line_m: [[0, 1, 0], [0, 3, 0]] };
  const observer = createSimVdObserver(street, [{ id: "detector", lanes: [detectorLane, side] }]);
  const transfer = { target_lane_id: "side" };
  for (const tick of [0, 1]) {
    const after = tick === 1;
    const at = (id, y0, y1, props = {}) => actor(id, after ? 1 : -1, { position_m: [after ? 0 : -2, after ? y1 : y0, 0], ...props });
    observer.step({ tick, time_ns: tick * second, agents: [
      at("finish", 1, 2, after ? { lane_id: "side" } : { lane_change: transfer }),
      at("during", 0.8, 2, { lane_change: transfer }),
      at("boundary", 0.5, 1.5, { lane_change: transfer }),
      at("jump", 1, 2, after ? { lane_id: "side" } : {}),
    ] });
  }
  assert.deepEqual(observer.passages().map(({ lane_id, agent_id, time_ns }) => [lane_id, agent_id, time_ns]).sort(), [
    ["1", "boundary", second / 2], ["2", "during", second / 2], ["2", "finish", second / 2],
  ]);
  assert.deepEqual(observer.result()[0].detectors[0].lanes.map(row => row.observed_count), [1, 2]);
});

test("uses interpolated passage time and puts an exact minute boundary in the following minute", () => {
  const observer = createSimVdObserver(scene, bindings);
  const at = (tick, agents = []) => observer.step({ tick, time_ns: (20 + tick) * second, agents });
  for (let tick = 0; tick <= 120; tick++) {
    const agents = [];
    if (tick === 58 || tick === 59) agents.push(actor("prior", tick === 58 ? -1 : 1));
    if (tick >= 59 && tick <= 61) agents.push(actor("boundary", tick - 60));
    if (tick === 60 || tick === 61) agents.push(actor("motorcycle", tick === 60 ? -1 : 1, {
      type: "motorcycle", velocity_mps: [tick === 60 ? 15 : 25, 0, 0],
    }));
    at(tick, agents);
  }
  const bins = observer.result();
  assert.deepEqual(bins.map(bin => [bin.minute_index, bin.start_s, bin.end_s, bin.coverage_s, bin.complete]),
    [[0, 0, 60, 60, true], [1, 60, 120, 60, true]]);
  assert.deepEqual(bins.map(bin => [laneRow(bin).volume, laneRow(bin).speed_kph, laneRow(bin).occupancy_pct]),
    [[1, 36, null], [2, 54, null]]);
  assert.equal(laneRow(bins[0]).volume_by_class.car, 1);
  assert.equal(laneRow(bins[1]).volume_by_class.car, 1);
  assert.equal(laneRow(bins[1]).volume_by_class.motorcycle, 1);
  assert.deepEqual(observer.passages().map(row => [row.agent_id, row.detector_id, row.lane_id, row.time_ns]), [
    ["prior", "detector", "1", 58.5 * second],
    ["motorcycle", "detector", "1", 60.5 * second],
    ["boundary", "detector", "1", 60 * second],
  ].toSorted((a, b) => a[3] - b[3]));
  assert.deepEqual(observer.passages({ includeSpeed: true }).map(({ agent_id, speed_mps }) =>
    [agent_id, speed_mps]), [["prior", 10], ["boundary", 10], ["motorcycle", 20]]);
});

test("preserves observed counts without extrapolation while distinguishing gaps from measured zeros", () => {
  const observer = createSimVdObserver(scene, bindings, { duration_s: 125 });
  for (let tick = 0; tick <= 125; tick++) {
    if (tick === 21) continue;
    const agents = [];
    if (tick === 12 || tick === 13) agents.push(actor("observed", tick === 12 ? -1 : 1));
    if (tick === 20 || tick === 22) agents.push(actor("gap", tick === 20 ? -1 : 1));
    observer.step({ tick, time_ns: tick * second, agents });
  }
  const bins = observer.result();
  assert.deepEqual(bins.map(bin => [bin.coverage_s, bin.complete]), [[58, false], [60, true], [5, false]]);
  assert.deepEqual(bins.map(bin => [laneRow(bin).observed_count, laneRow(bin).volume, laneRow(bin).speed_kph]),
    [[1, null, null], [0, 0, null], [0, null, null]]);
  assert.equal(bins[2].end_s, 125);
});

test("counts only valid forward passages in the bound lane, line extent and elevation", () => {
  const secondary = { ...detectorLane, lane_id: "upper", line_m: [[0, -1, 6], [0, 1, 6]] };
  const observer = createSimVdObserver(scene, [...bindings, { id: "bridge", lanes: [secondary] }], { duration_s: 60 });
  for (let tick = 0; tick <= 60; tick++) {
    const frontX = tick === 10 ? -1 : 1;
    const agents = tick === 10 || tick === 11 ? [
      actor("inside", frontX),
      actor("bridge", frontX, { lane_id: "upper", position_m: [frontX - 1, 0, 6] }),
      actor("wrong-lane", frontX, { lane_id: "side" }),
      actor("wrong-layer", frontX, { position_m: [frontX - 1, 0, 6] }),
      actor("outside", frontX, { position_m: [frontX - 1, 1.1, 0] }),
      actor("reverse", -frontX),
      actor("pedestrian", frontX, { type: "pedestrian" }),
    ] : [];
    observer.step({ tick, time_ns: tick * second, agents });
  }
  assert.deepEqual(observer.result()[0].detectors.map(detector => [detector.id, detector.lanes[0].volume]),
    [["detector", 1], ["bridge", 1]]);
});

test("censors coverage in the lane with an explicitly missing vehicle pose", () => {
  const upper = { ...detectorLane, id: "2", lane_id: "upper", line_m: [[0, -1, 6], [0, 1, 6]] };
  const observer = createSimVdObserver(scene, [{ id: "detector", lanes: [detectorLane, upper] }], { duration_s: 60 });
  for (let tick = 0; tick <= 60; tick++) {
    const active = tick >= 10 && tick <= 12;
    const agents = active ? [actor("occluded", tick - 11, { valid: tick !== 11 })] : [];
    observer.step({ tick, time_ns: tick * second, agents });
  }
  assert.deepEqual(observer.result()[0].detectors[0].lanes.map(lane => [lane.coverage_s, lane.complete, lane.volume]),
    [[58, false, null], [60, true, 0]]);
});

test("censors all lanes for unassigned vehicles and localizes a missing assignment when possible", () => {
  const upper = { ...detectorLane, id: "2", lane_id: "upper", line_m: [[0, -1, 6], [0, 1, 6]] };
  const observer = createSimVdObserver(scene, [{ id: "detector", lanes: [detectorLane, upper] }], { duration_s: 60 });
  const samples = new Map([
    [10, actor("unknown-valid", -2, { lane_id: undefined })],
    [20, actor("unknown-invalid", -2, { lane_id: undefined, valid: false })],
    [25, actor("connector", -2, { lane_id: undefined, from_lane_id: "side", to_lane_id: "upper" })],
    [30, actor("unbound-lane", -2, { lane_id: "side" })],
    [31, actor("unbound-lane", -1, { lane_id: undefined, valid: false })],
    [40, actor("bound-lane", -2)],
    [41, actor("bound-lane", -1, { lane_id: undefined })],
  ]);
  for (let tick = 0; tick <= 60; tick++) {
    observer.step({ tick, time_ns: tick * second, agents: samples.has(tick) ? [samples.get(tick)] : [] });
  }
  const [minute] = observer.result();
  assert.equal(minute.coverage_s, 56);
  assert.deepEqual(minute.detectors[0].lanes.map(lane => [lane.coverage_s, lane.complete, lane.volume]),
    [[54, false, null], [56, false, null]]);
});

test("rejects a detector line parallel to, outside, above or backwards from its bound lane", () => {
  const invalid = [
    { line_m: [[-10, 1, 0], [10, 1, 0]], direction_xy: [0, 1] },
    { line_m: [[0, 1, 0], [0, 2, 0]] },
    { line_m: [[0, -1, 1], [0, 1, 1]] },
    { direction_xy: [-1, 0] },
  ];
  for (const geometry of invalid) {
    assert.throws(() => createSimVdObserver(scene, [{ id: "detector", lanes: [{ ...detectorLane, ...geometry }] }]),
      /cross.*centerline.*lower/i);
  }
});

test("accepts an oblique detector ending on a directed centerline vertex at the matching elevation", () => {
  const centerline = [[-40, 0, 0], [0, 0, 2], [40, 0, 4]];
  const vertexScene = { ...scene, map: { ...scene.map, lanes: [{ ...scene.map.lanes[0], centerline_m: centerline }] } };
  const oblique = { ...detectorLane, line_m: [[-1, -1, 1], [0, 0, 2]], vertical_tolerance_m: 0 };
  assert.doesNotThrow(() => createSimVdObserver(vertexScene, [{ id: "detector", lanes: [oblique] }]));
  assert.throws(() => createSimVdObserver(scene, [{ id: "detector", lanes: [oblique] }]), /cross.*centerline.*lower/i);
});

test("uses the interpolated lane and detector elevations between endpoints", () => {
  const ramp = { ...scene.map.lanes[0], centerline_m: [[-40, 0, 0], [40, 0, 4]] };
  const rampScene = { ...scene, map: { ...scene.map, lanes: [ramp] } };
  const slopedLine = { ...detectorLane, line_m: [[-1, -1, 0], [1, 1, 4]], vertical_tolerance_m: 0 };
  assert.doesNotThrow(() => createSimVdObserver(rampScene, [{ id: "detector", lanes: [slopedLine] }]));
});

test("rejects a centerline that only touches the detector at an interior vertex", () => {
  const touching = { ...scene.map.lanes[0], centerline_m: [[-40, 0, 0], [0, 0, 0], [-30, 2, 0]] };
  const touchingScene = { ...scene, map: { ...scene.map, lanes: [touching] } };
  assert.throws(() => createSimVdObserver(touchingScene, bindings), /cross.*centerline.*lower/i);
});

test("rejects inconsistent scene clocks and unknown lane bindings", () => {
  assert.throws(() => createSimVdObserver(scene, [{ id: "detector", lanes: [{ ...detectorLane, lane_id: "missing" }] }]), /lane/i);
  const observer = createSimVdObserver(scene, bindings);
  observer.step({ tick: 0, time_ns: 0, agents: [] });
  assert.throws(() => observer.step({ tick: 1, time_ns: 2 * second, agents: [] }), /clock/i);
  assert.throws(() => observer.step({ tick: 0, time_ns: 0, agents: [] }), /tick/i);
  observer.step({ tick: 1, time_ns: second, agents: [] });
  assert.equal(observer.result()[0].coverage_s, 1);
});
