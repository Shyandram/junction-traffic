// v0.9 T10 (plan Task 10): the C++ behaviour sampler and parameter-set loader (native/core/world/behaviour/) against the JavaScript reference (library/behaviour/).
// Needs, from THIS worktree's build: JUNCTION_CORE_CLI (the scenario-level tests) and JUNCTION_BEHAVIOUR_SAMPLER_TEST (the vector checks, a native executable).
// Heavy (a few seconds per package run): run it under the heavy lock and thermal-run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { compileParameterSet } from "../../library/behaviour/parameter-set.js";
import { DATA } from "../../library/data/index.js";
import { buildAmitThroughGeometry } from "../amit-corridor-geometry.mjs";
import { baselinePackages, runBaseline, streamSha256 } from "../v07/baseline-packages.mjs";
import { cppClosedLoop } from "../../parity/amit-run-cpp.mjs";
import { SYNTHETIC_RUN, syntheticPackage, markings } from "../../parity/test-support.mjs";
import { QUANTITY_NAMES, PROFILE_FIELD, behaviourVectors, neutralSet } from "./behaviour-vectors.mjs";
import { compileV09, exportBehaviourSet } from "./behaviour-quantities.mjs";
import { withMotoOff } from "../v10/moto-off.mjs";

const here = fileURLToPath(new URL("./", import.meta.url));
const cli = process.env.JUNCTION_CORE_CLI;
const native = process.env.JUNCTION_BEHAVIOUR_SAMPLER_TEST;
const skipCli = cli ? false : "JUNCTION_CORE_CLI is needed";
const skipNative = native ? false : "JUNCTION_BEHAVIOUR_SAMPLER_TEST (the junction_behaviour_sampler_test of this worktree's build) is needed";
const BASELINE = JSON.parse(readFileSync(new URL("./baseline-hashes-t2.json", import.meta.url), "utf8"));
const dirs = [];
const scratch = () => { const dir = mkdtempSync(join(tmpdir(), "v09-t10-")); dirs.push(dir); return dir; };
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

let nativeReport;
function nativeChecks() {
  if (!nativeReport) {
    const run = spawnSync(native, [join(here, "behaviour-vectors.json"), join(here, "../../library/behaviour/golden-vectors.json")], { encoding: "utf8", maxBuffer: 1 << 26 });
    assert.ok(run.stdout, `the native check printed nothing (exit ${run.status}): ${run.stderr}`);
    nativeReport = JSON.parse(run.stdout.trim().split("\n").pop());
  }
  return nativeReport;
}

test("v09 behaviour vectors file equals what the JS reference produces now", () => {
  assert.deepEqual(JSON.parse(readFileSync(join(here, "behaviour-vectors.json"), "utf8")), JSON.parse(JSON.stringify(behaviourVectors())));
});

test("v09 C++ uniforms equal the golden vectors bit for bit", { skip: skipNative }, () => {
  const { uniforms } = nativeChecks().checks;
  assert.ok(uniforms.detail.rows >= 900, "a fixture of versions x seeds x purposes x subjects (negative and 2^53 - 1 seeds included)");
  assert.equal(uniforms.detail.integer_mismatches, 0, "the 52-bit integers are equal (tolerance 0)");
  assert.equal(uniforms.detail.uniform_mismatches, 0, "the doubles u = (n + 0.5) / 2^52 are equal (tolerance 0)");
  assert.ok(uniforms.ok);
});

test("v09 C++ trait values equal the golden vectors within 1e-12 relative", { skip: skipNative }, t => {
  const { golden, sets } = nativeChecks().checks;
  for (const [name, tally] of Object.entries(golden.detail).filter(([name]) => name !== "truncnormal")) assert.equal(tally.failed, 0, `${name}: ${tally.first_failure}`);
  for (const [name, tally] of Object.entries(golden.detail.truncnormal)) assert.equal(tally.failed, 0, `truncnormal ${name}: ${tally.first_failure}`);
  for (const key of ["latents", "traits", "profile"]) assert.equal(sets.detail.all[key].failed, 0, `${key}: ${sets.detail.all[key].first_failure}`);
  assert.equal(sets.detail.all.presence_mismatches, 0, "an entry is found by the C++ lookup exactly where the library finds one");
  assert.ok(sets.detail.all.traits.total >= 2000 && sets.detail.all.vehicles === 624);
  // the report: which are bit-exact, which only within 1e-12 (K-527)
  const summary = [...Object.entries(golden.detail).filter(([name]) => name !== "truncnormal"), ...Object.entries(sets.detail.all).filter(([, v]) => typeof v === "object")]
    .map(([name, tally]) => `${name} ${tally.bit_exact}/${tally.total} exact (max rel ${tally.max_rel})`);
  const truncated = Object.values(golden.detail.truncnormal);
  summary.push(`truncnormal ${truncated.reduce((a, x) => a + x.bit_exact, 0)}/${truncated.reduce((a, x) => a + x.total, 0)} exact (max rel ${Math.max(...truncated.map(x => x.max_rel))})`);
  t.diagnostic(summary.join("; "));
  process.stderr.write(`# T10 bit-exact report: ${summary.join("; ")}\n`);
});

