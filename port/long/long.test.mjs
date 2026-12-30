// v0.5 Task 6 tests: the ghost stream, the window policy and admission, the streamed metrics and the long-freeway episode. The native tests are skipped
// when JUNCTION_CORE_CLI is not set. Every number marked "fixture" is a test fixture that makes a condition happen; none is a model value.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { Episode } from "../episode.mjs";
import { computeV1Metrics } from "../metrics/v1.mjs";
import { createPlanner as createCap } from "../planners/cap.mjs";
import { handleMessage, initialState } from "../protocol.mjs";
import { listScenarios as v0List } from "../suite/index.mjs";
import { listScenarios as v1List, buildScenario as buildV1 } from "../suite/v1/index.mjs";
import { listScenarios as freewayList } from "../suite/freeway/index.mjs";
import { SUITE_VERSION, TEMPLATES, buildScenario, ghostFieldFor, isLongFreeway, listScenarios } from "../suite/long-freeway/index.mjs";
import { ghostField, prefill } from "./ghost.mjs";
import { HEAP_CHECKPOINT_M, HEAP_RATIO_MAX, LongEpisode, entryDesiredMps } from "./long-episode.mjs";
import { StepWatch } from "./step-watch.mjs";
import { StreamMetrics } from "./stream-metrics.mjs";
import { WindowPolicy, admit } from "./window.mjs";

const CLI = process.env.JUNCTION_CORE_CLI;
const skip = CLI ? false : "JUNCTION_CORE_CLI is not set";
const LANES = ["through-0", "through-1", "through-2"];
const V = 100 / 3.6;
const DT = 0.1;

const field = (extra = {}) => ghostField({ seed: 7, lanes: LANES, rate_veh_per_h: 1200, desired_mps: V, class_shares: { car: 1 }, origin_s_m: 0, dt_s: DT, road_end_m: 1e9,
  t_start_s: -2000 / V, ...extra });
// Drives a field along an ego that moves at `egoMps` from `egoS0` at tick 0; the window is read at t0 and held for the step. Returns every crossing.
function drive(f, { egoS0, egoMps, ticks, rear = 300, front = 1000, from = 1 }) {
  const out = [];
  for (let t1 = from; t1 <= ticks; t1++) {
    const egoS = egoS0 + egoMps * (t1 - 1) * DT;
    out.push(...f.crossings({ rear: egoS - rear, front: egoS + front }, t1 - 1, t1));
  }
  return out;
}

test("v05 ghost crossings for one step are a pure function of the seed, the bounds, t0, t1 and the already-materialised set", () => {
  const bounds = { rear: 100, front: 1100 };
  const a = field().crossings(bounds, 0, 1), b = field().crossings(bounds, 0, 1);
  assert.ok(a.length > 5, "the stationary road has cars in the window");
  assert.deepEqual(a, b);
  // The same ghosts are not returned twice; a later step with the same bounds adds only the ghosts that crossed since.
  const f = field();
  const first = f.crossings(bounds, 0, 1), again = f.crossings(bounds, 0, 1);
  assert.equal(first.length, a.length);
  assert.deepEqual(again, []);
  // Two different ego speeds change only the bounds: a ghost that both runs return is at the same place at the same tick (its trajectory is its own).
  const slow = drive(field(), { egoS0: 500, egoMps: 10, ticks: 400 }), fast = drive(field(), { egoS0: 500, egoMps: 20, ticks: 400 });
  const byId = new Map(slow.map(row => [row.id, row]));
  let common = 0;
  for (const row of fast) {
    const other = byId.get(row.id);
    if (!other) continue;
    common += 1;
    const arrival = (row.tick * DT) - row.s_m / V, arrivalOther = (other.tick * DT) - other.s_m / V;
    assert.ok(Math.abs(arrival - arrivalOther) < 1e-9, `${row.id} has one arrival time whatever the ego does`);
    assert.equal(row.length_m, other.length_m);
  }
  assert.ok(common > 5, `the two runs share ghosts (${common})`);
});

test("v05 two runs with the same seed and the same ego trajectory give the same crossings", () => {
  const run = () => drive(field(), { egoS0: 500, egoMps: 12, ticks: 600 });
  const a = run(), b = run();
  assert.ok(a.length > 20);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.map(row => row.id), drive(ghostField({ seed: 8, lanes: LANES, rate_veh_per_h: 1200, desired_mps: V, dt_s: DT, t_start_s: -2000 / V }),
    { egoS0: 500, egoMps: 12, ticks: 600 }).map(row => row.id), "another seed gives another stream");
  const ids = a.map(row => row.id);
  assert.equal(new Set(ids).size, ids.length, "a ghost is returned once, so an id is never reused");
});

test("v05 ghost crossing tick solves s_j(t) = boundary within one tick", () => {
  const f = field();
  const rows = drive(f, { egoS0: 500, egoMps: 5, ticks: 500 }); // the first step takes the cars already inside
  assert.ok(rows.length > 10);
  assert.ok(rows.filter(row => row.entered_from !== "inside").length > 5, "some ghosts crossed an edge");
  for (const row of rows) {
    if (row.entered_from === "inside") continue;
    const egoBefore = 500 + 5 * (row.tick - 2) * DT; // the window of the previous step
    const before = row.s_m - V * DT;
    if (row.entered_from === "rear") assert.ok(before < egoBefore - 300 && row.s_m >= egoBefore + 5 * DT - 300, `${row.id}: behind the rear edge one tick before, inside now`);
    else assert.ok(before > egoBefore + 1000 && row.s_m <= egoBefore + 5 * DT + 1000, `${row.id}: beyond the front edge one tick before, inside now`);
  }
});

test("v05 a faster ghost enters from the rear and a slower ghost only enters from the front when the ego is faster than the ghosts", () => {
  // Fixture K-57: ghosts at 20 m/s and the ego at 27.78 m/s: every entry after the first window is through the front.
  const slowGhosts = ghostField({ seed: 3, lanes: LANES, rate_veh_per_h: 1200, desired_mps: 20, dt_s: DT, t_start_s: -3000 / 20 });
  const a = drive(slowGhosts, { egoS0: 500, egoMps: V, ticks: 800 }).filter(row => row.entered_from !== "inside");
  assert.ok(a.length > 10 && a.every(row => row.entered_from === "front"), `slow ghosts ahead of a fast ego: ${[...new Set(a.map(row => row.entered_from))]}`);
  // Ghosts at 27.78 m/s and the ego at 20 m/s: every entry is through the rear.
  const fastGhosts = ghostField({ seed: 3, lanes: LANES, rate_veh_per_h: 1200, desired_mps: V, dt_s: DT, t_start_s: -3000 / V });
  const b = drive(fastGhosts, { egoS0: 500, egoMps: 20, ticks: 800 }).filter(row => row.entered_from !== "inside");
  assert.ok(b.length > 10 && b.every(row => row.entered_from === "rear"), `fast ghosts behind a slow ego: ${[...new Set(b.map(row => row.entered_from))]}`);
});

// W-10: a large vehicle runs at the posted limit of its class (90 km/h for a heavy truck, 25 m/s), a car at the lane limit.
const LARGE_MPS = 90 / 3.6;
const mixedField = (extra = {}) => field({ class_shares: { car: 0.878, heavy_vehicle: 0.122 }, class_speeds_mps: { heavy_vehicle: LARGE_MPS },
  exclude_variants: ["car.police", "car.ambulance", "heavy_vehicle.fire_engine"], ...extra });

