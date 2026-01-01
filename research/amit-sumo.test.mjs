import assert from "node:assert/strict";
import test from "node:test";

import { buildAmitSumoModel, measureAmitSumoFcd, sumoDepartPos } from "./amit-sumo.mjs";

function fixture() {
  const step_ns = 100_100_100;
  const line = (x, id) => ({ id, line_m: [[x, 2, 0], [x, -5, 0]], direction_xy: [1, 0] });
  const lane = (id, x, end, y) => ({ id, centerline_m: [[x, y, 0], [end, y, 0]], width_m: 3,
    allowed_types: ["car", "motorcycle"] });
  const channels = [0, 1].map(i => ({
    approach_lane_id: `approach:${i}`, departure_lane_id: `departure:${i}`, movement_id: `through:${i}`,
  }));
  return {
    manifest: { step_ns, duration_ticks: 6, closed_loop: { study: {
      monitoring: { upstream: line(5, "upstream:A"), stop: line(10, "stopline:A"), exit_line: line(20, "exitline:C"), signal_group_id: "AT" },
      bands: { stopBreaks: [0, 0.5, 1] }, channels, desired_mps: { car: 13, motorcycle: 14 },
    } } },
    map: {
      lanes: channels.flatMap(({ approach_lane_id, departure_lane_id }, i) => [
        lane(approach_lane_id, 0, 10, -3 * i), lane(departure_lane_id, 20, 30, -3 * i),
      ]),
      movements: channels.map(({ movement_id, approach_lane_id, departure_lane_id }, i) => ({ id: movement_id,
        incoming_lane_id: approach_lane_id, outgoing_lane_id: departure_lane_id, path_m: [[10, -3 * i, 0], [20, -3 * i, 0]] })),
    },
    signalIntervals: [{ signal_group_id: "AT", tick: 0, until_tick: 1, state: "red" },
      { signal_group_id: "AT", tick: 2, until_tick: 7, state: "green" }],
    arrivals: [{ id: "rider:1", type: "motorcycle", tick: 1, start_lane_id: "approach:0", end_lane_id: "departure:0",
      entry_speed_mps: 6, desired_mps: 14, entry_front_s_m: 5 }],
  };
}

test("a local AMIT stop line compiles into two lanes, with absent phases closed for SUMO", () => {
  const model = buildAmitSumoModel(fixture());
  assert.match(model.files["edge.edg.xml"], /id="in"[^>]*numLanes="2"/);
  assert.match(model.files["signal.tll.xml"], /duration="0.2" state="rr"/);
  assert.match(model.files["signal.tll.xml"], /duration="0.5" state="GG"/);
  assert.deepEqual(model.lanes.in.map(lane => lane.id), ["approach:1", "approach:0"]);
});

test("SUMO front positions and end-of-step time are used to score finite AMIT gates", () => {
  const scenario = fixture();
  const model = buildAmitSumoModel(scenario);
  const fcd = [4.9, 6, 9, 11, 19, 21].map((x, i) => `<timestep time="${(i / 10).toFixed(2)}">
  <vehicle id="v0" x="${x}" y="0" angle="90" speed="6"/>
</timestep>`).join("\n");
  const result = measureAmitSumoFcd(model, fcd);
  assert.equal(result.admitted_by_type.motorcycle, 1);
  assert.deepEqual(result.passages.by_type.motorcycle.counts, { entry: 1, stop: 1, exit: 1 });
  assert.equal(result.passages.by_type.motorcycle.entry_to_stop.right_censored, 0);
  assert.equal(result.from_request.by_type.motorcycle.entry_to_stop.p50_s, 2.5 * scenario.manifest.step_ns / 1e9);
  assert.equal(result.discharge.first_motorcycle_passage_by_green.offset_p50_s, null);
  assert.throws(() => measureAmitSumoFcd(model, fcd.replace('time="0.30"', 'time="0.32"')), /FCD clock/);
});

test("SUMO records entry wait separately from the on-road count before green", () => {
  const scenario = fixture();
  scenario.signalIntervals[0].until_tick = 2;
  const model = buildAmitSumoModel(scenario);
  const empty = time => `<timestep time="${time}"/>`;
  const fcd = [empty(0), empty(0.1), '<timestep time="0.2"><vehicle id="v0" x="4.9" y="0" angle="90" speed="0"/></timestep>',
    empty(0.3), empty(0.4), empty(0.5)].join("\n");
  const result = measureAmitSumoFcd(model, fcd, { queueAudit: true });
  assert.deepEqual(result.queue_audit.samples, [{ tick: 1, stopped: { car: 0, motorcycle: 0 }, tail_m: 0, upstream_censored: false }]);
  assert.deepEqual(result.queue_audit.pending_vehicle_seconds, { car: 0, motorcycle: 2 * scenario.manifest.step_ns / 1e9 });
});

// Ruling T12-b: SUMO 1.28.0 sees an earlier vehicle at the same departPos only when its front, computed as
// (pos − length) + length, is not below pos (MSLane.cpp:1500 leader filter, :3894 follower filter). A02-03's departPos
// falls one ulp short for the 4.63 m car, so two cars inserted in one step overlapped (G15 E1: 391 and 484 collisions).
test("departPos is the nearest position at or below the request where SUMO's insertion overlap check is exact (T12-b)", () => {
  const a0203 = 12.999990000778007;
  assert.ok((a0203 - 4.63) + 4.63 < a0203, "the A02-03 departPos loses an ulp for the 4.63 m car");
  const fixed = sumoDepartPos(a0203, [4.63]);
  assert.ok(fixed < a0203 && a0203 - fixed < 1e-14, "moves down by ulps only");
  assert.ok((fixed - 4.63) + 4.63 >= fixed);
  assert.equal(sumoDepartPos(fixed, [4.63]), fixed, "idempotent");
  // The identity wherever the round trip is already exact: the motorcycle at A02-03, both classes at A02-01.
  assert.equal(sumoDepartPos(a0203, [1.8]), a0203);
  assert.equal(sumoDepartPos(12.99998999951912, [4.63, 1.8]), 12.99998999951912);
  const mixed = sumoDepartPos(12.999990001774135, [4.63, 1.8, 4.7]);
  for (const length of [4.63, 1.8, 4.7]) assert.ok((mixed - length) + length >= mixed);
  assert.throws(() => sumoDepartPos(-1, [4.63]), /departPos/);
  assert.throws(() => sumoDepartPos(13, []), /departPos/);
  assert.throws(() => sumoDepartPos(13, [0]), /departPos/);
});
