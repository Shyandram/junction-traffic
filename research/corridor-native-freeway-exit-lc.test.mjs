// v0.4 Task 15: the three opt-in exit lane-change rules (register V-14, V-15, V-16), docs/superpowers/research/2026-12-08-v04-exit-lc-fixes.md.
//   V-14 closed_loop.freeway.required_room "relative-braking-v1"   V-15 template rule exit_gap_policy   V-16 closed_loop.freeway.required_distance "hold-run-v1"
// Scenes are fixtures (inputs), not model values. Skipped when JUNCTION_CORE_CLI is unset (pattern: research/corridor-native-interaction.test.mjs:9).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { buildFreewayTemplate, freewayScenario } from "./freeway-template.mjs";
import { resolveFreewayRules } from "./freeway-rules.mjs";
import { buildScenario as pinScenario } from "./v04/neutrality-pin.mjs";
import { EXIT_LC_VARIANTS, exitLcConfig } from "./v04/exit-lc.mjs";
import { runF0 } from "./v04/exit-lc-f0.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const V = 100 / 3.6;
const MAIN = { design_speed_kph: 100, lanes: 2, length_m: 2000, road_kind: "freeway", setting: "rural", speed_limit_mps: V };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const EXIT = { kind: "exit_parallel", id: "x1", side: "right", at_m: 1500, ...RAMP };
const BLOCK = { version: "g12-v1" };
const arrival = (id, start, end, tick, desired = V, entry = V) => ({ id, tick, type: "car", start_lane_id: start, end_lane_id: end, desired_mps: desired, entry_speed_mps: entry });

function run(dir) {
  const result = spawnSync(cli, [dir], { encoding: "utf8", maxBuffer: 256 << 20 });
  const rows = (result.stdout ?? "").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  const frames = rows.filter(row => row.type === "frame");
  return { status: result.status, error: `${result.stderr ?? ""}${result.error?.message ?? ""}`, stdout: result.stdout ?? "", frames, events: frames.flatMap(frame => frame.events.map(event => ({ tick: frame.observation.tick, ...event }))) };
}

