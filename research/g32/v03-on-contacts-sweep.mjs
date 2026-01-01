// G32 v0.3: synthetic cut-in sweep to diagnose why closed_loop.interaction ON gives more contacts than OFF.
// Synthetic scenes only; no data is read. Nothing here is tuned toward any field data: every number is a sweep value or a
// published range (time gaps 0.6-1.5 s from the plan section 3.3, follower 18 m/s and cutter 15 m/s from port/suite/v1/cutin.mjs).
// CLI: node research/g32/v03-on-contacts-sweep.mjs <out.json> [scene ...]   scenes: pose lateral leader
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { writeCorridorPackage } from "../corridor-package.mjs";
import { movingRow, twoLaneScenario } from "./scripted-actor.mjs";

const W = 3.6576, DT = 0.1, L = 4.63, WID = 1.78;
const PRIORS = { seed: 42, reaction_time_median_s: 0.4, reaction_time_log_sigma: 0.25, unexpected_delay_s: 0, brake_jerk_center_mps3: 8,
  brake_jerk_half_width_mps3: 2, prediction_horizon_center_s: 0.5, prediction_horizon_half_width_s: 0.1, intrusion_speed_center_mps: 0.2,
  intrusion_speed_half_width_mps: 0.05, sidestep_probability_center: 0.15, sidestep_probability_half_width: 0.1 };
const flags = (reaction, jerk, intrusion, sidestep, lateral = false, params = PRIORS) =>
  ({ behaviour_legacy: "off", interaction: { version: "g32-v1", lateral, reaction, jerk, intrusion, sidestep, params } });
export const MODES = {
  off: { behaviour_legacy: "off" },
  on_full: flags(true, true, true, true),
  on_no_sidestep: flags(true, true, true, false),
  on_no_reaction: flags(false, true, true, true),
  on_no_jerk: flags(true, false, true, true),
  on_reaction_only: flags(true, false, false, false),
  on_intrusion_only: flags(false, false, true, false),
  on_jerk_only: flags(false, true, false, false),
  // sensitivity modes (diagnostic only, synthetic scenes; not a recommended setting)
  on_fixed_timing: flags(true, true, true, false, false, { ...PRIORS, reaction_time_log_sigma: 0, brake_jerk_half_width_mps3: 0 }),
  on_horizon_1s: flags(true, true, true, false, false, { ...PRIORS, prediction_horizon_center_s: 1.0, prediction_horizon_half_width_s: 0 }),
  on_horizon_1p5s: flags(true, true, true, false, false, { ...PRIORS, prediction_horizon_center_s: 1.5, prediction_horizon_half_width_s: 0 }),
  on_sidestep_sure: flags(true, true, true, true, false, { ...PRIORS, sidestep_probability_center: 0.5, sidestep_probability_half_width: 0.5 }),
};
const arr = (id, lane, front, speed, desired = speed) => ({ id, type: "car", start_lane_id: lane, end_lane_id: lane, entry_front_s_m: front, desired_mps: desired, entry_speed_mps: speed });

function runCli(scene, closed_loop) {
  const dir = join(mkdtempSync(join(tmpdir(), "on-contacts-")), "pkg");
  return writeCorridorPackage(scene, dir).then(() => {
    const path = join(dir, "manifest.json");
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    manifest.closed_loop = { ...manifest.closed_loop, ...closed_loop };
    writeFileSync(path, JSON.stringify(manifest));
    const run = spawnSync(process.env.JUNCTION_CORE_CLI, [dir, "--actions", join(dir, "actions.jsonl")], { encoding: "utf8", maxBuffer: 1 << 30 });
    rmSync(join(dir, ".."), { recursive: true, force: true });
    if (run.status !== 0) return null;
    return run.stdout.split("\n").filter(Boolean).map(l => JSON.parse(l)).filter(r => r.type === "frame" && r.observation.tick > 0);
  });
}

const mentions = (e, id) => Object.values(e).some(v => v === id || (Array.isArray(v) && v.includes(id)));

