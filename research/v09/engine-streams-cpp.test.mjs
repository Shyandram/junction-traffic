// v0.9 T2: batch 3 (one key format for every C++ draw) and batch 4 (`light` on red_overrun). Needs JUNCTION_NATIVE_CORE and JUNCTION_CORE_CLI of THIS worktree;
// the package runs are short (a few seconds each), so run the file under the heavy lock and thermal-run.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createEngineStream, engineUniform, ENGINE_PURPOSES } from "../../library/behaviour/engine-streams.js";
import { createDisabledVehicleDemoScene, demoArrival } from "../corridor-disabled-vehicle-demo.mjs";
import { writeCorridorPackage } from "../corridor-package.mjs";
import { baselinePackages, runBaseline, streamSha256 } from "../v07/baseline-packages.mjs";
import { withMotoOff } from "../v10/moto-off.mjs";
import { CORE_PURPOSES, engineStreamVectors, reactionTraits } from "./engine-stream-vectors.mjs";

const addon = process.env.JUNCTION_NATIVE_CORE;
const cli = process.env.JUNCTION_CORE_CLI;
const core = addon && createRequire(import.meta.url)(addon);
const skipAddon = core?.engineStreamUniform ? false : "JUNCTION_NATIVE_CORE (a build with engineStreamUniform) is needed";
const skipCli = cli ? false : "JUNCTION_CORE_CLI is needed";
const BASELINE = JSON.parse(readFileSync(new URL("./baseline-hashes.json", import.meta.url), "utf8"));
const VECTORS = JSON.parse(readFileSync(new URL("./engine-stream-vectors.json", import.meta.url), "utf8"));

test("v09 engine-stream vectors file equals what the JS reference produces now", () => {
  assert.deepEqual(VECTORS, JSON.parse(JSON.stringify(engineStreamVectors())));
  assert.ok(VECTORS.draws.length >= 500);
});

test("v09 engine-streams C++ equals the JS vectors", { skip: skipAddon }, () => {
  for (const [seed, purpose, subject, key, u] of VECTORS.draws) {
    assert.equal(core.engineStreamUniform(seed, purpose, subject, JSON.stringify(key)), u, `${purpose} ${seed} ${subject} ${JSON.stringify(key)}`); // tolerance 0
  }
  // the reaction traits: the draws underneath are exact; exp, log1p and cos may differ in libm, so 1e-12
  for (const [seed, id, traits] of VECTORS.traits) {
    const got = core.sampleReactionTraitsEngine(seed, id);
    for (const [name, want] of Object.entries(traits)) assert.ok(Math.abs(got[name] - want) <= 1e-12 * Math.max(1, Math.abs(want)), `${name} ${seed} ${id}: ${got[name]} vs ${want}`);
  }
  // the interaction draws through the same binding (engine format = the registered purposes; subject = agent, event key [other])
  for (const [purpose, engine] of [["distraction", "interaction_distraction"], ["intrusion-edge-noise", "interaction_edge_noise"],
    ["intrusion-speed-noise", "interaction_speed_noise"], ["in-lane-sidestep", "interaction_sidestep"]]) {
    for (const seed of [0, -3, 99]) {
      const stream = createEngineStream({ engine: "corridor", seed });
      assert.equal(core.interactionDraw(purpose, seed, "car-4", "actor-7", 1), engineUniform(stream, `engine.corridor.${engine}`, "car-4", ["actor-7"]));
    }
  }
});

test("v09 the new purposes are registered in the JS registry", () => {
  for (const [purpose] of CORE_PURPOSES) assert.ok(ENGINE_PURPOSES.has(purpose), purpose);
});

// SHA-256 over the legacy text, the oracle for the legacy key formats (reaction.cpp trait_digest, interaction.cpp interaction_draw).
const legacyUnit = text => createHash("sha256").update(text).digest().readUIntBE(0, 6) / 2 ** 48;