// A two-lane freeway with an exit, packaged by writeCorridorPackage and edited on disk (the frozen JS engine never sees a freeway key).
async function pack(t, { arrivals, duration_ticks = 900, rules = {}, edit = () => {} }) {
  const temp = await mkdtemp(join(tmpdir(), "junction-v04-exitlc-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const template = buildFreewayTemplate({ mainline: MAIN, elements: [EXIT], vehicle_types: ["car"] }, { acceleration_lane: "dead-end", ...rules });
  const scenario = freewayScenario(template, { arrivals: [arrival("seed", "through-0", "ramp-x1", 5)], duration_ticks, seed: 1, closed_loop: { following: "leader-braking-v1" } });
  const dir = join(temp, "pkg");
  await writeCorridorPackage(scenario, dir);
  const docs = { manifest: JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")), map: JSON.parse(await readFile(join(dir, "map.json"), "utf8")), arrivals };
  docs.manifest.closed_loop.freeway = { ...BLOCK };
  edit(docs);
  for (const [name, doc] of [["manifest", docs.manifest], ["map", docs.map], ["arrivals", docs.arrivals]]) await writeFile(join(dir, `${name}.json`), JSON.stringify(doc));
  return { dir, map: docs.map };
}
const withBlock = extra => docs => { docs.manifest.closed_loop.freeway = { ...BLOCK, ...extra }; };

test("v04 exit lc: the rule table names three variants and writes only what each one asks for", () => {
  assert.deepEqual(EXIT_LC_VARIANTS, ["off", "room", "gap", "window", "all"]);
  assert.deepEqual(exitLcConfig("off"), { rules: {}, freeway: BLOCK });
  assert.deepEqual(exitLcConfig("room"), { rules: {}, freeway: { ...BLOCK, required_room: "relative-braking-v1" } });
  assert.deepEqual(exitLcConfig("gap"), { rules: { exit_gap_policy: "relative-braking-v1" }, freeway: BLOCK });
  assert.deepEqual(exitLcConfig("window"), { rules: {}, freeway: { ...BLOCK, required_distance: "hold-run-v1" } });
  assert.deepEqual(exitLcConfig("all"), { rules: { exit_gap_policy: "relative-braking-v1" }, freeway: { ...BLOCK, required_room: "relative-braking-v1", required_distance: "hold-run-v1" } });
  assert.deepEqual(exitLcConfig("room+gap"), { rules: { exit_gap_policy: "relative-braking-v1" }, freeway: { ...BLOCK, required_room: "relative-braking-v1" } });
  for (const bad of ["bogus", "room+room", "room+", ""]) assert.throws(() => exitLcConfig(bad), /unknown exit-lc variant/);
});

test("v04 exit lc: exit_gap_policy is optional, validated, put on exit required zones only, and refused outside a freeway block", () => {
  assert.equal(Object.hasOwn(resolveFreewayRules({}), "exit_gap_policy"), false, "no default entry: the six-key default object is unchanged");
  assert.equal(resolveFreewayRules({ exit_gap_policy: "relative-braking-v1" }).exit_gap_policy, "relative-braking-v1");
  assert.throws(() => resolveFreewayRules({ exit_gap_policy: true }), /Invalid exit_gap_policy: true; expected one of off, relative-braking-v1/);
  assert.throws(() => resolveFreewayRules({ exit_gap_policy: "fixed" }), /Invalid exit_gap_policy/);
  const params = { mainline: MAIN, elements: [EXIT, { kind: "entrance_parallel", id: "e1", side: "right", at_m: 300, ramp_lanes: 1, ...RAMP }], vehicle_types: ["car"] };
  const rows = (rules, closed_loop) => freewayScenario(buildFreewayTemplate(params, { acceleration_lane: "dead-end", ...rules }), { arrivals: [], duration_ticks: 10, seed: 1, closed_loop });
  const on = rows({ exit_gap_policy: "relative-braking-v1" }, { freeway: BLOCK }).map.lane_change_zones;
  const exitZones = on.filter(z => /^req-x1-/.test(z.id)), others = on.filter(z => !/^req-x1-/.test(z.id));
  assert(exitZones.length >= 2, "the two-lane exit has required zones");
  for (const z of exitZones) assert.equal(z.gap_policy, "relative-braking-v1", z.id);
  for (const z of others) assert.equal(Object.hasOwn(z, "gap_policy"), false, `${z.id}: entrance and other zones keep the fixed rule`);
  for (const rule of [{}, { exit_gap_policy: "off" }]) {
    const off = rows(rule, { freeway: BLOCK }).map.lane_change_zones;
    for (const z of off) assert.equal(Object.hasOwn(z, "gap_policy"), false, z.id);
  }
  assert.throws(() => rows({ exit_gap_policy: "relative-braking-v1" }, {}), /exit_gap_policy relative-braking-v1 needs a closed_loop\.freeway block/);
});

test("v04 exit lc: required_room and required_distance are validated at load, and refused outside the freeway block", { skip: !cli }, async t => {
  const refused = async (edit, pattern) => {
    const { dir } = await pack(t, { arrivals: [], edit });
    const result = run(dir);
    assert.notEqual(result.status, 0);
    assert.equal(result.frames.length, 0, "refused before any frame");
    assert.match(result.error, pattern);
  };
  for (const value of [true, false, 1, null, "fixed", "hold-run-v1", ""]) await refused(withBlock({ required_room: value }), /closed_loop\.freeway: required_room must be "relative-braking-v1"/);
  for (const value of [true, 0, null, "relative-braking-v1", "hold-run"]) await refused(withBlock({ required_distance: value }), /closed_loop\.freeway: required_distance must be "hold-run-v1"/);
  await refused(docs => { docs.manifest.closed_loop.required_room = "relative-braking-v1"; }, /Unsupported closed_loop setting.*required_room/);
  await refused(docs => { docs.manifest.closed_loop.required_distance = "hold-run-v1"; }, /Unsupported closed_loop setting.*required_distance/);
  const ok = run((await pack(t, { arrivals: [], duration_ticks: 20, edit: withBlock({ required_room: "relative-braking-v1", required_distance: "hold-run-v1" }) })).dir);
  assert.equal(ok.status, 0, ok.error);
});

test("v04 exit lc: with the keys absent, or the block present without them, the stream is the pinned one", { skip: !cli, timeout: 120000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), "junction-v04-exitlc-pin-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const pin = JSON.parse(await readFile(new URL("./v04/neutrality-pin.json", import.meta.url), "utf8"));
  const sha = text => createHash("sha256").update(text).digest("hex");
  // The scene row echoes the manifest, so with the block present only that row differs; every frame row must equal the pinned run's.
  const frameRows = stdout => stdout.split("\n").filter(line => line && !line.startsWith('{"type":"scene"')).join("\n");
  for (const name of ["f0-entrance-exit-dead-end", "f0-entrance-exit-end-merge"]) {
    const plain = join(temp, `${name}-plain`), block = join(temp, `${name}-block`);
    for (const dir of [plain, block]) await writeCorridorPackage(await pinScenario(name), dir);
    const manifest = JSON.parse(await readFile(join(block, "manifest.json"), "utf8"));
    manifest.closed_loop.freeway = { ...BLOCK };
    await writeFile(join(block, "manifest.json"), JSON.stringify(manifest));
    const [a, b] = [run(plain), run(block)];
    assert.equal(a.status, 0, a.error);
    assert.equal(b.status, 0, b.error);
    assert.equal(sha(a.stdout), pin.packages[name].stream_sha256, `${name} without the block is the pinned stream`);
    assert.equal(sha(frameRows(b.stdout)), sha(frameRows(a.stdout)), `${name}: every frame with the block and no T15 key equals the pinned run's`);
  }
});

// Scene A: E (through-1 to the exit) follows L (through-1 to through-1) at 24 ticks (66.7 m, the saturated stream spacing of the engine), all at the same speed,
// the target lane empty. Required room 86.1 m, the own-lane room is 60.2 m: the fixed rule blocks E as `source_clearance` for the whole window.
async function sceneA(t, extra) {
  const { dir } = await pack(t, { arrivals: [arrival("L", "through-1", "through-1", 1), { ...arrival("E", "through-1", "ramp-x1", 25), missed_exit_end_lane_id: "through-1" }], duration_ticks: 900, edit: withBlock(extra) });
  const result = run(dir);
  assert.equal(result.status, 0, result.error);
  return { ...result, E: result.events.filter(e => e.agent_id === "E") };
}

test("v04 exit lc: required_room lets a required transfer start behind a leader at the same speed, which the fixed room refuses", { skip: !cli, timeout: 120000 }, async t => {
  const off = await sceneA(t, {});
  assert(off.E.some(e => e.type === "lane_change_blocked" && e.reason === "source_clearance"), "the fixed rule blocks E by its own-lane room");
  assert.equal(off.E.some(e => e.type === "lane_change_start"), false, "no transfer starts under the fixed room");
  assert(off.E.some(e => e.type === "missed_exit") || off.E.every(e => e.type !== "lane_change_end"), "E does not complete the transfer");
  const on = await sceneA(t, { required_room: "relative-braking-v1" });
  assert(on.E.some(e => e.type === "lane_change_start"), "with the relative room E starts");
  assert(on.E.some(e => e.type === "lane_change_end"));
  assert.equal(on.events.filter(e => e.type === "contact" || e.type === "tolerated_touch").length, 0);
});

// Scene C: a stopped leader. S (through-0 to the exit, no continuation) is held at the hold point of req-x1-0 by a temporary marking over the whole zone; F follows S in the
// same lane and stops behind it. The marking ends at tick RELEASE. Up to and including the first tick after the release S is stationary (it starts its own transfer then,
// from speed 0), so every decision about F is taken with a stationary leader, and with required_room on the stream must be the one the fixed rules give. (The first tick at
// which S is moving, a few ticks later, is where the relative room may legitimately differ; the test stops before it.)
const RELEASE = 700;
async function sceneC(t, extra) {
  const restriction = { id: "hold", zone_id: "req-x1-0", tick: 0, until_tick: RELEASE, source: "synthetic temporary construction marking" };
  const { dir } = await pack(t, { arrivals: [arrival("S", "through-0", "ramp-x1", 1), arrival("F", "through-0", "ramp-x1", 40)], duration_ticks: 900,
    edit: docs => { docs.map.lane_change_restrictions = [restriction]; withBlock(extra)(docs); } });
  const result = run(dir);
  assert.equal(result.status, 0, result.error);
  return result;
}

test("v04 exit lc: with required_room on, a stopped leader is judged exactly as before", { skip: !cli, timeout: 120000 }, async t => {
  const off = await sceneC(t, {});
  const on = await sceneC(t, { required_room: "relative-braking-v1" });
  const speed = (run, id, tick) => { const frame = run.frames.find(f => f.observation.tick === tick); const a = frame?.observation.agents.find(x => x.id === id); return a ? Math.hypot(...a.velocity_mps) : null; };
  assert.equal(speed(on, "S", RELEASE), 0, "S is stationary at the release tick");
  assert.equal(speed(on, "F", RELEASE), 0, "F waits behind it");
  const upto = result => result.events.filter(e => e.tick <= RELEASE + 1).map(e => JSON.stringify(e));
  assert.deepEqual(upto(on), upto(off), "every event up to the first moving tick of S is identical");
  assert(on.events.some(e => e.tick === RELEASE + 1 && e.agent_id === "F" && e.type === "lane_change_blocked" && e.reason === "target_leader"), "F is refused behind the stopped S");
  assert.equal(on.events.filter(e => e.type === "contact" || e.type === "tolerated_touch").length, 0);
});

// Scene D (required_distance): a temporary marking covers the first part of req-x1-0 so that the first start position the marking allows leaves less zone ahead than
// the attempt distance (83.3 m at 27.8 m/s) but more than the hold run (28 m). The fixed window has closed by then.
async function sceneD(t, extra) {
  const scene = await pack(t, { arrivals: [], edit: () => {} });
  const zone = scene.map.lane_change_zones.find(z => z.id === "req-x1-0");
  const [z0, z1] = zone.source_s_m;
  const free_from = z1 - 60; // the first candidate position the marking leaves free: 60 m of zone remain
  const restriction = { id: "early", zone_id: "req-x1-0", tick: 0, until_tick: 900, source_s_m: [z0, free_from - 2.5], source: "synthetic temporary construction marking" };
  const { dir } = await pack(t, { arrivals: [{ ...arrival("E", "through-0", "ramp-x1", 1), missed_exit_end_lane_id: "through-0" }], edit: docs => { docs.map.lane_change_restrictions = [restriction]; withBlock(extra)(docs); } });
  const result = run(dir);
  assert.equal(result.status, 0, result.error);
  return { ...result, E: result.events.filter(e => e.agent_id === "E"), z0, z1 };
}

test("v04 exit lc: required_distance keeps the window of the last zone open down to the hold run", { skip: !cli, timeout: 120000 }, async t => {
  const off = await sceneD(t, {});
  assert.equal(off.E.some(e => e.type === "lane_change_start"), false, "fixed window: 60 m of zone is less than the 83 m attempt distance, no start");
  assert(off.E.some(e => e.type === "missed_exit"), "the exit is missed (counted)");
  const on = await sceneD(t, { required_distance: "hold-run-v1" });
  const start = on.E.find(e => e.type === "lane_change_start");
  assert(start, "with the hold-run window E starts in the last 60 m");
  assert(start.source_s_m > on.z1 - 62 && start.source_s_m < on.z1 - 28, `start ${start.source_s_m} lies between the free position and the hold run (zone end ${on.z1})`);
  assert(on.E.some(e => e.type === "lane_change_end"));
  assert.equal(on.E.some(e => e.type === "missed_exit"), false);
  assert.equal(on.events.filter(e => e.type === "contact" || e.type === "tolerated_touch").length, 0);
});

// The F0 reproducer (investigation section 2) at 600 veh/h, seed 1, 8 exit cars per lane (a small cut of the 3-seed, 24-car run of the document).
// The numbers asserted are the ones measured in section 5 of docs/superpowers/research/2026-12-08-v04-exit-lc-fixes.md.
test("v04 exit lc: on the F0 reproducer all three rules complete more exit cars than none, at 0 contacts", { skip: !cli, timeout: 600000 }, async () => {
  const total = row => Object.values(row.completed).reduce((a, b) => a + b, 0);
  const off = await runF0({ flow: 600, seed: 1, variant: "off", per_lane: 8 });
  const all = await runF0({ flow: 600, seed: 1, variant: "all", per_lane: 8 });
  for (const row of [off, all]) { assert.equal(row.exit_code, 0, row.stderr); assert.equal(row.unfinished, 0); assert.equal(row.contacts + row.touches, 0); }
  assert(total(all) > total(off), `all ${total(all)} > off ${total(off)}`);
});
