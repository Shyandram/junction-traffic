// v0.6 T10 (register V6-07, K-41; decision U10): G26 lateral kinematics in the sandbox packages, REPORT ONLY.
// Two tests are hard: a stationary vehicle's position does not change, and the 7 and 14 neutrality pins are unchanged.
// The slip test prints the exceedances per scenario and seed and never fails on a value (U10).
// Needs JUNCTION_CORE_CLI. The lateralSlip unit tests and the donor-table check need nothing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { OFFERED_SCENARIOS, sandboxPackage } from "../studio/builder/sandbox-package.mjs";
import { createSandboxPackages, openSandboxSession } from "../studio/builder/sandbox-open.mjs";
import { createSessionManager } from "../studio/core-session.mjs";
import { DONORS, TOLERANCE_M, lateralSlip, runCoreRows, summarise } from "./v06/lateral-slip.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SEEDS = [1, 2, 3]; // K-13
const DURATION_S = 600; // K-14

// A frame row with the fields lateralSlip reads.
const frame = (tick, agents) => ({ type: "frame", observation: { tick, agents }, events: [] });
const car = (id, x, y, yaw, speed = 1) => ({ id, type: "car", length_m: 4.63, position_m: [x, y, 0], yaw_rad: yaw, velocity_mps: [speed * Math.cos(yaw), speed * Math.sin(yaw), 0] });

// The body centre of a car whose rear axle follows an arc of radius R, heading tangent: no slip by construction.
function rearAxleArc(steps, radius = 10, speed = 5, dt = 0.1) {
  const ell = 4.63 / 2 - DONORS.car.overhang_rear_m;
  const rows = [];
  for (let k = 0; k <= steps; k++) {
    const theta = (speed * dt * k) / radius;
    const rx = radius * Math.sin(theta), ry = radius * (1 - Math.cos(theta));
    rows.push(frame(k, [car("a", rx + ell * Math.cos(theta), ry + ell * Math.sin(theta), theta, speed)]));
  }
  return rows;
}

test("v06 lateralSlip reads zero for a rear-axle arc and flags a sideways slide and a centre pivot", () => {
  const arc = lateralSlip(rearAxleArc(60));
  assert.equal(arc.steps, 60);
  assert.ok(arc.max_slip_m < TOLERANCE_M, `rear-axle arc slip ${arc.max_slip_m}`);
  assert.equal(arc.exceptions, 0);

  // Heading east, the centre moves 0.2 m north per step: a crab.
  const crab = lateralSlip([frame(0, [car("a", 0, 0, 0)]), frame(1, [car("a", 0.5, 0.2, 0)])]);
  assert.equal(crab.exceptions, 1);
  assert.equal(crab.crab_exceptions, 1);
  assert.ok(Math.abs(crab.max_slip_m - 0.2) < 1e-12);

  // The centre goes straight, the heading turns 0.1 rad at once: the rear axle slips, the centre does not (a "turn").
  const pivot = lateralSlip([frame(0, [car("a", 0, 0, 0)]), frame(1, [car("a", 0.5, 0, 0.1)])]);
  assert.equal(pivot.turn_exceptions, 1);
  assert.equal(pivot.crab_exceptions, 0);
});

