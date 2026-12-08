// v0.8 T2 (register row K-410): the C++ MesoLtmNetwork equals the JS one, trip by trip. Needs JUNCTION_MESO_CLI (built in the
// worktree); skipped without it. Tolerances come only from tolerances.json (row K-410, K-411 non-vacuous coefficient).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { validateMesoCase } from "../meso-case.mjs";
import { runMesoCase } from "../meso-case-run.mjs";
import { criticalDensity } from "./ctm-analytic.mjs";
import { mesoCase } from "./meso-synthetic-cases.mjs";
import { driveJs, mesoCli, runCpp } from "./meso-cpp.mjs";

const tolerancesText = readFileSync(new URL("./tolerances.json", import.meta.url));
const lock = JSON.parse(readFileSync(new URL("./tolerance-lock.json", import.meta.url), "utf8"));
const tol = JSON.parse(tolerancesText);
const skip = mesoCli() ? false : "JUNCTION_MESO_CLI is not set";
const CASES = ["S1", "S2", "S3", "S4", "S5"];
const { parity } = tol;
const js = new Map();
const jsRun = (id, options) => {
  const key = `${id}/${options?.dt_s ?? parity.parity_dt_s}`;
  if (!js.has(key)) js.set(key, runMesoCase(mesoCase(id, { dt_s: parity.parity_dt_s, ...options }), { model: "ltm" }));
  return js.get(key);
};
const cpp = (id, options, run) => runCpp(mesoCase(id, { dt_s: parity.parity_dt_s, ...options }), run);

test("v08 meso-cpp parity: the tolerance file still has the locked hash", () => {
  assert.equal(createHash("sha256").update(tolerancesText).digest("hex"), lock.sha256);
});

test("v08 meso-cpp parity: every trip leaves at the same time as in the JS MesoLtmNetwork on cases S1 to S5 at dt 0.1 s", { skip }, () => {
  for (const id of CASES) {
    const run = cpp(id);
    assert.equal(run.status, 0, run.stderr);
    const reference = jsRun(id);
    assert.equal(run.result.trips.length, reference.trips.length, id);
    for (const [k, trip] of run.result.trips.entries()) {
      assert.deepEqual(trip, reference.trips[k], `${id} trip ${trip.id}`);
    }
    assert.equal(run.result.ticks, reference.ticks);
  }
});

test("v08 meso-cpp parity: the 60 s series (mean_vehicles, exits) equal the JS series on S1 to S5, and on S1 at dt 0.01 s for 600 s", { skip }, () => {
  for (const id of CASES) assert.deepEqual(cpp(id).result.series, jsRun(id).series, id);
  const fine = { dt_s: parity.fine_dt_s, duration_s: parity.fine_duration_s };
  const meso = mesoCase("S1", fine);
  const run = runCpp(meso);
  assert.equal(run.status, 0, run.stderr);
  const reference = runMesoCase(meso, { model: "ltm" });
  assert.deepEqual(run.result.series, reference.series);
  assert.deepEqual(run.result.trips, reference.trips);
  assert.equal(run.result.ticks, parity.fine_duration_s / parity.fine_dt_s);
});

test("v08 meso-cpp parity: checkpoint JSON after 3000 ticks equals the JS checkpoint as canonical JSON, one finite case also equals it byte for byte, and a restored C++ network continues to the same trips as the uninterrupted run", { skip }, () => {
  const at = parity.checkpoint_tick;
  for (const id of CASES) {
    const meso = mesoCase(id, { dt_s: parity.parity_dt_s });
    const run = runCpp(meso, { checkpointAt: at });
    assert.equal(run.status, 0, run.stderr);
    const reference = driveJs(meso, { stopAt: at }).checkpoint;
    assert.deepEqual(JSON.parse(run.checkpoint), reference, `${id} canonical`);
    if (id === "S1") assert.equal(run.checkpoint, JSON.stringify(reference), "S1 bytes at the checkpoint tick");
    // Restore in the C++ process and continue: the whole output, digest included, must not change.
    const restored = runCpp(meso, { roundtripAt: at });
    assert.equal(restored.status, 0, restored.stderr);
    assert.equal(restored.text, runCpp(meso).text, `${id} restored run`);
  }
  // The finite case: the full run of S1 (every trip requested), checkpointed at its last tick, byte for byte.
  const meso = mesoCase("S1", { dt_s: parity.parity_dt_s });
  const end = Math.round(meso.duration_s / meso.dt_s);
  const full = runCpp(meso, { checkpointAt: end });
  assert.equal(full.checkpoint, JSON.stringify(driveJs(meso).checkpoint), "S1 bytes at the last tick");
});