// Summarise a follower "fol" against a cutter/leader body "cut".
export function summarise(frames, { keepSeries = false, folId = "fol", cutId = "cut" } = {}) {
  const series = [];
  const out = { contact: false, taken: false, min_bumper_gap_m: null, peak_brake: 0, first_brake_tick: null, first_cap_tick: null, intrusion_tick: null,
    perceived_tick: null, sidestep_tick: null, ticks: frames.length, events: {} };
  let seen = false;
  for (const f of frames) {
    const tick = f.observation.tick;
    const fol = f.observation.agents.find(a => a.id === folId);
    const cut = f.observation.agents.find(a => a.id === cutId);
    for (const e of f.events ?? []) {
      if (!mentions(e, folId)) continue;
      if (e.type === "contact" || e.counts_as_collision === true) out.contact = true;
      if (e.type === "interaction_intrusion") out.intrusion_tick ??= tick;
      if (e.type === "interaction_perceived") out.perceived_tick ??= tick;
      if (e.type === "lane_change_start" && e.agent_id === cutId) out.lane_change_start_tick ??= tick;
      if (e.type === "lane_change_blocked" && e.agent_id === cutId) out.blocked = (out.blocked ?? 0) + 1;
      if (e.type === "interaction_sidestep") out.sidestep_tick ??= tick;
      if (!["spawn", "arrival_requested", "vehicle_physics_motion"].includes(e.type)) out.events[e.type] = (out.events[e.type] ?? 0) + 1;
    }
    if (!fol) { if (seen) out.taken = true; continue; }
    seen = true;
    if (fol.physics_state !== undefined || fol.wait_reason === "vehicle_disabled") { out.taken = true; continue; }
    if (out.perceived_tick === tick && cut && !out.at_perception) {
      out.at_perception = { tick, gap_m: cut.position_m[0] - L / 2 - (fol.position_m[0] + L / 2), closing_mps: fol.velocity_mps[0] - cut.velocity_mps[0],
        follower_mps: fol.velocity_mps[0], cutter_y_m: cut.position_m[1] };
    }
    const a = -(f.applied_actions?.[folId]?.acceleration_mps2 ?? 0);
    out.peak_brake = Math.max(out.peak_brake, a);
    if (keepSeries) series.push([tick, Math.round(a * 100) / 100, Math.round(fol.velocity_mps[0] * 100) / 100]);
    if (a > 0.5) out.first_brake_tick ??= tick;
    if (a >= 3.8) out.first_cap_tick ??= tick;
    if (cut && Math.abs(cut.position_m[1] - fol.position_m[1]) < (W / 2 + WID / 2) * 0.9) {
      const gap = cut.position_m[0] - L / 2 - (fol.position_m[0] + L / 2);
      if (gap > -L) out.min_bumper_gap_m = out.min_bumper_gap_m === null ? gap : Math.min(out.min_bumper_gap_m, gap);
    }
  }
  out.lost = out.contact || out.taken;
  if (keepSeries) out.series = series;
  return out;
}

const N = 200;
const baseScene = () => {
  const s = twoLaneScenario({ length_m: 1500, lane_width_m: W, step_ns: 100_000_000, duration_ticks: N });
  return s;
};

// Scene "pose": the cutter is a scripted physics.moving body (what the US-101 replay does). The follower is a core car at speed v.
// The cutter moves from the adjacent lane centre to the main lane centre at the lateral speed vlat from tick T0; its body edge crosses the
// lane line at the tick where y - WID/2 = W/2; the bumper gap at that tick is gapM.
export function poseScene({ v, u, gapM, vlat, T0 = 30, lead = null, folId = "fol", yProfile = null }) {
  const s = baseScene();
  const tx = T0 + Math.round(((W - (W / 2 + WID / 2)) / vlat) / DT);   // edge crossing tick
  const folFront0 = 100;
  const folFrontX = tx0 => folFront0 + v * DT * (tx0 - 2);               // follower starts at tick 2
  const cutRearAtX = folFrontX(tx) + gapM;
  const cutCentreAtX = cutRearAtX + L / 2;
  const actions = Array.from({ length: N }, (_, i) => ({ target_tick: i + 1 }));
  actions[0].arrivals = [arr("cut", "adjacent", cutCentreAtX - u * DT * (tx - 1) + L / 2, u)];
  const folArr = arr(folId, "main", folFront0, v);
  if (lead) {
    // an in-lane leader far ahead of the cutter, posed at constant speed
    actions[0].arrivals.push(arr("lead", "main", lead.front, lead.speed));
    actions[1].arrivals = [folArr];
  } else actions[1].arrivals = [folArr];
  for (let k = 2; k <= N; k++) {
    const t = (k - T0) * DT;
    const y = yProfile ? yProfile(t) : Math.max(0, W - Math.max(0, vlat * t));
    const x = cutCentreAtX + u * DT * (k - tx);
    (actions[k - 1].physics ??= { moving: [] }).moving.push(movingRow({ id: "cut", x_m: x, y_m: y, speed_mps: u, vy_mps: yProfile ? (yProfile(t + DT) - yProfile(t - DT)) / (2 * DT) : y > 0 && t > 0 ? -vlat : 0 }));
    if (lead && k >= 3) actions[k - 1].physics.moving.push(movingRow({ id: "lead", x_m: lead.front - L / 2 + lead.speed * DT * (k - 2), y_m: 0, speed_mps: lead.speed }));
  }
  s.actions = actions;
  return { scene: s, tx };
}

