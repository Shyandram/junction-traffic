// G9 key cases, part B (v0.7 T9, register K-260 to K-269) is at the end of this file: motorcycle scenario cells (ISO 13232-2 configurations 1, 2, 6)
// with structural checks only, the three motorcycle literature bands and the guardrail and pole rows as `unavailable`, and the exit-code rule.
// G9 key cases, part A (v0.7 T8, register V7-06). No fitting and no tuning: every constant is a register row (K-163 to K-172, K-210 to K-220)
// and a row outside its band is recorded as fail with a likely cause.
//   (a) nhtsa-adapter: the NHTSA working cases through the traffic world equal the standalone native PhysicsWorld (adapter equality, K-123).
//       This is not a new validation. The comparison set is the one of the v0.6 T5a tests (research/corridor-native-sandbox-crash.test.mjs).
//   (b) ped-throw: a car strikes a pedestrian through the traffic world; the throw distance is scored against the Searle band of
//       physics/ragdoll-check.mjs (K-169), a wiring check of the traffic-world path, not an independent validation: the band is the one the
//       standalone ragdoll check uses, and its lower edge uses the model's own efficiency eta.
import { existsSync } from "node:fs";
import { join } from "node:path";

import { cases as esvCases } from "../../research/engine-field-rear-impact.mjs";
import { tests as nhtsaTests } from "../../research/engine-field-nhtsa-rear.mjs";
import { crashPhysicsBlock } from "../../research/crash-physics-specs.mjs";
import { twoLaneScenario } from "../../research/g32/scripted-actor.mjs";
import { ISO_CONFIGS, MC_RIDER_IDS, runConfig } from "../../research/v07/key-case-motorcycle.mjs";
import { THROW_FRONTS, THROW_SPEEDS_KMH, runPackage, runThrowCase } from "../../research/v07/key-case-pedestrian.mjs";
import { nativeCore } from "../native-core.js";
import { PhysicsWorld } from "../world.js";
import { G } from "../weather.js";
import { nhtsaRearDir } from "./bench.mjs";

const MU = 0.6; // K-163 (physics/ragdoll-check.mjs:16)
const TOL = 1e-9; // K-123
const REST_S = 8; // K-160
const LYING_M = 0.6; // K-161
const ETA_RANGE = [0.7, 0.95]; // K-169
const RETRIEVED = "2026-12-08"; // K-219
const STEP_S = 0.1;
const CAR = { length: 4.63, width: 1.78, height: 1.435 }; // the T5a standalone mirror's car (traffic world `car`, K-216)
const SEARLE_SOURCE = "physics/ragdoll-check.mjs:30-35 (repo Searle bounds, mu 0.6; Searle SAE 831622 is paywalled and was not opened, U-03)";

const throwId = (front, kmh) => `ped-throw-${front}-${kmh}`;

/** The runnable rows: two NHTSA adapter rows and six pedestrian throw rows (K-165, K-166, K-172). */
export function keyCaseRows() {
  const adapter = [
    { id: "nhtsa-adapter-esv285-ow3759", kind: "nhtsa-adapter", speed_kmh: esvCases.find(row => row.id === "OW3759").impact_kmh, case: "ESV-285 OW3759",
      band: "traffic world equals standalone PhysicsWorld within 1e-9 (K-123, K-217)", source: "research/engine-field-rear-impact.mjs cases; v0.6 T5a adapter equality tests" },
    { id: "nhtsa-adapter-vehdb-8550", kind: "nhtsa-adapter", speed_kmh: nhtsaTests.find(row => row.id === 8550).speed_kph, case: "NHTSA VEHDB 8550",
      band: "traffic world equals standalone PhysicsWorld within 1e-9 (K-123, K-217)", source: "research/engine-field-nhtsa-rear.mjs tests; v0.6 T5a adapter equality tests" },
  ];
  const throws = THROW_SPEEDS_KMH.flatMap(kmh => THROW_FRONTS.map(front => ({ id: throwId(front, kmh), kind: "ped-throw", kmh, front,
    band: "Searle: (eta v)^2/(2 mu g) <= throw <= 1.1 v^2 (1 + mu^2)/(2 mu g), mu 0.6 (K-169)", source: SEARLE_SOURCE })));
  return [...adapter, ...throws];
}

