// G32 v0.3 Task 11: the NGSIM -> C++ replay adapter, synthetic trajectories only. No real data is read here.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { buildTracks, detectCutIns, cutInFeatures } from "./g32/ngsim-detector.mjs";
import { buildReplay, indexByVehicle, interp, loadSettings, replayEvent } from "./g32/ngsim-cpp-replay.mjs";

const params = JSON.parse(readFileSync(join(import.meta.dirname, "g32", "acceptance-params.json"), "utf8"));
const cfg = params.ngsim;
const settings = loadSettings();
const cli = process.env.JUNCTION_CORE_CLI;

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


function scene(opts = {}) {
  const tracks = buildTracks(S1(opts), cfg);
  const { events } = detectCutIns(tracks, cfg);
  assert.equal(events.length, 1);
  return { tracks, event: events[0] };
}

test("g32 interp is linear inside the grid and null outside", () => {
  assert.equal(interp([0, 1, 2], [0, 10, 30], 1.5), 20);
  assert.equal(interp([0, 1, 2], [0, 10, 30], 1), 10);
  assert.equal(interp([0, 1, 2], [0, 10, 30], 3), null);
});

test("g32 buildReplay maps the event onto the sim lanes, ticks and poses", () => {
  const { tracks, event } = scene();
  const built = buildReplay({ event, tracks, cfg, settings, followerId: "fol-0" });
  assert.equal(built.ok, true);
  const { scenario, meta } = built;
  assert.equal(meta.K, 251);
  assert.equal(meta.nBodies, 2);                       // cutter and old leader
  assert.equal(meta.followerTick, 2);                  // one spawn tick for the target-lane leader
  assert.equal(meta.ticks, 252);
  assert.equal(scenario.manifest.closed_loop.behaviour_legacy, "off");
  const arrivals = scenario.actions.flatMap(a => a.arrivals ?? []);
  const lanes = Object.fromEntries(arrivals.map(a => [a.id, a.start_lane_id]));
  assert.equal(lanes["body-0-cutter"], "adjacent");    // the cutter starts in the origin lane
  assert.equal(lanes["body-1-old_leader"], "main");
  assert.equal(lanes["fol-0"], "main");
  // the cutter's pose crosses from y = +lane width towards 0 (mirrored geometry: direction +1)
  const ys = scenario.actions.flatMap(a => a.physics?.moving ?? []).filter(r => r.agent_id === "body-0-cutter").map(r => r.position_m[1]);
  assert.ok(ys[0] > settings.geometry.lane_width_m / 2);
  assert.ok(ys.at(-1) < 0.5 && ys.at(-1) > -2);   // ends inside the target lane (lateral offset of the synthetic follower is 0.4 m)
  // the old leader's pose is one per tick after its spawn tick
  assert.equal(scenario.actions.flatMap(a => a.physics?.moving ?? []).filter(r => r.agent_id === "body-1-old_leader").length, meta.ticks - 1);
  // the follower enters at its smoothed observed start position
  const fol = arrivals.find(a => a.id === "fol-0");
  assert.ok(Math.abs(fol.entry_front_s_m - (meta.frontF0 - meta.shift)) < 1e-9);
  assert.ok(fol.desired_mps >= fol.entry_speed_mps);
});

test("g32 buildReplay excludes a leader label that cannot be scripted and a mirrored change maps to the same lanes", () => {
  const { tracks, event } = scene({ mirror: true });
  assert.equal(event.direction, -1);
  const built = buildReplay({ event, tracks, cfg, settings, followerId: "fol-1" });
  assert.equal(built.ok, true);
  const arrivals = built.scenario.actions.flatMap(a => a.arrivals ?? []);
  assert.equal(arrivals.find(a => a.id === "body-0-cutter").start_lane_id, "adjacent");
  // a leader label whose vehicle does not cover the window
  const tr = buildTracks(S1(), cfg);
  const ev = detectCutIns(tr, cfg).events[0];
  const fol = tr.get(ev.follower), old = tr.get(ev.old_leader);
  const x = { ...old, key: "x#1", vehicle_id: "x" };
  for (const col of Object.keys(old)) if (Array.isArray(old[col])) x[col] = old[col].slice(0, 60);
  tr.set("x#1", x);
  const first = fol.t_s.findIndex(t => t >= ev.t0_s);
  fol.preceding[first + 3] = "x";
  assert.equal(buildReplay({ event: ev, tracks: tr, cfg, settings, followerId: "fol-2" }).reason, "leader_not_scriptable");
});

