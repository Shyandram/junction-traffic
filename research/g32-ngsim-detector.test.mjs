// G32 phase A Task 6: NGSIM cut-in detector and quality counters, synthetic trajectories only. No real data is read here.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseRow, buildTracks, detectCutIns, cutInFeatures, followerResidual, assignGroup, groupsOf, thwRecovery, FT_TO_M } from "./g32/ngsim-detector.mjs";
import { TIME_EPS_S } from "./g32/smooth.mjs";
import { qualityCounts } from "./g32/ngsim-quality.mjs";
import { headwayRecovery } from "./g32/measure.mjs";

const params = JSON.parse(readFileSync(join(import.meta.dirname, "g32", "acceptance-params.json"), "utf8"));
// The smoothing cutoff is registered in the params (3, Thiemann et al. 2008, G32A-15); the tests use the registered params as they are.
const cfg = { ngsim: params.ngsim };

// ---------------------------------------------------------------------------------------------------------------
// Synthetic scenario S1 (10 Hz, frames k = -80 .. 260 + 10 R, t = k / 10).
// Lane k spans lat [3(k-1), 3k): the boundary between lane 2 and lane 3 is 6.0 m.
//   c (cutter, car 4.5 x 1.8 m): lane 2 -> 3. lat = clamp(5 + s, 2, 9) with s = t (a 1 m/s ramp from t = -3 to t = 4); the
//      lane changes at the first frame with lat >= 6.0 (t = 1.0). The kinks of the ramp lie 3 s or more from the points
//      where the test reads the smoothed lat, so the smoothed ramp is exactly linear there and t0 is analytic:
//      front edge = lat + 0.9 = 6.0  ->  lat = 5.1  ->  t0 = 0.1 s.
//   f (new follower): lane 3, lat 7.5. Speed 20 m/s, decelerates at 2 m/s^2 from t0 for 3 s, holds, then re-accelerates
//      at 1 m/s^2 to 20 m/s. Its preceding is o before the change and c from the change on.
//   o (old leader): lane 3, lat 7.5, 40 m (front to front) ahead of f at t < t0. b: lane 2, lat 4.4, far ahead (background
//      so that the lane medians are 4.4 and 7.5 and the 5.95 m midpoint separates the two lanes of every row).
// Options (each changes one thing): secondChangeAtS (the cutter moves to lane 6 from that second on: one candidate event
// only), cls, laneTo, noFollower, ridesBoundaryFor_s (the cutter dwells at 5.8 m for that many seconds before crossing),
// overrun, invertLanesAtS (f is labelled lane 4 from then on; f then also forms a second lane-change candidate, lane 3 -> 4 with no
// lateral motion, which the detector excludes as boundary_ride, so exclusions show two entries there), dropFramesFromS / dropForS / vehicle, duplicateRow,
// mislabelRows (the first rows of f get lane 2), followerNeverRecovers, bystander (x: lane 4, lat 7.0, a vehicle that is neither
// cutter, follower nor old leader), mirror (lat -> 12 - lat and lane -> 5 - lane on mainline lanes: a lane 3 -> 2 change, direction -1),
// earlierChangeAtS (the cutter is in lane 6 before that second: one earlier non-candidate change), followerCls (class of f), followerFlipDelayS (f's preceding
// turns to c that many seconds after the lane change).
function S1(o = {}) {
  const R = o.ridesBoundaryFor_s ?? 0, kEnd = 260 + Math.round(10 * R), kLc = 10 + Math.round(10 * R);
  const rows = [];
  const xF = [];
  { // follower longitudinal position by trapezoid integration of its piecewise-linear speed (kinks lie on the 0.1 s grid)
    let x = 0;
    for (let k = -80; k <= kEnd; k++) { if (k > -80) x += 0.5 * (vF(k - 1) + vF(k)) * 0.1; xF[k + 80] = x; }
    const x0 = xF[80];   // f is at x = 0 when t = 0 (20 t before t0)
    for (let i = 0; i < xF.length; i++) xF[i] -= x0;
  }
  function vF(k) {
    if (o.followerNeverRecovers) return 20;
    const t = k / 10;
    if (t <= 0.1 + 1e-9) return 20;
    if (t <= 3.1 + 1e-9) return 20 - 2 * (t - 0.1);
    if (t <= 9.1 + 1e-9) return 14 + (t - 3.1);
    return 20;
  }
  const mk = (id, k, f) => ({ vehicle_id: id, frame_id: k + 1000, t_s: k / 10, lat_m: 0, lon_m: 0, len_m: 4.5, wid_m: 1.8, cls: 2, v_mps: 20, lane: 3,
    preceding: 0, following: 0, spacing_m: 0, location: "us-101", ...f });
  const kRide0 = 8;
  const sOf = (k) => (R === 0 || k <= kRide0 ? k : k < kRide0 + Math.round(10 * R) ? kRide0 : k - Math.round(10 * R));
  for (let k = -80; k <= kEnd; k++) {
    const lat = Math.min(9, Math.max(2, 5 + sOf(k) / 10)), t = k / 10;
    let lane = lat >= 6 - 1e-9 ? (o.laneTo ?? 3) : 2;
    if (o.secondChangeAtS !== undefined && t >= o.secondChangeAtS - 1e-9) lane = 6;
    if (o.earlierChangeAtS !== undefined && t < o.earlierChangeAtS - 1e-9) lane = 6;
    if (o.vehicle === "c" && o.dropFramesFromS !== undefined && t >= o.dropFramesFromS - 1e-9 && t < o.dropFramesFromS + o.dropForS - 1e-9) continue;
    rows.push(mk("c", k, { lat_m: lat, lon_m: 15 + 20 * t, cls: o.cls ?? 2, lane }));
  }
  if (!o.noFollower) {
    for (let k = -80; k <= kEnd; k++) {
      const t = k / 10;
      if (o.vehicle === "f" && o.dropFramesFromS !== undefined && t >= o.dropFramesFromS - 1e-9 && t < o.dropFramesFromS + o.dropForS - 1e-9) continue;
      const x = xF[k + 80], after = k >= kLc, flipped = k >= kLc + Math.round(10 * (o.followerFlipDelayS ?? 0));
      let spacing = after ? 15 + 20 * t - x : 40 + 20 * t - x;
      if (after && o.overrun) spacing = 3;
      let lane = 3;
      if (o.invertLanesAtS !== undefined && t >= o.invertLanesAtS - 1e-9) lane = 4;
      if (o.mislabelRows && k >= -80 && k < -80 + o.mislabelRows) lane = 2;
      rows.push(mk("f", k, { lat_m: 7.5, lon_m: x, v_mps: vF(k), preceding: flipped ? "c" : "o", spacing_m: spacing, lane, cls: o.followerCls ?? 2 }));
    }
  }
  for (let k = -80; k <= kEnd; k++) rows.push(mk("o", k, { lat_m: 7.5, lon_m: 40 + 20 * (k / 10) }));
  for (let k = -80; k <= kEnd; k++) rows.push(mk("b", k, { lat_m: 4.4, lon_m: 500 + 20 * (k / 10), lane: 2 }));
  if (o.bystander) for (let k = -80; k <= kEnd; k++) rows.push(mk("x", k, { lat_m: 7.0, lon_m: 800 + 20 * (k / 10), lane: 4 }));
  if (o.duplicateRow) rows.push({ ...rows.find((r) => r.vehicle_id === "o" && r.frame_id === 1005) });
  return o.mirror ? rows.map((r) => ({ ...r, lat_m: 12 - r.lat_m, lane: r.lane >= 1 && r.lane <= 5 ? 5 - r.lane : r.lane })) : rows;
}