test("v09 zero variance gives the class median", { skip: skipNative }, () => {
  const { zero_variance } = nativeChecks().checks;
  assert.ok(zero_variance.ok);
  assert.equal(zero_variance.detail.not_median, 0);
  assert.ok(zero_variance.detail.checked > 100);
});

test("v09 trait draws do not depend on arrival order", { skip: skipNative }, () => {
  const { order } = nativeChecks().checks;
  assert.ok(order.ok);
  assert.equal(order.detail.differing_draws, 0);
  assert.ok(order.detail.distinct_neighbours > 100, "the draws are not a constant");
});

test("v09 unknown quantity or class in the set is rejected at load", { skip: skipNative }, () => {
  const { rejections } = nativeChecks().checks;
  assert.equal(rejections.detail.wrong_message, 0, rejections.detail.first);
  assert.equal(rejections.detail.accepted_wrong, 0, rejections.detail.first);
  assert.ok(rejections.detail.rejected >= 35);
});

// --- scenario level -----------------------------------------------------------------------------------------------------------------

const writeManifest = (dir, edit) => {
  const file = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  edit(manifest.closed_loop);
  writeFileSync(file, `${JSON.stringify(manifest)}\n`);
};
const framesOf = stdout => stdout.slice(stdout.indexOf("\n") + 1); // everything after the echoed manifest line
const hashWithout = (stdout, ...keys) => {
  const row = JSON.parse(stdout.slice(0, stdout.indexOf("\n")));
  for (const key of keys) delete row.manifest.closed_loop[key];
  return streamSha256(`${JSON.stringify(row)}\n${framesOf(stdout)}`);
};
const run = dir => spawnSync(cli, [dir, ...(existsSync(join(dir, "actions.jsonl")) ? ["--actions", join(dir, "actions.jsonl")] : [])], { encoding: "utf8", maxBuffer: 1 << 30 });

const ABSENT = ["collision", "signal", "rail", "xwalk-signalised", "lanechange"];

test("v09 behaviour_set absent is byte-identical", { skip: skipCli }, async () => {
  const root = scratch();
  for (const entry of await baselinePackages({ root, only: ABSENT })) {
    const want = BASELINE.packages.find(item => item.name === entry.name);
    withMotoOff(entry.dir); // v10: these packages carry motorcycles; the table is the pre-v10 behaviour (raw_sha256 echoes the key, so it is not compared)
    const row = runBaseline(cli, entry);
    for (const key of ["stream_sha256", "frame_rows_sha256", "lines"]) assert.equal(row[key], want[key], `${entry.name} ${key} (absent)`);
    // a JSON null is absent too
    writeManifest(entry.dir, closed => { closed.behaviour_set = null; });
    const nulled = run(entry.dir);
    assert.equal(nulled.status, 0, nulled.stderr);
    assert.equal(hashWithout(nulled.stdout, "behaviour_set"), want.stream_sha256, `${entry.name} (null; the echo carries the null key)`);
  }
});

test("v09 a neutral behaviour_set (sigma 0, loadings 0, base = the current table) is byte-identical to absent (K-506)", { skip: skipCli }, async () => {
  const neutral = exportBehaviourSet(compileV09(neutralSet()), { seed: 11 });
  const root = scratch();
  for (const entry of await baselinePackages({ root, only: ABSENT })) {
    const want = BASELINE.packages.find(item => item.name === entry.name);
    writeManifest(entry.dir, closed => { closed.behaviour_set = neutral; closed.motorcycle_lateral = "off"; }); // v10: the table is pre-v10 behaviour
    const result = run(entry.dir);
    assert.equal(result.status, 0, result.stderr);
    // the echoed manifest carries the set; the frames and the rest of the echo are the absent run's
    assert.equal(hashWithout(result.stdout, "behaviour_set"), want.stream_sha256, `${entry.name} stream`);
  }
});

