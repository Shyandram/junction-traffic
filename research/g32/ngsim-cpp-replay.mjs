// G32 v0.3 Task 11: replay adapter from NGSIM cut-in events to the C++ core (junction_core_cli), for the US-101 key-case
// external check (report only). Pure functions plus a CLI wrapper; this module opens no data file and prints nothing.
// It only sees tracks that the caller already holds in memory (detector output), and it never writes per-event values
// anywhere: the caller aggregates. Settings are frozen in ngsim-cpp-run-settings.json before any data row is read.
//
// What one replay is (design spec 7.4 step 3): the observed cutter, the old leader and any other leader label are scripted as
// actions.physics.moving poses (raw observed longitudinal positions); the follower is a traffic car of the core that starts
// from the observed follower's smoothed state at the first replay sample; the simulated follower front position, plus the
// observed follower's own high-frequency residual (paired noise, G32A-16), goes through the locked cutInFeatures so that the
// simulated max deceleration and headway recovery come from exactly the same code as the observed ones.
//
// Axes: observed lon_m is the front-centre longitudinal position (the core's s grows the same way), lat_m grows to the right.
// y_sim = direction * (reference lateral - lat_m); the target lane is the sim "main" lane at y = 0 and the origin lane is the
// sim "adjacent" lane at y = +lane width (left and right changes are mirrored; the physics is symmetric).
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeCorridorPackage } from "../corridor-package.mjs";
import { cutInFeatures, followerResidual } from "./ngsim-detector.mjs";
import { movingRow, twoLaneScenario } from "./scripted-actor.mjs";
import { TIME_EPS_S, thiemannSmooth } from "./smooth.mjs";

export const SETTINGS_PATH = join(dirname(fileURLToPath(import.meta.url)), "ngsim-cpp-run-settings.json");
export const loadSettings = (path = SETTINGS_PATH) => JSON.parse(readFileSync(path, "utf8"));

const EPS = TIME_EPS_S;
const DT_S = 0.1;
const GRID_TOL_S = 0.002;
const isNone = id => id === 0 || id === "0" || id === null || id === undefined || id === "";
const isNum = x => typeof x === "number" && Number.isFinite(x);

/** Linear interpolation of y(t) on an increasing grid; null outside the grid (with a 1e-6 s slack). */
export function interp(t_s, y, t) {
  if (t < t_s[0] - EPS || t > t_s[t_s.length - 1] + EPS) return null;
  let lo = 0, hi = t_s.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (t_s[mid] < t - EPS) lo = mid + 1; else hi = mid; }
  if (lo === 0) return y[0];
  const a = lo - 1;
  if (Math.abs(t_s[lo] - t) <= EPS) return y[lo];
  return y[a] + ((y[lo] - y[a]) * (t - t_s[a])) / (t_s[lo] - t_s[a]);
}

/** Index of every vehicle's track segments: vehicle_id -> track[]. */
export function indexByVehicle(tracks) {
  const byVehicle = new Map();
  for (const tr of tracks.values()) {
    if (!byVehicle.has(tr.vehicle_id)) byVehicle.set(tr.vehicle_id, []);
    byVehicle.get(tr.vehicle_id).push(tr);
  }
  return byVehicle;
}

const covers = (tr, first, last) => tr.t_s[0] <= first + EPS && tr.t_s[tr.t_s.length - 1] >= last - EPS;

/**
 * Build the replay of one event. Returns { ok: true, scenario, meta } or { ok: false, reason }.
 * event: a detector event; tracks: the detector's track map; cfg: the locked ngsim params; settings: the frozen settings;
 * followerId: the sim id of the follower (fol-<index>).
 */
