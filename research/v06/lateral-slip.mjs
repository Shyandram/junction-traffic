// v0.6 T10 (register V6-07, K-41): lateral slip of the rear axle in core frames, REPORT ONLY.
//
// G26 design section 5.3 item 1: with a no-slip kinematic body the rear axle never moves perpendicular to the heading, and a
// stationary vehicle does not move. The core's frames give the body centre (position_m) and yaw_rad. The rear axle is the centre
// moved back by ell_c = L/2 - rear overhang along the heading (design 3.2), with L and the overhang from the rear-axle donors in
// native/core/world/profile.h:25-48 (mirrored in DONORS below; the test checks the mirror against the header text).
//
// lateralSlip(frames, donors) -> { max_slip_m, exceptions, ... }
//   per step (two consecutive frames of one vehicle), rear-axle displacement perpendicular to the mean heading of the step.
//   The mean heading is the chord direction of a circular arc, so a vehicle that really steers about its rear axle reads 0.
//   exceptions = number of steps above `tolerance_m` (default 1e-6 m, register K-41, an [assumption] numeric tolerance).
// The same step also gets a decomposition (exploratory, no threshold of its own beyond K-41): the rear-axle slip is
//   rear_perp = centre_perp - 2 ell_c sin(dtheta / 2)
// so centre_perp (the body centre moving sideways to its own heading) is crabbing in the usual sense, and the second term is the
// slip a vehicle that pivots about its centre produces whenever it turns. The core lays turns on polylines, so the yaw can change
// at a vertex inside a step; then the centre's displacement is a mix of the two headings and its component perpendicular to the mean
// heading is at most chord * |sin(dtheta / 2)| (derived, no constant). centre_excess = max(0, |centre_perp| - that bound).
//   kind "crab": centre_excess above tolerance (the centre moved sideways beyond what a heading change inside the step explains)
//   kind "turn": rear slip above tolerance with centre_excess within tolerance (centre-pivot geometry, no sideways motion)
// Steps of an agent that reports physics_state (post-crash bodies driven by the physics world, not the traffic model) are counted
// apart (physics_steps) and excluded from the slip.
//
//   JUNCTION_CORE_CLI=... node research/v06/lateral-slip.mjs [--json out.json] [--duration 600] [--seeds 1,2,3] [--variant base|interaction|crash-physics] [--scenarios junction] [--settings '{"lanesPerApproach":2,"heavyShare":0.3}']
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const TOLERANCE_M = 1e-6; // K-41
const STEP_S = 0.1;

// Mirror of native/core/world/profile.h:25-48. sedan/scooter overhangs are symmetric ((L - wheelbase) / 2).
// type -> { length_m, wheelbase_m, overhang_front_m, overhang_rear_m }. bicycle has no donor and is not measured.
export const DONORS = Object.freeze({
  car: { length_m: 4.63, wheelbase_m: 2.7, overhang_front_m: (4.63 - 2.7) / 2, overhang_rear_m: (4.63 - 2.7) / 2 },
  motorcycle: { length_m: 1.8, wheelbase_m: 1.25, overhang_front_m: (1.8 - 1.25) / 2, overhang_rear_m: (1.8 - 1.25) / 2 },
  bus: { length_m: 11.98, wheelbase_m: 6.1, overhang_front_m: 2.73, overhang_rear_m: 3.3 },
  heavy_vehicle: { length_m: 11.105, wheelbase_m: 6.43, overhang_front_m: 1.28, overhang_rear_m: 3.395 },
  articulated_vehicle: { length_m: 11.105, wheelbase_m: 6.43, overhang_front_m: 1.28, overhang_rear_m: 3.395 }, // the semi-trailer uses the rigid-truck donor
});

// Rear axle to body centre. The frame reports the vehicle's own length_m; the donor's overhang is scaled with it only through L/2 - o_r.
const centreOffset = (donor, length) => length / 2 - donor.overhang_rear_m;

const frameRows = frames => frames.filter(row => row?.type === "frame" && row.observation);