/** Rows whose literature band cannot be read from a free source (K-170, K-171). Not counted as pass or fail. */
export const UNAVAILABLE_ROWS = Object.freeze([
  { id: "ped-throw-evans-smith-band", kind: "ped-throw", source: "Evans and Smith (1999) regression with 95% bounds (SWOV summary page; SAGE original)",
    reason: "the SWOV page answered with a robot-verification page and the SAGE original is paywalled; no coefficients were read (U-01)", retrieved: RETRIEVED },
  { id: "ped-throw-pcds-gidas-distribution", kind: "ped-throw", source: "PCDS public data, GIDAS and IRCOBI throw and wrap-around distributions",
    reason: "PCDS is a SAS data file that this version does not download; the other sources were not opened (U-07)", retrieved: RETRIEVED },
  { id: "ped-throw-searle-original", kind: "ped-throw", source: "Searle and Searle (1983), SAE 831622",
    reason: "paywalled and not bought; the band is the repo's implementation and is not claimed to be checked against the original formula (U-03)", retrieved: RETRIEVED },
].map(row => Object.freeze(row)));

/** K-169: the Searle band for impact speed `kmh` and projection efficiency `eta`; `within` is low <= throw <= 1.1 x high. */
export function scoreThrow({ kmh, vehicleKind, restM, eta }) {
  const v = kmh / 3.6;
  const low = (eta * v) ** 2 / (2 * MU * G), high = v * v * (1 + MU * MU) / (2 * MU * G);
  return { within: restM >= low && restM <= 1.1 * high, low, high, vehicleKind };
}