export function buildReplay({ event, tracks, cfg, settings, followerId, byVehicle = indexByVehicle(tracks) }) {
  const f = tracks.get(event.follower), c = tracks.get(event.cutter), o = tracks.get(event.old_leader);
  if (!f || !c || !o) return { ok: false, reason: "feature_error" };
  const t0 = event.t0_s;
  const lo = t0 - settings.sampling_window.start_before_t0_s, hi = t0 + settings.sampling_window.end_after_t0_s;
  const idx = [];
  for (let k = 0; k < f.t_s.length; k++) if (f.t_s[k] >= lo - EPS && f.t_s[k] <= hi + EPS) idx.push(k);
  if (idx.length < 2) return { ok: false, reason: "grid_irregular" };
  const times = idx.map(k => f.t_s[k]);
  for (let j = 1; j < times.length; j++) if (Math.abs(times[j] - times[j - 1] - DT_S) > GRID_TOL_S) return { ok: false, reason: "grid_irregular" };
  const K = times.length;

  // scripted bodies: cutter, old leader, every other leader label of the follower inside the window
  const bodies = [{ role: "cutter", tr: c }, { role: "old_leader", tr: o }];
  const known = new Set([c.vehicle_id, o.vehicle_id]);
  for (const k of idx) {
    const p = f.preceding[k];
    if (isNone(p) || known.has(p)) continue;
    known.add(p);
    const seg = (byVehicle.get(p) ?? []).find(tr => covers(tr, times[0], times[K - 1]));
    if (!seg) return { ok: false, reason: "leader_not_scriptable" };
    bodies.push({ role: `leader-${bodies.length - 1}`, tr: seg });
  }
  for (const b of bodies) if (!covers(b.tr, times[0], times[K - 1])) return { ok: false, reason: "leader_not_scriptable" };

  const sm = settings.geometry, W = sm.lane_width_m, Lsim = sm.sim_car_length_m;
  const dir = event.direction, refLat = event.boundary_lat_m + dir * W / 2;

  // follower start state from the FULL-track smoothing at the first replay sample
  const full = thiemannSmooth(f.t_s, f.lon_m, cfg.smoothing);
  const frontF0 = full.x_s[idx[0]], v0F = Math.max(full.v_s[idx[0]], 0);

  // body samples on the follower's time grid
  for (const b of bodies) {
    const tr = b.tr;
    const lonS = thiemannSmooth(tr.t_s, tr.lon_m, cfg.smoothing), latS = thiemannSmooth(tr.t_s, tr.lat_m, cfg.smoothing);
    b.front = times.map(t => interp(tr.t_s, tr.lon_m, t));
    b.vx = times.map(t => Math.max(interp(tr.t_s, lonS.v_s, t), 0));
    b.y = times.map(t => dir * (refLat - interp(tr.t_s, latS.x_s, t)));
    b.vy = times.map(t => -dir * interp(tr.t_s, latS.v_s, t));
    b.len = tr.len_m;
    // centre: the rear bumper stays where it was observed
    b.cx = b.front.map(x => x - b.len + Lsim / 2);
    if ([b.front, b.vx, b.y, b.vy].some(a => a.some(v => !isNum(v)))) return { ok: false, reason: "leader_not_scriptable" };
  }

  // lanes and spawn ticks (front to back in a lane, follower last)
  for (const b of bodies) b.lane = b.y[0] >= W / 2 ? "adjacent" : "main";
  const spawnOrder = { main: [], adjacent: [] };
  for (const b of [...bodies].sort((a, b2) => b2.cx[0] - a.cx[0])) spawnOrder[b.lane].push(b);
  for (const lane of Object.keys(spawnOrder)) spawnOrder[lane].forEach((b, i) => { b.spawn = i + 1; });
  const m = Math.max(spawnOrder.main.length, spawnOrder.adjacent.length, 1);
  const followerTick = m + 1, N = m + K;

  // desired speed: never limits following
  let desired = Math.max(v0F, 1);
  for (const b of bodies) for (const v of b.vx) desired = Math.max(desired, v);

  // longitudinal origin: rear-most body or the follower start, minus 30 m
  let minRear = frontF0 - Lsim;
  for (const b of bodies) minRear = Math.min(minRear, b.cx[0] - Lsim / 2 - b.vx[0] * m * DT_S);
  const shift = minRear - 30;
  let maxFront = frontF0;
  for (const b of bodies) for (let j = 0; j < K; j++) maxFront = Math.max(maxFront, b.cx[j] + Lsim / 2);
  const laneLength = maxFront - shift + 200;

  const scenario = twoLaneScenario({ length_m: laneLength, lane_width_m: W, step_ns: settings.step_ns, duration_ticks: N });
  const arrival = (id, lane, frontS, speed) => ({ id, type: "car", start_lane_id: lane, end_lane_id: lane,
    entry_front_s_m: frontS, desired_mps: desired, entry_speed_mps: Math.min(speed, desired) });
  const actions = Array.from({ length: N }, (_, i) => ({ target_tick: i + 1 }));
  bodies.forEach((b, bi) => { b.id = `body-${bi}-${b.role}`; });
  const poseAt = (b, tick) => {
    // tick m+1+j is sample j; earlier ticks extrapolate backwards at the first sample's speed
    const j = tick - followerTick;
    if (j >= 0) return { x: b.cx[j], y: b.y[j], vx: b.vx[j], vy: b.vy[j] };
    return { x: b.cx[0] + b.vx[0] * j * DT_S, y: b.y[0], vx: b.vx[0], vy: 0 };
  };
  for (const b of bodies) {
    const p = poseAt(b, b.spawn);
    (actions[b.spawn - 1].arrivals ??= []).push(arrival(b.id, b.lane, p.x + Lsim / 2 - shift, b.vx[0]));
    for (let tick = b.spawn + 1; tick <= N; tick++) {
      const q = poseAt(b, tick);
      ((actions[tick - 1].physics ??= { moving: [] }).moving).push(movingRow({ id: b.id, x_m: q.x - shift, y_m: q.y, speed_mps: q.vx, vy_mps: q.vy }));
    }
  }
  (actions[followerTick - 1].arrivals ??= []).push(arrival(followerId, "main", frontF0 - shift, v0F));
  scenario.actions = actions;
  scenario.manifest.closed_loop.behaviour_legacy = "off";

  return { ok: true, scenario, meta: { followerId, followerTick, ticks: N, K, shift, frontF0, v0F, times, idx, desired, Lsim,
    cutterSpeed: bodies[0].vx, bodyIds: bodies.map(b => b.id), nBodies: bodies.length, tFirst: times[0], t0 } };
}