test("v08 meso-cpp parity is not vacuous: every case has at least 100 trips and at least one section whose occupancy exceeds k_c times its length times its lanes", { skip }, () => {
  const kc = criticalDensity();
  for (const id of CASES) {
    const meso = mesoCase(id, { dt_s: parity.parity_dt_s });
    assert.ok(meso.demand.trips.length >= parity.min_trips_per_case, `${id} trips`);
    const run = cpp(id).result;
    assert.ok(run.trips.filter((t) => t.exit_s !== null).length >= parity.min_trips_per_case, `${id} departed trips`);
    const over = meso.sections.filter((s) => !s.external && Math.max(...run.series.sections[s.id].mean_vehicles) > tol.non_vacuous.occupancy_over_kc_lanes * kc * s.length_m * s.lanes);
    assert.ok(over.length >= parity.min_sections_over_kc, `${id}: no queued section (${over.length})`);
  }
});

test("v08 meso-cpp parity: the merge in S3 and the diverge in S4 grant in the same order as the JS network (round robin)", { skip }, () => {
  const order = (trips, routeOf) => [...trips].filter((t) => t.exit_s !== null).sort((a, b) => a.exit_s - b.exit_s || (a.id < b.id ? -1 : 1)).map((t) => routeOf(t));
  // S3: the order in which the two approaches P1 and P2 leave the merge Q.
  const s3 = mesoCase("S3", { dt_s: parity.parity_dt_s });
  const routeOf = (trips) => new Map(trips.map((t) => [t.id, t.route_id]));
  const cppS3 = order(cpp("S3").result.trips, (t) => routeOf(s3.demand.trips).get(t.id));
  const jsS3 = order(jsRun("S3").trips, (t) => routeOf(s3.demand.trips).get(t.id));
  assert.deepEqual(cppS3, jsS3);
  assert.ok(cppS3.filter((r, k) => k > 0 && r !== cppS3[k - 1]).length >= parity.min_trips_per_case, "the merge alternates (round robin) at least min_trips times");
  // S4: the order in which the two successors E1 and E2 take their vehicles.
  const s4 = mesoCase("S4", { dt_s: parity.parity_dt_s });
  const cppS4 = order(cpp("S4").result.trips, (t) => routeOf(s4.demand.trips).get(t.id));
  assert.deepEqual(cppS4, order(jsRun("S4").trips, (t) => routeOf(s4.demand.trips).get(t.id)));
  // The checkpoint's last grant of the merge is the same section as in JS (covered by the checkpoint test); here the exit sequence is.
});

test("v08 meso-cpp parity: held exits from a signal (S2) and a closed section give the same trips as JS", { skip }, () => {
  // S2 carries the signal; the trips of S2 are compared above, here the closed section: L2 takes no entry for 120 s in the middle of S2.
  const meso = mesoCase("S2", { dt_s: parity.parity_dt_s });
  const ticks = Math.round(meso.duration_s / meso.dt_s);
  const close = [{ section: "L2", from: 2000, to: 3200 }, { section: "L1", from: 4000, to: 4400 }];
  const run = runCpp(meso, { close });
  assert.equal(run.status, 0, run.stderr);
  const reference = driveJs(meso, { close });
  assert.deepEqual(run.result.trips.map(({ id, exit_s }) => ({ id, exit_s })), reference.trips);
  const open = runCpp(meso);
  assert.notDeepEqual(run.result.trips.map((t) => t.exit_s), open.result.trips.map((t) => t.exit_s), "the closure changes the run (not vacuous)");
  assert.ok(ticks > 4400);
  // And the signal-only run (no closure) equals the plain runMesoCase trips, checking the driver itself.
  assert.deepEqual(driveJs(meso).trips, jsRun("S2").trips.map(({ id, exit_s }) => ({ id, exit_s })));
});

test("v08 meso-cpp: two runs of the same case give the same sha256 and the same output bytes", { skip }, () => {
  const meso = mesoCase("S3", { dt_s: parity.parity_dt_s });
  const a = runCpp(meso);
  const b = runCpp(meso);
  assert.equal(a.text, b.text);
  assert.match(a.run.sha256, /^[0-9a-f]{64}$/);
  assert.equal(a.run.sha256, b.run.sha256);
  assert.equal(a.run.conservation_violations, 0);
  const { sha256, ...rest } = a.run;
  assert.equal(sha256, createHash("sha256").update(JSON.stringify(rest)).digest("hex"), "the digest covers the document without its own field");
});

test("v08 meso-cpp: a case with an unknown key, a non-topological section order or a duplicate trip id is rejected with the JS message class", { skip }, () => {
  const base = () => mesoCase("S1", { dt_s: parity.parity_dt_s, duration_s: 120 });
  const bad = [];
  const withKey = base();
  withKey.surprise = 1;
  bad.push(withKey);
  const swapped = base();
  [swapped.sections[1], swapped.sections[2]] = [swapped.sections[2], swapped.sections[1]];
  bad.push(swapped);
  const duplicate = base();
  duplicate.demand.trips.push({ ...duplicate.demand.trips[0] });
  bad.push(duplicate);
  for (const meso of bad) {
    let message;
    try { validateMesoCase(meso); } catch (error) { message = error.message; }
    assert.ok(message, "the JS reader rejects it");
    const run = runCpp(meso);
    assert.notEqual(run.status, 0);
    assert.ok(run.stderr.includes(message), `${run.stderr.trim()} should carry: ${message}`);
  }
});
