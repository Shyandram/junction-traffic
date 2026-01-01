import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { compareEgoBraking } from "./corridor-ego-braking-demo.mjs";
import { compareMovingCrash } from "./corridor-moving-crash-demo.mjs";
import { runPileup } from "./corridor-pileup-demo.mjs";
import { corridorVehicleFootprint } from "./corridor-world.mjs";
import { excursionAccel, excursionProfile, excursionVelocity, movingRow, runScripted, smoothstep, twoLaneScenario } from "./g32/scripted-actor.mjs";
import { cutterLdboAtBrakeOnset, e1Cases, e2Cases, e3Cases, e7Measures, existingDemoBaselines, runE1, runE2, runE3 } from "./g32/baseline-scenarios.mjs";
import { spacingFrontToFront, traceFromFrames } from "./g32/measure.mjs";
import { digestOf, gridFreezeProblems } from "./g32/neutrality.mjs";

const loadParams = () => JSON.parse(readFileSync(join(import.meta.dirname, "g32", "acceptance-params.json"), "utf8"));
const grid = loadParams().baseline_grid;

test("g32 smoothstep clamps outside [0, 1] and hits 0, 0.5, 1", () => {
  assert.equal(smoothstep(-1), 0);
  assert.equal(smoothstep(0), 0);
  assert.equal(smoothstep(0.5), 0.5);
  assert.equal(smoothstep(1), 1);
  assert.equal(smoothstep(2), 1);
});

test("g32 excursionProfile ramps out, holds and returns exactly", () => {
  const p = excursionProfile({ offset_m: 1, ramp_s: 2, hold_s: 2, back_s: 2 });
  assert.deepEqual([0, 2, 3, 4, 6].map((t) => p(t)), [0, 1, 1, 1, 0]);
  assert.equal(p(7), 0);
  assert.ok(Math.abs(p(1) - 0.5) < 1e-12); // smoothstep(0.5)=0.5
});

test("g32 excursionVelocity and excursionAccel match numerical finite differences of excursionProfile and yaw", () => {
  const spec = { offset_m: 1.36, ramp_s: 2, hold_s: 2, back_s: 2 };
  const p = excursionProfile(spec);
  const v = excursionVelocity(spec);
  const a = excursionAccel(spec);
  const h = 1e-5; // assumed: small central-difference step for derivative check
  const speed = 15;
  for (const t of [0.5, 1.0, 1.5, 3.0, 4.5, 5.0, 5.5]) {
    const numVy = (p(t + h) - p(t - h)) / (2 * h);
    assert.ok(Math.abs(v(t) - numVy) < 1e-8, `vy mismatch at t=${t}`);
    const yawRate = (speed * a(t)) / (speed * speed + v(t) * v(t));
    const numYawRate = (Math.atan2(v(t + h), speed) - Math.atan2(v(t - h), speed)) / (2 * h);
    assert.ok(Math.abs(yawRate - numYawRate) < 1e-8, `yaw_rate mismatch at t=${t}`);
  }
  for (const t of [0, 2, 4, 6, 7]) assert.equal(v(t), 0);
});

test("g32 movingRow yaw follows the lateral velocity and has the physics.moving fields", () => {
  const r = movingRow({ id: "ego", x_m: 10, y_m: 0.5, speed_mps: 15, vy_mps: 0.5 });
  assert.deepEqual(Object.keys(r).sort(), ["agent_id", "position_m", "velocity_mps", "yaw_rad", "yaw_rate_rad_s"]);
  assert.ok(Math.abs(r.yaw_rad - Math.atan2(0.5, 15)) < 1e-12);
});

test("g32 twoLaneScenario builds main and adjacent lanes with optional roadside_stops and lane_change_zones", () => {
  const s = twoLaneScenario({ length_m: 500, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: 10 });
  assert.equal(s.manifest.step_ns, 100_000_000);
  assert.equal(s.manifest.duration_ticks, 10);
  assert.deepEqual(s.map.lanes.map((l) => l.id), ["main", "adjacent"]);
  assert.deepEqual(s.map.lanes.map((l) => l.centerline_m[0][1]), [0, 3.5]);
  assert.equal(s.map.roadside_stops, undefined);
  assert.equal(s.map.lane_change_zones, undefined);
});