// Two independent copies of S1 in one data set: the second one has every id prefixed with "B", time + 100 s and frames + 5000.
function twoEvents() {
  const shift = (id) => (id === 0 ? 0 : `B${id}`);
  return [...S1(), ...S1().map((r) => ({ ...r, vehicle_id: shift(r.vehicle_id), preceding: shift(r.preceding), t_s: r.t_s + 100, frame_id: r.frame_id + 5000 }))];
}
const detect = (opts, c = cfg.ngsim) => detectCutIns(buildTracks(S1(opts), c), c);

test("g32 detects the synthetic cut-in with t0 at the body edge crossing", () => {
  const { events, exclusions } = detect();
  assert.equal(events.length, 1); assert.deepEqual(exclusions, {});
  const e = events[0];
  assert.equal(e.cutter, "c#1"); assert.equal(e.follower, "f#1"); assert.equal(e.old_leader, "o#1"); assert.equal(e.direction, 1);
  assert.deepEqual([e.lane_from, e.lane_to], [2, 3]);
  assert.ok(Math.abs(e.t_lane_change_s - 1.0) < 1e-9);
  assert.ok(Math.abs(e.boundary_lat_m - 6.0) < 1e-6);
  assert.ok(Math.abs(e.t0_s - 0.1) < 0.1 / 10);   // front edge = lat + 0.9 = 6.0 -> lat = 5.1 -> t = 0.1 s (tolerance 1/10 frame)
});
test("g32 excludes a second lane change within 5 s", () => assert.equal(detect({ secondChangeAtS: 4 }).exclusions.other_lane_change, 1));
test("g32 excludes a non-car, a ramp lane and a missing follower", () => {
  assert.deepEqual(detect({ cls: 3 }).events, []);
  assert.deepEqual(detect({ laneTo: 6 }).events, []);
  assert.equal(detect({ noFollower: true }).exclusions.no_follower, 1);
});
test("g32 excludes a boundary rider (lingers inside 0.6 m of the boundary for more than 3 s before the change)", () => {
  const r = detect({ ridesBoundaryFor_s: 4 });
  assert.equal(r.exclusions.boundary_ride, 1); assert.equal(r.events.length, 0);
  assert.equal(detect({ ridesBoundaryFor_s: 2 }).events.length, 1);   // below min_s is not excluded
});
test("g32 excludes an event whose leader gap goes negative and one with a lane order inversion", () => {
  assert.equal(detect({ overrun: true }).exclusions.leader_overrun, 1);
  assert.equal(detect({ invertLanesAtS: 3 }).exclusions.lane_order_inversion, 1);
});
test("g32 excludes an event whose cutter or follower track does not cover the analysis window", () => {
  const c = structuredClone(cfg.ngsim); c.cut_in.analysis_window_s = [-5, 40];   // the synthetic tracks end at 26 s
  assert.equal(detect({}, c).exclusions.short_track, 1);
});
test("g32 excludes a lane change without a t0 crossing and a follower without an old leader", () => {
  // the cutter's data start 0.5 s into the ramp: its body edge is already past the boundary at the first sample.
  const late = S1().filter((r) => !(r.vehicle_id === "c" && r.frame_id < 1005));
  assert.equal(detectCutIns(buildTracks(late, cfg.ngsim), cfg.ngsim).exclusions.t0_undefined, 1);
  // drop o: the follower's preceding before the change names a vehicle that has no track.
  const rows = S1().filter((r) => r.vehicle_id !== "o");
  assert.equal(detectCutIns(buildTracks(rows, cfg.ngsim), cfg.ngsim).exclusions.no_pre_leader, 1);
});
test("g32 splits a track at a time gap longer than 1 s and drops a duplicate time", () => {
  const t = buildTracks(S1({ dropFramesFromS: 2, dropForS: 1.5, vehicle: "f" }), cfg.ngsim);
  assert.ok(t.has("f#1") && t.has("f#2") && !t.has("f#3"));
  const d = buildTracks(S1({ duplicateRow: true }), cfg.ngsim);
  assert.equal(d.get("o#1").t_s.length, S1().filter((r) => r.vehicle_id === "o").length);
});
test("g32 the detector refuses to run while the smoothing cutoff is not registered", () => {
  const unregistered = structuredClone(params.ngsim); unregistered.smoothing.cutoff_T = null;   // a clone, so registering the value at Task 8 needs no test edit
  assert.throws(() => detectCutIns(buildTracks(S1(), unregistered), unregistered), /cutoff_T/);
  const tracks = buildTracks(S1(), cfg.ngsim), ev = detectCutIns(tracks, cfg.ngsim).events[0];
  assert.throws(() => cutInFeatures(ev, tracks, unregistered), /cutoff_T/);
});
test("g32 cutInFeatures: analytic max decel after the smoothing, recovered flag at the cap", () => {
  const tracks = buildTracks(S1(), cfg.ngsim); const ev = detectCutIns(tracks, cfg.ngsim).events[0];
  const f = cutInFeatures(ev, tracks, cfg.ngsim);
  assert.ok(f.max_decel_smoothed_mps2 > 0 && f.max_decel_smoothed_mps2 < 2);        // smoothing must pull the raw 2 m/s2 down
  assert.ok(Math.abs(f.max_decel_smoothed_mps2 - 0.6037181699428632) < 1e-6);        // regression pin (deterministic on this S1)
  assert.equal(f.recovered, true);
  assert.ok(Math.abs(f.headway_recovery_s - 3.7) < 1e-6);                            // regression pin: first grid sample at 90 percent of the pre headway
  assert.ok(Math.abs(f.pre_thw_s - 40 / 20) < 0.02);                                 // analytic: front-to-front spacing 40 m at 20 m/s
  assert.ok(Math.abs(f.pre_thw_s - 2.003376682620185) < 1e-6);                       // regression pin (the follower's smoothed speed dips a little before t0 + 1 s; Thiemann method (ii), cutoff 3)
  // the group speed and the replay's initial state come from the full-track smoothing (windows of 3 kernel widths do not reach the t0 kink)
  assert.ok(Math.abs(f.follower_speed_t0_minus_5s_mps - 20) < 1e-6);
  assert.ok(Math.abs(f.follower_lon_t0_minus_5s_m - (-98)) < 1e-3);                   // 20 m/s * (0.1 - 5) s
  const tn = buildTracks(S1({ followerNeverRecovers: true }), cfg.ngsim);
  const never = cutInFeatures(detectCutIns(tn, cfg.ngsim).events[0], tn, cfg.ngsim);
  assert.deepEqual([never.recovered, never.headway_recovery_s], [false, cfg.ngsim.cut_in.recovery_max_s]);
});
test("g32 the detector's recovery rule equals measure.headwayRecovery on the same series", () => {
  const cut = cfg.ngsim.cut_in;
  const detectorRecovery = (series, pre) => thwRecovery(series.map((thw_s, i) => ({ rel_s: i, thw_s })), pre, cut);
  const viaMeasure = (series, pre) => {   // follower at speed 10 and x 0; leader x = thw * 10, equal lengths: front-to-front spacing / speed = thw
    const ticks = series.map((_, i) => i);
    const fol = { tick: ticks, t_s: ticks, x: ticks.map(() => 0), speed: ticks.map(() => 10), length_m: 4 };
    const lead = { tick: ticks, t_s: ticks, x: series.map((v) => v * 10), speed: ticks.map(() => 10), length_m: 4 };
    return headwayRecovery(fol, lead, { t0_s: 0, pre_thw_s: pre, fraction: cut.recovery_fraction, max_s: cut.recovery_max_s });
  };
  const cases = [{ pre: 2, series: [1, 1.5, 1.9, 2.1] }, { pre: 2, series: [0.5, 0.6, 0.7, 0.8] }];
  for (const c of cases) assert.deepEqual(detectorRecovery(c.series, c.pre), viaMeasure(c.series, c.pre));
  assert.deepEqual(detectorRecovery(cases[0].series, 2), { time_s: 2, recovered: true });
  assert.deepEqual(detectorRecovery(cases[1].series, 2), { time_s: cut.recovery_max_s, recovered: false });
  assert.equal(thwRecovery([], 2, cut), null);
});
test("g32 assignGroup covers the band edges", () => {
  assert.deepEqual([0, 4.99, 5, 9.99, 10, 14.99, 15, 40].map((v) => assignGroup(v, cfg.ngsim)), ["[0,5)", "[0,5)", "[5,10)", "[5,10)", "[10,15)", "[10,15)", "[15,inf)", "[15,inf)"]);
  assert.equal(assignGroup(-1, cfg.ngsim), null);
  assert.deepEqual(groupsOf(7, cfg.ngsim), ["[5,10)", "all"]);
  const noAll = structuredClone(cfg.ngsim); noAll.groups.include_all = false;
  assert.deepEqual(groupsOf(7, noAll), ["[5,10)"]);
});
test("g32 parseRow converts units and never quotes a value in an error", () => {
  const header = ["Vehicle_ID", "Frame_ID", "Global_Time", "Local_X", "Local_Y", "v_length", "v_Width", "v_Class", "v_Vel", "v_Acc", "Lane_ID", "Preceding", "Following", "Space_Headway", "Time_Headway", "Location"];
  const fields = ["7", "12", "1118846980000", "10", "20", "15", "6", "2", "30", "0.5", "3", "5", "9", "100", "2.5", "us-101"];
  const r = parseRow(fields, header);
  assert.equal(r.vehicle_id, 7); assert.equal(r.t_s, 1118846980); assert.equal(r.lane, 3); assert.equal(r.cls, 2); assert.equal(r.location, "us-101");
  assert.ok(Math.abs(r.lat_m - 10 * 0.3048) < 1e-12 && Math.abs(r.lon_m - 20 * 0.3048) < 1e-12 && Math.abs(r.spacing_m - 30.48) < 1e-9);
  assert.ok(Math.abs(r.len_m - 4.572) < 1e-9 && Math.abs(r.v_mps - 9.144) < 1e-9);
  assert.equal(FT_TO_M, cfg.ngsim.ft_to_m);
  const bad = fields.slice(); bad[3] = "SECRET-123";
  assert.throws(() => parseRow(bad, header), (e) => /local_x/.test(e.message) && !/SECRET/.test(e.message));
  assert.throws(() => parseRow(fields, header.filter((h) => h !== "Lane_ID")), /lane_id/);
  for (const c of cfg.ngsim.select_columns) assert.ok(header.map((h) => h.toLowerCase()).includes(c), c);
});
test("g32 qualityCounts returns counts only, with the registered keys", () => {
  const counts = qualityCounts(() => S1().map((r) => r), cfg.ngsim);
  assert.deepEqual(Object.keys(counts).sort(), ["duplicate_rows", "duplicate_vehicle_time", "id_reuse_breaks", "lane_order_inversions", "lane_x_mismatch", "leader_missing_in_frame", "leader_overruns", "nonfinite_rows", "rows", "rows_by_class", "rows_by_lane", "track_time_gaps"]);
  for (const [k, v] of Object.entries(counts)) assert.ok(Number.isInteger(v) || Object.values(v).every(Number.isInteger), k);
  assert.equal(counts.rows, S1().length);
  assert.deepEqual([counts.leader_overruns, counts.leader_missing_in_frame, counts.lane_order_inversions, counts.lane_x_mismatch, counts.track_time_gaps, counts.duplicate_vehicle_time, counts.nonfinite_rows, counts.duplicate_rows, counts.id_reuse_breaks], [0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(counts.rows_by_class, { 2: S1().length });
  assert.equal(counts.rows_by_lane[2] + counts.rows_by_lane[3], S1().length);
});
test("g32 qualityCounts counts an overrun, a duplicate vehicle-time and a lane/lat mismatch exactly", () => {
  const c = qualityCounts(() => S1({ overrun: true, duplicateRow: true, mislabelRows: 3 }), cfg.ngsim);
  assert.ok(c.leader_overruns >= 1); assert.equal(c.duplicate_vehicle_time, 1); assert.equal(c.lane_x_mismatch, 3);
});
test("g32 qualityCounts counts missing leaders, time gaps and lane order inversions exactly", () => {
  const noO = S1().filter((r) => r.vehicle_id !== "o");
  assert.equal(qualityCounts(() => noO, cfg.ngsim).leader_missing_in_frame, noO.filter((r) => r.preceding === "o").length);
  assert.equal(qualityCounts(() => S1({ dropFramesFromS: 2, dropForS: 1.5, vehicle: "f" }), cfg.ngsim).track_time_gaps, 1);
  assert.ok(qualityCounts(() => S1({ invertLanesAtS: 3 }), cfg.ngsim).lane_order_inversions >= 1);
  const rows = S1({ overrun: true }), n = qualityCounts(() => rows, cfg.ngsim).leader_overruns;
  assert.equal(n, rows.filter((r) => r.vehicle_id === "f" && r.preceding === "c").length);
});
test("g32 qualityCounts calls the rows factory twice and keeps no row content in its result", () => {
  let calls = 0;
  const counts = qualityCounts(() => { calls++; return S1(); }, cfg.ngsim);
  assert.equal(calls, 2);
  assert.doesNotMatch(JSON.stringify(counts), /us-101|"c"|"f"/);
});
test("g32 a bystander in another lane that makes the cutter or follower part of an adjacent lane/lat inversion excludes the event", () => {
  // x is lane 4 at lat 7.0: in the lat order it sits next to f/o (lane 3, lat 7.5) and, while c passes it, next to c.
  // None of the three event vehicles is inverted against another one of the three.
  const r = detect({ bystander: true });
  assert.equal(r.exclusions.lane_order_inversion, 1); assert.equal(r.events.length, 0);
  assert.equal(detect({}).events.length, 1);
});
test("g32 detects a cut-in to the left (direction -1) with the same t0 and the same features", () => {
  const c = cfg.ngsim, tracks = buildTracks(S1({ mirror: true }), c), { events, exclusions } = detectCutIns(tracks, c);
  assert.equal(events.length, 1); assert.deepEqual(exclusions, {});
  assert.equal(events[0].direction, -1); assert.deepEqual([events[0].lane_from, events[0].lane_to], [3, 2]);
  assert.ok(Math.abs(events[0].t0_s - 0.1) < 0.1 / 10); assert.ok(Math.abs(events[0].boundary_lat_m - 6.0) < 1e-6);
  const base = buildTracks(S1(), c), fm = cutInFeatures(events[0], tracks, c), fb = cutInFeatures(detectCutIns(base, c).events[0], base, c);
  for (const k of Object.keys(fb)) assert.ok(Math.abs(fm[k] - fb[k]) < 1e-6, k);
});
test("g32 the other-lane-change window covers both sides and the follower search window is honoured", () => {
  assert.equal(detect({ earlierChangeAtS: -3 }).exclusions.other_lane_change, 1);        // 4 s before the change
  const loose = structuredClone(cfg.ngsim); loose.cut_in.no_other_lane_change_window_s = 3;
  assert.equal(detect({ earlierChangeAtS: -3 }, loose).events.length, 1);
  assert.equal(detect({ followerFlipDelayS: 0.5 }).events.length, 1);                    // flip 0.5 s after the change, search window 1 s
  const short = structuredClone(cfg.ngsim); short.cut_in.follower_search_s = 0.3;
  assert.equal(detect({ followerFlipDelayS: 0.5 }, short).exclusions.no_follower, 1);
});
test("g32 an early preceding flip before the lane label change still finds the old leader behind it", () => {
  const rows = S1().map((r) => (r.vehicle_id === "f" && r.frame_id >= 1008 && r.frame_id < 1010 ? { ...r, preceding: "c" } : r));   // f sees c from t = 0.8 s, label flips at 1.0 s
  const { events, exclusions } = detectCutIns(buildTracks(rows, cfg.ngsim), cfg.ngsim);
  assert.deepEqual(exclusions, {}); assert.equal(events[0].old_leader, "o#1");
});
test("g32 the replay window and the recovery limit come from cfg", () => {
  const wide = structuredClone(cfg.ngsim); wide.compare.replay_start_before_t0_s = 10;          // t0 - 10 s lies before the first sample (-8 s)
  assert.equal(detect({}, wide).exclusions.short_track, 1);
  const cap = structuredClone(cfg.ngsim); cap.cut_in.recovery_max_s = 1;
  const tracks = buildTracks(S1(), cap), f = cutInFeatures(detectCutIns(tracks, cap).events[0], tracks, cap);
  assert.deepEqual([f.recovered, f.headway_recovery_s], [false, 1]);
  const dw = structuredClone(cfg.ngsim); dw.cut_in.analysis_window_s = [-5, 40];
  assert.equal(detect({}, dw).exclusions.short_track, 1);
});
test("g32 the NGSIM follower is smoothed on the replay window only: samples outside it do not change the features", () => {
  const c = cfg.ngsim, base = buildTracks(S1(), c), ev = detectCutIns(base, c).events[0], a = cutInFeatures(ev, base, c);
  // change the follower far outside [t0 - 5, t0 + 20] (before -6 s and after 22 s): the cropped features must not move
  const rows = S1().map((r) => (r.vehicle_id === "f" && (r.t_s < -6 || r.t_s > 22) ? { ...r, lon_m: r.lon_m + 25 * Math.sin(r.t_s) } : r));
  const tracks = buildTracks(rows, c), b = cutInFeatures(detectCutIns(tracks, c).events[0], tracks, c);
  // the compared outputs only: the group speed and the replay's initial state read the full track by design (ruling G32A-12)
  const compared = ({ follower_speed_t0_minus_5s_mps, follower_lon_t0_minus_5s_m, ...rest }) => rest;
  assert.deepEqual(compared(b), compared(a));
});
test("g32 the group speed and the replay's initial follower state stay stable under 0.3 m position noise", () => {
  // deterministic pseudo-noise (seeded LCG, uniform with 0.3 m rms) on the follower's longitudinal position
  let seed = 777;
  const noise = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return (seed / 4294967296 - 0.5) * Math.sqrt(12) * 0.3; };
  const c = cfg.ngsim, clean = buildTracks(S1(), c), a = cutInFeatures(detectCutIns(clean, c).events[0], clean, c);
  const tracks = buildTracks(S1().map((r) => (r.vehicle_id === "f" ? { ...r, lon_m: r.lon_m + noise() } : r)), c);
  const b = cutInFeatures(detectCutIns(tracks, c).events[0], tracks, c);
  assert.ok(Math.abs(b.follower_speed_t0_minus_5s_mps - 20) < 0.1);                    // measured 0.039; the cropped first sample would be off by 3.2 m/s
  assert.deepEqual([assignGroup(b.follower_speed_t0_minus_5s_mps, c), assignGroup(a.follower_speed_t0_minus_5s_mps, c)], ["[15,inf)", "[15,inf)"]);
  assert.ok(Math.abs(b.follower_lon_t0_minus_5s_m - a.follower_lon_t0_minus_5s_m) < 0.5);
});
test("g32 detector results do not depend on the order of the input rows", () => {
  let seed = 12345;
  const shuffled = (rows) => { const a = rows.slice(); for (let i = a.length - 1; i > 0; i--) { seed = (seed * 1664525 + 1013904223) % 4294967296; const j = seed % (i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const c = cfg.ngsim;
  for (const o of [{}, { invertLanesAtS: 3 }, { bystander: true }]) {
    assert.deepEqual(detectCutIns(buildTracks(shuffled(S1(o)), c), c), detectCutIns(buildTracks(S1(o), c), c));
    assert.deepEqual(qualityCounts(() => shuffled(S1(o)), c), qualityCounts(() => S1(o), c));
  }
  const two = detectCutIns(buildTracks(twoEvents(), c), c);
  assert.equal(two.events.length, 2); assert.deepEqual(two.events.map((e) => e.cutter), ["c#1", "Bc#1"]);   // sorted by (t0_s, cutter)
  for (let n = 0; n < 3; n++) assert.deepEqual(detectCutIns(buildTracks(shuffled(twoEvents()), c), c), two);
});
test("g32 qualityCounts counts non-finite rows instead of aborting", () => {
  const rows = S1(); rows[3] = { ...rows[3], lat_m: NaN }; rows[7] = { ...rows[7], t_s: undefined };
  const c = qualityCounts(() => rows, cfg.ngsim);
  assert.equal(c.nonfinite_rows, 2); assert.equal(c.rows, rows.length - 2);
  const more = S1(); more[5] = { ...more[5], lon_m: NaN }; more[9] = { ...more[9], v_mps: Infinity };   // G32A-19: lon and speed join the finite check
  const c2 = qualityCounts(() => more, cfg.ngsim);
  assert.equal(c2.nonfinite_rows, 2); assert.equal(c2.rows, more.length - 2);
});
test("g32 followerResidual: raw minus the Tx-smoothed position of the FULL track, restricted to the replay window", () => {
  const c = cfg.ngsim, BASE = 1118846980, t0 = BASE + 0.15;   // absolute NGSIM-like times (jitter about 1e-7 s), a window bound that is not on the grid
  const t = Array.from({ length: 341 }, (_, i) => BASE + (i - 80) / 10), s = t.map(u => u - BASE);
  const lo = t0 - c.compare.replay_start_before_t0_s, hi = t0 + c.cut_in.analysis_window_s[1];
  const lin = followerResidual({ t_s: t, lon_m: s.map(u => 3 + 20 * u) }, t0, c);
  assert.equal(lin.t_s.length, t.filter(u => u >= lo && u <= hi).length);
  assert.ok(lin.r_m.every(v => Math.abs(v) < 1e-5), "a ramp has no residual");
  const a = 1.5, quad = followerResidual({ t_s: t, lon_m: s.map(u => 0.5 * a * u * u + 4 * u) }, t0, c);
  const n = Math.round(c.smoothing.cutoff_T * c.smoothing.Tx_s * 10);
  let w = 0, v2 = 0;
  for (let j = -n; j <= n; j++) { const ww = Math.exp(-Math.abs(j / 10) / c.smoothing.Tx_s); w += ww; v2 += ww * (j / 10) ** 2; }
  // the track extends 3 s before and 6 s after the window, more than the 1.5 s kernel half width, so the residual is the constant
  // kernel bias -a var / 2 (about -0.234 m) over the whole window INCLUDING both ends (it would be 0 there if cropped first)
  assert.ok(quad.r_m.length > 200 && quad.r_m.every(v => Math.abs(v + 0.5 * a * v2 / w) < 1e-4));
  // when the track itself ends at the window ends, the shrinking window gives r = 0 at the first and last sample
  const cropped = followerResidual({ t_s: quad.t_s, lon_m: quad.t_s.map(u => 0.5 * a * (u - BASE) ** 2 + 4 * (u - BASE)) }, t0, c);
  assert.ok(Math.abs(cropped.r_m[0]) < 1e-9 && Math.abs(cropped.r_m[cropped.r_m.length - 1]) < 1e-9);
  const unregistered = structuredClone(c); unregistered.smoothing.cutoff_T = null;
  assert.throws(() => followerResidual({ t_s: t, lon_m: s }, t0, unregistered), /cutoff_T/);
  assert.throws(() => followerResidual({ t_s: [0, 1], lon_m: [0, 1] }, t0, c), /no sample/);
});
test("g32 the detector works on absolute ~1.1e9 s times with a non-integer offset (shared time tolerance TIME_EPS_S)", () => {
  assert.equal(TIME_EPS_S, 1e-6);
  const c = cfg.ngsim, BASE = 1118846980 + 0.03;   // t0 = BASE + 0.1 lands between whole seconds and its replay window bounds are off the 0.1 s grid by float jitter
  const rows = S1().map((r) => ({ ...r, t_s: BASE + r.t_s })), tracks = buildTracks(rows, c), base = buildTracks(S1(), c);
  const { events, exclusions } = detectCutIns(tracks, c), ref = detectCutIns(base, c).events[0];
  assert.equal(events.length, 1); assert.deepEqual(exclusions, {});
  assert.ok(Math.abs(events[0].t0_s - BASE - 0.1) < 1e-6);
  const f = cutInFeatures(events[0], tracks, c), g = cutInFeatures(ref, base, c);
  for (const k of Object.keys(g)) if (k !== "follower_lon_t0_minus_5s_m") assert.ok(Math.abs(f[k] - g[k]) < 1e-5, k);   // same samples in the replay window as without the offset
});
test("g32 the new leader is the cutter during the follower's preceding-label lag: no false instant recovery", () => {
  const c = cfg.ngsim, feat = (o) => { const tr = buildTracks(S1(o), c), ev = detectCutIns(tr, c).events[0]; return cutInFeatures(ev, tr, c); };
  const base = feat({});
  for (const lag of [0.2, 0.9]) {                                                       // label flips lag s after the lane change (t_lc = 1.0, search window 1 s)
    const f = feat({ followerFlipDelayS: lag });
    for (const k of Object.keys(base)) assert.ok(Math.abs(f[k] - base[k]) < 1e-9, `${k} at lag ${lag}`);   // S1 pins unchanged: the lag does not move any feature
    const never = feat({ followerFlipDelayS: lag, followerNeverRecovers: true });       // cutter THW 0.75 s forever: it must never read as recovered through the old leader
    assert.deepEqual([never.recovered, never.headway_recovery_s], [false, c.cut_in.recovery_max_s]);
  }
  assert.ok(Math.abs(base.headway_recovery_s - 3.7) < 1e-6);
});
test("g32 a vehicle id and frame numbers reused in another 15 minute period do not mix the periods", () => {
  const c = cfg.ngsim, later = (rows, dt) => rows.map((r) => ({ ...r, t_s: r.t_s + dt }));   // same vehicle ids, same frame ids, 900 s later
  const both = detectCutIns(buildTracks([...S1(), ...later(S1(), 900)], c), c);
  assert.equal(both.events.length, 2); assert.deepEqual(both.exclusions, {});
  assert.deepEqual(both.events.map((e) => [e.cutter, e.follower, e.old_leader]), [["c#1", "f#1", "o#1"], ["c#2", "f#2", "o#2"]]);
  // period 1 has a bystander that makes its event invert; period 2 is clean and must not be excluded by period 1's frames
  const mixed = detectCutIns(buildTracks([...S1({ bystander: true }), ...later(S1(), 900)], c), c);
  assert.deepEqual(mixed.events.map((e) => e.cutter), ["c#2"]); assert.equal(mixed.exclusions.lane_order_inversion, 1);
  // quality: the counts of the two periods together equal the sum of the periods alone (except id_reuse_breaks, one per vehicle id)
  const p1 = qualityCounts(() => S1(), c), p2 = qualityCounts(() => later(S1(), 900), c), pb = qualityCounts(() => [...S1(), ...later(S1(), 900)], c);
  for (const k of Object.keys(pb)) {
    if (k === "id_reuse_breaks") continue;
    if (typeof pb[k] === "number") assert.equal(pb[k], p1[k] + p2[k], k);
    else for (const key of new Set([...Object.keys(p1[k]), ...Object.keys(p2[k])])) assert.equal(pb[k][key], (p1[k][key] ?? 0) + (p2[k][key] ?? 0), `${k}.${key}`);
  }
  assert.equal(pb.id_reuse_breaks, 4); assert.equal(pb.track_time_gaps, 0);
});
test("g32 the follower must be a car, the cutter and follower must have no missing frame in the replay window", () => {
  assert.equal(detect({ followerCls: 3 }).exclusions.follower_not_car, 1);
  assert.equal(detect({ followerCls: 3 }).events.length, 0);
  assert.equal(detect({ dropFramesFromS: 5, dropForS: 0.1, vehicle: "f" }).exclusions.frame_gap, 1);   // one frame lost: 0.2 s step
  assert.equal(detect({ dropFramesFromS: 5, dropForS: 0.1, vehicle: "c" }).exclusions.frame_gap, 1);
  assert.equal(detect({ dropFramesFromS: 40, dropForS: 0.1, vehicle: "f" }).events.length, 1);      // a lost frame outside the replay window (t0 + 20 s) is fine
  const wide = structuredClone(cfg.ngsim); wide.cut_in.max_frame_dt_s = 0.2;
  assert.equal(detect({ dropFramesFromS: 5, dropForS: 0.1, vehicle: "f" }, wide).events.length, 1);
  assert.equal(cfg.ngsim.cut_in.max_frame_dt_s, 0.1);
});
test("g32 the old leader's own row must be in the target lane (G32A-19)", () => {
  const rows = S1().map((r) => (r.vehicle_id === "o" && r.t_s < 1.0 - 1e-9 ? { ...r, lane: 2 } : r));   // the old leader's rows carry another lane before the change
  assert.equal(detectCutIns(buildTracks(rows, cfg.ngsim), cfg.ngsim).exclusions.no_pre_leader, 1);
  const own = S1().map((r) => (r.vehicle_id === "f" && r.t_s < 1.0 - 1e-9 ? { ...r, lane: 2 } : r));   // the follower's own lane label is not the rule
  assert.equal(detectCutIns(buildTracks(own, cfg.ngsim), cfg.ngsim).events.length, 1);
});
test("g32 requireCfg validates cut_in.max_frame_dt_s (G32A-19)", () => {
  for (const bad of [undefined, 0, -0.1, NaN, "0.1"]) {
    const c = structuredClone(cfg.ngsim); if (bad === undefined) delete c.cut_in.max_frame_dt_s; else c.cut_in.max_frame_dt_s = bad;
    assert.throws(() => detectCutIns(buildTracks(S1(), cfg.ngsim), c), /max_frame_dt_s/);
  }
});
test("g32 a one-frame flicker of the follower's preceding label between t0 and the lane change is not the flip (G32A-19)", () => {
  const c = cfg.ngsim, feat = (rows) => { const tr = buildTracks(rows, c), ev = detectCutIns(tr, c).events[0]; return cutInFeatures(ev, tr, c); };
  const base = feat(S1());
  const flicker = feat(S1().map((r) => (r.vehicle_id === "f" && r.frame_id === 1004 ? { ...r, preceding: "c" } : r)));   // t = 0.4 s: t0 = 0.1 s, lane change 1.0 s
  for (const k of Object.keys(base)) assert.ok(Math.abs(flicker[k] - base[k]) < 1e-9, k);
  const never = feat(S1({ followerNeverRecovers: true }).map((r) => (r.vehicle_id === "f" && r.frame_id === 1004 ? { ...r, preceding: "c" } : r)));
  assert.deepEqual([never.recovered, never.headway_recovery_s], [false, c.cut_in.recovery_max_s]);   // the label returning to o must not read as an instant recovery
  const early = feat(S1().map((r) => (r.vehicle_id === "f" && r.frame_id >= 1001 && r.frame_id < 1010 ? { ...r, preceding: "c" } : r)));   // continuously the cutter from t0
  for (const k of Object.keys(base)) assert.ok(Math.abs(early[k] - base[k]) < 1e-9, k);
  // The label is the cutter continuously from t0 (frames 1001-1009), then goes back to the old leader at the lane change (1010-1014) and
  // to the cutter again from 1.5 s. Because the label is the cutter from t0, t_flip is t0 and the 1.0-1.5 s samples use the old leader (2 s
  // headway, above the recovery target), so the headway recovers at the lane change; with the scan starting at the lane change (the
  // `early` branch deleted) t_flip would be 1.5 s, the cutter would lead until then and the recovery would stay at the base 3.7 s.
  const back = feat(S1().map((r) => (r.vehicle_id === "f" && r.frame_id >= 1001 && r.frame_id < 1010 ? { ...r, preceding: "c" } : r.vehicle_id === "f" && r.frame_id >= 1010 && r.frame_id < 1015 ? { ...r, preceding: "o" } : r)));
  assert.ok(Math.abs(base.headway_recovery_s - 3.7) < 1e-6);
  assert.equal(back.recovered, true);
  assert.ok(back.headway_recovery_s < 1.5, `recovery ${back.headway_recovery_s}`);
});
test("g32 rows at the same time: identical rows count once, conflicting rows are all dropped, independent of the input order", () => {
  const c = cfg.ngsim, base = S1(), row = base.find((r) => r.vehicle_id === "f" && r.frame_id === 1005);
  const identical = buildTracks([...base, { ...row }], c).get("f#1"), conflicting = [...base, { ...row, lat_m: row.lat_m + 0.5 }];
  assert.equal(identical.t_s.length, buildTracks(base, c).get("f#1").t_s.length);
  const a = buildTracks(conflicting, c).get("f#1"), b = buildTracks(conflicting.slice().reverse(), c).get("f#1");
  assert.equal(a.t_s.length, identical.t_s.length - 1); assert.ok(!a.t_s.includes(row.t_s));
  assert.deepEqual(a, b);
  const q = qualityCounts(() => conflicting, c), qi = qualityCounts(() => [...base, { ...row }], c);
  assert.deepEqual([q.duplicate_vehicle_time, q.duplicate_rows, qi.duplicate_vehicle_time, qi.duplicate_rows], [1, 0, 1, 1]);
});
test("g32 thresholds come from cfg, not literals", () => {
  const loose = structuredClone(cfg.ngsim); loose.cut_in.no_other_lane_change_window_s = 1;
  assert.equal(detect({ secondChangeAtS: 4 }, loose).events.length, 1);
  const tight = structuredClone(cfg.ngsim); tight.cut_in.boundary_ride.min_s = 0.2;
  assert.equal(detect({}, tight).exclusions.boundary_ride, 1);
  const noGap = structuredClone(cfg.ngsim); noGap.cut_in.track_gap_split_s = 0.05;
  assert.ok(buildTracks(S1(), noGap).size > 4);
});
test("g32 the detector and quality modules read no file and import only locked-closure modules", () => {
  for (const f of ["g32/ngsim-detector.mjs", "g32/ngsim-quality.mjs"]) {
    const src = readFileSync(join(import.meta.dirname, f), "utf8");
    assert.doesNotMatch(src, /readFile|createReadStream|fixtures|ngsim-us101|console\./);
    for (const m of src.matchAll(/from\s+"(\.[^"]+)"/g)) assert.match(m[1], /^\.\/(smooth|ngsim-[a-z]+)\.mjs$/);
  }
});