test("v05 W-10 a large ghost moves at its class speed and a car ghost at the lane limit, each on its own trajectory", () => {
  const f = mixedField();
  const rows = f.crossings({ rear: 100, front: 1100 }, 0, 1);
  const large = rows.filter(row => row.type === "heavy_vehicle"), cars = rows.filter(row => row.type === "car");
  assert.ok(large.length > 0 && cars.length > 5, `${large.length} large, ${cars.length} cars in the first window`);
  assert.ok(large.every(row => row.speed_mps === LARGE_MPS) && cars.every(row => row.speed_mps === V));
  // A large ghost's arrival time is its own: s = LARGE_MPS * (t - T) at the tick it is taken, and two runs agree on it.
  const again = mixedField().crossings({ rear: 100, front: 1100 }, 0, 1);
  assert.deepEqual(rows, again);
  const ids = rows.map(row => row.id);
  assert.equal(new Set(ids).size, ids.length, "car and large ghosts of one lane never share an id");
  assert.ok(rows.every(row => row.id.startsWith("ghost-")));
});

test("v05 W-10 with the ego at the lane limit large ghosts enter from the front edge and car ghosts do not", () => {
  const rows = drive(mixedField({ seed: 5, t_start_s: -3000 / LARGE_MPS }), { egoS0: 500, egoMps: V, ticks: 6000 }).filter(row => row.entered_from !== "inside");
  const large = rows.filter(row => row.type === "heavy_vehicle");
  assert.ok(large.length > 5, `large ghosts that crossed an edge: ${large.length}`);
  assert.ok(large.every(row => row.entered_from === "front"), "a slower ghost is met by an ego that catches up with the front edge");
  assert.equal(rows.filter(row => row.type === "car").length, 0, "a car at the ego's own speed never crosses an edge");
});

test("v05 W-10 a large ghost near the start of the road enters with a front at least its own length, as a car does", () => {
  const f = mixedField({ seed: 9, road_end_m: 11000, t_start_s: -10000 / V });
  const fill = prefill(f, { bounds: { rear: -9000, front: 1500 }, ego: { lane_id: "through-1", s_m: 500, length_m: 4.63 } });
  const rows = [...fill.arrivals.values()].flat();
  const large = rows.filter(row => row.type === "heavy_vehicle"), cars = rows.filter(row => row.type === "car");
  assert.ok(large.length > 5 && cars.length > 20);
  assert.ok(large.every(row => row.entry_front_s_m >= row.length_m && row.length_m > 10 && row.desired_mps === LARGE_MPS && row.entry_speed_mps === LARGE_MPS), "a large car enters at its class speed");
  assert.ok(cars.every(row => row.entry_front_s_m >= row.length_m && row.desired_mps === V));
});

test("v05 W-10 off: one class gives the T6 ghost ids and speeds", () => {
  const rows = field().crossings({ rear: 100, front: 1100 }, 0, 1);
  assert.ok(rows.length > 5 && rows.every(row => row.speed_mps === V && /^ghost-through-\d-\d+$/.test(row.id) && row.type === "car"));
});

test("v05 W-10 the long-freeway build carries the class limit as a lane field and as a ghost speed, and w10 false removes both", () => {
  const on = buildScenario("long-freeway/10km", 1, { demand: "light" });
  assert.equal(on.long.class_speeds_mps.heavy_vehicle, LARGE_MPS);
  assert.equal(on.scenario.manifest.closed_loop.freeway.class_speed_limits, true);
  for (const lane of on.scenario.map.lanes.filter(item => item.id.startsWith("through-"))) assert.equal(lane.speed_limit_by_type_mps.heavy_vehicle, LARGE_MPS);
  assert.ok(on.scenario.map.lanes.every(lane => lane.allowed_types.includes("heavy_vehicle")));
  assert.ok(Object.hasOwn(TEMPLATES.get("long-freeway/10km").provenance, "large_vehicle_speed"), "the provenance records W-10");
  const off = buildScenario("long-freeway/10km", 1, { demand: "light", w10: false });
  assert.equal(off.long.class_speeds_mps, null);
  assert.equal(off.scenario.manifest.closed_loop.freeway, undefined);
  assert.equal(off.scenario.map.lanes.some(lane => lane.speed_limit_by_type_mps), false);
});

// W-11 (rules register K-68, K-69): within one lane and class the ghosts keep the headway the admission rule asks for (Cowan 1975, M2: a shifted negative exponential).
// The minimum is derived here from the admission code of window.mjs `admit` (not imported from the field): a candidate whose leader is a ghost of the same class that
// travels at the same speed enters when gapLead - gap_m >= speed * headway_s, with gapLead = spacing - (leader length + own length) / 2 - speed * dt (the leader is
// read at t0, the candidate at t1). In time that is headway_s + dt + (gap_m + (L_leader + L_own) / 2) / speed.
const W11 = Object.freeze({ headway_s: 1.0, gap_m: 1.7, dt_s: DT });
const minHeadwayS = (leader, row, v) => W11.headway_s + W11.dt_s + (W11.gap_m + (leader.length_m + row.length_m) / 2) / v;
const w11Field = (extra = {}) => mixedField({ min_headway: { ...W11 }, ...extra });
// The generation tests look at the arrival gaps of the streams, before the lane merge may delay a ghost.
const m2Field = (extra = {}) => w11Field({ min_headway: { ...W11, merge: false }, ...extra });
// The ghosts of one lane and class, one snapshot: arrival time T = t - s / v, sorted by index (= by arrival).
const arrivalsOf = (rows, laneId, type) => rows.filter(row => row.lane_id === laneId && row.type === type).sort((a, b) => a.index - b.index)
  .map(row => ({ ...row, T: row.arrival_s ?? -row.s_m / row.speed_mps }));

test("v05 W-11 the headway of two successive ghosts of one lane and class is never below the admission minimum, for car and large class, at every demand", () => {
  for (const rate of [600, 1200, 2400]) {
    const f = m2Field({ seed: 11, rate_veh_per_h: rate, t_start_s: -6000 });
    const rows = f.crossings({ rear: -1e9, front: 1e9 }, 0, 1);
    for (const [laneId, type] of LANES.flatMap(laneId => [[laneId, "car"], [laneId, "heavy_vehicle"]])) {
      const list = arrivalsOf(rows, laneId, type);
      assert.ok(list.length > 20, `${laneId} ${type} at ${rate}: ${list.length} ghosts`);
      for (let i = 1; i < list.length; i++) {
        assert.equal(list[i].index, list[i - 1].index + 1);
        const headway = list[i].T - list[i - 1].T;
        assert.ok(headway >= minHeadwayS(list[i - 1], list[i], list[i].speed_mps) - 1e-9, `${laneId} ${type} ${rate}: headway ${headway} at index ${list[i].index}`);
      }
    }
  }
});

test("v05 W-11 the minimum is the one admit asks: a follower at it is admitted behind its leader, one hundredth of a second below it waits", () => {
  const f = m2Field({ seed: 3, rate_veh_per_h: 600, t_start_s: -1000 });
  const rows = f.crossings({ rear: -1e9, front: 1e9 }, 0, 1);
  for (const type of ["car", "heavy_vehicle"]) {
    const [leader, follower] = arrivalsOf(rows, "through-0", type);
    const v = leader.speed_mps, h = minHeadwayS(leader, follower, v);
    const frameOf = sL => ({ observation: { agents: [{ id: "L", lane_id: "through-0", s_m: sL, velocity_mps: [v, 0], length_m: leader.length_m }] } });
    const sL = 1000;
    const at = headway => [{ id: "F", lane_id: "through-0", s_m: sL + v * DT - v * headway, speed_mps: v, length_m: follower.length_m, deferred_ticks: 0 }];
    assert.equal(admit(at(h + 1e-6), frameOf(sL), { headway_s: 1.0, defer_max_s: 5, dt_s: DT }).admit.length, 1, `${type} at the minimum ${h}`);
    assert.equal(admit(at(h - 0.01), frameOf(sL), { headway_s: 1.0, defer_max_s: 5, dt_s: DT }).admit.length, 0, `${type} just below the minimum`);
  }
});

