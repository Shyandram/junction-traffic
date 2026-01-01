import assert from "node:assert/strict";
import test from "node:test";

import { createFilteringObserver } from "./filtering-observer.mjs";

const strip = { centerline_m: [[0, 0, 0], [50, 0, 0]], width_m: 6 };

function actor(id, type, x, y = 0, extra = {}) {
  return { id, type, valid: true, position_m: [x, y, 0], yaw_rad: 0,
    length_m: type === "car" ? 4 : 2, width_m: type === "car" ? 2 : 1, ...extra };
}

const car = (x, options) => actor("car-1", "car", x, 0, options);
const bike = (x, y = 2, options) => actor("bike-1", "motorcycle", x, y, options);
const observe = (observer, tick, ...agents) => observer.observe({ tick, time_ns: tick * 100_000_000, agents });

function check(report, expected) {
  assert.deepEqual([report.opportunities, report.passes, report.nonpasses, report.censored, report.uncertain_clearance], expected);
}

test("measures a clear same-direction pass and deduplicates by the source pair", () => {
  const observer = createFilteringObserver(strip);
  observe(observer, 1, car(10), bike(6, 2, { source_track_id: "source-bike" }));
  observe(observer, 2, car(10), bike(10, 2, { source_track_id: "source-bike" }));
  observe(observer, 3, car(11), bike(15, 2, { source_track_id: "source-bike" }));
  observe(observer, 4, car(20), bike(16, 2, { id: "bike-segment", source_track_id: "source-bike" }));
  observe(observer, 5, car(20), bike(22, 2, { id: "bike-segment", source_track_id: "source-bike" }));
  observe(observer, 6, car(21), bike(26, 2, { id: "bike-segment", source_track_id: "source-bike" }));
  const result = observer.result();
  check(result, [1, 1, 0, 0, 0]);
  assert.equal(result.min_lateral_clearance_m, 0.5);
  assert.deepEqual(result.events.map(({ car_id, motorcycle_id, start_tick, end_tick, outcome }) =>
    [car_id, motorcycle_id, start_tick, end_tick, outcome]), [["car-1", "source-bike", 1, 3, "pass"]]);
});

test("records projected alongside speeds and pass side without changing earlier results", () => {
  const observer = createFilteringObserver(strip, { includeKinematics: true });
  observe(observer, 1, car(10, { velocity_mps: [1, 0, 0] }), bike(6, -2, { velocity_mps: [2, 0, 0] }));
  const before = observer.result().events[0].kinematics;
  observe(observer, 2, car(10, { velocity_mps: [1.5, 0, 0] }), bike(10, -2, { velocity_mps: [3, -1, 0] }));
  observe(observer, 3, car(10, { velocity_mps: [1.2, 0, 0] }), bike(12, -2, { velocity_mps: [3.5, 0, 0] }));
  observe(observer, 4, car(10, { velocity_mps: [2, 0, 0] }), bike(14, -2, { velocity_mps: [5, 0, 0] }));
  const after = observer.result();
  check(after, [1, 1, 0, 0, 0]);
  assert.equal(before.side_at_first_overlap, null);
  assert.deepEqual(after.events[0].kinematics, { car_at_approach_mps: 1, rider_at_approach_mps: 2,
    side_at_first_overlap: "right", peak_rider_alongside_mps: 3.5, peak_car_alongside_mps: 1.5 });
});

test("compares the interpolated lateral clearance through the longitudinal overlap", () => {
  const observer = createFilteringObserver(strip);
  observe(observer, 1, car(10), bike(6));
  observe(observer, 2, car(10), bike(10));
  observe(observer, 3, car(10), bike(11, -2));
  observe(observer, 4, car(10), bike(14, -2));
  const result = observer.result();
  check(result, [1, 0, 0, 0, 1]);
  assert.equal(result.min_lateral_clearance_m, null);
  assert(Math.abs(result.events[0].min_lateral_clearance_m + 1.5) < 1e-9);
});

