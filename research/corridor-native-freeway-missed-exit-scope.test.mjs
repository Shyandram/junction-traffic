// v0.4 Task 16: the missed-exit continuation applies only at exit-type required zones (register V-17, source G12-D8 (b) / C-173, a scope clarification).
//   closed_loop.freeway.missed_exit_scope "exit-zones"  +  zone row field required_role "exit" (template rule missed_exit_scope, research/freeway-rules.mjs)
// Report: docs/superpowers/research/2026-12-08-v04-interchanges.md section 10. Scenes are fixtures (inputs), not model values.
// Native tests are skipped when JUNCTION_CORE_CLI is unset (pattern: research/corridor-native-freeway-exit-lc.test.mjs).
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
import { evaluateGates } from "./v04/interchange-gates.mjs";
import { buildInterchangeScenario, runInterchange } from "./v04/interchange-run.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const V = 100 / 3.6;
const MAIN = { design_speed_kph: 100, lanes: 2, length_m: 2000, road_kind: "freeway", setting: "rural", speed_limit_mps: V };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const EXIT = { kind: "exit_parallel", id: "x1", side: "right", at_m: 1500, ...RAMP };
const ENTRANCE = { kind: "entrance_parallel", id: "e1", side: "right", at_m: 300, ramp_lanes: 1, ...RAMP };
const PARAMS = { mainline: MAIN, elements: [EXIT, ENTRANCE], vehicle_types: ["car"] };
const BLOCK = { version: "g12-v1" };
const SCOPE = { ...BLOCK, missed_exit_scope: "exit-zones" };
const CLOSED_LOOP = { following: "leader-braking-v1", required_successor_transfer_routes: true };

function run(dir) {
  const result = spawnSync(cli, [dir], { encoding: "utf8", maxBuffer: 256 << 20 });
  const rows = (result.stdout ?? "").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  const frames = rows.filter(row => row.type === "frame");
  return { status: result.status, error: `${result.stderr ?? ""}${result.error?.message ?? ""}`, stdout: result.stdout ?? "", frames, events: frames.flatMap(frame => frame.events.map(event => ({ tick: frame.observation.tick, ...event }))) };
}

