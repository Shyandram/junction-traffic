// The tick-dependency inventory of C-MZ1 and its lint (spec 2026-12-02 rev 5.6, 4.2 held_rest condition 3; A16 (i) 5). The lint scans corridor-world.mjs and
// every module it imports (the set is taken from the imports) and fails on any tick read that is not inventoried, on any stale entry, on any call the scan
// cannot follow, and on any unacknowledged store of a tick value. Research code: no engine change.
import assert from "node:assert/strict";
import test from "node:test";

import { ENGINE_ENTRY, engineModules, readSource, registerSource } from "./engine-source-scan.mjs";
import { tickReadSites } from "./corridor-tick-sites.mjs";
import { TICK_CARRIERS, TICK_CUTS, TICK_EDGES, TICK_STORES } from "./corridor-tick-config.mjs";
import { TICK_SITE_RULES } from "./corridor-tick-inventory-sites.mjs";
import { ARBITER_TICK_ENTRIES, PREDICATES, TICK_CLASSES, TICK_INVENTORY, TICK_LINT_OPTIONS, TICK_RULES, tickInventoryInert } from "./corridor-tick-inventory.mjs";
import { corpusScenes } from "./corridor-merge-corpus.mjs";
import { playPlan, sceneOf } from "./corridor-merge-lookahead.mjs";

let scanned = null;
const scan = () => (scanned ??= tickReadSites(TICK_LINT_OPTIONS));
const show = list => list.slice(0, 20).join("\n") + (list.length > 20 ? `\n... ${list.length - 20} more` : "");