test("censors gaps, new fragments and unsampled longitudinal passes", () => {
  const first = createFilteringObserver(strip);
  observe(first, 1, car(10), bike(6));
  observe(first, 3, car(10), bike(10));
  observe(first, 4, car(10), bike(14));
  check(first.result(), [1, 0, 0, 1, 0]);
  assert.equal(first.result().events[0].reason, "frame_gap");

  const second = createFilteringObserver(strip);
  observe(second, 1, car(10), bike(6, 2, { source_track_id: "shared" }));
  observe(second, 2, car(10), bike(10, 2, { id: "replacement", source_track_id: "shared" }));
  observe(second, 3, car(10), bike(14, 2, { id: "replacement", source_track_id: "shared" }));
  assert.equal(second.result().events[0].outcome, "censored");

  const third = createFilteringObserver(strip);
  observe(third, 1, car(10), bike(6));
  observe(third, 2, car(10), bike(14));
  check(third.result(), [1, 0, 0, 1, 0]);
  assert.equal(third.result().events[0].reason, "unsampled_longitudinal_overlap");
});

test("separates observed retreat from an open encounter without mutating state on result", () => {
  const observer = createFilteringObserver(strip);
  observe(observer, 0, car(10), bike(6));
  check(observer.result(), [1, 0, 0, 1, 0]);
  assert.equal(observer.result().events[0].reason, "end_of_observation");
  observe(observer, 1, car(20), bike(8));
  check(observer.result(), [1, 0, 1, 0, 0]);
  assert.equal(observer.result().events[0].reason, "separated_behind");
});

test("ignores overlap at first sight, out of strip, different grade, and reverse or excluded actors", () => {
  const observer = createFilteringObserver(strip, { include: agent => agent.lane_id !== "excluded" });
  observe(observer, 1, car(10), bike(10), bike(6, 3, { id: "outside" }), bike(6, 2, { id: "wrong-way", yaw_rad: Math.PI }),
    bike(6, 2, { id: "bridge", position_m: [6, 2, 5] }), bike(6, 2, { id: "off-route", lane_id: "excluded" }));
  observe(observer, 2, car(11), bike(15));
  check(observer.result(), [0, 0, 0, 0, 0]);
});

test("validates strip settings and observation ordering", () => {
  assert.throws(() => createFilteringObserver({ ...strip, width_m: 0 }), /width/);
  assert.throws(() => createFilteringObserver({ ...strip, centerline_m: [[0, 0, 0], [50, 0, 7]] }), /planar/);
  assert.throws(() => createFilteringObserver({ ...strip, centerline_m: [[0, 0, 0], [0, 0, 0]] }), /length/);
  assert.throws(() => createFilteringObserver({ ...strip, entry_gap_m: NaN }), /gap/);
  assert.throws(() => createFilteringObserver(strip, { include: false }), /callbacks/);
  const observer = createFilteringObserver(strip);
  observe(observer, 0);
  assert.throws(() => observe(observer, 0), /tick/);
  assert.throws(() => observe(observer, 1, car(10), car(12)), /duplicate/);
});

test("measures the first post-pass return at the lateral threshold on the common clock", () => {
  const observer = createFilteringObserver(strip, { returnObservation: { window_s: 1, lateral_clearance_m: 0.15 } });
  observe(observer, 1, car(10), bike(6, -2));
  observe(observer, 2, car(10), bike(10, -2));
  observe(observer, 3, car(10), bike(14, -2));
  assert.equal(observer.result().events[0].return.outcome, "censored");
  observe(observer, 4, car(10.1, { velocity_mps: [1, 0, 0] }), bike(14.3, -1.5, { velocity_mps: [3, 0, 0] }));
  const result = observer.result().events[0];
  assert.equal(result.outcome, "pass");
  assert.equal(result.return.outcome, "rejoined");
  assert(Math.abs(result.return.elapsed_since_pass_s - 0.07) < 1e-9);
  assert(Math.abs(result.return.rear_gap_m - 1.14) < 1e-9);
});

test("keeps lost tracks and still-separated riders distinct from observed returns", () => {
  const options = { returnObservation: { window_s: 0.2, lateral_clearance_m: 0.15 } };
  for (const losesTrack of [false, true]) {
    const observer = createFilteringObserver(strip, options);
    observe(observer, 1, car(10), bike(6, -2));
    observe(observer, 2, car(10), bike(10, -2));
    observe(observer, 3, car(10), bike(14, -2));
    observe(observer, 4, car(10.1), bike(14.3, -2));
    if (losesTrack) observe(observer, 5, car(10.2));
    else observe(observer, 5, car(10.2), bike(14.6, -2));
    const result = observer.result().events[0].return;
    assert.equal(result.outcome, losesTrack ? "censored" : "still_separated");
  }
});