test("v09 no two purposes share a draw for the same vehicle", () => {
  const texts = new Set();
  const values = new Set();
  let draws = 0;
  for (const seed of [1, -9, 1000]) {
    const stream = createEngineStream({ engine: "corridor", seed });
    for (let vehicle = 0; vehicle < 200; vehicle += 1) {
      const subject = `veh-${vehicle}`;
      for (const [purpose, keys] of CORE_PURPOSES) for (const key of keys) {
        texts.add(JSON.stringify(["g27-engine-streams-v1", seed, purpose, subject, key]));
        values.add(engineUniform(stream, purpose, subject, key));
        draws += 1;
      }
    }
  }
  assert.equal(texts.size, draws, "every (seed, purpose, vehicle, key) has its own canonical text");
  assert.equal(values.size, draws, "and its own value");
});

// Two-sample Kolmogorov-Smirnov: D and the asymptotic p value (Kolmogorov distribution).
function ks(a, b) {
  const x = [...a].sort((p, q) => p - q), y = [...b].sort((p, q) => p - q);
  let i = 0, j = 0, d = 0;
  while (i < x.length && j < y.length) {
    const v = Math.min(x[i], y[j]);
    while (i < x.length && x[i] <= v) i += 1;
    while (j < y.length && y[j] <= v) j += 1;
    d = Math.max(d, Math.abs(i / x.length - j / y.length));
  }
  const lambda = (Math.sqrt(x.length * y.length / (x.length + y.length)) + 0.12 + 0.11 / Math.sqrt(x.length * y.length / (x.length + y.length))) * d;
  let p = 0;
  for (let k = 1; k <= 100; k += 1) p += 2 * (-1) ** (k - 1) * Math.exp(-2 * k * k * lambda * lambda);
  return { d, p: Math.min(1, Math.max(0, p)) };
}
const pearson = (a, b) => {
  const n = a.length, ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i += 1) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; }
  return sab / Math.sqrt(saa * sbb);
};

// K-504 (rules register): 10,000 draws per purpose, old and new keys indistinguishable (KS p > 0.01); two purposes of one vehicle uncorrelated (|rho| < 0.05).
test("v09 K-504: the new keys keep every draw's distribution and are uncorrelated within a vehicle", { skip: skipAddon }, () => {
  const N = 10000, SEED = 1;
  const ids = Array.from({ length: N }, (_, i) => `veh-${i}`);
  const stream = createEngineStream({ engine: "corridor", seed: SEED });
  const report = [];
  // reaction traits, old keys (the C++ legacy binding) against new keys: all five traits (the reaction time is lognormal, the rest uniform)
  const oldTraits = ids.map(id => core.sampleReactionTraits(SEED, id)), newTraits = ids.map(id => core.sampleReactionTraitsEngine(SEED, id));
  for (const name of Object.keys(oldTraits[0])) {
    const result = ks(oldTraits.map(row => row[name]), newTraits.map(row => row[name]));
    report.push([`trait ${name}`, result]);
  }
  // interaction draws, legacy against engine format, one actor per vehicle pair (source varies as well)
  for (const purpose of ["distraction", "intrusion-edge-noise", "intrusion-speed-noise", "in-lane-sidestep"]) {
    const oldDraws = ids.map((id, i) => core.interactionDraw(purpose, SEED, id, `actor-${i % 50}`, 0));
    const newDraws = ids.map((id, i) => core.interactionDraw(purpose, SEED, id, `actor-${i % 50}`, 1));
    report.push([`interaction ${purpose}`, ks(oldDraws, newDraws)]);
  }
  // prohibited crossing: the legacy key is the JSON [seed, zone, agent] (lane_change.cpp willing_to_cross), the new one the registered purpose
  const oldCrossing = ids.map(id => legacyUnit(JSON.stringify([SEED, "car-solid", id])));
  const newCrossing = ids.map(id => engineUniform(stream, "engine.corridor.no_crossing_line", id, ["car-solid"]));
  report.push(["crossing", ks(oldCrossing, newCrossing)]);
  // the legacy oracle itself equals the C++ legacy binding (the comparison above is against the real old key format)
  assert.equal(core.sampleReactionTraits(SEED, "veh-3").brakeJerkMps3, 8 + 2 * (2 * legacyUnit(`brake-jerk:${SEED}:veh-3`) - 1));
  for (const [name, { d, p }] of report) assert.ok(p > 0.01, `${name}: KS D ${d.toFixed(5)}, p ${p.toFixed(4)}`);
  // correlation between any two purposes of one vehicle: all registered core purposes of the vehicle, event key [] or its first key
  const columns = CORE_PURPOSES.map(([purpose, keys]) => ids.map(id => engineUniform(stream, purpose, id, keys[0])));
  let worst = 0;
  for (let a = 0; a < columns.length; a += 1) for (let b = a + 1; b < columns.length; b += 1) worst = Math.max(worst, Math.abs(pearson(columns[a], columns[b])));
  assert.ok(worst < 0.05, `worst |rho| ${worst}`);
  // the lognormal reaction time and one trait of one vehicle: the traits (not only the raw uniforms) are uncorrelated
  const names = Object.keys(newTraits[0]);
  for (let a = 0; a < names.length; a += 1) for (let b = a + 1; b < names.length; b += 1) {
    assert.ok(Math.abs(pearson(newTraits.map(row => row[names[a]]), newTraits.map(row => row[names[b]]))) < 0.05, `${names[a]} x ${names[b]}`);
  }
  process.stderr.write(`# K-504 ${JSON.stringify(Object.fromEntries(report.map(([name, { d, p }]) => [name, { D: +d.toFixed(5), p: +p.toFixed(4) }])))} worst|rho|=${worst.toFixed(4)}\n`);
  assert.ok(reactionTraits(SEED, "veh-0").reactionTimeS > 0);
});