// A queue of cars and motorcycles at a red light that turns green at tick 20 (research/v09/c106-port.test.mjs form), following leader-braking-v1.
async function queue({ closed = {}, arrivals } = {}) {
  const { observation } = buildAmitThroughGeometry(markings());
  const types = ["car", "car", "motorcycle", "car", "motorcycle", "car", "car", "car"];
  const rows = arrivals ?? types.map((type, i) => ({ id: `q${i}`, type, tick: 1 + 4 * i, start_lane_id: "approach", end_lane_id: "departure", desired_mps: 13,
    entry_speed_mps: 6, entry_front_s_m: observation.entry_front_s_m }));
  const manifestPath = await syntheticPackage(scratch(), { arrivals: rows });
  const dir = dirname(manifestPath);
  const file = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  manifest.closed_loop = { ...cppClosedLoop(manifest.closed_loop, SYNTHETIC_RUN.closedLoop), ...closed }; // the core's copy of the package manifest (no `study`)
  delete manifest.closed_loop.behaviour_legacy; // phase 1b, the default of the core
  writeFileSync(file, `${JSON.stringify(manifest)}\n`);
  return { dir, rows };
}

// The medians the wiring tests give every class: not the table, so a wiring that does nothing is caught.
const table = cls => DATA.legacy.corridor.types[cls].values;
const MEDIANS = cls => ({ acceleration_mps2: +(0.8 * table(cls).acceleration).toFixed(6), braking_mps2: +(table(cls).max_decel_mps2 - 0.5).toFixed(6),
  gap_m: +(table(cls).gap + 0.3).toFixed(6), leader_headway_s: 1.4 });
// `traits`: also the comfort deceleration and the desired-speed factor. T10 stored them on the profile and nothing read them; T12 reads them (D15, D32), so a set that
// holds them is no longer the same run as the four-field explicit profile of V6-06.
function pointMassSet(seed = 5, { traits = true } = {}) {
  const entries = [];
  for (const cls of ["car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle"]) {
    const m = MEDIANS(cls);
    const row = (quantity, median) => ({ engine: "corridor", quantity, level: "class", key: cls, median, sigma: 0, inventory: ["T10-fixture"], tag: "[假設]" });
    entries.push(row("acceleration", m.acceleration_mps2), row("max_decel_mps2", m.braking_mps2), row("gap", m.gap_m), row("headway_s", m.leader_headway_s));
    if (traits) entries.push(row("comfort_decel_mps2", 2), row("desired_speed_factor", 1.05));
  }
  return exportBehaviourSet(compileV09({ modelVersion: "v09-t10-wiring", entries }), { seed });
}

test("v09 behaviour_set draws reach the arrival profile and an explicit profile wins", { skip: skipCli }, async () => {
  const set = pointMassSet(5, { traits: false });
  // (a) absent
  const base = await queue();
  const absent = run(base.dir);
  assert.equal(absent.status, 0, absent.stderr);
  // (b) the set: the medians are the point-mass values
  const withSet = await queue({ closed: { behaviour_set: set } });
  const viaSet = run(withSet.dir);
  assert.equal(viaSet.status, 0, viaSet.stderr);
  assert.notEqual(framesOf(viaSet.stdout), framesOf(absent.stdout), "the set changes the run");
  // (c) the same four values as an explicit per-arrival profile (V6-06): the run is the same, frame for frame
  const explicitRows = base.rows.map(row => ({ ...row, profile: MEDIANS(row.type) }));
  const explicit = await queue({ closed: { behaviour_source: "library-v1" }, arrivals: explicitRows });
  const viaExplicit = run(explicit.dir);
  assert.equal(viaExplicit.status, 0, viaExplicit.stderr);
  assert.equal(framesOf(viaSet.stdout), framesOf(viaExplicit.stdout), "set medians equal the explicit profile");
  // (d) both: the explicit profile wins over the set
  const both = await queue({ closed: { behaviour_source: "library-v1", behaviour_set: pointMassSet(99, { traits: false }) }, arrivals: explicitRows });
  const viaBoth = run(both.dir);
  assert.equal(viaBoth.status, 0, viaBoth.stderr);
  assert.equal(framesOf(viaBoth.stdout), framesOf(viaExplicit.stdout), "an explicit arrival profile wins");
  // (e) T12: the comfort deceleration (2 m/s^2) and the desired-speed factor (1.05) of the full set are read now, so the full set is a different run from the four fields
  const full = await queue({ closed: { behaviour_set: pointMassSet() } });
  const viaFull = run(full.dir);
  assert.equal(viaFull.status, 0, viaFull.stderr);
  assert.notEqual(framesOf(viaFull.stdout), framesOf(viaSet.stdout), "the two traits act since T12");
});