test("g32 runScripted steps CorridorWorld tick by tick with driver(tick, lastFrame)", () => {
  const s = twoLaneScenario({ length_m: 200, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: 3 });
  const seen = [];
  const frames = runScripted(s, (tick, lastFrame) => {
    seen.push([tick, lastFrame?.observation?.tick ?? null]);
    return { target_tick: tick };
  });
  assert.equal(frames.length, 3);
  assert.deepEqual(seen, [[1, null], [2, 1], [3, 2]]);
});

test("g32 an E1 crossing case runs on CorridorWorld, the ego is physics-moving and t0 is finite", () => {
  const c = e1Cases(grid).find((x) => x.kind === "crossing" && x.value_m === 0.5);
  const r = runE1(c);
  assert.equal(r.outcome, "ok");
  assert.equal(r.metrics.ego_physics_state_moving, true);
  assert.ok(Number.isFinite(r.metrics.t0_s));
  assert.equal(r.metrics.crossed_line, true);
  assert.ok(r.metrics.same_lane_rear && r.metrics.adjacent_lane);
});

test("g32 a centre-only case below the line has t0 null and crossed_line false", () => {
  const r = runE1(e1Cases(grid).find((x) => x.kind === "centre" && x.value_m === 0.3));
  assert.equal(r.outcome, "ok");
  assert.equal(r.metrics.t0_s, null);
  assert.equal(r.metrics.crossed_line, false);
});

test("g32 a centre-only case at 0.5 m stays below the lane line with t0 null and crossed_line false", () => {
  const r = runE1(e1Cases(grid).find((x) => x.kind === "centre" && x.value_m === 0.5));
  assert.equal(r.outcome, "ok");
  assert.equal(r.metrics.t0_s, null);
  assert.equal(r.metrics.crossed_line, false);
});

test("g32 an E1 case starts followers at speed with thw x speed spacing and returns ego laterally to 0", () => {
  const c = e1Cases(grid).find((x) => x.kind === "crossing" && x.value_m === 0.5 && x.speed_mps === 15 && x.follower_thw_s === 2.0);
  const dt_s = c.step_ns / 1e9;
  const r = runE1(c);
  const ego = traceFromFrames(r.frames, "ego", dt_s);
  const same = traceFromFrames(r.frames, "same_lane_rear", dt_s);
  const adj = traceFromFrames(r.frames, "adjacent_lane", dt_s);
  // Tick 2 is the pre-takeover frame where all 3 vehicles are active at entry speed and spacing.
  const expectedSpacing = c.follower_thw_s * c.speed_mps;
  const sameGapAt2 = spacingFrontToFront(same, ego).find((s) => s.tick === 2);
  const adjGapAt2 = spacingFrontToFront(adj, ego).find((s) => s.tick === 2);
  assert.ok(Math.abs(sameGapAt2.spacing_m - expectedSpacing) < 1e-9);
  assert.ok(Math.abs(adjGapAt2.spacing_m - expectedSpacing) < 1e-9);
  assert.equal(same.speed[0], c.speed_mps);
  assert.equal(sameGapAt2.follower_speed_mps, c.speed_mps);
  assert.equal(adjGapAt2.follower_speed_mps, c.speed_mps);
  // Ego lateral excursion starts at 0, hits offset_m during hold, and returns to 0.
  assert.equal(ego.y[0], 0);
  assert.ok(Math.abs(Math.max(...ego.y) - c.offset_m) < 1e-12);
  assert.equal(ego.y.at(-1), 0);
});

test("g32 runE1 sends physics.moving until clearTick, clears ego on clearTick, and scales with takeover_tick", () => {
  const c = e1Cases(grid).find((x) => x.kind === "crossing" && x.value_m === 0.5);
  const takeover = 5;
  const dt_s = c.step_ns / 1e9;
  const baseRun = runE1(c);
  const r = runE1(c, { takeover_tick: takeover });
  assert.ok(r.frames.length > baseRun.frames.length);
  const clearIdx = r.frames.findIndex((f) => f.events.some((e) => e.type === "vehicle_cleared" && e.agent_id === "ego"));
  assert.ok(clearIdx >= takeover - 1 + Math.round((c.ramp_s + c.hold_s + c.back_s) / dt_s));
  assert.equal(r.frames.length, clearIdx + 2);
  assert.equal(r.frames[clearIdx - 1].observation.agents.find((a) => a.id === "ego")?.physics_state, "moving");
  assert.equal(r.frames[clearIdx].observation.agents.some((a) => a.id === "ego"), false);
  assert.equal(r.frames[clearIdx + 1].observation.agents.some((a) => a.id === "ego"), false);
  const ego = traceFromFrames(r.frames, "ego", dt_s);
  assert.ok(Math.abs(Math.max(...ego.y) - c.offset_m) < 1e-12);
});