test("v05 W-11 the mean headway of a lane and class stays at 1 / rate (the demand is not changed)", () => {
  const rate = 1200, share = 0.878;
  const f = m2Field({ seed: 21, rate_veh_per_h: rate, lanes: ["through-0"], t_start_s: -30000 });
  const list = arrivalsOf(f.crossings({ rear: -1e9, front: 1e9 }, 0, 1), "through-0", "car");
  assert.ok(list.length > 8000, `${list.length} car ghosts`);
  const mean = (list.at(-1).T - list[0].T) / (list.length - 1), want = 3600 / (rate * share);
  // The headway is the minimum plus an exponential of mean (want - minimum); its sd is below `want`, so the sd of a mean of n is below want / sqrt(n): 4.5 sd is the stated tolerance.
  assert.ok(Math.abs(mean - want) <= 4.5 * want / Math.sqrt(list.length - 1), `mean headway ${mean} against ${want}`);
  // Without W-11 the same mean holds (a plain Poisson stream): the switch changes the spread, not the flow.
  const plain = arrivalsOf(field({ seed: 21, rate_veh_per_h: rate * share, lanes: ["through-0"], t_start_s: -30000 }).crossings({ rear: -1e9, front: 1e9 }, 0, 1), "through-0", "car");
  assert.ok(Math.abs((plain.at(-1).T - plain[0].T) / (plain.length - 1) - want) <= 4.5 * want / Math.sqrt(plain.length - 1));
});

// W-11 part B: the ghosts of one lane do not pass through each other. A car ghost (27.78 m/s) is faster than a large ghost (25 m/s) of its lane; open loop it would drive through it.
// Newell (2002), a simplified car-following model: x_m(t) = min(free line of m, x_(m-1)(t) - d_m), so a car that reaches a large ghost follows it at its speed.
const spacingMin = (a, b) => (a.length_m + b.length_m) / 2 + W11.gap_m + Math.min(a.speed_free, b.speed_free) * (W11.headway_s + W11.dt_s);
const speedFree = row => (row.type === "heavy_vehicle" ? LARGE_MPS : V);
const snapshot = (f, tick) => f.peek({ rear: -1e9, front: 1e9 }, tick);
const laneGaps = rows => LANES.flatMap(laneId => {
  const list = rows.filter(row => row.lane_id === laneId).map(row => ({ ...row, speed_free: speedFree(row) })).sort((a, b) => b.s_m - a.s_m);
  return list.slice(1).map((row, i) => ({ lane: laneId, gap: list[i].s_m - row.s_m, need: spacingMin(list[i], row), bodies: (list[i].length_m + row.length_m) / 2, lead: list[i].id, id: row.id }));
});

test("v05 W-11 without the lane merge a car ghost drives through a large ghost of its lane (the overtaking the merge removes)", () => {
  const f = w11Field({ seed: 11, t_start_s: -2500, min_headway: { ...W11, merge: false } });
  const gaps = laneGaps(snapshot(f, 20));
  assert.ok(gaps.length > 200);
  const bad = gaps.filter(g => g.gap < g.need - 1e-6);
  assert.ok(bad.length > 5, `ghosts closer than the admission spacing: ${bad.length} of ${gaps.length}`);
  assert.ok(gaps.some(g => g.gap < g.bodies), "at least one pair of bodies overlaps (a pass-through)");
});

test("v05 W-11 with the lane merge every ghost of a lane keeps the admission spacing to the one ahead of it, at every tick", () => {
  const f = w11Field({ seed: 11, t_start_s: -2500 });
  for (const tick of [20, 21, 300, 3000, 9000]) {
    const gaps = laneGaps(snapshot(f, tick));
    assert.ok(gaps.length > 100, `tick ${tick}: ${gaps.length}`);
    const bad = gaps.filter(g => g.gap < g.need - 1e-6);
    assert.equal(bad.length, 0, `tick ${tick}: ${JSON.stringify(bad.slice(0, 3))}`);
  }
});

test("v05 W-11 with the lane merge a ghost moves forward at most at its own free speed, never above its free line, and a follower runs at its leader's speed", () => {
  const f = w11Field({ seed: 12, t_start_s: -2500 });
  let following = 0, free = 0;
  for (const tick of [100, 4000]) {
    const before = new Map(snapshot(f, tick).map(row => [row.id, row])), after = snapshot(f, tick + 1);
    for (const row of after) {
      const freeLine = row.free_mps * ((tick + 1) * DT - row.arrival_s);
      assert.equal(row.free_mps, speedFree(row));
      assert.ok(row.s_m <= freeLine + 1e-6, `${row.id} is ahead of its free line`);
      const was = before.get(row.id);
      if (!was) continue;
      const step = row.s_m - was.s_m;
      assert.ok(step >= -1e-9 && step <= row.free_mps * DT + 1e-6, `${row.id} moved ${step} m in one tick`);
      if (row.speed_mps < row.free_mps - 1e-9) { following += 1; assert.equal(row.speed_mps, LARGE_MPS, "a car that is held runs at the large ghost's speed"); } else free += 1;
      if (Math.abs(step - row.speed_mps * DT) > 1e-6) assert.ok(step > 0, "a ghost that changes mode inside the tick moves between the two speeds");
    }
  }
  assert.ok(following > 10 && free > 10, `${following} followers, ${free} free ghosts`);
});

test("v05 W-11 a rate the minimum cannot carry is capped at saturation and reported, not changed silently", () => {
  const f = m2Field({ seed: 4, rate_veh_per_h: 4000, lanes: ["through-0"], t_start_s: -2000, class_shares: { car: 1 }, class_speeds_mps: {} });
  const list = arrivalsOf(f.crossings({ rear: -1e9, front: 1e9 }, 0, 1), "through-0", "car");
  assert.ok(list.length > 100);
  for (let i = 1; i < list.length; i++) assert.ok(list[i].T - list[i - 1].T >= minHeadwayS(list[i - 1], list[i], V) - 1e-9);
  const stats = f.stats();
  assert.ok(stats.saturated_pairs > 0 && stats.saturated_pairs <= stats.pairs, JSON.stringify(stats));
  const mean = (list.at(-1).T - list[0].T) / (list.length - 1);
  assert.ok(mean > 3600 / 4000, `the flow is below the demand: mean headway ${mean} s against ${3600 / 4000} s`);
  assert.equal(m2Field({ seed: 4, rate_veh_per_h: 600, t_start_s: -2000 }).stats().saturated_pairs, 0);
});