// lateralSlip: see the header. `frames` are the stream's rows ({ type: "frame", observation: { tick, agents }, events }).
export function lateralSlip(frames, donors = DONORS, { tolerance_m = TOLERANCE_M } = {}) {
  const result = {
    tolerance_m, steps: 0, moving_steps: 0, max_slip_m: 0, exceptions: 0, max_centre_slip_m: 0, centre_exceptions: 0,
    turn_exceptions: 0, crab_exceptions: 0, max_centre_excess_m: 0, physics_steps: 0, lane_change_steps: 0, lateral_offset_steps: 0, skipped_no_donor: 0, stationary_pairs: 0, stationary_moved: 0, max_stationary_move_m: 0,
    by_type: {}, worst: null, exceedances: [], stationary_moves: [],
    lane_change: { steps: 0, max_slip_m: 0, max_centre_excess_m: 0, exceptions: 0 },
  };
  const rows = frameRows(frames);
  let previous = new Map();
  for (const frame of rows) {
    const events = new Map();
    for (const event of frame.events ?? []) for (const id of [event.agent_id, ...(event.agent_ids ?? [])].filter(Boolean)) (events.get(id) ?? events.set(id, []).get(id)).push(event.type);
    const current = new Map();
    for (const agent of frame.observation.agents) {
      if (!agent.position_m || typeof agent.yaw_rad !== "number") continue;
      if (agent.type === "pedestrian" || agent.type === "object") continue;
      current.set(agent.id, agent);
      const before = previous.get(agent.id);
      if (!before) continue;
      const donor = donors[agent.type];
      if (before.physics_state || agent.physics_state) { result.physics_steps += 1; continue; }
      if (agent.lane_change) result.lane_change_steps += 1;
      if (agent.lateral_offset_m) result.lateral_offset_steps += 1;
      const [x0, y0] = before.position_m, [x1, y1] = agent.position_m;
      const still = (before.velocity_mps ?? [1]).every(v => v === 0) && (agent.velocity_mps ?? [1]).every(v => v === 0);
      if (still) {
        const moved = Math.hypot(x1 - x0, y1 - y0, (agent.position_m[2] ?? 0) - (before.position_m[2] ?? 0));
        result.stationary_pairs += 1;
        if (moved > 0) { result.stationary_moved += 1; result.stationary_moves.push({ id: agent.id, type: agent.type, tick: frame.observation.tick, moved_m: moved, events: events.get(agent.id) ?? [] }); }
        result.max_stationary_move_m = Math.max(result.max_stationary_move_m, moved);
      }
      if (!donor) { result.skipped_no_donor += 1; continue; }
      result.steps += 1;
      const ell = centreOffset(donor, agent.length_m ?? donor.length_m);
      const t0 = before.yaw_rad, t1 = agent.yaw_rad;
      // Mean heading of the step and the signed turn (wrapped to -pi..pi).
      const dtheta = Math.atan2(Math.sin(t1 - t0), Math.cos(t1 - t0));
      const mid = t0 + dtheta / 2;
      const nx = -Math.sin(mid), ny = Math.cos(mid); // left normal
      const rx0 = x0 - ell * Math.cos(t0), ry0 = y0 - ell * Math.sin(t0);
      const rx1 = x1 - ell * Math.cos(t1), ry1 = y1 - ell * Math.sin(t1);
      const rear = (rx1 - rx0) * nx + (ry1 - ry0) * ny;
      const centre = (x1 - x0) * nx + (y1 - y0) * ny;
      const moving = Math.hypot(x1 - x0, y1 - y0) > 0;
      if (moving) result.moving_steps += 1;
      const slip = Math.abs(rear);
      const type = (result.by_type[agent.type] ??= { steps: 0, max_slip_m: 0, exceptions: 0, max_centre_slip_m: 0 });
      type.steps += 1;
      type.max_slip_m = Math.max(type.max_slip_m, slip);
      type.max_centre_slip_m = Math.max(type.max_centre_slip_m, Math.abs(centre));
      result.max_centre_slip_m = Math.max(result.max_centre_slip_m, Math.abs(centre));
      const chord = Math.hypot(x1 - x0, y1 - y0);
      const excess = Math.max(0, Math.abs(centre) - chord * Math.abs(Math.sin(dtheta / 2)));
      result.max_centre_excess_m = Math.max(result.max_centre_excess_m, excess);
      if (agent.lane_change) {
        const lc = result.lane_change;
        lc.steps += 1;
        lc.max_slip_m = Math.max(lc.max_slip_m, slip);
        lc.max_centre_excess_m = Math.max(lc.max_centre_excess_m, excess);
        if (slip > tolerance_m) lc.exceptions += 1;
      }
      if (Math.abs(centre) > tolerance_m) result.centre_exceptions += 1;
      if (slip > result.max_slip_m) {
        result.max_slip_m = slip;
        result.worst = { id: agent.id, type: agent.type, tick: frame.observation.tick, slip_m: slip, centre_slip_m: centre, dtheta_rad: dtheta };
      }
      if (slip > tolerance_m) {
        result.exceptions += 1;
        type.exceptions += 1;
        const kind = excess > tolerance_m ? "crab" : "turn";
        result[`${kind}_exceptions`] += 1;
        result.exceedances.push({ id: agent.id, type: agent.type, tick: frame.observation.tick, kind, rear_slip_m: rear, centre_slip_m: centre, centre_excess_m: excess, dtheta_rad: dtheta,
          lane_id: agent.lane_id ?? null, lane_change: Boolean(agent.lane_change), lateral_offset_m: agent.lateral_offset_m ?? null,
          physics_state: agent.physics_state ?? null, events: events.get(agent.id) ?? [] });
      }
    }
    previous = current;
  }
  return result;
}