test("g32 replayEvent runs OFF and ON on the C++ core and gives features on the observed grid", { skip: !cli }, async t => {
  const { tracks, event } = scene();
  const dir = join(mkdtempSync(join(tmpdir(), "ngsim-replay-")), "pkg");
  t.after(() => rmSync(join(dir, ".."), { recursive: true, force: true }));
  const r = await replayEvent({ event, tracks, cfg, settings, followerId: "fol-3", workDir: dir, cli });
  assert.equal(r.ok, true, r.reason);
  const obs = cutInFeatures(event, tracks, cfg);
  for (const mode of ["off", "on"]) {
    const { read, sim } = r[mode];
    assert.equal(read.x_front.length, r.meta.K);
    assert.ok(Math.abs(read.x_front[0] - r.meta.frontF0) < 1e-6, "sim starts at the observed smoothed position");
    assert.ok(sim === null || (Number.isFinite(sim.max_decel_smoothed_mps2) && sim.pre_thw_s > 0), `${mode} sim features`);
    t.diagnostic(`${mode}: obs decel ${obs.max_decel_smoothed_mps2.toFixed(2)}, sim ${sim?.max_decel_smoothed_mps2?.toFixed(2)}, recovery obs ${obs.headway_recovery_s} sim ${sim?.headway_recovery_s}, peak brake ${read.perception.peak_brake_mps2.toFixed(2)}, ratio ${read.perception.min_speed_ratio_to_cutter?.toFixed(2)}, events ${JSON.stringify(read.eventTypes)}`);
  }
  // status quo reading (recorded, not a rule): the OFF follower brakes at the 4.0 m/s2 capability while the cutter only crosses the line
  assert.equal(r.off.read.perception.capability_brake, true);
  assert.equal(r.off.read.eventTypes.interaction_perceived, undefined);
  assert.ok(r.on.read.eventTypes.interaction_perceived >= 1);
});

test("g32 raw position noise on the scripted bodies (0.3 m) leaves the replay behaviour of the same order", { skip: !cli }, async t => {
  const run = async noisy => {
    const { tracks, event } = scene();
    if (noisy) {
      let seed = 7;
      const rnd = () => { seed = (Math.imul(1664525, seed) + 1013904223) >>> 0; return seed / 2 ** 32 - 0.5; };
      for (const key of [event.cutter, event.old_leader]) { const tr = tracks.get(key); tr.lon_m = tr.lon_m.map(x => x + 0.6 * rnd()); }
    }
    const dir = join(mkdtempSync(join(tmpdir(), "ngsim-replay-")), "pkg");
    t.after(() => rmSync(join(dir, ".."), { recursive: true, force: true }));
    return replayEvent({ event, tracks, cfg, settings, followerId: "fol-4", workDir: dir, cli });
  };
  const clean = await run(false), noisy = await run(true);
  assert.equal(clean.ok && noisy.ok, true);
  t.diagnostic(`OFF peak brake clean ${clean.off.read.perception.peak_brake_mps2.toFixed(2)} noisy ${noisy.off.read.perception.peak_brake_mps2.toFixed(2)}; ON ${clean.on.read.perception.peak_brake_mps2.toFixed(2)} vs ${noisy.on.read.perception.peak_brake_mps2.toFixed(2)}`);
  assert.ok(Math.abs(clean.off.read.perception.peak_brake_mps2 - noisy.off.read.perception.peak_brake_mps2) < 1.5);
});