test("v05 W-11 off: the ghost stream is the T7 stream byte for byte", () => {
  const f = ghostField({ seed: 7, lanes: ["a", "b"], rate_veh_per_h: 1200, desired_mps: V, class_shares: { car: 0.878, heavy_vehicle: 0.122 }, class_speeds_mps: { heavy_vehicle: LARGE_MPS },
    origin_s_m: 0, dt_s: 0.1, road_end_m: 1e9, t_start_s: -300 });
  const rows = f.crossings({ rear: 0, front: 1e9 }, 1, 2);
  assert.equal(rows.length, 191);
  assert.equal(createHash("sha256").update(JSON.stringify(rows)).digest("hex"), "d7cb0d86b0c91d5580a93e8c6ca3ba96b85436af571df3d44e1c1db3aad0c28a"); // recorded at 4ad7167
  const withNull = ghostField({ seed: 7, lanes: ["a", "b"], rate_veh_per_h: 1200, desired_mps: V, class_shares: { car: 0.878, heavy_vehicle: 0.122 }, class_speeds_mps: { heavy_vehicle: LARGE_MPS },
    origin_s_m: 0, dt_s: 0.1, road_end_m: 1e9, t_start_s: -300, min_headway: null });
  assert.deepEqual(withNull.crossings({ rear: 0, front: 1e9 }, 1, 2), rows);
  assert.notDeepEqual(ghostField({ seed: 7, lanes: ["a", "b"], rate_veh_per_h: 1200, desired_mps: V, class_shares: { car: 0.878, heavy_vehicle: 0.122 }, class_speeds_mps: { heavy_vehicle: LARGE_MPS },
    origin_s_m: 0, dt_s: 0.1, road_end_m: 1e9, t_start_s: -300, min_headway: { ...W11 } }).crossings({ rear: 0, front: 1e9 }, 1, 2), rows);
});

test("v05 W-11 the long-freeway suite turns it on, records it in the provenance, and w11 false gives the T7 build hash", () => {
  const on = buildScenario("long-freeway/10km", 1, { demand: "heavy" });
  assert.equal(on.long.w11, true);
  assert.deepEqual(on.long.min_headway, { headway_s: 1.0, gap_m: 1.7, dt_s: DT });
  const provenance = TEMPLATES.get("long-freeway/10km").provenance;
  assert.ok(Object.hasOwn(provenance, "ghost_headway"), "the provenance records W-11");
  assert.match(provenance.ghost_headway.note ?? JSON.stringify(provenance.ghost_headway), /Cowan/);
  const off = buildScenario("long-freeway/10km", 1, { demand: "heavy", w11: false });
  assert.equal(off.long.w11, undefined);
  assert.equal(off.scenarioSha256, "d7893da52369dac1a26d20abeef623cea875ad0a9f91f4faf194b23b623fb2c7"); // recorded at 4ad7167 (10 km heavy seed 1, W-10 on)
  assert.notEqual(on.scenarioSha256, off.scenarioSha256);
  const fieldOn = ghostFieldFor(on), fieldOff = ghostFieldFor(off);
  const b = { rear: 6000, front: 7000 };
  assert.notDeepEqual(fieldOn.crossings(b, 1, 2), fieldOff.crossings(b, 1, 2));
});

test("v05 W-11 the lane merge is on in the suite and `w11_merge: false` is the Cowan-M2-only diagnostic", () => {
  assert.equal(buildScenario("long-freeway/10km", 1, { demand: "heavy" }).long.min_headway.merge, undefined);
  const m2 = buildScenario("long-freeway/10km", 1, { demand: "heavy", w11_merge: false });
  assert.equal(m2.long.min_headway.merge, false);
  assert.notEqual(m2.scenarioSha256, buildScenario("long-freeway/10km", 1, { demand: "heavy" }).scenarioSha256);
  const b = { rear: 6000, front: 7000 };
  assert.notDeepEqual(ghostFieldFor(m2).crossings(b, 1, 2), ghostFieldFor(buildScenario("long-freeway/10km", 1, { demand: "heavy" })).crossings(b, 1, 2));
});

test("v05 W-11 off: a 3 km run has the T7 stream_sha256, on it differs", { skip }, () => {
  const off = runLong({ distance_m: 3000, demand: "heavy", w11: false }), on = runLong({ distance_m: 3000, demand: "heavy" });
  assert.equal(off.episode.record().long.stream_sha256, "437e640f4df26481042d6dc5420a2fb970946d3246957e4261804b9c13217583"); // recorded at 4ad7167
  assert.notEqual(on.episode.record().long.stream_sha256, "437e640f4df26481042d6dc5420a2fb970946d3246957e4261804b9c13217583");
  off.episode.close(); on.episode.close();
});

// W-12 (rules register K-70): a ghost that enters at the FRONT edge is given its ghost's current (merged) speed as its desired speed; a rear or inside entry keeps the class maximum.
const W12_CLASSES = { car: 100 / 3.6, heavy_vehicle: 25 };
test("v05 W-12 a front entry carries the ghost's merged speed as its desired speed, a rear entry the class maximum", () => {
  const long = { w12: true, desired_mps: V, class_speeds_mps: { heavy_vehicle: 25 } };
  assert.equal(entryDesiredMps({ type: "car", entered_from: "front", speed_mps: 25 }, long), 25, "a car swept up in a 25 m/s platoon is held at 25");
  assert.equal(entryDesiredMps({ type: "car", entered_from: "rear", speed_mps: 25 }, long), V, "a rear entry keeps the class maximum");
  assert.equal(entryDesiredMps({ type: "car", entered_from: "inside", speed_mps: 25 }, long), V);
  assert.equal(entryDesiredMps({ type: "heavy_vehicle", entered_from: "rear", speed_mps: 25 }, long), 25);
  assert.equal(entryDesiredMps({ type: "heavy_vehicle", entered_from: "front", speed_mps: 25 }, long), 25);
  assert.equal(entryDesiredMps({ type: "car", entered_from: "front", speed_mps: V }, long), V, "a free ghost is held at its own speed, which is the class maximum");
  assert.equal(entryDesiredMps({ type: "car", entered_from: "front", speed_mps: 30 }, long), V, "never above the class maximum");
  for (const [type, from] of [["car", "front"], ["car", "rear"], ["heavy_vehicle", "front"]]) {
    assert.equal(entryDesiredMps({ type, entered_from: from, speed_mps: 20 }, { ...long, w12: undefined }), W12_CLASSES[type], `w12 off: ${type} ${from} keeps the class maximum`);
  }
  const noClass = { w12: true, desired_mps: V };
  assert.equal(entryDesiredMps({ type: "car", entered_from: "front", speed_mps: 25 }, noClass), 25);
});

test("v05 W-12 the long-freeway suite turns it on, records it in the provenance, and w12 false gives the W-11 build hash", () => {
  const on = buildScenario("long-freeway/10km", 1, { demand: "heavy" });
  assert.equal(on.long.w12, true);
  assert.ok(Object.hasOwn(TEMPLATES.get("long-freeway/10km").provenance, "front_entry_speed_hold"), "the provenance records W-12");
  const off = buildScenario("long-freeway/10km", 1, { demand: "heavy", w12: false });
  assert.equal(off.long.w12, undefined);
  assert.equal(off.scenarioSha256, "0f3328ca49b1760aa7adc67d8b3abee20d3478d175b276dbca132fba2800e213"); // recorded at 6b2f369 (10 km heavy seed 1, W-10 and W-11 on)
  assert.notEqual(on.scenarioSha256, off.scenarioSha256);
});

test("v05 W-12 off: a 3 km run has the W-11 stream_sha256; on, a front entry is held at the ghost speed and the stream differs", { skip }, () => {
  const off = runLong({ distance_m: 3000, demand: "heavy", w12: false, trace: true }), on = runLong({ distance_m: 3000, demand: "heavy", trace: true });
  assert.equal(off.episode.record().long.stream_sha256, "b0444183deaa2f13c34cdbcc233adc60dd33403ef45968600df8d2d11c67b763"); // recorded at 6b2f369
  assert.notEqual(on.episode.record().long.stream_sha256, "b0444183deaa2f13c34cdbcc233adc60dd33403ef45968600df8d2d11c67b763");
  const front = on.episode.trace.filter(row => row.entered_from === "front"), off_front = off.episode.trace.filter(row => row.entered_from === "front");
  assert.ok(front.length > 0 && off_front.length > 0, "the 3 km run has front entries");
  for (const row of front) assert.ok(row.desired_mps <= row.ghost_speed_mps + 1e-9, `${row.id}: desired ${row.desired_mps} vs ghost ${row.ghost_speed_mps}`);
  for (const row of off_front) assert.equal(row.desired_mps, V, "w12 off: the class maximum");
  off.episode.close(); on.episode.close();
});