// Scene "lateral": the cutter is a traffic agent steered by lateral_targets (the v1 cut-in cell mechanism, closed_loop.interaction.lateral).
// placement: the cutter's initial front; pass a trial value and read the crossing gap back (see lateralCalibrated).
export function lateralScene({ v, u, cutFront, T0 = 30 }) {
  const s = baseScene();
  const actions = Array.from({ length: N }, (_, i) => ({ target_tick: i + 1 }));
  actions[0].arrivals = [arr("cut", "adjacent", cutFront, u)];
  actions[1].arrivals = [arr("fol", "main", 100, v)];
  for (let k = T0; k <= N; k++) actions[k - 1].lateral_targets = [{ agent_id: "cut", offset_m: -W }];
  s.actions = actions;
  return s;
}

function crossing(frames) {
  for (const f of frames) {
    const cut = f.observation.agents.find(a => a.id === "cut"), fol = f.observation.agents.find(a => a.id === "fol");
    if (cut && fol && cut.position_m[1] - WID / 2 <= W / 2) {
      return { tick: f.observation.tick, gap: cut.position_m[0] - L / 2 - (fol.position_m[0] + L / 2) };
    }
  }
  return null;
}

export async function lateralCalibrated({ v, u, gapM }) {
  let cutFront = 100 + L + gapM + 3 * (u / 1) + 20;
  for (let i = 0; i < 4; i++) {
    const frames = await runCli(lateralScene({ v, u, cutFront }), { behaviour_legacy: "off", interaction: { version: "g32-v1", lateral: true } });
    const c = frames && crossing(frames);
    if (!c) return null;
    if (Math.abs(c.gap - gapM) < 0.05) return { cutFront, crossingTick: c.tick };
    cutFront += gapM - c.gap;
  }
  return null;
}

// Scene "leader": an in-lane replayed leader (a physics.moving body that never leaves its lane) that brakes mildly; no cut-in at all.
export function leaderScene({ v, gapM, decel, brakeTick = 40 }) {
  const s = baseScene();
  const actions = Array.from({ length: N }, (_, i) => ({ target_tick: i + 1 }));
  const front0 = 100 + L + gapM;
  actions[0].arrivals = [arr("cut", "main", front0, v)];
  actions[1].arrivals = [arr("fol", "main", 100, v)];
  let x = front0 - L / 2, sp = v;
  for (let k = 2; k <= N; k++) {
    if (k > brakeTick && sp > 0) sp = Math.max(0, sp - decel * DT);
    if (k > 2) x += sp * DT;
    (actions[k - 1].physics ??= { moving: [] }).moving.push(movingRow({ id: "cut", x_m: x, y_m: 0, speed_mps: sp }));
  }
  s.actions = actions;
  return s;
}