test("v09 behaviour_set with spread changes per vehicle and not with arrival order of other vehicles", { skip: skipCli }, async () => {
  const spread = behaviourVectors().sets[0].manifest; // the spread set of the vectors (classes, pooling, loadings)
  const a = await queue({ closed: { behaviour_set: spread } });
  const resultA = run(a.dir);
  assert.equal(resultA.status, 0, resultA.stderr);
  // the same vehicles listed in another order (same ticks, so the same run): the draws belong to the vehicle ids
  const reversed = await queue({ closed: { behaviour_set: spread }, arrivals: [...a.rows].reverse().map(row => ({ ...row })) });
  const resultB = run(reversed.dir);
  assert.equal(resultB.status, 0, resultB.stderr);
  assert.equal(framesOf(resultB.stdout), framesOf(resultA.stdout));
  // another seed gives another run
  const reseeded = await queue({ closed: { behaviour_set: { ...spread, seed: spread.seed + 1 } } });
  assert.notEqual(framesOf(run(reseeded.dir).stdout), framesOf(resultA.stdout));
});

test("v09 a bad behaviour_set stops the core at load with a named reason", { skip: skipCli }, async () => {
  const bad = pointMassSet();
  bad.parameter_set.entries[0].quantity = "nope";
  const unknownQuantity = run((await queue({ closed: { behaviour_set: bad } })).dir);
  assert.notEqual(unknownQuantity.status, 0);
  assert.match(unknownQuantity.stderr, /unknown quantity corridor\.nope/);
  const wrongClass = pointMassSet();
  wrongClass.parameter_set.entries[0].sourceKey = "tram";
  const unknownClass = run((await queue({ closed: { behaviour_set: wrongClass } })).dir);
  assert.notEqual(unknownClass.status, 0);
  assert.match(unknownClass.stderr, /class key "tram" is not a vehicle class/);
});

// --- the JavaScript side ------------------------------------------------------------------------------------------------------------

test("v09 a fit:<id> provenance tag is compiled by the library and the exported set carries it", () => {
  const entry = { engine: "corridor", quantity: "acceleration", level: "class", key: "car", median: 2.4, sigma: 0.1, loadings: { z1: 0.2 },
    provenance: { "loadings.z1": "fit:T15-closed-loop" }, inventory: ["N-001"], tag: "fit:T15-closed-loop" };
  const compiled = compileParameterSet({ modelVersion: "v09-fit-tag", entries: [entry] });
  assert.equal(compiled.entries[0].tag, "fit:T15-closed-loop");
  assert.equal(exportBehaviourSet(compiled, { seed: 3 }).parameter_set.entries[0].provenance["loadings.z1"], "fit:T15-closed-loop");
  for (const tag of ["fit:", "fit: x", "guess"]) assert.throws(() => compileParameterSet({ modelVersion: "v", entries: [{ ...entry, tag }] }), /tag must be one of/);
  assert.throws(() => compileParameterSet({ modelVersion: "v", entries: [{ ...entry, provenance: { "loadings.z1": "fit:" } }] }), /needs provenance/);
});

test("v09 the two quantities beyond the library registry compile and export", () => {
  assert.deepEqual(QUANTITY_NAMES, ["acceleration", "max_decel_mps2", "comfort_decel_mps2", "gap", "headway_s", "desired_speed_factor"]);
  assert.equal(PROFILE_FIELD.headway_s, "leader_headway_s");
  const compiled = compileV09(neutralSet());
  assert.equal(compiled.lookup("corridor", "acceleration", "bicycle").median, 1);
  assert.throws(() => compileParameterSet({ modelVersion: "v", entries: [{ engine: "corridor", quantity: "headway_s", level: "class", key: "car", median: 1.2, sigma: 0, inventory: ["N-002"], tag: "[假設]" }] }), /unknown quantity/);
  const exported = exportBehaviourSet(compiled, { seed: 1 });
  assert.ok(exported.parameter_set.entries.every(row => row.engine === "corridor"));
  assert.equal(exported.parameter_set.entries[0].bounds[1], null, "an infinite bound is JSON null");
});
