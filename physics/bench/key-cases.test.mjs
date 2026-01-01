// v0.7 T8 (register V7-06, K-163 to K-172, K-210 to K-220): the first two key cases of the G9 bench.
//   (a) nhtsa-adapter: the NHTSA working cases (ESV-285 OW3759, VEHDB 8550) through the traffic world give what the standalone
//       native PhysicsWorld gives, within K-123 (1e-9). This is adapter equality, not a new validation.
//   (b) ped-throw: a car striking a pedestrian at 30, 40, 50 km/h (car and suv fronts) through the traffic world, scored against the
//       Searle band of physics/ragdoll-check.mjs (K-169). The band is the one the standalone ragdoll check uses, so a pass shows the
//       traffic-world wiring did not break it, not an independent validation. Out of band is recorded as fail, never fitted.
// Needs JUNCTION_CORE_CLI (traffic CLI) and JUNCTION_NATIVE_CORE. The bench test needs JUNCTION_NHTSA_REAR_DIR for the 8550 row.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { nativeCore } from "../native-core.js";
import { G } from "../weather.js";
import { ISO_CONFIGS, MC_RIDER_IDS, MC_SCENE, placeConfig } from "../../research/v07/key-case-motorcycle.mjs";
import { keyCaseExitCode, keyCaseRows, MOTORCYCLE_BAND_ROWS, ROADSIDE_ROWS, runKeyCases, scoreThrow, summarizeKeyCases, UNAVAILABLE_ROWS } from "./key-cases.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const ready = Boolean(cli && nativeCore);
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const STATUSES = new Set(["pass", "fail", "skipped", "unavailable"]);
const MU = 0.6; // K-163

// One bench run is shared by the tests that read results; the determinism test runs a second one.
let first;
const results = async () => (first ??= await runKeyCases());

test("v07 key-cases: the registered rows are two NHTSA adapter rows and six pedestrian throw rows, each with a band or an equality tolerance and a source", () => {
  const rows = keyCaseRows();
  assert.deepEqual(rows.filter(row => row.kind === "nhtsa-adapter").map(row => row.id), ["nhtsa-adapter-esv285-ow3759", "nhtsa-adapter-vehdb-8550"]);
  assert.deepEqual(rows.filter(row => row.kind === "ped-throw").map(row => row.id),
    [30, 40, 50].flatMap(kmh => ["car", "suv"].map(front => `ped-throw-${front}-${kmh}`)));
  for (const row of rows) {
    assert(row.band && row.source, row.id);
    assert(["nhtsa-adapter", "ped-throw"].includes(row.kind), row.id);
  }
});

test("v07 key-cases: scoreThrow applies the registered Searle band, low = (eta v)^2 / (2 mu g), high = v^2 (1 + mu^2) / (2 mu g), pass up to 1.1 x high", () => {
  const kmh = 40, v = kmh / 3.6, eta = 0.8;
  const low = (eta * v) ** 2 / (2 * MU * G), high = v * v * (1 + MU * MU) / (2 * MU * G);
  const at = restM => scoreThrow({ kmh, vehicleKind: "car", restM, eta });
  const score = at(10);
  assert(Math.abs(score.low - low) < 1e-12 && Math.abs(score.high - high) < 1e-12);
  assert.equal(score.within, true);
  assert.equal(at(low - 1e-6).within, false);
  assert.equal(at(low).within, true);
  assert.equal(at(1.1 * high).within, true);
  assert.equal(at(1.1 * high + 1e-6).within, false);
});

test("v07 key-cases: every row is pass, fail, skipped or unavailable, and an unavailable row carries source, reason and retrieved", { skip: !ready, timeout: 600_000 }, async () => {
  const rows = await results();
  for (const row of rows) {
    assert(STATUSES.has(row.status), `${row.id}: ${row.status}`);
    if (row.status === "unavailable") {
      for (const key of ["source", "reason", "retrieved"]) assert(typeof row[key] === "string" && row[key].length > 0, `${row.id} lacks ${key}`);
    }
    if (row.status === "fail") assert(row.cause, `${row.id}: a failing row states its likely cause`);
  }
  assert(UNAVAILABLE_ROWS.length >= 2);
  for (const unavailable of UNAVAILABLE_ROWS) {
    const row = rows.find(candidate => candidate.id === unavailable.id);
    assert.equal(row?.status, "unavailable", unavailable.id);
  }
  const counts = summarizeKeyCases(rows);
  assert.equal(counts.pass + counts.fail + counts.skipped + counts.unavailable, rows.length);
});