test("g32 a centre case above the line crosses and has finite t0 and crossed_line true", () => {
  const r = runE1(e1Cases(grid).find((x) => x.kind === "centre" && x.value_m === 1.0));
  assert.equal(r.outcome, "ok");
  assert.ok(Number.isFinite(r.metrics.t0_s));
  assert.equal(r.metrics.crossed_line, true);
});

test("g32 the E1 grid has speeds x thw x (centre offsets + crossings) cases", () => {
  assert.equal(e1Cases(grid).length, 2 * 2 * (3 + 4));
});

test("g32 an infeasible crossing (offset too small to cross) is a no_event outcome with null metrics, and the grid still counts it", () => {
  const tiny = structuredClone(grid);
  tiny.e1.crossings_m = [-5]; // negative crossing: never crosses the lane line
  const cases = e1Cases(tiny);
  const r = runE1(cases.find((x) => x.kind === "crossing"));
  assert.equal(r.outcome, "no_event");
  assert.equal(r.metrics, null);
  assert.ok(cases.length >= 1);
});

test("g32 an E1 run without takeover is a no_event outcome with null metrics", () => {
  const c = e1Cases(grid).find((x) => x.kind === "crossing" && x.value_m === 0.5);
  const r = runE1(c, { takeover_tick: null });
  assert.equal(r.outcome, "no_event");
  assert.equal(r.metrics, null);
});

test("g32 two runs of the same case are byte-identical", () => {
  const c = e1Cases(grid)[0];
  assert.equal(digestOf(runE1(c).frames), digestOf(runE1(c).frames));
});

test("g32 the grid is an argument, not a literal: changing it changes the case count", () => {
  const g = structuredClone(grid);
  g.e1.speeds_mps = [15];
  assert.equal(e1Cases(g).length, 1 * 2 * 7);
});

test("g32 the e1 grid matches grid-freeze.json or a ledgered ruling chain", () => {
  const freezePath = join(import.meta.dirname, "g32", "grid-freeze.json");
  assert.equal(existsSync(freezePath), true);
  const freeze = JSON.parse(readFileSync(freezePath, "utf8"));
  assert.match(freeze.sections?.e1?.sha256 ?? "", /^[0-9a-f]{64}$/);
  const problems = gridFreezeProblems({
    paramsPath: join(import.meta.dirname, "g32", "acceptance-params.json"),
    freezePath,
  });
  assert.deepEqual(problems, []);
});

test("g32 E2 has 36 cases and E3 has 18", () => {
  assert.equal(e2Cases(grid).length, 36);
  assert.equal(e3Cases(grid).length, 18);
});