// A two-lane freeway with an entrance at 300 m and an exit at 1500 m. `rules` go to the template; `edit` changes the packaged documents on disk
// (the frozen JS engine never sees a freeway key).
async function pack(t, { arrivals, duration_ticks = 1500, rules = {}, freeway = BLOCK, edit = () => {} }) {
  const temp = await mkdtemp(join(tmpdir(), "junction-v04-scope-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const template = buildFreewayTemplate(PARAMS, { acceleration_lane: "dead-end", ...rules });
  const scenario = freewayScenario(template, { arrivals: [], duration_ticks, seed: 1, closed_loop: { ...CLOSED_LOOP, freeway } });
  const dir = join(temp, "pkg");
  await writeCorridorPackage(scenario, dir);
  const docs = { manifest: JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")), map: JSON.parse(await readFile(join(dir, "map.json"), "utf8")), arrivals };
  edit(docs);
  for (const [name, doc] of [["manifest", docs.manifest], ["map", docs.map], ["arrivals", docs.arrivals]]) await writeFile(join(dir, `${name}.json`), JSON.stringify(doc));
  return { dir, map: docs.map };
}
const withKey = (key, value) => docs => { docs.manifest.closed_loop.freeway = { ...docs.manifest.closed_loop.freeway, [key]: value }; };

const scenarioOf = (rules, closed_loop) => freewayScenario(buildFreewayTemplate(PARAMS, { acceleration_lane: "dead-end", ...rules }), { arrivals: [], duration_ticks: 10, seed: 1, closed_loop });

test("v04 missed-exit scope: the template rule is optional, validated, marks exit required zones only, and is refused without the matching block key", () => {
  assert.equal(Object.hasOwn(resolveFreewayRules({}), "missed_exit_scope"), false, "no default entry: the six-key default object is unchanged");
  assert.equal(resolveFreewayRules({ missed_exit_scope: "exit-zones" }).missed_exit_scope, "exit-zones");
  assert.throws(() => resolveFreewayRules({ missed_exit_scope: true }), /Invalid missed_exit_scope: true; expected one of off, exit-zones/);
  assert.throws(() => resolveFreewayRules({ missed_exit_scope: "all" }), /Invalid missed_exit_scope/);
  const on = scenarioOf({ missed_exit_scope: "exit-zones" }, { freeway: SCOPE }).map.lane_change_zones;
  assert.deepEqual(on.filter(z => z.required_role === "exit").map(z => z.id).sort(), ["req-x1-0", "req-x1-1"]);
  assert.deepEqual(on.filter(z => z.required_role !== "exit").map(z => z.id), ["req-e1"], "the entrance zone carries no mark");
  for (const rule of [{}, { missed_exit_scope: "off" }]) {
    for (const z of scenarioOf(rule, { freeway: BLOCK }).map.lane_change_zones) assert.equal(Object.hasOwn(z, "required_role"), false, z.id);
  }
  assert.throws(() => scenarioOf({ missed_exit_scope: "exit-zones" }, {}), /missed_exit_scope exit-zones needs a closed_loop\.freeway block/);
  assert.throws(() => scenarioOf({ missed_exit_scope: "exit-zones" }, { freeway: BLOCK }), /needs closed_loop\.freeway\.missed_exit_scope with the same value/);
});

test("v04 missed-exit scope: the interchange runner option marks the exit zones, sends the key, and gives every arrival the continuation", () => {
  for (const type of ["diamond", "trumpet", "parclo_a2", "cloverleaf"]) {
    const { scenario } = buildInterchangeScenario({ type, seed: 1, missed_exit: "exit-zones" });
    assert.equal(scenario.manifest.closed_loop.freeway.missed_exit_scope, "exit-zones", type);
    const zones = scenario.map.lane_change_zones.filter(z => z.trigger === undefined);
    assert.ok(zones.some(z => z.required_role === "exit") && zones.some(z => z.required_role !== "exit"), `${type}: exit and non-exit required zones`);
    for (const z of zones.filter(z => z.required_role === "exit")) assert.match(z.id, /req-x/, `${type} ${z.id}`);
    const lanes = new Map(scenario.map.lanes.map(lane => [lane.id, lane]));
    const both = scenario.arrivals.filter(a => lanes.get(a.start_lane_id).element_role === "through" && lanes.get(a.end_lane_id).element_role === "through" && a.start_lane_id !== a.end_lane_id);
    if (type !== "trumpet") assert.ok(both.length > 10, `${type}: exit-then-merge traffic exists`);
    for (const a of both) assert.equal(a.missed_exit_end_lane_id, a.start_lane_id, `${type} ${a.id}`);
  }
  const off = buildInterchangeScenario({ type: "diamond", seed: 1, missed_exit: true }).scenario;
  assert.equal(Object.hasOwn(off.manifest.closed_loop.freeway, "missed_exit_scope"), false);
  assert.equal(off.map.lane_change_zones.some(z => Object.hasOwn(z, "required_role")), false, "the T10c option writes no mark");
  const combined = buildInterchangeScenario({ type: "diamond", seed: 1, missed_exit: "exit-zones", exit_lc: "room+gap" }).scenario;
  assert.deepEqual(combined.manifest.closed_loop.freeway, { ...SCOPE, required_room: "relative-braking-v1" });
  const weave = buildInterchangeScenario({ type: "cloverleaf", seed: 1, missed_exit: "exit-zones", switches: { ...BLOCK, weave_priority: true } }).scenario;
  assert.deepEqual(weave.manifest.closed_loop.freeway, { ...SCOPE, weave_priority: true });
});

test("v04 missed-exit scope: the key and the zone mark are validated at load, and refused outside the freeway block", { skip: !cli }, async t => {
  const refused = async (rules, edit, pattern, freeway = BLOCK) => {
    const { dir } = await pack(t, { arrivals: [], rules, freeway, edit });
    const result = run(dir);
    assert.notEqual(result.status, 0);
    assert.equal(result.frames.length, 0, "refused before any frame");
    assert.match(result.error, pattern);
  };
  for (const value of [true, false, 1, null, "exit", "all", "exit-zone", ""]) await refused({}, withKey("missed_exit_scope", value), /closed_loop\.freeway: missed_exit_scope must be "exit-zones"/);
  await refused({}, docs => { docs.manifest.closed_loop.missed_exit_scope = "exit-zones"; }, /Unsupported closed_loop setting.*missed_exit_scope/);
  // a mark without the key, a bad mark, and the key without any mark
  await refused({}, docs => { docs.map.lane_change_zones[0].required_role = "exit"; }, /required_role without closed_loop\.freeway\.missed_exit_scope: req-x1-1/);
  for (const value of ["entrance", "", true, 1]) {
    await refused({ missed_exit_scope: "exit-zones" }, docs => { docs.map.lane_change_zones[0].required_role = value; }, /Invalid lane_change_zones required_role: req-x1-1/, SCOPE);
  }
  await refused({}, withKey("missed_exit_scope", "exit-zones"), /missed_exit_scope is not built without a lane_change_zones row marked required_role "exit"/);
  const ok = run((await pack(t, { arrivals: [], duration_ticks: 20, rules: { missed_exit_scope: "exit-zones" }, freeway: SCOPE })).dir);
  assert.equal(ok.status, 0, ok.error);
});

// Scene: C starts on the entrance ramp and must merge (req-e1) and then exit (req-x1-0). It carries the own-lane continuation (V-08, the start lane). Two temporary construction
// markings (the pattern of the T15 test) close req-e1 until tick RELEASE_E and req-x1-0 for the whole run, so C reaches the hold point of each zone and cannot transfer.
//   without the key (the T10c rule): the continuation applies at every required transfer, so C abandons at the entrance, req-e1 (the cascade of T10c and T10b).
//   with the key:                    C waits at the entrance hold point, merges once the marking ends, and abandons at the exit, req-x1-0.
const RELEASE_E = 700;
const C = { id: "C", tick: 5, type: "car", start_lane_id: "ramp-e1", end_lane_id: "ramp-x1", desired_mps: V, entry_speed_mps: 15, missed_exit_end_lane_id: "ramp-e1" };
async function scene(t, scoped) {
  const markings = [{ id: "close-e", zone_id: "req-e1", tick: 0, until_tick: RELEASE_E, source: "synthetic temporary construction marking" },
    { id: "close-x", zone_id: "req-x1-0", tick: 0, until_tick: 9000, source: "synthetic temporary construction marking" }];
  const { dir, map } = await pack(t, { arrivals: [C], duration_ticks: 1500, rules: scoped ? { missed_exit_scope: "exit-zones" } : {}, freeway: scoped ? SCOPE : BLOCK,
    edit: docs => { docs.map.lane_change_restrictions = markings; } });
  const result = run(dir);
  assert.equal(result.status, 0, result.error);
  return { ...result, map, E: result.events.filter(e => e.agent_id === "C") };
}

test("v04 missed-exit scope: an exit-then-merge arrival abandons at its exit but not at its entrance", { skip: !cli, timeout: 120000 }, async t => {
  const before = await scene(t, false);
  const missedBefore = before.E.filter(e => e.type === "missed_exit");
  assert.deepEqual(missedBefore.map(e => e.zone_id), ["req-e1"], "without the key the continuation abandons the entrance merge");
  const after = await scene(t, true);
  const missed = after.E.filter(e => e.type === "missed_exit");
  assert.deepEqual(missed.map(e => e.zone_id), ["req-x1-0"], "with the key the only abandonment is at the exit zone");
  assert.equal(missed[0].continuation_lane_id, "ramp-e1");
  const merge = after.E.find(e => e.type === "lane_change_end" && e.to_lane_id === "through-0") ?? after.E.find(e => e.type === "lane_change_end");
  assert.ok(merge, "C completes the entrance merge");
  assert.ok(merge.tick > RELEASE_E, `the merge (tick ${merge.tick}) waits for the marking to end (tick ${RELEASE_E})`);
  assert.ok(missed[0].tick > merge.tick, "the abandonment at the exit comes after the merge");
  assert.equal(after.events.filter(e => e.type === "contact" || e.type === "tolerated_touch").length, 0);
});

test("v04 missed-exit scope: with the key on and no arrival carrying a continuation, every frame is the one without the key", { skip: !cli, timeout: 120000 }, async t => {
  const frameRows = stdout => stdout.split("\n").filter(line => line && !line.startsWith('{"type":"scene"')).join("\n");
  const sha = text => createHash("sha256").update(text).digest("hex");
  const arrivals = [{ id: "a", tick: 5, type: "car", start_lane_id: "through-1", end_lane_id: "ramp-x1", desired_mps: V, entry_speed_mps: V },
    { id: "b", tick: 30, type: "car", start_lane_id: "ramp-e1", end_lane_id: "through-0", desired_mps: V, entry_speed_mps: 15 }];
  const plain = run((await pack(t, { arrivals, duration_ticks: 900 })).dir);
  const keyed = run((await pack(t, { arrivals, duration_ticks: 900, rules: { missed_exit_scope: "exit-zones" }, freeway: SCOPE })).dir);
  assert.equal(plain.status, 0, plain.error);
  assert.equal(keyed.status, 0, keyed.error);
  assert.ok(plain.events.some(e => e.type === "lane_change_end"), "the scene changes lanes");
  assert.equal(sha(frameRows(keyed.stdout)), sha(frameRows(plain.stdout)));
});

// Measured runs (seeds 1 to 3, 600 s, fixture demand; docs/superpowers/research/2026-12-08-v04-interchanges.md section 10). Nothing is tuned.
//   (a) missed_exit "exit-zones" alone      (b) the same with the T15 exit rules, exit_lc "room+gap"
// The cloverleaf runs carry weave_priority (the T10b `weave` variant). The diamond seed 2 and the parclo seed 1 are the T10c runs whose "all" variant made a car
// abandon an entrance merge and brush the through lane.
const WEAVE = { version: "g12-v1", weave_priority: true };
const TYPES = [["diamond", {}], ["parclo_a2", {}], ["cloverleaf", { switches: WEAVE }]];
const SEEDS = [1, 2, 3];
const A = { missed_exit: "exit-zones" }, B = { missed_exit: "exit-zones", exit_lc: "room+gap" };
const cache = new Map();
async function measured(type, seed, options) {
  const key = `${type}:${seed}:${JSON.stringify(options)}`;
  if (!cache.has(key)) {
    const run = await runInterchange({ type, seed, ...options });
    const { scenario } = buildInterchangeScenario({ type, seed, ...options });
    const exitZones = new Set(scenario.map.lane_change_zones.filter(z => z.required_role === "exit").map(z => z.id));
    cache.set(key, { run: { ...run, frames: undefined }, gates: evaluateGates(run, { through_lane_ids: run.through_lane_ids }), exitZones });
  }
  return cache.get(key);
}
const stallText = (type, seed, gates) => `${type} seed ${seed}: ${gates.A4.stalls.map(x => `${x.agent_id}@${x.lane_id} ${x.seconds}s ${x.wait_reason}`).join("; ")}`;

for (const [type, seed] of [["diamond", 2], ["parclo_a2", 1]]) {
  test(`v04 missed-exit scope: ${type} seed ${seed} has no contact, and every missed exit is at an exit zone (the T10c cascade is gone)`, { skip: !cli, timeout: 300000 }, async () => {
    const all = await measured(type, seed, { missed_exit: "all" });
    const entranceAbandons = all.run.events.filter(e => e.type === "missed_exit" && /req-e/.test(e.zone_id ?? ""));
    assert.ok(entranceAbandons.length > 0, `the T10c "all" run abandons entrance merges (${all.gates.A3.contacts} contact events)`);
    const { run, gates, exitZones } = await measured(type, seed, A);
    assert.equal(run.exit_code, 0, run.stderr);
    assert.equal(run.events.some(e => e.type === "missed_exit" && /req-e/.test(e.zone_id ?? "")), false);
    assert.equal(gates.A3.contacts, 0);
    assert.equal(exitZones.size > 0, true);
  });
}

for (const [label, options] of [["(a) missed_exit exit-zones", A], ["(b) missed_exit exit-zones with exit_lc room+gap", B]]) {
  for (const [type, extra] of TYPES) {
    test(`v04 missed-exit scope ${label}: ${type} passes A1, A3, A5 and A6 on seeds 1 to 3, no contact, every missed exit at an exit zone`, { skip: !cli, timeout: 600000 }, async () => {
      for (const seed of SEEDS) {
        const { run, gates, exitZones } = await measured(type, seed, { ...options, ...extra });
        assert.equal(run.exit_code, 0, run.stderr);
        for (const key of ["A1", "A3", "A5", "A6"]) assert.equal(gates[key].pass, true, `${type} seed ${seed} ${key}: ${JSON.stringify(gates[key]).slice(0, 400)}`);
        assert.equal(gates.A3.contacts, 0, `${type} seed ${seed}`);
        const missed = run.events.filter(e => e.type === "missed_exit" && e.zone_id !== undefined);
        assert.ok(missed.length > 50, `${type} seed ${seed}: the continuation is used`);
        for (const e of missed) assert.ok(exitZones.has(e.zone_id), `${type} seed ${seed}: ${e.agent_id} abandoned at ${e.zone_id}, not an exit zone`);
      }
    });
  }
}

// (b): at the last run, A4 passed on all three seeds for the diamond, the parclo A2 and the cloverleaf (limit retired 2026-12-22: reported only).
for (const [type, extra] of TYPES) {
  test(`v04 missed-exit scope (b) missed_exit exit-zones with exit_lc room+gap: ${type} reports stalls over 60 s outside signal, merge_queue and queue waits on seeds 1 to 3 (A4, limit retired)`, { skip: !cli, timeout: 600000 }, async t => {
    for (const seed of SEEDS) { const { gates } = await measured(type, seed, { ...B, ...extra }); t.diagnostic(`A4 within retired 60 s limit ${gates.A4.pass}: ${stallText(type, seed, gates)}`); }
  });
}

// (a): at the last run the cloverleaf passed A4 on all three seeds (limit retired 2026-12-22); the diamond and the parclo A2 keep one entrance merge wait just over 60 s on seed 1 (67 s of a plain
// F1 entrance wait at the hold point, `required_lane_change`), so those two are todo.
test("v04 missed-exit scope (a) missed_exit exit-zones: the cloverleaf A4 stalls on seeds 1 to 3 (limit retired, report only)", { skip: !cli, timeout: 600000 }, async t => {
  for (const seed of SEEDS) { const { gates } = await measured("cloverleaf", seed, { ...A, switches: WEAVE }); t.diagnostic(`A4 within retired 60 s limit ${gates.A4.pass}: ${stallText("cloverleaf", seed, gates)}`); }
});
for (const type of ["diamond", "parclo_a2"]) {
  test(`v04 missed-exit scope (a) missed_exit exit-zones: ${type} has no A4 stall on seeds 1 to 3`,
    { skip: !cli, timeout: 600000, todo: "門檻廢止，誤差仍在；seed 1 has an entrance merge wait of 67 s (diamond: WB-ramp-e1; parclo: WB-ramp-e1 and WB-ramp-e2), the plain F1 wait at the hold point behind the fixed 1.0 s gap rule; see docs/superpowers/research/2026-12-08-v04-interchanges.md section 10" }, async () => {
      for (const seed of SEEDS) assert.equal((await measured(type, seed, A)).gates.A4.pass, true, stallText(type, seed, (await measured(type, seed, A)).gates));
    });
}

test("v04 missed-exit scope: the stream hash is stable across two runs", { skip: !cli, timeout: 300000 }, async () => {
  const first = await measured("parclo_a2", 1, B);
  const second = await runInterchange({ type: "parclo_a2", seed: 1, ...B });
  assert.equal(second.hash, first.run.hash);
});