test("v07 key-cases: the NHTSA working cases give the same delta-v and energy ledger through the traffic world as through the standalone native world within K-1e-9", { skip: !ready, timeout: 600_000 }, async () => {
  const rows = (await results()).filter(row => row.kind === "nhtsa-adapter");
  assert.equal(rows.length, 2);
  for (const row of rows) {
    // 8550 is skipped when the bench's archive is not on this host; OW3759 needs only the case speed.
    if (row.status === "skipped") { assert.match(row.reason, /archive|no data/i, row.id); continue; }
    assert.equal(row.status, "pass", `${row.id}: ${JSON.stringify(row.value)}`);
    assert(row.value.compared_ticks > 10, row.id);
    assert(row.value.worst_relative_difference <= 1e-9, `${row.id}: ${row.value.worst_relative_difference}`);
    assert(row.value.target_delta_v_mps > 0 && row.value.dissipated_energy_j > 0, row.id);
  }
  const archive = join(process.env.JUNCTION_NHTSA_REAR_DIR ?? join(ROOT, ".junction-env", "data", "physics-validation", "nhtsa-rear"), "8550-ev.zip");
  assert.equal(rows[1].status === "skipped", !existsSync(archive), "the 8550 row is skipped exactly when its archive is absent");
});

test("v07 key-cases: a car striking a pedestrian at 30, 40 and 50 km/h through the traffic world settles within 8 s", { skip: !ready, timeout: 600_000 }, async () => {
  const rows = (await results()).filter(row => row.kind === "ped-throw" && row.value);
  assert.equal(rows.length, 6);
  for (const row of rows) {
    assert.equal(row.value.settled, true, row.id);
    assert(row.value.settle_s <= 8, `${row.id}: settled after ${row.value.settle_s} s`);
    assert(row.value.lying_height_m <= 0.6, `${row.id}: lying height ${row.value.lying_height_m} m`);
  }
});

test("v07 key-cases: the throw distance of each of the six rows is scored against the registered band, and a row outside it is recorded as fail with its cause", { skip: !ready, timeout: 600_000 }, async t => {
  const rows = (await results()).filter(row => row.kind === "ped-throw" && row.value);
  for (const row of rows) {
    const score = scoreThrow({ kmh: row.value.kmh, vehicleKind: row.value.front, restM: row.value.throw_m, eta: row.value.eta });
    assert.equal(row.value.within_band, score.within, `${row.id}: the recorded band result is the scoreThrow result`);
    assert.equal(row.value.band_low_m, score.low);
    assert.equal(row.value.band_high_m, score.high);
    // The registered pass criteria are the band, eta in (0.7, 0.95), rest within 8 s, lying height <= 0.6 m (K-169, K-160, K-161).
    const expected = score.within && row.value.eta > 0.7 && row.value.eta < 0.95 && row.value.settled && row.value.settle_s <= 8 && row.value.lying_height_m <= 0.6
      && row.value.monotone_in_speed;
    assert.equal(row.status, expected ? "pass" : "fail", `${row.id}: ${JSON.stringify(row.value)}`);
    if (row.status === "fail") assert(row.cause.length > 20, row.id);
  }
  // Out of band is a recorded result, not a test failure and not a reason to move the band (plan T8): the loop above proved each such row is fail with a cause.
  for (const row of rows.filter(candidate => !candidate.value.within_band)) {
    t.diagnostic(`${row.id}: ${row.value.throw_m.toFixed(2)} m outside ${row.value.band_low_m.toFixed(2)} to ${row.value.band_upper_pass_m.toFixed(2)} m`);
  }
});

test("v07 key-cases: throw distance increases with impact speed for each vehicle front", { skip: !ready, timeout: 600_000 }, async () => {
  const rows = (await results()).filter(row => row.kind === "ped-throw" && row.value);
  for (const front of ["car", "suv"]) {
    const series = rows.filter(row => row.value.front === front).sort((a, b) => a.value.kmh - b.value.kmh).map(row => row.value.throw_m);
    assert.equal(series.length, 3);
    assert(series[0] < series[1] && series[1] < series[2], `${front}: ${series.join(", ")}`);
  }
});