test("engine module set: corridor-world.mjs and its transitive static relative imports (cross-checked with an independent regex over the sources)", () => {
  const modules = engineModules();
  assert.ok(modules.includes(ENGINE_ENTRY));
  const set = new Set(modules);
  const IMPORT = /(?:^|[;\n])\s*(?:import|export)\b[^;'"`]*?(?:from\s*)?["'](\.{1,2}\/[^"']+)["']/g;
  const resolve = (from, spec) => { const parts = from.split("/").slice(0, -1); for (const part of spec.split("/")) { if (part === "..") parts.pop(); else if (part !== ".") parts.push(part); } return parts.join("/"); };
  const reached = new Set([ENGINE_ENTRY]);
  for (const stack = [ENGINE_ENTRY]; stack.length;) {
    const file = stack.pop();
    for (const match of readSource(file).matchAll(IMPORT)) { const target = resolve(file, match[1]); if (!reached.has(target)) { reached.add(target); stack.push(target); } }
  }
  assert.deepEqual([...reached].sort(), modules, "the tokenizer's import walk and the regex walk agree");
  assert.ok(set.size >= 100, `${set.size} engine modules`);
  assert.deepEqual(scan().files, modules, "the lint scans exactly the engine modules");
});

test("tick inventory lint: every tick read of the engine is inventoried, and every inventory entry is a current tick read (no stale entry)", () => {
  const { sites } = scan();
  const scannedKeys = new Set(sites.map(site => site.key));
  assert.equal(scannedKeys.size, sites.length, "site keys are unique");
  const inventoried = Object.values(TICK_SITE_RULES).flat();
  assert.equal(new Set(inventoried).size, inventoried.length, "each site belongs to exactly one rule");
  const missing = sites.filter(site => !TICK_INVENTORY.some(entry => entry.id === site.key)).map(site => `${site.key}  (line ${site.line})`);
  assert.equal(missing.length, 0, `uninventoried tick reads:\n${show(missing)}`);
  const stale = inventoried.filter(key => !scannedKeys.has(key));
  assert.equal(stale.length, 0, `stale inventory entries:\n${show(stale)}`);
  assert.equal(TICK_INVENTORY.length, sites.length);
});

test("tick inventory lint: no call the scan cannot follow, every store of a tick value acknowledged, no stale acknowledgment", () => {
  const { unresolved, stores, usedEdges, usedCuts } = scan();
  assert.deepEqual(unresolved.map(row => `${row.key} (line ${row.line})`), [], "unresolved calls carrying a tick value (add an edge in corridor-tick-config.mjs after reading the callee)");
  const storeKeys = new Set(stores.map(row => row.key));
  const unacknowledged = stores.filter(row => !Object.hasOwn(TICK_STORES, row.key)).map(row => `${row.key} (line ${row.line})`);
  assert.deepEqual(unacknowledged, [], "tick values stored under a non-tick name");
  assert.deepEqual(Object.keys(TICK_STORES).filter(key => !storeKeys.has(key)), [], "stale store acknowledgments");
  for (const [key, { kind, reason }] of Object.entries(TICK_STORES)) {
    assert.ok(["carrier", "state", "schedule", "duration", "output"].includes(kind), key);
    assert.ok(reason.length > 10, key);
    if (kind === "carrier") assert.ok(Object.hasOwn(TICK_CARRIERS, key.split("::").at(-1)), `${key}: a carrier store's name is a TICK_CARRIERS name`);
  }
  assert.deepEqual(Object.keys(TICK_EDGES).filter(key => !usedEdges.includes(key)), [], "stale edges (the call site no longer exists)");
  assert.deepEqual(Object.keys(TICK_CUTS).filter(key => !usedCuts.includes(key)), [], "stale cuts (the local no longer receives a tick value)");
});

test("tick inventory rules: every rule is used, names an existing predicate and a spec class, and says why", () => {
  const classes = new Set(Object.values(TICK_CLASSES));
  for (const rule of Object.keys(TICK_SITE_RULES)) assert.ok(Object.hasOwn(TICK_RULES, rule), `unknown rule ${rule}`);
  for (const [rule, definition] of Object.entries(TICK_RULES)) {
    assert.ok(TICK_SITE_RULES[rule]?.length > 0, `rule ${rule} has no site`);
    assert.equal(typeof PREDICATES[definition.predicate], "function", `${rule}: predicate ${definition.predicate}`);
    assert.ok(classes.has(definition.class), `${rule}: class`);
    assert.ok(definition.why.length > 10 && definition.gates.length > 5, rule);
  }
  for (const entry of ARBITER_TICK_ENTRIES) assert.equal(typeof PREDICATES[entry.predicate], "function", entry.id);
  // every spec class of 4.2 condition 3 is in the list
  for (const name of ["SIGNAL", "TIMER", "DEMAND", "SCENE", "AGE", "RNG", "LIVENESS", "BOOKKEEPING"]) assert.ok(Object.hasOwn(TICK_CLASSES, name), name);
});

test("tick lint detection rule on a planted module: direct reads, derived locals, parameters, tick-returning calls, stores and unfollowable calls are all caught", () => {
  const file = "research/__tick-lint-fixture__.mjs";
  registerSource(file, [
    "export function plain(x) { return x + 1; }",
    "function ready(at) { return at + 3; }", // `at` becomes a tick local through the call below; the function is tick-returning
    "export function step(world) {",
    "  const now = world.tick;", // T1 property read; `now` a derived local
    "  const later = now * 2;", // T2 binding
    "  const due = ready(later);", // T2 parameter + tick-returning call
    "  if (due > 10) world.flag = true;", // the branch reads `due`
    "  world.stamp = now;", // a store under a non-tick name
    "  world.queue.schedule(now);", // a member call the scan cannot follow
    "  const free = plain(world.speed);", // no tick: nothing
    "  return free;",
    "}",
  ].join("\n"));
  const result = tickReadSites({ files: [file] });
  const names = result.sites.map(site => `${site.scope}:${site.name}`);
  for (const expected of ["step:tick", "step:now", "step:later", "step:due", "ready:at"]) assert.ok(names.includes(expected), `${expected} in ${names}`);
  assert.ok(!names.some(name => /free|speed|plain:x/.test(name)), names.join(","));
  assert.deepEqual(result.stores.map(row => row.property), ["stamp"]);
  assert.deepEqual(result.unresolved.map(row => row.callee), ["schedule"]);
  // the same fixture against the engine inventory: every one of its sites is uninventoried
  assert.ok(result.sites.every(site => !TICK_INVENTORY.some(entry => entry.id === site.key)));
});

// --- inertness: corpus scenes are inert; one must-not-apply counterexample per class ------------------------------------------------------------------------------
const startOf = (row, step = 1) => {
  let checkpoint = null;
  playPlan(row, new Map(), { steps: step + 1, onStep: (at, state) => { if (at === step) checkpoint = state.world.checkpointExactFlow(); } });
  return { json: sceneOf(row).json, checkpoint };
};
const base = startOf(corpusScenes({ tier: "full", raw: true }).find(row => row.id === "c-aq6/exclusive/hold14/bf25"));
const closure = { ids: new Set(), lanes: new Set() };
const edit = (change, { horizon = Infinity, json = structuredClone(base.json), checkpoint = structuredClone(base.checkpoint) } = {}) => {
  change(json, checkpoint);
  const result = tickInventoryInert({ json, checkpoint }, closure, horizon);
  const classes = new Set(result.failing.map(id => TICK_INVENTORY.find(entry => entry.id === id)?.class));
  return { ...result, classes };
};

test("tick inventory inertness: the corpus scenes (exact checkpoint at a step start) are inert for held_rest", t => {
  const rows = corpusScenes({ tier: "core", raw: true });
  const families = new Map();
  for (const row of rows) if (!families.has(row.family)) families.set(row.family, row);
  for (const row of [...families.values()]) {
    const result = tickInventoryInert(startOf(row), closure, Infinity);
    assert.deepEqual(result.rules, [], `${row.id}: ${result.rules}`);
    assert.equal(result.inert, true, row.id);
  }
  t.diagnostic(`families checked: ${[...families.keys()].join(", ")}`);
  assert.ok(base.checkpoint.tick >= 1);
  assert.equal(edit(() => {}).inert, true);
});

test("tick inventory counterexamples: a pending signal transition, a timer expiring, a scheduled demand spawn, a scheduled scene action and an age-keyed lock each make it NOT inert", () => {
  const t = base.checkpoint.tick;
  // signal plan: a signal group with an interval boundary ahead
  const signal = edit(json => { json.map.signal_groups = [{ id: "g" }]; json.signalIntervals = [{ signal_group_id: "g", state: "red", tick: t + 3 }]; });
  assert.equal(signal.inert, false);
  assert.ok(signal.rules.includes("signals") && signal.rules.includes("control-schedule"), signal.rules.join(","));
  assert.ok(signal.classes.has(TICK_CLASSES.SIGNAL));
  // steady signals (integration round 2, steadySignals): one interval over the whole window and no edge in it are inert; a fault, a red-entry behaviour or an
  // interval that ends inside the run are not
  const steadyRows = json => [{ signal_group_id: "g", state: "red", tick: 0, until_tick: json.manifest.duration_ticks + 1 }];
  const steady = edit(json => { json.map.signal_groups = [{ id: "g" }]; json.signalIntervals = steadyRows(json); });
  assert.deepEqual([steady.inert, steady.rules], [true, []]);
  assert.ok(edit(json => { json.map.signal_groups = [{ id: "g" }]; json.signalIntervals = steadyRows(json); json.signalFaults = [{}]; }).rules.includes("signals"));
  assert.ok(edit(json => { json.map.signal_groups = [{ id: "g" }]; json.signalIntervals = steadyRows(json); json.manifest.closed_loop.red_entry_behavior = {}; }).rules.includes("signals"));
  assert.ok(edit(json => { json.map.signal_groups = [{ id: "g" }]; json.signalIntervals = [{ ...steadyRows(json)[0], until_tick: json.manifest.duration_ticks }]; }).rules.includes("control-schedule"));
  assert.equal(edit(json => { json.map.signal_groups = [{ id: "g" }]; json.signalIntervals = [{ ...steadyRows(json)[0], until_tick: t + 9 }]; }, { horizon: 5 }).inert, true,
    "an edge past a finite horizon");
  // absolute-tick timer: a lane closure that expires inside the hold (controls.at(tick) changes); a closure already over, or one ending past a finite horizon, is inert
  const expiring = edit(json => { json.closures = [{ lane_id: "out", tick: t - 10, until_tick: t + 5 }]; });
  assert.equal(expiring.inert, false);
  assert.ok(expiring.rules.includes("control-schedule"));
  assert.equal(edit(json => { json.closures = [{ lane_id: "out", tick: t - 10, until_tick: t - 1 }]; }).inert, true);
  assert.equal(edit(json => { json.closures = [{ lane_id: "out", tick: t - 10, until_tick: t + 20 }]; }, { horizon: 5 }).inert, true);
  const timer = edit(json => { json.driver_response = { reaction_ticks: 4 }; });
  assert.deepEqual([timer.inert, timer.rules], [false, ["driver-response"]]);
  assert.ok(timer.classes.has(TICK_CLASSES.TIMER));
  // scheduled demand: an arrival scheduled after the step start, or a pending request; an arrival already past is inert
  const spawn = edit(json => { json.arrivals = [{ id: "late", tick: t + 7 }]; });
  assert.deepEqual([spawn.inert, spawn.rules], [false, ["demand"]]);
  assert.ok(spawn.classes.has(TICK_CLASSES.DEMAND));
  assert.equal(edit(json => { json.arrivals = [{ id: "early", tick: t - 1 }]; }).inert, true);
  assert.equal(edit(json => { json.arrivals = [{ id: "late", tick: t + 7 }]; }, { horizon: 3 }).inert, true);
  assert.equal(edit((json, checkpoint) => { checkpoint.pending = [{ id: "p" }]; }).rules.includes("demand"), true);
  // scheduled scene action or incident: a roadside stop with a clear tick, a recorded road incident, an emergency response
  const roadside = edit(json => { json.map.roadside_stops = [{ id: "stop" }]; });
  assert.equal(roadside.inert, false);
  assert.ok(roadside.rules.includes("roadside") && roadside.rules.includes("physics"));
  assert.ok(roadside.classes.has(TICK_CLASSES.SCENE));
  assert.ok(edit((json, checkpoint) => { checkpoint.road_incidents = [{ id: "i" }]; }).rules.includes("incidents"));
  assert.ok(edit(json => { json.emergency_response = {}; }).rules.includes("emergency"));
  // age-keyed lock: a stop control (first-full-stop heads), a single-lane section (last clear tick), a lane-change cooldown
  const lock = edit(json => { json.map.stop_controls = [{ id: "s" }]; });
  assert.equal(lock.inert, false);
  assert.ok(lock.rules.includes("stop-controls"));
  assert.ok(lock.classes.has(TICK_CLASSES.AGE));
  assert.ok(edit(json => { json.map.single_lane_sections = [{ id: "x" }]; }).rules.includes("single-lane"));
  assert.ok(edit(json => { json.map.lane_change_zones = [{ id: "z" }]; }).rules.includes("lane-change"));
  // tick-keyed RNG: range sensors (radar draws keyed by sensor and tick)
  const rng = edit(json => { json.range_sensors = {}; });
  assert.ok(rng.rules.includes("sensors-rng") && rng.classes.has(TICK_CLASSES.RNG));
  // the failing list names the entries of the failing rules, and only those
  for (const result of [signal, expiring, timer, spawn, roadside, lock, rng]) {
    const expected = result.rules.flatMap(rule => TICK_SITE_RULES[rule]);
    assert.deepEqual(result.failing.toSorted(), expected.toSorted());
  }
});