/** Write the package once, then run the CLI for a closed_loop override (extra keys merged over the written manifest). */
export function runCli({ dir, extra = {}, cli = process.env.JUNCTION_CORE_CLI }) {
  if (!cli) throw new Error("JUNCTION_CORE_CLI is not set");
  const path = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  manifest.closed_loop = { ...manifest.closed_loop, ...extra };
  writeFileSync(path, JSON.stringify(manifest));
  const run = spawnSync(cli, [dir, "--actions", join(dir, "actions.jsonl")], { encoding: "utf8", maxBuffer: 1 << 30 });
  if (run.status !== 0) return { ok: false, frames: [] };
  const frames = [];
  for (const line of run.stdout.split("\n")) {
    if (!line) continue;
    const row = JSON.parse(line);
    if (row.type === "frame" && row.observation.tick > 0) frames.push(row);
  }
  return { ok: true, frames };
}

const mentions = (event, id) => Object.values(event).some(v => v === id || (Array.isArray(v) && v.includes(id)));
const BRAKE_CAP_MPS2 = 3.8;

/**
 * Read the simulated follower out of the frames. Returns { ok, reason, trace, perception }.
 * trace.x_front[j] and trace.t_s[j] are the sim samples on the observed grid; perception holds per-event numbers that the
 * caller must aggregate (never write per event).
 */