test("g32 an E2 case has a finite t0, the cutter is physics-moving, and a headway recovery is reported", () => {
  const c = e2Cases(grid)[0];
  const dt_s = c.step_ns / 1e9;
  const r = runE2(c);
  assert.equal(r.outcome, "ok");
  assert.equal(r.metrics.ego_physics_state_moving, true);
  assert.equal(r.metrics.cutter_speed_mps, c.cutter_speed_mps);
  assert.ok(Number.isFinite(r.metrics.t0_s));
  assert.ok(Number.isFinite(r.metrics.rear_min_speed_mps));
  assert.ok(Math.abs(r.metrics.pre_thw_s - 3.0) < 1e-9);
  assert.ok(
    r.metrics.thw_at_t0_realised_s !== null
      ? Number.isFinite(r.metrics.thw_at_t0_realised_s) && r.metrics.thw_at_t0_realised_s > 0
      : (typeof r.metrics.thw_at_t0_reason === "string" && r.metrics.thw_at_t0_reason.length > 0),
  );
  assert.ok(r.metrics.same_lane_rear.headway_recovery !== null);
  assert.ok(["recovered", "time_s"].every((k) => k in r.metrics.same_lane_rear.headway_recovery));
  const ego = traceFromFrames(r.frames, "ego", dt_s);
  const rear = traceFromFrames(r.frames, "same_lane_rear", dt_s);
  const oldLeader = traceFromFrames(r.frames, "old_leader", dt_s);
  assert.equal(ego.y[0], c.lane_width_m);
  assert.equal(ego.y.at(-1), 0);
  assert.equal(ego.speed[1], c.cutter_speed_mps);
  // Cutter reaches y=0 at lcStart + lane_change_duration_s and not before.
  const iStart = ego.tick.indexOf(60);
  const iEnd = ego.tick.indexOf(60 + Math.round(c.lane_change_duration_s / dt_s));
  assert.ok(iStart > 0 && iEnd > iStart);
  assert.equal(ego.y[iStart], c.lane_width_m);
  assert.equal(ego.vy[iStart], 0);
  assert.ok(ego.y[iStart + 1] < c.lane_width_m && ego.vy[iStart + 1] < 0);
  assert.ok(ego.y[iEnd - 1] > 0 && ego.vy[iEnd - 1] < 0);
  assert.equal(ego.y[iEnd], 0);
  assert.equal(ego.vy[iEnd], 0);
  assert.ok(Math.abs(ego.t_s[iEnd] - ego.t_s[iStart] - c.lane_change_duration_s) < 1e-12);
  // Pre-cut-in headway to old_leader during [t0-5, t0-1] matches the 3.0 s setup before rear reacts.
  const preGaps = spacingFrontToFront(rear, oldLeader).filter(
    (g) => g.t_s >= r.metrics.t0_s - 5 - 1e-9 && g.t_s <= r.metrics.t0_s - 1 + 1e-9,
  );
  assert.ok(preGaps.length > 0);
  for (const g of preGaps) assert.ok(Math.abs(g.spacing_m / g.follower_speed_mps - 3.0) < 1e-9);
  // At t0_s, ego's longitudinal position matches nominal rear(t0_s) + thw_at_t0_s * speed_mps.
  const idx = ego.t_s.findIndex((t) => t >= r.metrics.t0_s);
  assert.ok(idx > 0);
  const alpha = (r.metrics.t0_s - ego.t_s[idx - 1]) / (ego.t_s[idx] - ego.t_s[idx - 1]);
  const egoXAtT0 = ego.x[idx - 1] + alpha * (ego.x[idx] - ego.x[idx - 1]);
  const nominalRearXAtT0 = rear.x[0] + (r.metrics.t0_s - rear.t_s[0]) * c.speed_mps;
  assert.ok(Math.abs((egoXAtT0 - nominalRearXAtT0) - c.thw_at_t0_s * c.speed_mps) < 1e-6);
});

test("g32 E2 stratified cases cover every grid axis value and record realised t0 THW, pre_thw_s and min rear speed", () => {
  const all = e2Cases(grid);
  const pick = (v, slower, dur, thw) => all.find(
    (c) => c.speed_mps === v && c.cutter_slower_by_mps === slower && c.lane_change_duration_s === dur && c.thw_at_t0_s === thw,
  );
  const sample = [
    pick(15, 0, 2, 0.5),
    pick(15, 3, 4, 1.0),
    pick(15, 6, 2, 2.0),
    pick(25, 0, 4, 2.0),
    pick(25, 3, 2, 0.5),
    pick(25, 6, 4, 1.0),
  ];
  assert.ok(sample.every(Boolean));
  assert.deepEqual([...new Set(sample.map((c) => c.speed_mps))].sort((a, b) => a - b), [...grid.e2.speeds_mps].sort((a, b) => a - b));
  assert.deepEqual([...new Set(sample.map((c) => c.cutter_slower_by_mps))].sort((a, b) => a - b), [...grid.e2.cutter_slower_by_mps].sort((a, b) => a - b));
  assert.deepEqual([...new Set(sample.map((c) => c.lane_change_duration_s))].sort((a, b) => a - b), [...grid.e2.lane_change_duration_s].sort((a, b) => a - b));
  assert.deepEqual([...new Set(sample.map((c) => c.thw_at_t0_s))].sort((a, b) => a - b), [...grid.e2.thw_at_t0_s].sort((a, b) => a - b));
  for (const c of sample) {
    const dt_s = c.step_ns / 1e9;
    const r = runE2(c);
    assert.equal(r.outcome, "ok", c.id);
    assert.equal(r.metrics.cutter_speed_mps, c.cutter_speed_mps, c.id);
    assert.ok(Number.isFinite(r.metrics.rear_min_speed_mps) && r.metrics.rear_min_speed_mps >= 0, c.id);
    // pre_thw_s is measured (mean over pre_thw_window_s), not the 3.0 s set-up value; it must be finite and positive.
    assert.ok(Number.isFinite(r.metrics.pre_thw_s) && r.metrics.pre_thw_s > 0, `${c.id} pre_thw_s=${r.metrics.pre_thw_s}`);
    console.log(`# e2-stratified ${JSON.stringify({ id: c.id, pre_thw_s: r.metrics.pre_thw_s, thw_at_t0_realised_s: r.metrics.thw_at_t0_realised_s, rear_min_speed_mps: r.metrics.rear_min_speed_mps })}`);
    assert.ok(r.metrics.same_lane_rear.headway_recovery !== null, c.id);
    assert.ok(
      r.metrics.thw_at_t0_realised_s !== null
        ? Number.isFinite(r.metrics.thw_at_t0_realised_s) && r.metrics.thw_at_t0_realised_s >= c.thw_at_t0_s - 1e-6
        : (typeof r.metrics.thw_at_t0_reason === "string" && r.metrics.thw_at_t0_reason.length > 0),
      c.id,
    );
    const ego = traceFromFrames(r.frames, "ego", dt_s);
    const iStart = ego.tick.indexOf(60);
    const iEnd = ego.tick.indexOf(60 + Math.round(c.lane_change_duration_s / dt_s));
    assert.ok(ego.y[iEnd - 1] > 0 && ego.y[iEnd] === 0, c.id);
    assert.ok(Math.abs(ego.t_s[iEnd] - ego.t_s[iStart] - c.lane_change_duration_s) < 1e-12, c.id);
  }
});