const withLegacyKeys = (dir, { motoOff = false } = {}) => { // v10: `motoOff` also switches the motorcycle lateral default off (the T0 table is pre-v10 behaviour)
  const file = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  manifest.closed_loop = { ...manifest.closed_loop, stream_keys: "pre-g27", ...(motoOff && { motorcycle_lateral: "off" }) };
  writeFileSync(file, `${JSON.stringify(manifest)}\n`);
};
const SAMPLE = ["lanechange", "junction-s1", "multilane-heavy30-s1-bare", "collision", "signal"];

test("v09 legacy key format reproduces the T0 hashes under pre-g27", { skip: skipCli }, async () => {
  // a sample of the table (the whole table: node research/v09/baseline-hashes.mjs --legacy-keys --check research/v09/baseline-hashes.json)
  const root = mkdtempSync(join(tmpdir(), "v09-t2-legacy-"));
  try {
    for (const entry of await baselinePackages({ root, only: SAMPLE })) {
      withLegacyKeys(entry.dir, { motoOff: true });
      const row = runBaseline(cli, entry);
      const want = BASELINE.packages.find(item => item.name === entry.name);
      for (const key of ["stream_sha256", "frame_rows_sha256", "lines"]) assert.equal(row[key], want[key], `${entry.name} ${key}`);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// The packages of the sample that have no draw of batch 3 and no red_overrun are byte for byte the old ones in the default mode too.
test("v09 stream without the new field is unchanged elsewhere", { skip: skipCli }, async () => {
  const root = mkdtempSync(join(tmpdir(), "v09-t2-default-"));
  try {
    for (const entry of await baselinePackages({ root, only: ["collision", "signal", "rail", "xwalk-signalised"] })) {
      withMotoOff(entry.dir); // v10: `signal` carries motorcycles (raw_sha256 echoes the key, so it is not compared)
      const row = runBaseline(cli, entry);
      const want = BASELINE.packages.find(item => item.name === entry.name);
      for (const key of ["stream_sha256", "frame_rows_sha256", "lines"]) assert.equal(row[key], want[key], `${entry.name} ${key}`);
    }
    // a package with red_overrun: the default stream equals the old one once the `light` fields are removed (no other change)
    const [entry] = await baselinePackages({ root, only: ["junction-s1"] });
    withMotoOff(entry.dir);
    const run = spawnSync(cli, [entry.dir], { encoding: "utf8", maxBuffer: 1 << 30 });
    assert.equal(run.status, 0);
    const lights = run.stdout.match(/,"light":"[a-z_]+"/g) ?? [];
    assert.equal(lights.length, BASELINE.packages.find(item => item.name === "junction-s1").exposure.red_overrun_events);
    assert.equal(streamSha256(run.stdout.replace(/,"light":"[a-z_]+"/g, "")), BASELINE.packages.find(item => item.name === "junction-s1").stream_sha256);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// batch 4: a red that turns on under a car 1.1 m before the stop line (the scene of research/corridor-g27-overrun-cases.mjs signalScene/signalRun, as a package
// the core reads), and the yellow overruns of the Studio junction package.
async function redPackage(root) {
  const scene = createDisabledVehicleDemoScene();
  delete scene.manifest.closed_loop.boundary_exchange;
  scene.manifest.duration_ticks = 80;
  const { map } = scene;
  map.lanes.find(row => row.id === "next").successors = ["signal-exit"];
  map.lanes.push({ id: "signal-exit", centerline_m: [[163, 3.5, 0], [220, 3.5, 0]], width_m: 3.5, allowed_types: ["car"], successors: [] });
  map.movements = [{ id: "controlled", incoming_lane_id: "next", outgoing_lane_id: "signal-exit", path_m: [[160, 3.5, 0], [163, 3.5, 0]] }];
  map.stop_lines = [{ id: "stop", lane_id: "next", line_m: [[160, 2.5, 0], [160, 4.5, 0]] }];
  map.signal_groups = [{ id: "phase", movement_ids: ["controlled"], stop_line_ids: ["stop"] }];
  scene.signalIntervals = [{ signal_group_id: "phase", state: "green", tick: 0, until_tick: 2, source: "test" },
    { signal_group_id: "phase", state: "red", tick: 2, until_tick: 80, source: "test" }];
  scene.arrivals = [{ ...demoArrival("next", "next", 158.9), end_lane_id: "signal-exit", tick: 1 }];
  const dir = join(root, "red");
  await writeCorridorPackage(scene, dir);
  return dir;
}
const overruns = stdout => stdout.split("\n").filter(line => line.includes('"red_overrun"')).flatMap(line => JSON.parse(line).events.filter(event => event.type === "red_overrun"));

test("v09 red_overrun carries light=red on a red and light=yellow on a yellow", { skip: skipCli }, async () => {
  const root = mkdtempSync(join(tmpdir(), "v09-t2-light-"));
  try {
    const red = await redPackage(root);
    const run = spawnSync(cli, [red], { encoding: "utf8", maxBuffer: 1 << 28 });
    assert.equal(run.status, 0, run.stderr);
    const [event, ...more] = overruns(run.stdout);
    assert.equal(more.length, 0);
    assert.equal(event.light, "red");
    // pre-g27 keys: no field, and nothing else differs
    withLegacyKeys(red);
    const legacy = spawnSync(cli, [red], { encoding: "utf8", maxBuffer: 1 << 28 });
    assert.equal(overruns(legacy.stdout).length, 1);
    assert.equal("light" in overruns(legacy.stdout)[0], false);
    assert.equal(run.stdout.replace(/,"light":"red"/g, "").replace(/,"stream_keys":"pre-g27"/g, ""), legacy.stdout.replace(/,"stream_keys":"pre-g27"/g, ""));
    // yellow: the Studio junction package (seed 1) has three model-onset yellow overruns
    const [junction] = await baselinePackages({ root, only: ["junction-s1"] });
    withMotoOff(junction.dir); // v10: with the default on the same package has other overruns
    const yellow = overruns(spawnSync(cli, [junction.dir], { encoding: "utf8", maxBuffer: 1 << 30 }).stdout);
    assert.equal(yellow.length, 3);
    assert.ok(yellow.every(row => row.light === "yellow"), JSON.stringify(yellow.map(row => row.light)));
    assert.ok(yellow.every(row => row.type === "red_overrun" && row.reason === "signal"));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("v09 an unknown stream_keys value is refused", { skip: skipCli }, async () => {
  const root = mkdtempSync(join(tmpdir(), "v09-t2-bad-"));
  try {
    const dir = await redPackage(root);
    const file = join(dir, "manifest.json");
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    manifest.closed_loop.stream_keys = "other";
    writeFileSync(file, JSON.stringify(manifest));
    const run = spawnSync(cli, [dir], { encoding: "utf8" });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /stream_keys/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
