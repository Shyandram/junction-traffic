// v0.7 T2: the lockup scene (rules register K-230), the route links for the mutual-wait measurement (K-234) and the
// constructed-stall positive controls (K-237). Nothing here changes the core.
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import readline from "node:readline";

import { STUDIO_DEFAULTS } from "../../studio/builder/sandbox-open.mjs";
import { sandboxPackage } from "../../studio/builder/sandbox-package.mjs";
import { writePackage } from "../../studio/builder/compile.mjs";
import { canonicalJson } from "../../studio/lab/provenance.mjs";
import { withMotoOff } from "../v10/moto-off.mjs";
import { createLockupAccumulator } from "./lockup-metrics.mjs";

/** K-155, K-159, K-230. */
export const LOCKUP_SETTINGS = Object.freeze({ default: {}, heavy30: { heavyShare: 0.3 }, ped2: { pedestrianScale: 2 } });
export const LOCKUP_SEEDS = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
export const LOCKUP_DURATION_S = 1800;

/** Writes the junction package for one (setting, seed) into `dir` (made when missing; a fresh temp directory when omitted). `motoOff` (v10) sets closed_loop.motorcycle_lateral "off": the recorded runs are pre-v10. */
export function lockupPackage({ seed, durationS = LOCKUP_DURATION_S, setting = "default", dir, motoOff = false } = {}) {
  if (!(setting in LOCKUP_SETTINGS)) throw new Error(`unknown lockup setting ${setting}`);
  const built = sandboxPackage({ scenarioId: "junction", settings: { seed, ...LOCKUP_SETTINGS[setting] }, durationS,
    ...(STUDIO_DEFAULTS.crashPhysics ? { crashPhysics: STUDIO_DEFAULTS.crashPhysics } : {}) });
  const target = dir ?? mkdtempSync(join(tmpdir(), "v07-lockup-"));
  mkdirSync(target, { recursive: true });
  writePackage(target, built.files);
  if (motoOff) withMotoOff(target);
  return { files: built.files, dir: target };
}

/** `{ crosswalkSignal, linkOf }` from a package directory (K-234 (c): the vehicle's movement conflicts with the crosswalk). */
export function routeLinks(dir) {
  const map = JSON.parse(readFileSync(join(dir, "map.json"), "utf8"));
  const arrivals = JSON.parse(readFileSync(join(dir, "arrivals.json"), "utf8"));
  const movementOf = new Map();
  for (const arrival of arrivals) {
    const movement = map.movements.find(row => row.incoming_lane_id === arrival.start_lane_id && row.outgoing_lane_id === arrival.end_lane_id);
    if (movement) movementOf.set(arrival.id, movement.id);
  }
  const conflicts = new Map(map.crosswalks.map(row => [row.id, new Set(row.conflict_movement_ids)]));
  return {
    crosswalkSignal: Object.fromEntries(map.crosswalks.map(row => [row.id, row.signal_group_id])),
    linkOf: (vehicleId, crosswalkId) => conflicts.get(crosswalkId)?.has(movementOf.get(vehicleId)) ?? false,
  };
}

/**
 * Runs the core on `dir` (with `--actions` when `actionsPath` is given), streaming the output line by line. Each frame goes to the
 * lockup accumulator and to `onFrame` (optional). Returns `{ metrics, stream_sha256, lines }`. `stream_sha256` is the neutrality pins' form
 * (v1-neutrality-pin.mjs `streamHasher`, `behaviour_legacy` removed from the first line), so it is comparable with the T0 table.
 */