// Compact summary of an exceedance list: counts by kind and by (type, kind, lane-change flag, events).
export function summarise(slip) {
  const groups = new Map();
  for (const row of slip.exceedances) {
    const key = [row.type, row.kind, row.lane_change ? "lane_change" : "-", row.lateral_offset_m ? "offset" : "-", row.physics_state ?? "-", row.events.filter(type => !["spawn", "despawn"].includes(type)).sort().join("+") || "-"].join(" | ");
    const entry = groups.get(key) ?? { count: 0, max_rear_m: 0, max_centre_m: 0, example: row };
    entry.count += 1;
    entry.max_rear_m = Math.max(entry.max_rear_m, Math.abs(row.rear_slip_m));
    entry.max_centre_m = Math.max(entry.max_centre_m, Math.abs(row.centre_slip_m));
    groups.set(key, entry);
  }
  return [...groups].map(([key, value]) => ({ key, ...value })).sort((a, b) => b.count - a.count);
}

// --- runners (also used by research/corridor-native-sandbox-lateral.test.mjs) ----------------------------------------------------------

// One core run of a package directory; returns every row (frames are kept: lateralSlip needs two consecutive ones, so a stream is read once).
export function runCoreRows(cli, dir) {
  return new Promise((resolve, reject) => {
    const child = spawn(cli, [dir], { stdio: ["ignore", "pipe", "pipe"] });
    const rows = [];
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += chunk; });
    createInterface({ input: child.stdout }).on("line", line => rows.push(JSON.parse(line)));
    child.on("close", code => (code === 0 ? resolve(rows) : reject(new Error(`core exit ${code}: ${stderr.slice(0, 300)}`))));
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// CLI: the Step 1 probe. Four offered scenarios, seeds 1 to 3 (K-13), 600 s (K-14); the crash scene (it has a script) through a session.

// Variants of the exported package. "base" is the package as the exporter writes it today (T3). The others add a closed_loop switch
// to manifest.json after the export (the exporter is not changed): "interaction" turns on the G32 driver lateral behaviour (K4 sidestep
// and the rest, register V6-07's switch family), "crash-physics" the T5 world-v1 block.
export const VARIANTS = {
  base: manifest => manifest,
  interaction: manifest => { manifest.closed_loop.interaction = { version: "g32-v1", lateral: true, reaction: true, jerk: true, intrusion: true, sidestep: true }; return manifest; },
  "crash-physics": async manifest => { const { crashPhysicsBlock } = await import("../crash-physics-specs.mjs"); manifest.closed_loop.crash_physics = crashPhysicsBlock(); return manifest; },
};

async function patchManifest(dir, variant) {
  if (variant === "base") return;
  const { readFileSync } = await import("node:fs");
  const path = join(dir, "manifest.json");
  writeFileSync(path, JSON.stringify(await VARIANTS[variant](JSON.parse(readFileSync(path, "utf8")))));
}

async function main() {
  const { sandboxPackage, OFFERED_SCENARIOS } = await import("../../studio/builder/sandbox-package.mjs");
  const { createSandboxPackages, openSandboxSession } = await import("../../studio/builder/sandbox-open.mjs");
  const { createSessionManager } = await import("../../studio/core-session.mjs");
  const { values: args } = parseArgs({ options: { json: { type: "string" }, duration: { type: "string", default: "600" }, seeds: { type: "string", default: "1,2,3" }, variant: { type: "string", default: "base" }, settings: { type: "string", default: "{}" }, scenarios: { type: "string" } } });
  const cli = process.env.JUNCTION_CORE_CLI;
  if (!cli) { console.error("JUNCTION_CORE_CLI is not set"); process.exit(2); }
  if (!VARIANTS[args.variant]) { console.error(`unknown variant ${args.variant}`); process.exit(2); }
  const durationS = Number(args.duration);
  const seeds = args.seeds.split(",").map(Number);
  const extra = JSON.parse(args.settings); // e.g. {"lanesPerApproach":2,"heavyShare":0.3}: applied to every scenario that declares those settings
  const scenarioIds = args.scenarios ? args.scenarios.split(",") : OFFERED_SCENARIOS;
  const work = mkdtempSync(join(tmpdir(), "v06-lateral-"));
  process.on("exit", () => rmSync(work, { recursive: true, force: true }));
  const out = { cli, variant: args.variant, settings: extra, duration_s: durationS, tolerance_m: TOLERANCE_M, runs: [] };

  for (const scenarioId of scenarioIds) {
    for (const seed of seeds) {
      const settings = { ...extra, seed };
      const built = sandboxPackage({ scenarioId, settings, durationS });
      let rows;
      if (built.scripts.length === 0) {
        const dir = join(work, `${scenarioId}-${seed}`);
        mkdirSync(dir, { recursive: true });
        for (const [file, text] of Object.entries(built.files)) writeFileSync(join(dir, file), text);
        await patchManifest(dir, args.variant);
        rows = await runCoreRows(cli, dir);
      } else {
        const inner = createSandboxPackages({ parentDir: work });
        // The session reads the package directory the manager wrote; patch its manifest before the core starts.
        const packages = { ...inner, packageFor: async (...a) => { const handle = await inner.packageFor(...a); await patchManifest(handle.packageDir, args.variant); return handle; } };
        const manager = createSessionManager({ coreCli: cli });
        const opened = await openSandboxSession({ scenarioId, settings, durationS }, { manager, packages });
        rows = [];
        for (let done = false; !done;) {
          const reply = await manager.step(opened.id, { ticks: 10 });
          done = reply.done;
          rows.push(...reply.frames);
        }
        await manager.close(opened.id).catch(() => {});
        await manager.dispose();
        await inner.dispose();
      }
      const slip = lateralSlip(rows);
      const eventCounts = {};
      for (const row of rows) for (const event of row.events ?? []) eventCounts[event.type] = (eventCounts[event.type] ?? 0) + 1;
      const record = { scenario: scenarioId, seed, frames: frameRows(rows).length, events: eventCounts, ...slip, exceedances: undefined, groups: summarise(slip).slice(0, 12),
        crab_examples: slip.exceedances.filter(row => row.kind === "crab").slice(0, 100) };
      out.runs.push(record);
      console.error(`${args.variant} ${scenarioId} seed ${seed}: max_slip_m ${slip.max_slip_m.toExponential(3)}, exceptions ${slip.exceptions}/${slip.steps} (turn ${slip.turn_exceptions}, crab ${slip.crab_exceptions}), centre excess ${slip.max_centre_excess_m.toExponential(3)}`);
    }
  }
  if (args.json) writeFileSync(args.json, `${JSON.stringify(out, null, 1)}\n`);
  else console.log(JSON.stringify(out, null, 1));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