test("g32 an E2 case without takeover is no_event with null metrics", () => {
  const r = runE2(e2Cases(grid)[0], { takeover_tick: null });
  assert.equal(r.outcome, "no_event");
  assert.equal(r.metrics, null);
});

test("g32 E2 records ldbo_m with Olleja sign convention or null with a reason", () => {
  const frames = [
    { observation: { tick: 60, agents: [{ id: "ego", position_m: [10, 2.87, 0], yaw_rad: 0, length_m: 4.63, width_m: 1.78 }] } }, // nearest edge 2.87 - 0.89 = 1.98 > 1.75 => -0.23 m
    { observation: { tick: 61, agents: [{ id: "ego", position_m: [10, 2.64, 0], yaw_rad: 0, length_m: 4.63, width_m: 1.78 }] } }, // nearest edge 1.75 => 0 m
    { observation: { tick: 62, agents: [{ id: "ego", position_m: [10, 2.4, 0], yaw_rad: 0, length_m: 4.63, width_m: 1.78 }] } },  // nearest edge 1.51 < 1.75 => +0.24 m
  ];
  assert.ok(Math.abs(cutterLdboAtBrakeOnset(frames, "ego", { tick: 61, onset_s: 6.0 }, 0.1, { line_y_m: 1.75, direction: -1 }).ldbo_m - (-0.23)) < 1e-12);
  assert.ok(Math.abs(cutterLdboAtBrakeOnset(frames, "ego", { tick: 62, onset_s: 6.1 }, 0.1, { line_y_m: 1.75, direction: -1 }).ldbo_m) < 1e-12);
  assert.ok(Math.abs(cutterLdboAtBrakeOnset(frames, "ego", { tick: 63, onset_s: 6.2 }, 0.1, { line_y_m: 1.75, direction: -1 }).ldbo_m - 0.24) < 1e-12);
  assert.deepEqual(cutterLdboAtBrakeOnset(frames, "ego", null, 0.1, { line_y_m: 1.75, direction: -1 }), { ldbo_m: null, ldbo_reason: "rear_never_braked" });

  const r = runE2(e2Cases(grid)[0]);
  assert.equal(r.outcome, "ok");
  assert.ok(
    r.metrics.ldbo_m !== null
      ? Number.isFinite(r.metrics.ldbo_m) && r.metrics.ldbo_reason === null
      : typeof r.metrics.ldbo_reason === "string" && r.metrics.ldbo_reason.length > 0,
  );
});