test("v06 the donor table mirrors the rear-axle donors of native/core/world/profile.h", () => {
  const header = readFileSync(join(ROOT, "native/core/world/profile.h"), "utf8");
  const rows = {
    city_bus: DONORS.bus, rigid_truck: DONORS.heavy_vehicle,
  };
  for (const [name, donor] of Object.entries(rows)) {
    const match = header.match(new RegExp(`${name}\\{([^}]*)\\}`));
    assert.ok(match, name);
    const [length, wheelbase, front, rear] = match[1].split(",").map(Number);
    assert.deepEqual([length, wheelbase, front, rear], [donor.length_m, donor.wheelbase_m, donor.overhang_front_m, donor.overhang_rear_m], name);
  }
  assert.match(header, /sedan_overhang = \(4\.63 - 2\.7\) \/ 2/);
  assert.match(header, /RearAxleDonor sedan\{4\.63, 2\.7, sedan_overhang, sedan_overhang/);
  assert.match(header, /scooter_overhang = \(1\.8 - 1\.25\) \/ 2/);
  assert.match(header, /RearAxleDonor scooter\{1\.8, 1\.25, scooter_overhang, scooter_overhang/);
  assert.match(header, /"articulated_vehicle".*rigid_truck\}/);
});

// One scenario run: a package through the CLI, or the crash scene (scripted brake) through a session.
async function runScenario(t, scenarioId, seed, durationS, extra = {}) {
  const settings = { ...extra, seed };
  const work = mkdtempSync(join(tmpdir(), "v06-lateral-test-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const built = sandboxPackage({ scenarioId, settings, durationS });
  if (built.scripts.length === 0) {
    const dir = join(work, "pkg");
    mkdirSync(dir, { recursive: true });
    for (const [file, text] of Object.entries(built.files)) writeFileSync(join(dir, file), text);
    return runCoreRows(cli, dir);
  }
  const packages = createSandboxPackages({ parentDir: work });
  const manager = createSessionManager({ coreCli: cli });
  try {
    const opened = await openSandboxSession({ scenarioId, settings, durationS }, { manager, packages });
    const rows = [];
    for (let done = false; !done;) {
      const reply = await manager.step(opened.id, { ticks: 10 });
      done = reply.done;
      rows.push(...reply.frames);
    }
    await manager.close(opened.id).catch(() => {});
    return rows;
  } finally {
    await manager.dispose();
    await packages.dispose();
  }
}

// T8's multi-lane junction (lane_change_zones, destination_groups). Used by the report tests below; the exporter emits the zones for
// lanesPerApproach >= 2 (cars and motorcycles only), and heavyShare 0.3 is the T8 gate's mix.
const MULTILANE = { lanesPerApproach: 2, heavyShare: 0.3 };

// HARD, on the default settings of the offered scenarios. The multi-lane junction does NOT pass this check (a tolerated lateral brush
// moves a stopped vehicle sideways, see the next test and the T10 report section 5); that finding is reported, not hidden.
test("v06 a stationary vehicle's position does not change", { skip: !cli, timeout: 600_000 }, async t => {
  // Red-light queues (junction), the held single-lane stretch (narrow) and the parked truck (obstacle): vehicles with zero velocity in two
  // consecutive frames must keep the same position (G26 section 5.3 item 1). The count must be positive or the check is empty.
  for (const scenarioId of ["junction", "narrow", "obstacle"]) {
    const slip = lateralSlip(await runScenario(t, scenarioId, 1, 120));
    assert.ok(slip.stationary_pairs > 0, `${scenarioId}: no stationary vehicle seen`);
    assert.equal(slip.stationary_moved, 0, `${scenarioId}: ${slip.stationary_moved} stationary steps moved a vehicle (max ${slip.max_stationary_move_m} m)`);
  }
});

test("v06 the 7 and 14 pins are unchanged", { skip: !cli, timeout: 900_000 }, () => {
  const env = { ...process.env, JUNCTION_CORE_CLI: cli };
  const pin7 = spawnSync("node", ["research/g32/v1-neutrality-pin.mjs", "--check"], { cwd: ROOT, env, encoding: "utf8", maxBuffer: 64 << 20 });
  assert.equal(pin7.status, 0, pin7.stdout + pin7.stderr);
  assert.equal(pin7.stdout.match(/: identical$/gm)?.length, 7, pin7.stdout);
  const pin14 = spawnSync("node", ["research/v04/neutrality-pin.mjs", "--check"], { cwd: ROOT, env, encoding: "utf8", maxBuffer: 64 << 20 });
  assert.equal(pin14.status, 0, pin14.stdout + pin14.stderr);
  assert.equal(pin14.stdout.match(/: identical$/gm)?.length, 14, pin14.stdout);
});

// REPORT: prints the rear-axle lateral slip per scenario and seed against 1e-6 m (K-41). It does not fail on a value (U10); it fails
// only if the measurement itself did not run (no steps).
test("v06 rear-axle lateral slip is reported per scenario against 1e-6 m", { skip: !cli, timeout: 900_000 }, async t => {
  const lines = ["scenario | seed | steps | max_slip_m | exceptions | turn | crab | max centre excess (m)"];
  for (const scenarioId of OFFERED_SCENARIOS) {
    for (const seed of SEEDS) {
      const slip = lateralSlip(await runScenario(t, scenarioId, seed, DURATION_S));
      assert.ok(slip.steps > 0, `${scenarioId} seed ${seed}: nothing measured`);
      lines.push(`${scenarioId} | ${seed} | ${slip.steps} | ${slip.max_slip_m.toExponential(3)} | ${slip.exceptions} | ${slip.turn_exceptions} | ${slip.crab_exceptions} | ${slip.max_centre_excess_m.toExponential(3)}`);
      for (const group of summarise(slip).slice(0, 3)) lines.push(`    ${group.key}: ${group.count} steps, max rear ${group.max_rear_m.toExponential(3)} m`);
    }
  }
  console.log(`REPORT (not a gate, K-41 tolerance ${TOLERANCE_M} m):\n${lines.join("\n")}`);
});

// REPORT: lane-change zones of T8 (lanesPerApproach 2, heavyShare 0.3, seeds 1 to 3). Prints the lane-change slip, the sideways
// ("crab") steps and the stationary vehicles that moved. It fails only if the measurement did not run.
test("v06 multi-lane junction: lane-change slip, sideways steps and stationary moves are reported", { skip: !cli, timeout: 900_000 }, async t => {
  const lines = ["seed | lane-change steps | lane-change max slip (m) | lane-change max centre excess (m) | crab steps | max centre excess (m) | stationary pairs | stationary moved"];
  for (const seed of SEEDS) {
    const slip = lateralSlip(await runScenario(t, "junction", seed, DURATION_S, MULTILANE));
    assert.ok(slip.steps > 0 && slip.lane_change.steps > 0, `seed ${seed}: no lane change measured`);
    lines.push(`${seed} | ${slip.lane_change.steps} | ${slip.lane_change.max_slip_m.toExponential(3)} | ${slip.lane_change.max_centre_excess_m.toExponential(3)} | ${slip.crab_exceptions} | ${slip.max_centre_excess_m.toExponential(3)} | ${slip.stationary_pairs} | ${slip.stationary_moved}`);
    for (const move of slip.stationary_moves.slice(0, 5)) lines.push(`    stationary moved: ${move.id} (${move.type}) tick ${move.tick} by ${move.moved_m.toFixed(4)} m, events ${move.events.join("+") || "-"}`);
    for (const crab of slip.exceedances.filter(row => row.kind === "crab" && row.centre_excess_m > 1e-3).slice(0, 5)) {
      lines.push(`    crab: ${crab.id} (${crab.type}) tick ${crab.tick} centre excess ${crab.centre_excess_m.toExponential(2)} m, lane_change ${crab.lane_change}, events ${crab.events.join("+") || "-"}`);
    }
  }
  console.log(`REPORT (not a gate):\n${lines.join("\n")}`);
});