test("v07 key-cases: two runs give identical results", { skip: !ready, timeout: 900_000 }, async () => {
  const again = await runKeyCases();
  assert.deepEqual(again, await results());
  for (const row of again.filter(candidate => candidate.kind === "ped-throw" && candidate.value)) {
    assert.match(row.value.stream_sha256, /^[0-9a-f]{64}$/, row.id);
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------
// run.mjs: --reference is unchanged without --key-cases; --key-cases adds a key_cases block.

function leaves(value, path = "", out = new Map()) {
  if (value !== null && typeof value === "object") for (const key of Object.keys(value)) leaves(value[key], path ? `${path}.${key}` : key, out);
  else out.set(path, value);
  return out;
}

test("v07 run.mjs --reference without --key-cases is unchanged from the T0 comparison (27 differing leaves, none in a key_cases block)", { skip: !ready, timeout: 900_000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), "junction-keycases-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const scratch = join(temp, "reference-now.json");
  const run = spawnSync(process.execPath, [join(ROOT, "physics/bench/run.mjs"), "--reference", scratch], { cwd: ROOT, encoding: "utf8", env: process.env, maxBuffer: 256 << 20 });
  assert.equal(run.status, 0, run.stderr);
  assert(!("key_cases" in JSON.parse(run.stdout)), "no key_cases block without the flag");
  const now = leaves(JSON.parse(readFileSync(scratch, "utf8")));
  const committed = leaves(JSON.parse(readFileSync(join(ROOT, "physics/bench/reference-2026-12-05.json"), "utf8")));
  assert.equal([...now.keys()].some(key => key.includes("key_cases")), false);
  const differing = [...new Set([...now.keys(), ...committed.keys()])].filter(key => now.get(key) !== committed.get(key));
  // The four v0.6 T0 groups (27 leaves): timing row, parked-car detail, pedestrian throw, and the rows they move.
  assert.equal(differing.length, 27, differing.join("\n"));
});

test("v07 run.mjs --key-cases prints a key_cases block with one count per status and exits 1 exactly when a key case or a bench row fails", { skip: !ready, timeout: 900_000 }, async () => {
  const run = spawnSync(process.execPath, [join(ROOT, "physics/bench/run.mjs"), "--key-cases"], { cwd: ROOT, encoding: "utf8", env: process.env, maxBuffer: 256 << 20 });
  const out = JSON.parse(run.stdout);
  assert(out.key_cases, "key_cases block");
  assert.deepEqual(Object.keys(out.key_cases.counts).sort(), ["fail", "pass", "skipped", "unavailable"]);
  assert(out.key_cases.rows.length >= 18);
  assert.match(run.stderr, /key cases: \d+ pass, \d+ fail, \d+ skipped, \d+ unavailable/);
  assert.equal(run.status, keyCaseExitCode(out.key_cases.counts, out.summary.unexpected), run.stderr);
});

test("v07 run.mjs --reference together with --key-cases writes a reference report without a key_cases block and with the same 27 differing leaves", { skip: !ready, timeout: 900_000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), "junction-keycases-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const scratch = join(temp, "reference-now.json");
  const run = spawnSync(process.execPath, [join(ROOT, "physics/bench/run.mjs"), "--key-cases", "--reference", scratch], { cwd: ROOT, encoding: "utf8", env: process.env, maxBuffer: 256 << 20 });
  assert([0, 1].includes(run.status), run.stderr);
  const now = leaves(JSON.parse(readFileSync(scratch, "utf8")));
  const committed = leaves(JSON.parse(readFileSync(join(ROOT, "physics/bench/reference-2026-12-05.json"), "utf8")));
  assert.equal([...now.keys()].some(key => key.includes("key_cases")), false);
  const differing = [...new Set([...now.keys(), ...committed.keys()])].filter(key => now.get(key) !== committed.get(key));
  assert.equal(differing.length, 27, differing.join("\n"));
});

// ---------------------------------------------------------------------------------------------------------------------------------
// T9: the motorcycle scenario cells (ISO 13232-2 configurations 1, 2 and 6), guardrail and pole rows.

const near = (actual, expected, label) => assert(Math.abs(actual - expected) < 1e-9, `${label}: got ${actual}, expected ${expected}`);

test("v07 key-cases: the three motorcycle configurations carry the ISO 13232-2 codes and speeds of the register (K-174)", () => {
  assert.deepEqual(ISO_CONFIGS.map(config => [config.id, config.code, config.ov_point, config.mc_point, config.heading_deg, config.ov_mps, config.mc_mps]), [
    [1, "143-9,8/0", 1, 4, 90, 9.8, 0],
    [2, "114-6,7/13,4", 1, 1, 135, 6.7, 13.4],
    [6, "225-0/13,4", 2, 2, 180, 0, 13.4],
  ]);
  assert.deepEqual([...MC_RIDER_IDS], ["moto-a", "moto-b", "moto-c", "moto-d", "moto-e", "moto-f"]);
});

test("v07 key-cases: configuration 1 puts the motorcycle wheelbase midpoint on the car centre line with its left side at the contact point, heading 90 degrees", () => {
  const place = placeConfig(ISO_CONFIGS.find(config => config.id === 1));
  const [cx, cy] = place.contact_m;
  near(place.ov.heading_rad, 0, "ov heading");
  near(place.ov.front_m[0], cx, "ov front face at the contact point");
  near(cy, 0, "contact on the car centre line");
  near(place.mc.heading_rad, Math.PI / 2, "mc heading");
  near(place.mc.center_m[0], cx + 0.35, "mc centre is half a width beyond the contact point, its left side faces the car");
  near(place.mc.center_m[1], 0, "mc wheelbase midpoint on the car centre line");
});

test("v07 key-cases: configuration 2 puts the motorcycle front centre on the car front centre line point, heading 135 degrees", () => {
  const place = placeConfig(ISO_CONFIGS.find(config => config.id === 2));
  const [cx, cy] = place.contact_m;
  near(place.mc.heading_rad, 3 * Math.PI / 4, "mc heading");
  near(place.mc.center_m[0] + 0.9 * Math.cos(place.mc.heading_rad), cx, "mc front x");
  near(place.mc.center_m[1] + 0.9 * Math.sin(place.mc.heading_rad), cy, "mc front y");
  near(cy, 0, "contact on the car centre line");
  near(place.ov.front_m[0], cx, "ov front face at the contact point");
});

test("v07 key-cases: configuration 6 puts the motorcycle front suspension reference 0.3 m outside its right side on the 45 degree tangent point of the car's front right corner", () => {
  const place = placeConfig(ISO_CONFIGS.find(config => config.id === 6));
  const [cx, cy] = place.contact_m;
  const corner = [place.ov.front_m[0] - 0.3, -1.78 / 2 + 0.3];
  near(cx, corner[0] + 0.3 * Math.SQRT1_2, "tangent point x");
  near(cy, corner[1] - 0.3 * Math.SQRT1_2, "tangent point y");
  near(place.mc.heading_rad, Math.PI, "mc heading");
  // The reference point: the front axle (half a wheelbase ahead of the centre) plus 0.3 m to the right of the motorcycle.
  const h = place.mc.heading_rad;
  near(place.mc.center_m[0] + 0.625 * Math.cos(h) + 0.3 * Math.cos(h - Math.PI / 2), cx, "reference x");
  near(place.mc.center_m[1] + 0.625 * Math.sin(h) + 0.3 * Math.sin(h - Math.PI / 2), cy, "reference y");
  near(place.ov.center_m[1], 0, "car on its lane centre line");
  assert.equal(MC_SCENE.step_ns, 100_000_000);
});

test("v07 key-cases: both vehicles reach the contact point at the same nominal time (the run-up)", () => {
  for (const config of ISO_CONFIGS) {
    const place = placeConfig(config);
    const at = (row, speed) => [row.center_m[0] - speed * MC_SCENE.run_up_s * Math.cos(row.heading_rad), row.center_m[1] - speed * MC_SCENE.run_up_s * Math.sin(row.heading_rad)];
    near(place.ov.start_m[0], at(place.ov, config.ov_mps)[0], `config ${config.id} ov start x`);
    near(place.mc.start_m[0], at(place.mc, config.mc_mps)[0], `config ${config.id} mc start x`);
    near(place.mc.start_m[1], at(place.mc, config.mc_mps)[1], `config ${config.id} mc start y`);
  }
});

test("v07 key-cases: the ISO 13232-2 configurations 1, 2 and 6 load in the traffic world and each produces exactly one rider_outcome from the four-value set", { skip: !ready, timeout: 900_000 }, async () => {
  const rows = (await results()).filter(row => row.kind === "mc-config");
  assert.deepEqual(rows.map(row => row.id), ["mc-config-1", "mc-config-2", "mc-config-6"]);
  for (const row of rows) {
    assert(["pass", "fail"].includes(row.status), `${row.id}: ${row.status} ${JSON.stringify(row.cause)}`);
    assert.equal(row.value.runs.length, MC_RIDER_IDS.length, row.id);
    for (const run of row.value.runs) {
      assert(run.contact_tick > 0, `${row.id} ${run.rider_id}: the car and the motorcycle touched`);
      assert.equal(run.rider_outcome_count, 1, `${row.id} ${run.rider_id}`);
      assert(["stayed", "fell_with_bike", "thrown_over", "thrown_aside"].includes(run.rider_outcome), `${row.id} ${run.rider_id}: ${run.rider_outcome}`);
    }
    assert.equal(row.status, "pass", `${row.id}: ${row.cause}`);
  }
});

test("v07 key-cases: the dissipated energy of each motorcycle row does not exceed the pre-impact kinetic energy of the pair", { skip: !ready, timeout: 900_000 }, async () => {
  for (const row of (await results()).filter(candidate => candidate.kind === "mc-config")) {
    for (const run of row.value.runs) {
      assert(run.dissipated_energy_j > 0, `${row.id} ${run.rider_id}: some energy is dissipated`);
      assert(run.dissipated_energy_j <= run.pre_impact_energy_j * (1 + 1e-9), `${row.id} ${run.rider_id}: ${run.dissipated_energy_j} > ${run.pre_impact_energy_j}`);
      assert(Number.isFinite(run.ov_delta_v_mps) && Number.isFinite(run.mc_delta_v_mps), `${row.id} ${run.rider_id}: finite delta-v`);
    }
  }
});

test("v07 key-cases: two runs of each configuration give identical frames_sha256", { skip: !ready, timeout: 900_000 }, async () => {
  const again = (await runKeyCases()).filter(row => row.kind === "mc-config");
  const before = (await results()).filter(row => row.kind === "mc-config");
  assert.equal(again.length, 3);
  for (const [index, row] of again.entries()) {
    assert.deepEqual(row.value.runs.map(run => run.stream_sha256), before[index].value.runs.map(run => run.stream_sha256), row.id);
    for (const run of row.value.runs) assert.match(run.stream_sha256, /^[0-9a-f]{64}$/);
  }
});

test("v07 key-cases: a motorcycle row without a free literature band is reported unavailable, not pass", async () => {
  assert.deepEqual(MOTORCYCLE_BAND_ROWS.map(row => row.id), ["mc-config-1-band", "mc-config-2-band", "mc-config-6-band"]);
  for (const row of MOTORCYCLE_BAND_ROWS) {
    assert.equal(row.status, "unavailable");
    for (const key of ["source", "reason", "retrieved"]) assert(typeof row[key] === "string" && row[key].length >= 10, `${row.id} lacks ${key}`);
    assert.match(row.reason, /ESV 25-0090|27-0132|MCCS/);
  }
  if (ready) {
    const rows = await results();
    for (const band of MOTORCYCLE_BAND_ROWS) assert.equal(rows.find(row => row.id === band.id)?.status, "unavailable", band.id);
  }
});

test("v07 key-cases: the guardrail and pole rows are present as unavailable with a reason and a source", async () => {
  assert.deepEqual(ROADSIDE_ROWS.map(row => row.id), ["roadside-guardrail", "roadside-pole"]);
  for (const row of ROADSIDE_ROWS) {
    assert.equal(row.status, "unavailable");
    assert.match(row.reason, /G8/);
    for (const key of ["source", "reason", "retrieved"]) assert(typeof row[key] === "string" && row[key].length >= 10, `${row.id} lacks ${key}`);
  }
  if (ready) {
    const rows = await results();
    for (const row of ROADSIDE_ROWS) assert.equal(rows.find(candidate => candidate.id === row.id)?.status, "unavailable", row.id);
  }
});

test("v07 key-cases: the exit code is 0 when no key-case row is fail and 1 when one is, fail and unavailable counted apart", () => {
  const counts = (extra = {}) => ({ pass: 5, fail: 0, skipped: 0, unavailable: 9, ...extra });
  assert.equal(keyCaseExitCode(counts(), 0), 0, "unavailable rows never fail the run");
  assert.equal(keyCaseExitCode(counts({ skipped: 2 }), 0), 0);
  assert.equal(keyCaseExitCode(counts({ fail: 1 }), 0), 1);
  assert.equal(keyCaseExitCode(counts(), 1), 1, "a bench row that differs from its lock still fails the run");
  assert.equal(keyCaseExitCode(undefined, 0), 0, "without --key-cases only the bench rows decide");
  assert.equal(keyCaseExitCode(undefined, 3), 1);
});