export function summarizeKeyCases(rows) {
  const counts = { pass: 0, fail: 0, skipped: 0, unavailable: 0 };
  for (const row of rows) counts[row.status]++;
  return counts;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// (b) ped-throw

// The pedestrian of the traffic world is 1.7 m tall (native/core/world/world.cpp:3553, not settable by a package); the standalone check uses
// 1.75 m. A read-only standalone PedestrianImpact run at 1.7 m reproduces the suv shift (docs/superpowers/research/2026-12-10-v07-g9-key-cases.md).
const HEIGHT_NOTE = "the traffic-world pedestrian is 1.7 m tall (world.cpp:3553) while physics/ragdoll-check.mjs uses 1.75 m; a standalone ragdoll run at 1.7 m reproduces the shift, so the suv wrap is sensitive to the hip height against the bonnet leading edge (0.98 m)";

function throwCause(row, score) {
  const reasons = [];
  if (!score.within) {
    const above = row.throw_m > 1.1 * score.high;
    reasons.push(above
      ? `throw ${row.throw_m.toFixed(2)} m is above 1.1 x the Searle upper bound ${(1.1 * score.high).toFixed(2)} m; likely causes: ${row.front === "suv" ? `${HEIGHT_NOTE}; and ` : ""}the band's mu 0.6 against the literature slide deceleration 7.2 to 8.2 m/s^2 (mu 0.73 to 0.84, second-hand, register 3.4), which would lower the bound`
      : `throw ${row.throw_m.toFixed(2)} m is below the lower bound ${score.low.toFixed(2)} m, which uses the model's own eta`);
  }
  if (!(row.eta > ETA_RANGE[0] && row.eta < ETA_RANGE[1])) {
    reasons.push(`eta ${row.eta.toFixed(3)} is outside (0.7, 0.95)${row.front === "suv" ? `; likely cause: ${HEIGHT_NOTE}` : ""}`);
  }
  if (!row.settled || row.settle_s > REST_S) reasons.push(`the body did not rest within ${REST_S} s (${row.settle_s?.toFixed(2)} s)`);
  if (!(row.lying_height_m <= LYING_M)) reasons.push(`lying height ${row.lying_height_m.toFixed(3)} m exceeds ${LYING_M} m`);
  if (!row.monotone_in_speed) reasons.push(`throw does not increase with impact speed for the ${row.front} front`);
  return reasons.join("; ");
}

async function pedestrianRows(options) {
  const measured = [];
  for (const kmh of THROW_SPEEDS_KMH) for (const front of THROW_FRONTS) measured.push(await runThrowCase({ kmh, front }, options));
  return keyCaseRows().filter(row => row.kind === "ped-throw").map(row => {
    const run = measured.find(item => item.kmh === row.kmh && item.front === row.front);
    if (!run.struck || !(run.throw_m !== undefined)) {
      return { ...row, status: "fail", cause: "the car did not strike the pedestrian or no body row was produced; check the scene geometry (K-212)", value: undefined };
    }
    const series = measured.filter(item => item.front === row.front).sort((a, b) => a.kmh - b.kmh);
    const at = series.findIndex(item => item.kmh === row.kmh);
    const monotone_in_speed = at === 0 || series[at].throw_m > series[at - 1].throw_m;
    const score = scoreThrow({ kmh: row.kmh, vehicleKind: row.front, restM: run.throw_m, eta: run.eta });
    const value = { kmh: row.kmh, front: row.front, throw_m: run.throw_m, eta: run.eta, peak_speed_mps: run.peak_speed_mps,
      closing_speed_mps: run.closing_speed_mps, contact_tick: run.contact_tick, settled: run.settled, settle_s: run.settle_s,
      lying_height_m: run.lying_height_m, band_low_m: score.low, band_high_m: score.high, band_upper_pass_m: 1.1 * score.high,
      within_band: score.within, monotone_in_speed, stream_sha256: run.stream_sha256 };
    const pass = score.within && run.eta > ETA_RANGE[0] && run.eta < ETA_RANGE[1] && run.settled && run.settle_s <= REST_S &&
      run.lying_height_m <= LYING_M && monotone_in_speed;
    return { ...row, status: pass ? "pass" : "fail", ...(pass ? {} : { cause: throwCause(value, score) }), value };
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// (a) nhtsa-adapter

function rearEndScene(speed) {
  const duration = 300;
  const scene = twoLaneScenario({ length_m: 900, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: duration });
  const arrival = (id, front, v, desired) => ({ id, type: "car", start_lane_id: "main", end_lane_id: "main", entry_front_s_m: front, desired_mps: desired, entry_speed_mps: v });
  scene.actions = Array.from({ length: duration }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 && { arrivals: [arrival("target", 120, 0, 1)] }),
    ...(index === 1 && { arrivals: [arrival("striker", 60, speed, speed)] }),
    ...(index >= 1 && { accelerations: [{ agent_id: "target", acceleration_mps2: 0 }, { agent_id: "striker", acceleration_mps2: 0 }] }),
  }));
  return scene;
}

// The standalone PhysicsWorld, driven the way the traffic adapter drives it (as in the T5a test): tyres on, every vehicle a wreck.
function standalone(initial) {
  const world = new PhysicsWorld({ restitution: 0.2, friction: 0.3, substep: 0.01, tyres: true, damage: true, deform: false, detach: false, accounting: true });
  for (const row of initial) {
    const body = world.add(row.id, { type: "car", x: row.x, y: row.y, z: 0, yaw: row.yaw, vx: row.vx, vy: row.vy, r: 0,
      length: CAR.length, width: CAR.width, height: CAR.height, abs: false });
    body.structure = null;
    body.disabled = true;
  }
  return {
    world,
    step() {
      const result = world.step(STEP_S);
      for (const body of world.bodies.values()) {
        if (Math.hypot(body.vx, body.vy) <= 0.05 && Math.abs(body.r) <= 0.02) body.vx = body.vy = body.r = 0;
      }
      return result;
    },
  };
}

// The comparison: `worst` is the largest |a - b| / max(1, |b|); `shape` collects non-numeric mismatches.
function comparison() {
  const state = { worst: 0, shape: [] };
  return { state,
    num(actual, expected, label) {
      if (!Number.isFinite(actual) || !Number.isFinite(expected)) { state.shape.push(`${label}: ${actual} vs ${expected}`); return; }
      state.worst = Math.max(state.worst, Math.abs(actual - expected) / Math.max(1, Math.abs(expected)));
    },
    same(actual, expected, label) {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) state.shape.push(`${label}: ${JSON.stringify(actual)} vs ${JSON.stringify(expected)}`);
    } };
}