test("v05 W-10 a 10 km run materialises large ghosts that stay at or below the class limit, and ghosts cross the window edges", { skip }, () => {
  const { episode } = runLong({ demand: "heavy", trace: true });
  const record = episode.record();
  assert.equal(episode.endReason, "goal_reached");
  assert.equal(record.long.conserved, true, JSON.stringify(record.long));
  const edges = record.long.edge_entries;
  assert.ok(edges.rear + edges.front > 0, `edge entries ${JSON.stringify(edges)}`);
  assert.equal(edges.rear + edges.front + edges.inside, record.long.sent, "every ghost sent is counted by the edge it entered from");
  assert.ok(episode.trace.length > 0 && episode.trace.every(row => row.entered_from !== "inside"));
  const peak = record.long.peak_speed_mps_by_type;
  assert.ok(peak.heavy_vehicle > 0 && peak.heavy_vehicle <= LARGE_MPS + 0.5, `a large car in the core keeps its class speed: ${JSON.stringify(peak)}`);
  assert.ok(peak.car > LARGE_MPS, JSON.stringify(peak));
  episode.close();
});

test("v05 the first window is placed one car per lane and tick, front-most first, with no two cars closer than the admission gap", () => {
  const f = field({ road_end_m: 11000 });
  const bounds = { rear: 200, front: 1500 };
  const fill = prefill(f, { bounds, ego: { lane_id: "through-1", s_m: 500, length_m: 4.63 }, headway_s: 1.0, gap_m: 1.7 });
  assert.ok(fill.count > 20 && fill.entryTick === fill.fillTicks + 1);
  const perLaneTick = new Map();
  const place = new Map();
  for (const [tick, rows] of fill.arrivals) {
    for (const row of rows) {
      const key = `${row.start_lane_id}@${tick}`;
      assert.equal(perLaneTick.has(key), false, "one arrival per lane and tick");
      perLaneTick.set(key, true);
      // Where the car is at tick E.
      const at = row.entry_front_s_m - (row.length_m ?? 4.63) / 2 + V * (fill.entryTick - tick) * DT;
      if (!place.has(row.start_lane_id)) place.set(row.start_lane_id, []);
      place.get(row.start_lane_id).push({ at, length: row.length_m ?? 4.63 });
    }
  }
  for (const list of place.values()) {
    for (let i = 1; i < list.length; i++) {
      const gap = list[i - 1].at - list[i - 1].length / 2 - (list[i].at + list[i].length / 2);
      assert.ok(gap >= V * 1.0 + 1.7 - 1e-6, `front-most first with gap ${gap}`);
    }
  }
});

test("v05 admit holds a ghost until the gap to the real leader and follower is at least speed times 1.0 s, one per lane per tick", () => {
  const car = (id, s, speed, lane = "through-0") => ({ id, lane_id: lane, s_m: s, length_m: 4.63, velocity_mps: [speed, 0, 0] });
  const frame = { observation: { agents: [car("lead", 200, 5), car("rear", 100, 10)] } };
  const c = (id, s, extra = {}) => ({ id, lane_id: "through-0", s_m: s, speed_mps: V, length_m: 4.63, deferred_ticks: 0, ...extra });
  // Fixture: the car at 170 m has a 25 m gap to the leader (less than 27.78 m plus the 1.7 m standstill gap), the one at 135 m has 60 m and passes.
  const result = admit([c("near", 170), c("ok", 135)], frame, {});
  assert.deepEqual(result.admit.map(row => row.id), ["ok"]);
  assert.deepEqual(result.defer.map(row => row.id), ["near"]);
  assert.deepEqual(result.forced, []);
  // Two ghosts on the same place in the same lane: one is sent, the other waits (never both: the core would queue it and enter it at 0 m/s).
  const lane = { observation: { agents: [] } };
  const twin = admit([c("a", 300), c("b", 300)], lane, {});
  assert.equal(twin.admit.length, 1);
  assert.equal(twin.defer.length, 1);
  assert.equal(admit([c("a", 300), c("b", 300, { lane_id: "through-1" })], lane, {}).admit.length, 2, "the quota is per lane");
  // After 5 s of waiting the ghost is sent anyway, at the leader's speed.
  const late = admit([c("near", 170, { deferred_ticks: 50 })], frame, { defer_max_s: 5, dt_s: 0.1 });
  assert.equal(late.forced.length, 1);
  assert.equal(late.forced[0].speed_mps, 5);
  assert.equal(admit([c("near", 170, { deferred_ticks: 49 })], frame, { defer_max_s: 5, dt_s: 0.1 }).forced.length, 0);
});

test("v05 WindowPolicy retires cars beyond the margin, not the ego, and counts slow cars cut at the rear", () => {
  const car = (id, s, speed) => ({ id, s_m: s, length_m: 4.63, velocity_mps: [speed, 0, 0] });
  const policy = new WindowPolicy({ rear_m: 300, front_m: 1000, margin_m: 100, road_end_m: 50_000, dt_s: 0.1 });
  assert.deepEqual(policy.bounds(1000), { rear: 700, front: 2000 });
  const agents = [car("ego", 1000, 20), car("in-rear", 650, 20), car("out-rear-fast", 590, 20), car("out-rear-slow", 500, 1), car("in-front", 2090, 20), car("out-front", 2110, 20)];
  const result = policy.retire(agents, 1000, "ego");
  assert.deepEqual(result.ids, ["out-rear-fast", "out-rear-slow", "out-front"]);
  assert.equal(result.rear_queue_truncated, 1);
  assert.deepEqual(policy.retireIds(agents, 1000), result.ids);
  // A car that is about to leave by the end of the road is left to leave.
  const nearEnd = new WindowPolicy({ rear_m: 300, front_m: 1000, margin_m: 100, road_end_m: 2150, dt_s: 0.1 });
  assert.deepEqual(nearEnd.retireIds([car("ego", 1000, 20), car("leaving", 2146, 20)], 1000), []);
});

test("v05 the long-freeway suite is version 1.2.0 and is in no other suite's list", () => {
  assert.equal(SUITE_VERSION, "1.2.0");
  assert.deepEqual(listScenarios().map(item => item.id), ["long-freeway/10km", "long-freeway/100km", "long-freeway/500km"]);
  assert.ok(isLongFreeway("long-freeway/100km") && !isLongFreeway("freeway/f1-merge-cut-in"));
  for (const other of [v0List(), v1List(), freewayList()]) assert.equal(other.some(item => item.id.startsWith("long-freeway/")), false);
  for (const template of TEMPLATES.values()) assert.ok(Object.keys(template.provenance).length >= 8 && template.fixedSeed === false);
  const a = buildScenario("long-freeway/10km", 1), b = buildScenario("long-freeway/10km", 1), c = buildScenario("long-freeway/10km", 2);
  assert.equal(a.scenarioSha256, b.scenarioSha256);
  assert.notEqual(a.scenarioSha256, c.scenarioSha256);
  assert.equal(a.scenario.manifest.closed_loop.long_run.retire, true);
  assert.throws(() => buildScenario("long-freeway/10km", 1, { demand: "dense" }));
});