test("g32 an E3 case where the lead never bypasses is no_event, not a pass", () => {
  const g = structuredClone(grid);
  g.e3.zone_start_before_obstruction_m = [0.5];
  g.e3.speeds_mps = [25];
  const rows = e3Cases(g).map(runE3);
  assert.ok(rows.every((r) => r.outcome === "no_event" && r.metrics === null));
  assert.equal(e3Cases(g).length, rows.length);
});

test("g32 an E3 case that does bypass reports a positive reveal gap", () => {
  const cases = e3Cases(grid);
  const results = cases.map((c) => ({ c, r: runE3(c) }));
  assert.ok(results.every(({ r }) => r.outcome === "ok" || r.outcome === "no_event"));
  const hit = results.find(({ r }) => r.outcome === "ok");
  assert.ok(hit, "expected at least one E3 case in the grid to bypass");
  const { c, r: ok } = hit;
  assert.equal(ok.metrics.lead_bypassed, true);
  assert.equal(ok.metrics.rear_bypassed, false);
  assert.ok(Number.isFinite(ok.metrics.t0_s));
  assert.ok(Number.isFinite(ok.metrics.pre_thw_s));
  assert.ok(typeof ok.metrics.headway_recovery_note === "string" && ok.metrics.headway_recovery_note.length > 0);
  assert.ok(ok.metrics.reveal_gap_m > 0);
  for (const key of ["first_brake", "peak_decel_mps2", "peak_jerk", "min_ttc", "safety_brake_events", "headway_recovery"]) {
    assert.ok(key in ok.metrics.same_lane_rear, key);
  }
  assert.equal(ok.frames.some((f) => f.events.some((e) => e.type === "lane_change_start" && e.agent_id === "same_lane_rear")), false);
  const dt_s = c.step_ns / 1e9;
  const rear = traceFromFrames(ok.frames, "same_lane_rear", dt_s);
  assert.ok(rear.y.every((y) => Math.abs(y) < 1e-9));
  const idx = rear.t_s.findIndex((t) => t >= ok.metrics.t0_s);
  assert.ok(idx > 0);
  const alpha = (ok.metrics.t0_s - rear.t_s[idx - 1]) / (rear.t_s[idx] - rear.t_s[idx - 1]);
  const rearXAtT0 = rear.x[idx - 1] + alpha * (rear.x[idx] - rear.x[idx - 1]);
  const carLen = corridorVehicleFootprint("car").length_m;
  const expectedRevealGap = (c.stop_s_m - carLen / 2) - (rearXAtT0 + rear.length_m / 2);
  assert.ok(Math.abs(ok.metrics.reveal_gap_m - expectedRevealGap) < 1e-9);
});

test("g32 existingDemoBaselines returns the demos' own outputs unchanged", () => {
  const b = existingDemoBaselines();
  assert.deepEqual(b.moving_crash, compareMovingCrash());
  assert.deepEqual(b.ego_braking, compareEgoBraking());
  assert.deepEqual(b.pileup["2"], runPileup(2));
  assert.deepEqual(
    Object.keys(b.e7["2"]["clear-access"]).sort(),
    ["first_contact_count", "follower_first_brake_tick", "follower_peak_decel_mps2", "recovery_time_s"],
  );
});

test("g32 e7Measures extracts the four registered E7 fields from pileup and pileup-response outputs", () => {
  const m = e7Measures(
    { step_ns: 100_000_000, first_contacts: [{ tick: 10 }, { tick: 20 }] },
    { first_contact_tick: 10, main_reopen_tick: 110, braking: { follower: { peak_deceleration_mps2: 3.5, first_brake_tick: 12 } } },
  );
  assert.deepEqual(m, {
    first_contact_count: 2,
    follower_peak_decel_mps2: 3.5,
    follower_first_brake_tick: 12,
    recovery_time_s: 10,
  });
});

test("g32 the e2 and e3 grids match grid-freeze.json or a ledgered ruling chain", () => {
  const freezePath = join(import.meta.dirname, "g32", "grid-freeze.json");
  assert.equal(existsSync(freezePath), true);
  const freeze = JSON.parse(readFileSync(freezePath, "utf8"));
  assert.match(freeze.sections?.e2?.sha256 ?? "", /^[0-9a-f]{64}$/);
  assert.match(freeze.sections?.e3?.sha256 ?? "", /^[0-9a-f]{64}$/);
  const problems = gridFreezeProblems({
    paramsPath: join(import.meta.dirname, "g32", "acceptance-params.json"),
    freezePath,
  });
  assert.deepEqual(problems, []);
});