export function readFollower({ frames, meta, shift = meta.shift }) {
  const { followerId: id, followerTick, K, Lsim } = meta;
  const byTick = new Map(frames.map(fr => [fr.observation.tick, fr]));
  const first = byTick.get(followerTick)?.observation.agents.find(a => a.id === id);
  if (!first || Math.abs(first.position_m[0] - (meta.frontF0 - shift - Lsim / 2)) > 0.05) return { ok: false, reason: "entry_blocked" };
  const eventTypes = {};
  let contact = false, taken = false;
  for (const fr of frames) {
    for (const e of fr.events ?? []) {
      if (!mentions(e, id)) continue;
      eventTypes[e.type] = (eventTypes[e.type] ?? 0) + 1;
      if (e.type === "contact" || e.counts_as_collision === true) contact = true;
    }
  }
  const x_front = [], speed = [], accel = [];
  for (let j = 0; j < K; j++) {
    const fr = byTick.get(followerTick + j);
    const row = fr?.observation.agents.find(a => a.id === id);
    if (!row || row.physics_state !== undefined || row.wait_reason === "vehicle_disabled") { taken = true; x_front.push(null); speed.push(null); accel.push(null); continue; }
    x_front.push(row.position_m[0] + shift + (row.length_m ?? Lsim) / 2);
    speed.push(row.velocity_mps[0]);
    accel.push(fr.applied_actions?.[id]?.acceleration_mps2 ?? 0);
  }
  // perception record (status quo reading): capability braking and the lowest speed ratio to the cutter after t0
  let peak = 0, firstCapRel = null, minRatio = null;
  for (let j = 0; j < K; j++) {
    if (accel[j] === null) continue;
    const rel = meta.times[j] - meta.t0;
    peak = Math.max(peak, -accel[j]);
    if (firstCapRel === null && -accel[j] >= BRAKE_CAP_MPS2 && rel >= -1) firstCapRel = rel;
    if (rel >= 0 && rel <= 10 && meta.cutterSpeed[j] > 2 && speed[j] !== null) {
      const ratio = speed[j] / meta.cutterSpeed[j];
      minRatio = minRatio === null ? ratio : Math.min(minRatio, ratio);
    }
  }
  return { ok: true, taken, contact, eventTypes, x_front, perception: { peak_brake_mps2: peak, capability_brake: peak >= BRAKE_CAP_MPS2, first_capability_brake_rel_t0_s: firstCapRel, min_speed_ratio_to_cutter: minRatio } };
}

/** Sim features: run the locked cutInFeatures on a track set whose follower is the sim trace plus the observed residual. */
export function simFeatures({ event, tracks, cfg, meta, read }) {
  if (read.contact || read.taken) return null;
  const f = tracks.get(event.follower);
  const residual = followerResidual(f, event.t0_s, cfg);
  if (residual.t_s.length !== meta.K) throw new Error("residual window differs from the replay window");
  const clone = { ...f };
  const cols = ["t_s", "frame_id", "lat_m", "lon_m", "v_mps", "lane", "preceding", "spacing_m"];
  for (const col of cols) clone[col] = meta.idx.map(k => f[col][k]);
  clone.lon_m = read.x_front.map((x, j) => x + residual.r_m[j]);
  tracks.set(event.follower, clone);
  try {
    return cutInFeatures(event, tracks, cfg);
  } finally {
    tracks.set(event.follower, f);
  }
}

/**
 * Replay one event in the two modes. workDir must not exist (a fresh directory is created and removed).
 * modes: { off: { closed_loop_extra }, on: { closed_loop_extra } } from the settings.
 * Returns { ok: false, reason } or { ok: true, obs, off: { read, sim }, on: { read, sim } }.
 */
export async function replayEvent({ event, tracks, cfg, settings, followerId, workDir, byVehicle, cli }) {
  const built = buildReplay({ event, tracks, cfg, settings, followerId, byVehicle });
  if (!built.ok) return built;
  try {
    mkdirSync(dirname(workDir), { recursive: true });
    await writeCorridorPackage(built.scenario, workDir);
    const out = { ok: true, meta: built.meta };
    for (const mode of ["off", "on"]) {
      const run = runCli({ dir: workDir, extra: settings[mode].closed_loop_extra, cli });
      if (!run.ok) return { ok: false, reason: "run_failed" };
      const read = readFollower({ frames: run.frames, meta: built.meta });
      if (!read.ok) return { ok: false, reason: read.reason };
      out[mode] = { read, sim: simFeatures({ event, tracks, cfg, meta: built.meta, read }) };
    }
    return out;
  } catch {
    return { ok: false, reason: "run_failed" };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