test("v05 StreamMetrics equals computeV1Metrics on the frames of one v1 episode", { skip }, () => {
  const seen = { collisions: 0, hard: 0, thw: 0, touch: 0 };
  const ids = ["arterial-filtering/mixed-queued", "arterial-filtering/straight-street", "two-stage-left/cross-traffic", "v1/e5-ego-crash", "v1/l3-lead-hard-brake", "v1/r5-rear-ended",
    "v1/n5-head-on", "v1/p5-pedestrian-unavoidable"];
  for (const id of ids) {
    for (const planner of [{ act: () => null }, createCap()]) {
      const build = buildV1(id, 1);
      const episode = new Episode({ build, backend: "cpp" });
      let result = episode.reset();
      let progress = 0;
      while (!episode.ended) {
        result = episode.step(planner.act(result.obs));
        progress += result.reward_terms?.progress_m ?? 0;
      }
      const frames = episode.frames();
      const batch = computeV1Metrics({ frames, egoId: build.ego.id, endReason: episode.endReason, progressM: progress, routeLengthM: 120 });
      const stream = new StreamMetrics({ egoId: build.ego.id });
      for (const frame of frames) stream.push(frame);
      const got = stream.result({ endReason: episode.endReason, progressM: progress, routeLengthM: 120, travelTimeS: 10 });
      assert.deepEqual(got.panel, batch, `${id} ${planner.name ?? "B-RULE"}`);
      seen.collisions += batch[0].value; seen.hard += batch[5].value; seen.thw += batch[3].value === null ? 0 : 1; seen.touch += batch[2].value;
      assert.equal(got.mean_speed_mps, progress / 10);
      episode.close();
    }
  }
  assert.ok(seen.collisions > 0 && seen.thw > 0, `the fixtures exercise the metrics: ${JSON.stringify(seen)}`);
});

test("v05 StreamMetrics equals computeV1Metrics on synthetic frames with hard and emergency brake runs, a lead and a contact", () => {
  // Fixture: an ego slows at 4.5, 7 and 2 m/s2 in turn, with a slower lead 12 m ahead and one contact run of two ticks, a gap in the ticks and a late frame.
  const dt = 0.1;
  const row = (id, x, v) => ({ id, type: "car", position_m: [x, 0, 0], velocity_mps: [v, 0, 0], yaw_rad: 0, length_m: 4.63, width_m: 1.78 });
  const speeds = [20, 20, 19.55, 19.1, 18.65, 17.95, 17.25, 16.55, 16.35, 16.15, 16.15, 15.45, 14.75, 14.75, 14.75];
  const frames = [];
  let x = 0;
  speeds.forEach((v, index) => {
    if (index === 10) return; // a tick missing: the run breaks
    x += v * dt;
    frames.push({ observation: { tick: index + 1, time_ns: (index + 1) * 1e8, agents: [row("ego", x, v), row("lead", x + 12, 10)] },
      events: index === 6 || index === 7 ? [{ type: "contact", agent_ids: ["ego", "lead"], position_m: [x + 6, 0, 0], severity: "light" }] :
        index === 3 ? [{ type: "tolerated_touch", agent_ids: ["ego", "lead"] }] : [] });
  });
  const batch = computeV1Metrics({ frames, egoId: "ego", endReason: "time_limit", progressM: 50, routeLengthM: 100 });
  const stream = new StreamMetrics({ egoId: "ego" });
  for (const frame of frames) stream.push(frame);
  assert.deepEqual(stream.result({ endReason: "time_limit", progressM: 50, routeLengthM: 100 }).panel, batch);
  const value = name => batch.find(metric => metric.name === name).value;
  assert.ok(value("hard_brake_count") >= 2 && value("emergency_brake_count") >= 1 && value("collisions") === 1 && value("tolerated_touches") === 1 &&
    value("min_thw_s") !== null && value("min_ttc_s") !== null, JSON.stringify(batch.map(metric => [metric.name, metric.value])));
});

// A 10 km run with the rule layer driving the ego, the long block returned.
function runLong({ id = "long-freeway/10km", seed = 1, demand = "heavy", action = null, ticks = Infinity, build = null, trace = false, w10, w11, w12, distance_m } = {}) {
  const episode = new LongEpisode({ scenarioId: id, seed, demand, ...(build && { build }), ...(w10 !== undefined && { w10 }), ...(w11 !== undefined && { w11 }), ...(w12 !== undefined && { w12 }), ...(distance_m !== undefined && { distance_m }), trace });
  episode.reset();
  let steps = 0;
  const act = typeof action === "function" ? action : () => action;
  while (!episode.ended && steps < ticks) { episode.step(act(steps)); steps += 1; }
  return { episode, steps };
}

// The T6 population (cars only, every ghost at the lane limit, W-10 off): the ego is never slowed, nothing crosses an edge and the record is valid.
test("v05 a 10 km long-freeway run ends goal_reached with materialized = retired + active_at_end + completed", { skip }, () => {
  const { episode } = runLong({ w10: false });
  const record = episode.record();
  assert.equal(episode.endReason, "goal_reached");
  const { long } = record;
  assert.equal(long.conserved, true, JSON.stringify(long));
  assert.equal(long.materialized, long.retired + long.active_at_end + long.completed);
  assert.ok(long.materialized > 20 && long.completed > 5);
  // The speed is reported, not judged: it says how busy the machine is (23x to 28x on a shared one).
  assert.ok(long.distance_m > 9990 && long.realtime_factor > 0, `${long.distance_m} m at ${long.realtime_factor}x`);
  assert.equal(long.valid, true);
  assert.equal(long.entry_unsafe_gap.forced, 0);
  assert.deepEqual(long.edge_entries, { rear: 0, front: 0, inside: 0 }, "every ghost is at the ego's speed: no ghost crosses an edge (the T6 finding)");
  assert.equal(record.schema, "junction-result-v1");
  assert.equal(record.benchmark.suite_version, "1.2.0");
  assert.match(long.stream_sha256, /^[0-9a-f]{64}$/);
  assert.equal(record.benchmark.metrics.find(metric => metric.name === "collisions").value, 0);
  assert.deepEqual(episode.frames(), []);
  episode.close();
});

test("v05 an empty front strip is not congested and is counted in front_empty_ticks", { skip }, () => {
  // The ego drives at the ghosts' speed, so the cars ahead of it leave at the end of the road before it does and the strip ahead of the ego empties.
  const { episode } = runLong({});
  const { long } = episode.record();
  assert.equal(long.front_congested_ticks, 0);
  assert.ok(long.front_empty_ticks > 0, "the strip ahead of the ego is empty at the end of the road");
  episode.close();
});

// Fixtures for the three window stress tests. The ego is slowed by an L0 speed cap; the numbers are fixtures, not model values.
const slowEgo = mps => ({ max_speed_mps: mps });