export async function runLockup({ cli, dir, actionsPath, options = {}, onFrame }) {
  const accumulator = createLockupAccumulator({ ...routeLinks(dir), ...options });
  const child = spawn(cli, actionsPath ? [dir, "--actions", actionsPath] : [dir], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", chunk => { if (stderr.length < 2000) stderr += chunk; });
  const exit = new Promise(resolve => child.on("close", resolve));
  const hash = createHash("sha256");
  let lines = 0;
  const reader = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  for await (const line of reader) {
    if (!line) continue;
    const row = JSON.parse(line);
    if (lines === 0) {
      if (row?.manifest?.closed_loop) { delete row.manifest.closed_loop.behaviour_legacy; delete row.manifest.closed_loop.motorcycle_lateral; } // v10: "off" is a switch, not a behaviour
      hash.update(`${canonicalJson(row)}\n`);
    } else {
      hash.update(`${line}\n`);
    }
    lines += 1;
    if (row.type === "frame") { accumulator.push(row); onFrame?.(row); }
  }
  const code = await exit;
  if (code !== 0) throw new Error(`core exit ${code}: ${stderr.slice(0, 300)}`);
  return { metrics: accumulator.finish(), stream_sha256: hash.digest("hex"), lines };
}

// --- positive controls (K-237) -------------------------------------------------------------------------------------------------------------

export const EXIT_LANES = Object.freeze(["north-out", "south-out", "east-out", "west-out"]);
export const POSITIVE_CONTROL = Object.freeze({ seed: 1, setting: "default", durationS: 900, fromTick: 600, minS: 20 });

/** Finds, per exit lane, the first vehicle seen at tick >= `fromTick` with `s_m >= minS` in the reference (no actions) run: `{ lane: { id, tick } }`. */
export async function pickBlockers({ cli, dir, lanes = EXIT_LANES, fromTick = POSITIVE_CONTROL.fromTick, minS = POSITIVE_CONTROL.minS }) {
  const found = {};
  await runLockup({ cli, dir, onFrame: frame => {
    const tick = frame.observation.tick;
    if (tick < fromTick) return;
    for (const lane of lanes) {
      if (found[lane]) continue;
      const candidates = frame.observation.agents.filter(agent => agent.type !== "pedestrian" && agent.lane_id === lane && agent.s_m >= minS)
        .sort((a, b) => (a.id < b.id ? -1 : 1));
      if (candidates.length) found[lane] = { id: candidates[0].id, tick };
    }
  } });
  return found;
}

const inPolygon = (point, polygon) => {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if ((yi > point[1]) !== (yj > point[1]) && point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

/** PC-C (K-243): the first moving vehicle (tick >= `fromTick`) whose centre is inside the crosswalk polygon; `{ crosswalk: { id, tick } }`. */
export async function pickOnCrosswalk({ cli, dir, crosswalk = "cross-west", fromTick = POSITIVE_CONTROL.fromTick }) {
  const polygon = JSON.parse(readFileSync(join(dir, "map.json"), "utf8")).crosswalks.find(row => row.id === crosswalk).polygon_m;
  const found = {};
  await runLockup({ cli, dir, onFrame: frame => {
    const tick = frame.observation.tick;
    if (tick < fromTick || found[crosswalk]) return;
    const candidates = frame.observation.agents.filter(agent => agent.type !== "pedestrian" && Math.hypot(...agent.velocity_mps) > 0 && inPolygon(agent.position_m, polygon))
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    if (candidates.length) found[crosswalk] = { id: candidates[0].id, tick };
  } });
  return found;
}

/** Writes `actions.jsonl` (one row per tick, as the core requires) that caps each chosen vehicle's speed at 0 from its seen tick + 1. */
export function writeCapActions(dir, durationTicks, blockers) {
  const rows = [];
  for (let tick = 1; tick <= durationTicks; tick++) {
    const caps = Object.values(blockers).filter(blocker => tick > blocker.tick).map(blocker => ({ agent_id: blocker.id, max_speed_mps: 0 }));
    rows.push(JSON.stringify(caps.length ? { target_tick: tick, speed_caps: caps } : { target_tick: tick }));
  }
  const path = join(dir, "actions.jsonl");
  writeFileSync(path, `${rows.join("\n")}\n`);
  return path;
}

/**
 * Builds a positive-control package: `name` is "pcA" (one exit lane: north-out), "pcB" (all four exit lanes) or "pcC" (a vehicle stopped on cross-west). Returns
 * `{ dir, actionsPath, blockers }`; run it with `runLockup({ cli, dir, actionsPath })`.
 */
export async function positiveControl({ cli, name, dir, motoOff = false }) {
  const lanes = name === "pcA" ? ["north-out"] : name === "pcB" ? EXIT_LANES : name === "pcC" ? ["cross-west"] : null;
  if (!lanes) throw new Error(`unknown positive control ${name}`);
  const { seed, setting, durationS } = POSITIVE_CONTROL;
  lockupPackage({ seed, setting, durationS, dir, motoOff });
  const blockers = name === "pcC" ? await pickOnCrosswalk({ cli, dir }) : await pickBlockers({ cli, dir, lanes });
  const missing = lanes.filter(lane => !blockers[lane]);
  if (missing.length) throw new Error(`no blocker candidate on ${missing.join(", ")}`);
  const actionsPath = writeCapActions(dir, durationS * 10, blockers);
  return { dir, actionsPath, blockers };
}