async function adapterRow(row, options) {
  const hint = { id: row.id, kind: row.kind, band: row.band, source: row.source, case: row.case, speed_kmh: row.speed_kmh };
  const cli = options?.cli ?? process.env.JUNCTION_CORE_CLI;
  if (!cli || !nativeCore) return { ...hint, status: "skipped", reason: "no traffic CLI or native core on this host (JUNCTION_CORE_CLI, JUNCTION_NATIVE_CORE)" };
  if (row.id.endsWith("8550")) {
    const archive = join(nhtsaRearDir(), "8550-ev.zip");
    if (!existsSync(archive)) return { ...hint, status: "skipped", reason: `no archive in ${nhtsaRearDir()} (K-218)` };
  }
  const { frames } = await runPackage(rearEndScene(row.speed_kmh / 3.6), crashPhysicsBlock(), options);
  const events = frames.flatMap(frame => frame.events).filter(event => event.type === "contact");
  const first = events[0];
  if (!first) return { ...hint, status: "fail", cause: "the traffic world produced no contact for the case speed", value: undefined };
  const agentAt = (tick, id) => frames.find(frame => frame.observation.tick === tick)?.observation.agents.find(agent => agent.id === id);
  const initial = ["target", "striker"].map(id => {
    const agent = agentAt(first.tick - 1, id);
    return { id, x: agent.position_m[0], y: agent.position_m[1], yaw: agent.yaw_rad, vx: agent.velocity_mps[0], vy: agent.velocity_mps[1] };
  });
  const mirror = standalone(initial), compare = comparison();
  const rested = new Set();
  let compared = 0, accounted = 0, firstEvent;
  for (let at = first.tick; at <= first.tick + 120; at++) {
    const result = mirror.step();
    accounted += result.accounting.impact_loss_j;
    if (at === first.tick) [firstEvent] = result.events;
    for (const [id, body] of mirror.world.bodies) {
      const agent = agentAt(at, id);
      if (!agent) { compare.state.shape.push(`${id} missing at tick ${at}`); continue; }
      compare.num(agent.position_m[0], body.x, `${id} x`);
      compare.num(agent.position_m[1], body.y, `${id} y`);
      compare.num(agent.yaw_rad, body.yaw, `${id} yaw`);
      compare.num(agent.velocity_mps[0], body.vx, `${id} vx`);
      compare.num(agent.velocity_mps[1], body.vy, `${id} vy`);
      if (body.vx === 0 && body.vy === 0 && body.r === 0) rested.add(id);
    }
    compared++;
    if (rested.size === 2) break;
  }
  for (const key of ["dissipated_energy_j", "normal_impulse_ns", "tangent_impulse_ns", "closing_speed_mps"]) compare.num(first[key], firstEvent[key], key);
  compare.same(first.agent_ids, firstEvent.agent_ids, "agent_ids");
  first.damage.forEach((damage, index) => {
    for (const key of ["crush_m", "energy_j", "delta_v_mps"]) compare.num(damage[key], firstEvent.damage[index][key], `damage ${key}`);
    compare.same(damage.disabled, firstEvent.damage[index].disabled, "damage disabled");
  });
  const reported = events.reduce((sum, event) => sum + event.dissipated_energy_j, 0);
  compare.num(reported, accounted, "summed dissipated energy");
  const targetIndex = first.agent_ids.indexOf("target");
  const value = { compared_ticks: compared, rested: rested.size === 2, worst_relative_difference: compare.state.worst,
    shape_mismatches: compare.state.shape, target_delta_v_mps: first.damage[targetIndex].delta_v_mps, dissipated_energy_j: reported,
    accounted_energy_j: accounted, contact_tick: first.tick, closing_speed_mps: first.closing_speed_mps };
  const pass = compare.state.worst <= TOL && compare.state.shape.length === 0;
  return { ...hint, status: pass ? "pass" : "fail", ...(pass ? {} : { cause: `adapter equality broke: worst relative difference ${compare.state.worst}, ${compare.state.shape.join("; ")}` }), value };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Part B (T9)

const MC_STRUCTURE_BAND = "structural checks only (K-265): the car and the motorcycle touch, exactly one rider_outcome from the four-value set, dissipated energy <= pre-impact kinetic energy, the rider comes to rest, finite outputs; not a validation against real crashes";
const MC_SOURCE = "ISO 13232-2:2005 free preview table 1 (S-12), configuration decode K-174; contact offsets K-175 and K-264 are [assumption]; the core's car and motorcycle bodies, not the standard's vehicles (K-263)";

/** The runnable motorcycle rows (K-173, K-174). */
export function motorcycleRows() {
  return ISO_CONFIGS.map(config => ({ id: `mc-config-${config.id}`, kind: "mc-config", config: config.code, band: MC_STRUCTURE_BAND, source: MC_SOURCE }));
}

const MC_BAND_REASON = "no free literature band: ESV 25-0090 (throw distance against speed) answered HTTP 403 again; ESV 27-0132 was re-read and has dummy tests only, no throw distance or outcome frequency (sha256 73460cfa6eef74e24f402454688a29ecf19d601952bb970505f0f3de691bcee0, as in the T7 register); the MCCS Final Report has no outcome frequency or throw distance by configuration (U-04, U-05, U-06)";

/** K-267: one literature-band row per motorcycle configuration, never counted as pass or fail. */
export const MOTORCYCLE_BAND_ROWS = Object.freeze(ISO_CONFIGS.map(config => Object.freeze({
  id: `mc-config-${config.id}-band`, kind: "mc-band", status: "unavailable",
  source: "ESV 25-0090 (NHTSA, 403); ESV 27-0132 (Carroll et al., opened); MCCS Final Report FHWA-HRT-18-064 (opened)",
  reason: MC_BAND_REASON, retrieved: RETRIEVED,
})));

/** K-268: guardrail and pole rows, `unavailable` by decision U4. */
export const ROADSIDE_ROWS = Object.freeze([
  ["roadside-guardrail", "a car striking a guardrail"], ["roadside-pole", "a car striking a lamp pole"],
].map(([id, what]) => Object.freeze({
  id, kind: "roadside", status: "unavailable",
  source: "NCHRP Report 350 and MwRSF reports are free sources but were not opened in v0.7; MASH is paywalled and not bought",
  reason: `${what}: needs the G8 guardrail deformation and breakaway-pole models, which v0.7 does not build (decision U4)`,
  retrieved: "not retrieved, decided 2026-12-08 (U4)",
})));

/** K-269: 1 when a key-case row is fail or a bench row differs from its lock, else 0. `counts` is absent without --key-cases. */
export function keyCaseExitCode(counts, benchUnexpected = 0) {
  return benchUnexpected || (counts && counts.fail > 0) ? 1 : 0;
}

async function motorcycleResults(options) {
  const out = [];
  for (const hint of motorcycleRows()) {
    const config = ISO_CONFIGS.find(candidate => `mc-config-${candidate.id}` === hint.id);
    const runs = [];
    for (const riderId of MC_RIDER_IDS) runs.push(await runConfig(config, riderId, options));
    const problems = runs.flatMap(run => run.problems.map(problem => `${run.rider_id}: ${problem}`));
    const value = {
      configuration: config.id, code: config.code, ov_mps: config.ov_mps, mc_mps: config.mc_mps, primary_rider_id: MC_RIDER_IDS[0],
      outcomes_by_id: Object.fromEntries(runs.map(run => [run.rider_id, run.rider_outcome])),
      runs: runs.map(({ problems: _problems, ...run }) => run),
    };
    out.push({ ...hint, status: problems.length ? "fail" : "pass", ...(problems.length && { cause: problems.join("; ") }), value });
  }
  return out;
}

/** Runs every key case: part A (eight runnable rows, three unavailable), part B (three motorcycle rows, their bands, guardrail and pole). */
export async function runKeyCases(options) {
  const adapter = [];
  for (const row of keyCaseRows().filter(candidate => candidate.kind === "nhtsa-adapter")) adapter.push(await adapterRow(row, options));
  const ready = (options?.cli ?? process.env.JUNCTION_CORE_CLI) && nativeCore;
  const pedestrians = ready
    ? await pedestrianRows(options)
    : keyCaseRows().filter(row => row.kind === "ped-throw").map(row => ({ ...row, status: "skipped", reason: "no traffic CLI or native core on this host" }));
  const motorcycles = ready
    ? await motorcycleResults(options)
    : motorcycleRows().map(row => ({ ...row, status: "skipped", reason: "no traffic CLI or native core on this host" }));
  return [...adapter, ...pedestrians, ...motorcycles, ...UNAVAILABLE_ROWS.map(row => ({ ...row, status: "unavailable" })),
    ...MOTORCYCLE_BAND_ROWS.map(row => ({ ...row })), ...ROADSIDE_ROWS.map(row => ({ ...row }))];
}