test("v05 a slow real platoon in front of the rear boundary defers rear entrants and no entry has a gap below speed times 1.0 s unless it is counted forced", { skip }, () => {
  // Fixture K-56: the ego holds 3 m/s under heavy demand, so the cars that catch up queue behind it up to the rear boundary.
  const { episode } = runLong({ action: slowEgo(3), ticks: 4000, trace: true });
  const { long } = episode.record();
  assert.ok(long.entry_unsafe_gap.deferred_ghosts > 0, `deferrals: ${JSON.stringify(long.entry_unsafe_gap)}`);
  assert.ok(long.rear_blocked_ticks > 0);
  let checked = 0;
  for (const row of episode.trace) {
    if (row.forced) continue;
    checked += 1;
    assert.ok(row.gap_lead_m - 1.7 >= row.speed_mps * 1.0 - 1e-9, `${row.id}: gap ${row.gap_lead_m} to the leader at ${row.speed_mps} m/s`);
    if (row.follower_speed_mps !== null) assert.ok(row.gap_follow_m - 1.7 >= row.follower_speed_mps * 1.0 - 1e-9, `${row.id}: gap ${row.gap_follow_m} to the follower`);
  }
  assert.ok(checked > 0, "some ghosts entered");
  if (long.entry_unsafe_gap.forced > 0) assert.equal(long.valid, false, "a forced entry makes the record invalid");
  // The core's demand-speed entry is stricter than the 1.0 s rule behind a braking leader: it queues the arrival and enters it later at its own place and
  // speed. That is counted (deferred_admissions) and the cars that wait there count as pending at the rear edge.
  assert.equal(long.conserved, true, JSON.stringify(long));
  assert.ok(long.deferred_admissions >= long.core_pending);
  episode.close();
});

test("v05 two overlapping ghosts become one counted deferred admission, never an overlap or a teleport over 5 m", { skip }, () => {
  // Fixture: heavy demand and an ego held at 3 m/s, so ghosts of the Poisson stream (which can overlap each other) reach the rear edge in a bunch.
  const e = new LongEpisode({ scenarioId: "long-freeway/10km", seed: 3, demand: "heavy" });
  e.reset();
  let n = 0, maxStep = 0, entryOverlaps = 0, entries = 0;
  const last = new Map();
  while (!e.ended && n < 3000) {
    e.step(slowEgo(3));
    n += 1;
    const agents = e.latest.observation.agents.filter(agent => Number.isFinite(agent.s_m));
    const fresh = agents.filter(agent => !last.has(agent.id));
    for (const agent of agents) {
      const before = last.get(agent.id);
      if (before !== undefined) maxStep = Math.max(maxStep, Math.abs(agent.s_m - before));
    }
    for (const agent of fresh) {
      entries += 1;
      for (const other of agents) {
        if (other.id === agent.id || other.lane_id !== agent.lane_id) continue;
        if (Math.abs(other.s_m - agent.s_m) < (other.length_m + agent.length_m) / 2 - 1e-6) entryOverlaps += 1;
      }
    }
    last.clear();
    for (const agent of agents) last.set(agent.id, agent.s_m);
  }
  const { long } = e.record();
  assert.ok(n > 1000 && entries > 20);
  assert.ok(long.entry_unsafe_gap.deferred_ghosts > 0, JSON.stringify(long.entry_unsafe_gap));
  assert.equal(entryOverlaps, 0, "no car enters on top of another");
  // The ego is slow and every other car is at most 27.78 m/s: a step is at most 2.78 m, so 5 m separates a teleport from motion.
  assert.ok(maxStep <= 5, `largest step ${maxStep} m`);
  assert.equal(long.conserved, true, JSON.stringify(long));
  e.close();
});

test("v05 a stopped ego with a long queue behind it sets rear_blocked_ticks and the run ends by ego_blocked", { skip }, () => {
  const { episode } = runLong({ action: slowEgo(0), demand: "heavy" });
  assert.equal(episode.endReason, "ego_blocked");
  const { long } = episode.record();
  assert.ok(long.rear_blocked_ticks > 0, `rear_blocked_ticks ${long.rear_blocked_ticks}`);
  assert.ok(long.retired > 0);
  assert.equal(long.conserved, true, JSON.stringify(long));
  assert.ok(long.max_agents < 200, `the number of cars on the road stays bounded (${long.max_agents})`);
  assert.ok(long.sim_time_s < 400, "the run is cut at the 180 s of the ego-blocked rule");
  episode.close();
});

test("v05 a queue the window leaves behind is retired at the rear and counted as rear_queue_truncated", { skip }, () => {
  // Fixture: the ego stops for 100 s (a queue forms behind it), then drives off at the speed limit; the rear edge runs ahead of the queue's tail.
  const { episode } = runLong({ action: step => (step < 1000 ? slowEgo(0) : null), demand: "heavy", ticks: 2500 });
  const { long } = episode.record();
  assert.ok(long.rear_queue_truncated > 0, JSON.stringify(long));
  assert.ok(long.retired >= long.rear_queue_truncated);
  assert.equal(long.conserved, true, JSON.stringify(long));
  episode.close();
});

test("v05 a stationary queue 600 m ahead of the ego sets front_congested_ticks", { skip }, () => {
  // Fixture K-58: 25 cars 12 m apart from 600 m to 900 m ahead of the ego, held at 0 m/s by a speed cap of 0, the ego at 3 m/s.
  const build = buildScenario("long-freeway/10km", 1, { demand: "light" });
  const start = build.long.start_m, first = build.long.entry_tick + 1;
  const ids = [];
  for (let i = 0; i < 25; i++) {
    const id = `queue-${i}`, tick = first + i;
    ids.push([id, tick]);
    const input = build.schedule.get(tick) ?? { target_tick: tick };
    input.arrivals = [...(input.arrivals ?? []), { id, type: "car", start_lane_id: "through-0", end_lane_id: "through-0", entry_front_s_m: start + 900 - 12 * i + 2.3,
      desired_mps: V, entry_speed_mps: 0 }];
    build.schedule.set(tick, input);
  }
  for (let tick = first + 1; tick <= first + 1200; tick++) {
    const input = build.schedule.get(tick) ?? { target_tick: tick };
    input.speed_caps = ids.filter(([, at]) => at < tick).map(([id]) => ({ agent_id: id, max_speed_mps: 0 }));
    build.schedule.set(tick, input);
  }
  const { episode } = runLong({ build, action: slowEgo(3), ticks: 800 });
  const { long } = episode.record();
  assert.ok(long.front_congested_ticks > 0, `front_congested_ticks ${long.front_congested_ticks}`);
  episode.close();
});

const inFreshProcess = code => execFileSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", maxBuffer: 1 << 24,
  env: { ...process.env } }).trim();

test("v05 the same scenario and seed in two fresh processes gives the same stream_sha256", { skip }, () => {
  const url = pathToFileURL(new URL("./long-episode.mjs", import.meta.url).pathname).href;
  const code = `import { LongEpisode } from ${JSON.stringify(url)}; const e = new LongEpisode({ scenarioId: "long-freeway/10km", seed: 2, demand: "heavy" });
    e.reset(); let n = 0; while (!e.ended) { e.step(n % 700 < 300 ? null : { max_speed_mps: 15 }); n++; } const r = e.record();
    console.log(JSON.stringify([r.long.stream_sha256, r.actions_sha256, r.scenario_sha256, e.endReason, n])); e.close();`;
  const a = JSON.parse(inFreshProcess(code)), b = JSON.parse(inFreshProcess(code));
  assert.deepEqual(a, b);
  assert.match(a[0], /^[0-9a-f]{64}$/);
});

// One fresh process per length (the RSS peak is a process-lifetime number). RSS = this process' maxRSS plus the core child's VmHWM (rules register K-24).
const memoryOf = (distance, { collect = false } = {}) => {
  const url = pathToFileURL(new URL("./long-episode.mjs", import.meta.url).pathname).href;
  const code = `import { LongEpisode } from ${JSON.stringify(url)};
    const e = new LongEpisode({ scenarioId: "long-freeway/10km", seed: 1, demand: "heavy", distance_m: ${distance} });
    e.reset(); let n = 0; while (!e.ended) { e.step(null); n++; }
    ${collect ? "globalThis.gc();" : ""}
    const l = e.longBlock(); console.log(JSON.stringify([l.rss_peak_mib, l.node_rss_peak_mib, l.core_rss_peak_mib, l.distance_m, n, e.endReason, process.memoryUsage().heapUsed / 2 ** 20]));
    e.close();`;
  return JSON.parse(execFileSync(process.execPath, [...(collect ? ["--expose-gc"] : []), "--input-type=module", "-e", code], { encoding: "utf8", env: { ...process.env } }).trim());
};