export async function run(sceneName) {
  const rows = [];
  const record = (scene, key, summaries) => rows.push({ scene, ...key, ...summaries });
  if (sceneName === "pose") {
    for (const v of [6, 10, 14]) for (const du of [0, 3]) for (const gapS of [0.5, 0.8, 1.2]) for (const vlat of [0.5, 0.9, 1.5]) {
      const gapM = Math.max(1, Math.round(gapS * v * 10) / 10), u = v - du;
      const { scene, tx } = poseScene({ v, u, gapM, vlat });
      const res = {};
      for (const [name, cl] of Object.entries(MODES)) {
        const frames = await runCli(scene, cl);
        res[name] = frames ? summarise(frames) : { error: true };
      }
      record("pose", { v, u, gap_s: gapS, gap_m: gapM, vlat, edge_cross_tick: tx }, res);
    }
  } else if (sceneName === "pose-tight") {
    // bumper gaps in metres (stop-and-go range), several closing speeds; one lateral speed (the 4 s lane change of 3.66 m)
    for (const v of [3, 6, 10]) for (const du of [0, 2, 4]) for (const gapM of [0.5, 1, 2, 3, 5]) {
      const u = Math.max(0, v - du), vlat = 0.9;
      const { scene, tx } = poseScene({ v, u, gapM, vlat });
      const res = {};
      for (const [name, cl] of Object.entries(MODES)) {
        const frames = await runCli(scene, cl);
        res[name] = frames ? summarise(frames) : { error: true };
      }
      record("pose-tight", { v, u, gap_m: gapM, vlat, edge_cross_tick: tx }, res);
    }
  } else if (sceneName === "pose-plan") {
    // plan section 3.3 time gaps (0.6-1.5 s) at freeway-like speeds, three closing speeds
    for (const v of [14, 18]) for (const du of [3, 6, 9]) for (const gapS of [0.6, 0.8, 1.0, 1.5]) {
      const u = v - du, gapM = Math.round(gapS * v * 10) / 10;
      const { scene, tx } = poseScene({ v, u, gapM, vlat: 0.9 });
      const res = {};
      for (const name of ["off", "on_full", "on_no_sidestep", "on_no_reaction", "on_fixed_timing"]) {
        const frames = await runCli(scene, MODES[name]);
        res[name] = frames ? summarise(frames) : { error: true };
      }
      record("pose-plan", { v, u, gap_s: gapS, gap_m: gapM, edge_cross_tick: tx }, res);
    }
  } else if (sceneName === "sidestep-ids") {
    // 60 follower ids (each id draws its own reaction time, jerk and sidestep draw); the same scenes, off / on_full / on_no_sidestep
    for (const [v, u, gapM] of [[10, 8, 0.5], [10, 8, 1], [10, 6, 2], [10, 6, 3], [10, 6, 5], [6, 2, 1], [6, 2, 3]]) {
      const agg = { off: { n: 0, lost: 0 }, on_full: { n: 0, lost: 0, sidestep: 0 }, on_no_sidestep: { n: 0, lost: 0 }, on_no_reaction: { n: 0, lost: 0 } };
      let sideLost = 0, sideKept = 0, firstCapOn = [], firstCapOff = [];
      for (let i = 0; i < 60; i++) {
        const folId = `fol-${i}`;
        const { scene } = poseScene({ v, u, gapM, vlat: 0.9, folId });
        const per = {};
        for (const name of Object.keys(agg)) {
          const frames = await runCli(scene, MODES[name]);
          per[name] = summarise(frames, { folId });
          agg[name].n++; if (per[name].lost) agg[name].lost++;
        }
        if (per.on_full.sidestep_tick !== null) { agg.on_full.sidestep++; if (per.on_full.lost && !per.on_no_sidestep.lost) sideLost++; else sideKept++; }
        if (per.on_full.first_cap_tick !== null) firstCapOn.push(per.on_full.first_cap_tick);
        if (per.off.first_cap_tick !== null) firstCapOff.push(per.off.first_cap_tick);
      }
      const med = a => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
      record("sidestep-ids", { v, u, gap_m: gapM }, { agg, sidestep_made_it_worse: sideLost, sidestep_no_change: sideKept, median_first_cap_tick_on: med(firstCapOn), median_first_cap_tick_off: med(firstCapOff) });
    }
  } else if (sceneName === "corelc") {
    // core (policy) lane change into a gap of a target-lane car: the lane-change check includes the response buffer when the interaction switch is on
    const { targetBrakeScene } = await import("../corridor-lane-change-target-brake-scene.mjs");
    for (const gapM of [4, 8, 12, 16, 20, 25, 30, 37, 41, 45]) {
      const scene = targetBrakeScene({ speedMps: 15, sourceGapM: 45, targetGapM: 100, sourceSpeedMps: 8, durationTicks: 150 });
      scene.arrivals.push({ id: "target-rear", type: "car", tick: 2, start_lane_id: "tgt", end_lane_id: "tgt", entry_front_s_m: 60 - L - gapM, entry_speed_mps: 15, desired_mps: 15 });
      scene.actions = Array.from({ length: 150 }, (_, i) => ({ target_tick: i + 1 }));
      const res = {};
      for (const name of ["off", "on_full", "on_no_reaction", "on_reaction_only"]) {
        const frames = await runCli(scene, MODES[name]);
        res[name] = frames ? summarise(frames, { folId: "target-rear", cutId: "changer" }) : { error: true };
      }
      record("corelc", { gap_m: gapM }, res);
    }
  } else if (sceneName === "lateral-tight") {
    for (const [v, u] of [[10, 6], [6, 2]]) for (const gapM of [0.5, 1, 2, 3, 5]) {
      const cal = await lateralCalibrated({ v, u, gapM });
      if (!cal) { record("lateral-tight", { v, u, gap_m: gapM, calibrated: false }, {}); continue; }
      const res = {};
      for (const name of ["off", "on_full", "on_no_reaction", "on_reaction_only", "on_horizon_1s"]) {
        const cl = MODES[name];
        const closed = name === "off" ? { behaviour_legacy: "off", interaction: { version: "g32-v1", lateral: true } }
          : { ...cl, interaction: { ...cl.interaction, lateral: true } };
        const frames = await runCli(lateralScene({ v, u, cutFront: cal.cutFront }), closed);
        res[name] = frames ? summarise(frames) : { error: true };
      }
      record("lateral-tight", { v, u, gap_m: gapM, edge_cross_tick: cal.crossingTick }, res);
    }
  } else if (sceneName === "lateral") {
    for (const v of [6, 10, 14]) for (const du of [0, 3]) for (const gapS of [0.5, 0.8, 1.2]) {
      const gapM = Math.max(1, Math.round(gapS * v * 10) / 10), u = v - du;
      const cal = await lateralCalibrated({ v, u, gapM });
      if (!cal) { record("lateral", { v, u, gap_s: gapS, gap_m: gapM, calibrated: false }, {}); continue; }
      const res = {};
      for (const [name, cl] of Object.entries(MODES)) {
        const closed = name === "off" ? { behaviour_legacy: "off", interaction: { version: "g32-v1", lateral: true } }
          : { ...cl, interaction: { ...cl.interaction, lateral: true } };
        const frames = await runCli(lateralScene({ v, u, cutFront: cal.cutFront }), closed);
        res[name] = frames ? summarise(frames) : { error: true };
      }
      record("lateral", { v, u, gap_s: gapS, gap_m: gapM, edge_cross_tick: cal.crossingTick }, res);
    }
  } else if (sceneName === "leader-tight") {
    for (const v of [3, 6, 10]) for (const gapM of [0.5, 1, 2, 3]) for (const decel of [2, 3]) {
      const scene = leaderScene({ v, gapM, decel });
      const res = {};
      for (const [name, cl] of Object.entries(MODES)) {
        const frames = await runCli(scene, cl);
        res[name] = frames ? summarise(frames) : { error: true };
      }
      record("leader-tight", { v, gap_m: gapM, decel }, res);
    }
  } else if (sceneName === "leader") {
    for (const v of [6, 10, 14]) for (const gapM of [2, 4, 8]) for (const decel of [1, 2, 3]) {
      const scene = leaderScene({ v, gapM, decel });
      const res = {};
      for (const [name, cl] of Object.entries(MODES)) {
        const frames = await runCli(scene, cl);
        res[name] = frames ? summarise(frames) : { error: true };
      }
      record("leader", { v, gap_m: gapM, decel }, res);
    }
  }
  return rows;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [out, ...scenes] = process.argv.slice(2);
  const all = [];
  for (const s of scenes.length ? scenes : ["pose", "lateral", "leader"]) all.push(...await run(s));
  writeFileSync(out, JSON.stringify(all));
  process.stdout.write(`${all.length} rows\n`);
}

export { runCli };

// Analytic minimum bumper gap (m), measured at the instant the follower starts to react, below which a follower at closing speed delta
// (follower speed minus cutter speed, both constant) cannot avoid contact: braking ramps up at jerk j to the cap b, optional delay tau at
// constant speed before the ramp starts. The cutter keeps its speed. Returns { instant, ramp, ramp_delay }.
export function analyticMinGap(delta, { b = 4, j = 8, tau = 0.4 } = {}) {
  if (delta <= 0) return { instant: 0, ramp: 0, ramp_delay: 0 };
  const instant = delta * delta / (2 * b);
  const Tr = b / j, dv = b * Tr / 2;
  let ramp;
  if (delta <= dv) { const t = Math.sqrt(2 * delta / j); ramp = delta * t - j * t ** 3 / 6; }   // relative speed is gone before the ramp ends
  else ramp = delta * Tr - j * Tr ** 3 / 6 + (delta - dv) ** 2 / (2 * b);
  return { instant, ramp, ramp_delay: ramp + delta * tau };
}