// Task 7, L4 (rules register K-24, K-64): the memory gate is the live heap after a forced gc and the core VmHWM, sampled at fixed checkpoints. The peak RSS of this
// process is reported, not gated: V8 sizes its heap in steps (heapTotal 52 to 83 MiB at about 33 km, 104 to 157 MiB near the end of 500 km) while the live heap stays flat,
// so the RSS ratio fails on the step and not on a leak (T6 finding 2). This replaces the T6 `todo` test of RSS after 100 km against 20 km.
test("v05 the live JS heap and the core VmHWM at 100 km do not exceed 1.1 times those at 20 km (L4 on a short span)", { skip }, () => {
  const rows = checkpointsOf({ distance: 100_000, every: HEAP_CHECKPOINT_M, collect: true });
  const at = metres => rows.find(row => row.at_m === metres);
  const short = at(20_000), long = at(100_000);
  assert.ok(short && long && short.gc && long.gc, JSON.stringify(rows.map(row => row.at_m)));
  assert.ok(long.heap_used_mib / short.heap_used_mib <= HEAP_RATIO_MAX, `live heap ${long.heap_used_mib} MiB at 100 km against ${short.heap_used_mib} MiB at 20 km`);
  assert.ok(long.core_hwm_mib / short.core_hwm_mib <= HEAP_RATIO_MAX, `core VmHWM ${long.core_hwm_mib} MiB at 100 km against ${short.core_hwm_mib} MiB at 20 km`);
});

test("v05 the checkpoint spacing is 10 km and the ratio is the spec's 1.1", () => {
  assert.equal(HEAP_CHECKPOINT_M, 10_000);
  assert.equal(HEAP_RATIO_MAX, 1.1);
});

// Report only: the RSS of the Node process and the core after 100 km against 50 km. The ratio is printed, not asserted (see above).
test("v05 resident memory after 100 km against 50 km is reported, not gated", { skip }, t => {
  const half = memoryOf(50_000), full = memoryOf(100_000);
  assert.ok(half[3] > 49_900 && full[3] > 99_900);
  assert.ok(Number.isFinite(full[0]) && Number.isFinite(half[0]));
  t.diagnostic(`rss ${full[0]} MiB (node ${full[1]}, core ${full[2]}) after ${full[3]} m against ${half[0]} MiB after ${half[3]} m: ratio ${full[0] / half[0]}`);
});

test("v05 the protocol serves a long-freeway id with a LongEpisode and a hash record at the end", { skip }, () => {
  const engine = { source_sha256: "0", native_core_sha256: null, node: process.version };
  let { state } = handleMessage(initialState({ engine }), { type: "hello", protocol_version: "1.0" });
  const reset = handleMessage(state, { type: "reset", scenario_id: "long-freeway/10km", seed: 1, options: { backend: "cpp" } });
  assert.equal(reset.reply.type, "observation", JSON.stringify(reset.reply).slice(0, 300));
  assert.ok(reset.state.episode instanceof LongEpisode);
  assert.equal(reset.reply.obs.ego.id, "ego");
  const step = handleMessage(reset.state, { type: "step", tick: 1, action: null });
  assert.equal(step.reply.type, "step_result");
  reset.state.episode.close();
});

// ---- Task 7: step watch (L2) and live-heap checkpoints (L4) ----
const agentRow = (id, x, extra = {}) => ({ id, position_m: [x, 0, 0], velocity_mps: [27, 0, 0], ...extra });

test("v05 StepWatch counts a step above 5 m, a non-finite position, and ignores an id that is new or gone", () => {
  const watch = new StepWatch();
  watch.push([agentRow("a", 0), agentRow("b", 100)]);
  watch.push([agentRow("a", 2.7), agentRow("b", 102.7), agentRow("c", 500)]); // c is new: no step
  watch.push([agentRow("a", 5.4), agentRow("c", 511)]); // b is gone; c moved 11 m
  watch.push([agentRow("a", Number.NaN), agentRow("c", 513.7)]);
  const result = watch.result();
  assert.equal(result.teleports, 1);
  assert.equal(result.nonfinite, 1);
  assert.ok(Math.abs(result.max_step_m - 11) < 1e-9);
  assert.equal(result.limit_m, 5);
});

const checkpointsOf = ({ distance, every, collect }) => {
  const url = pathToFileURL(new URL("./long-episode.mjs", import.meta.url).pathname).href;
  const code = `import { LongEpisode } from ${JSON.stringify(url)};
    const e = new LongEpisode({ scenarioId: "long-freeway/10km", seed: 1, demand: "heavy", distance_m: ${distance}, heapCheckpointM: ${every} });
    e.reset(); while (!e.ended) e.step(null);
    console.log(JSON.stringify(e.longBlock().checkpoints)); e.close();`;
  return JSON.parse(execFileSync(process.execPath, [...(collect ? ["--expose-gc"] : []), "--input-type=module", "-e", code], { encoding: "utf8", env: { ...process.env } }).trim());
};

test("v05 a run with heapCheckpointM samples the live heap after a forced gc at each multiple of the spacing, with the core VmHWM", { skip }, () => {
  const rows = checkpointsOf({ distance: 12_000, every: 4_000, collect: true });
  assert.equal(rows.length, 3, JSON.stringify(rows));
  assert.deepEqual(rows.map(row => row.at_m), [4_000, 8_000, 12_000]);
  for (const row of rows) {
    assert.equal(row.gc, true);
    assert.ok(row.heap_used_mib > 1 && row.core_hwm_mib > 1 && row.node_rss_mib > row.heap_used_mib && row.distance_m >= row.at_m, JSON.stringify(row));
  }
  assert.ok(rows.every((row, n) => n === 0 || row.distance_m > rows[n - 1].distance_m));
  assert.equal(checkpointsOf({ distance: 12_000, every: 4_000, collect: false }).every(row => row.gc === false), true, "without --expose-gc the sample is marked as not collected");
});

// ---- Task 7, L6: the full-micro twin of a long run (the whole road is the window) ----
test("v05 a full build puts every ghost of the road on it from the start, keeps the window arithmetic, and never retires", { skip }, () => {
  const windowed = buildScenario("long-freeway/10km", 1, { demand: "heavy" });
  const full = buildScenario("long-freeway/10km", 1, { demand: "heavy", full: true });
  assert.equal(full.long.full, true);
  assert.equal(full.long.start_m, windowed.long.start_m, "the ego starts where it does in the windowed run");
  assert.equal(full.long.ghost_seed, windowed.long.ghost_seed, "the same ghost field");
  assert.ok(full.long.prefill.count > 5 * windowed.long.prefill.count, `full ${full.long.prefill.count} against windowed ${windowed.long.prefill.count} cars`);
  assert.ok(full.long.rear_m >= full.long.road_m && full.long.front_m >= full.long.road_m && full.long.margin_m >= full.long.road_m);
  const episode = new LongEpisode({ build: full });
  episode.reset();
  for (let i = 0; i < 400; i++) episode.step(null);
  const long = episode.longBlock();
  assert.equal(long.retired, 0);
  assert.ok(long.materialized >= full.long.prefill.count - 2, `${long.materialized} cars on the road at the start`);
  assert.equal(long.conserved, true);
  episode.close();
});
