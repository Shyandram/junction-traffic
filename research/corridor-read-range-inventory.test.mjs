// The read-range inventory d_read of C-MZ1 and its lint (spec 2026-12-02 rev 5.6, 4.2 held_rest condition 2, rev 5.5 dependency closure; A16 (i) 6). The lint
// scans corridor-world.mjs and every module it imports for range names in spatial queries (R1 + R2) and fails on an uninventoried or a stale (module, name).
// Research code: no engine change.
import assert from "node:assert/strict";
import test from "node:test";

import { engineModules, readSource, registerSource } from "./engine-source-scan.mjs";
import { READ_RANGE_NAMES } from "./corridor-read-range-inventory-sites.mjs";
import { CONTACT_READ_M, READ_RANGE_FEATURES, READ_RANGE_INVENTORY, READ_RANGE_RULES, dRead, readRangeNames } from "./corridor-read-range-inventory.mjs";
import { corpusScenes } from "./corridor-merge-corpus.mjs";
import { sceneOf } from "./corridor-merge-lookahead.mjs";

const show = list => list.slice(0, 20).join("\n") + (list.length > 20 ? `\n... ${list.length - 20} more` : "");

test("read-range lint: every range name in a spatial query of the engine (R1 + R2) is inventoried, and no entry is stale", () => {
  const found = readRangeNames();
  const keys = new Set(found.map(row => row.key));
  const inventoried = Object.values(READ_RANGE_NAMES).flat();
  assert.equal(new Set(inventoried).size, inventoried.length, "each (module, name) under exactly one rule");
  const missing = found.filter(row => !inventoried.includes(row.key)).map(row => `${row.key} (lines ${row.lines.slice(0, 5).join(", ")})`);
  assert.equal(missing.length, 0, `uninventoried range names:\n${show(missing)}`);
  assert.deepEqual(inventoried.filter(key => !keys.has(key)), [], "stale read-range entries");
  assert.ok(found.every(row => engineModules().includes(row.file)));
  assert.equal(READ_RANGE_INVENTORY.length, found.length);
});

test("read-range rules: each names a channel; planar rules a present feature test and a maximum; every rule but the contact term is used", () => {
  for (const rule of Object.keys(READ_RANGE_NAMES)) assert.ok(Object.hasOwn(READ_RANGE_RULES, rule), `unknown rule ${rule}`);
  for (const [rule, definition] of Object.entries(READ_RANGE_RULES)) {
    assert.ok(["route", "planar", "none"].includes(definition.channel), rule);
    assert.ok(definition.source.length > 5 && definition.why.length > 10, rule);
    if (definition.channel === "planar") {
      assert.equal(typeof READ_RANGE_FEATURES[definition.feature], "function", `${rule}: feature ${definition.feature}`);
      assert.equal(typeof definition.max, "function", rule);
    }
    if (rule !== "contact") assert.ok(READ_RANGE_NAMES[rule]?.length > 0, `rule ${rule} has no entry`);
  }
  // the modules of the core (route) rules hold no planar name: the planar reads are in feature modules only
  const coreFiles = new Set(READ_RANGE_INVENTORY.filter(entry => entry.channel === "route" && entry.file !== "research/corridor-world.mjs").map(entry => entry.file));
  for (const entry of READ_RANGE_INVENTORY) if (coreFiles.has(entry.file)) assert.notEqual(entry.channel, "planar", entry.id);
});

test("read-range contact term: CONTACT_READ_M bounds the overlap tolerances of the core modules", () => {
  const constant = (file, name) => Number(new RegExp(`(?:^|\\n)\\s*(?:export )?const ${name} = ([0-9.e+-]+)`).exec(readSource(file))?.[1]);
  for (const [file, name] of [["research/corridor-world.mjs", "TOLERANCE"], ["research/corridor-merge-guard.mjs", "WAITING_RIVAL_DISTANCE_M"]]) assert.ok(Number.isFinite(constant(file, name)), `${file} ${name}`);
  assert.ok(constant("research/corridor-world.mjs", "TOLERANCE") <= CONTACT_READ_M);
  // the merge guard's rival distances are route reads (READ_RANGE_RULES["merge-guard"].source quotes them): the quoted values are the code's
  assert.equal(constant("research/corridor-merge-guard.mjs", "WAITING_RIVAL_DISTANCE_M"), 3);
  assert.equal(constant("research/corridor-merge-guard.mjs", "TURN_HISTORY_DISTANCE_M"), 80);
});

test("read-range lint detection rule on a planted module: unit-suffixed and lexicon names in comparisons and Math.min/max are found, others are not", () => {
  const file = "research/__read-range-fixture__.mjs";
  registerSource(file, [
    "const SEARCH_M = 40;",
    "export function scan(bodies, me, config) {",
    "  const near = bodies.filter(other => Math.abs(other.s - me.s) <= SEARCH_M);", // R1 (_M) + R2 (<=)
    "  const sightDistance = config.sight;", // no comparison: not a query
    "  const span = Math.min(config.lookahead_m, 100);", // R1 (_m) + R2 (Math.min)
    "  if (near.length > 0 && me.gap < config.limit) return span;", // gap: R1 lexicon; limit: outside the lexicon (documented)
    "  return sightDistance;",
    "}",
  ].join("\n"));
  const names = readRangeNames([file]).map(row => row.name);
  assert.deepEqual(names.toSorted(), ["SEARCH_M", "gap", "lookahead_m"]);
});

test("d_read: the corpus scenes have only the contact term; each planar feature raises it; route features do not", () => {
  const rows = corpusScenes({ tier: "core", raw: true });
  const seen = new Set();
  for (const row of rows) {
    if (seen.has(row.family)) continue;
    seen.add(row.family);
    const { d_read, terms } = dRead(sceneOf(row).json, { active: [] });
    assert.deepEqual([d_read, terms.map(term => term.rule)], [CONTACT_READ_M, ["contact"]], row.id);
  }
  const base = sceneOf(rows[0]).json;
  const withMap = change => ({ ...base, map: { ...base.map, ...change } });
  assert.equal(dRead({ ...base, range_sensors: { sensors: [{ id: "s", range_m: 120 }] } }, {}).d_read, 120);
  assert.equal(dRead({ ...base, driver_visibility: { observers: [{ id: "o", range_m: 75 }] } }, {}).d_read, 75);
  for (const change of [{ path_conflicts: [{}] }, { lane_change_zones: [{}] }, { crosswalks: [{}] }, { single_lane_sections: [{}] }, { stop_controls: [{}] },
    { signal_groups: [{}] }, { roadside_stops: [{}] }, { waiting_areas: [{}] }, { lanes: [...base.map.lanes, { id: "f", filtering: {} }] }]) {
    assert.equal(dRead(withMap(change), {}).d_read, Infinity, JSON.stringify(change));
  }
  assert.equal(dRead(base, { road_incidents: [{}] }).d_read, Infinity, "a recorded incident");
  assert.equal(dRead(base, null).d_read, Infinity, "no exact checkpoint: physical actors cannot be ruled out");
  // route-only features (merge zones, transit) leave d_read at the contact term
  assert.equal(dRead(withMap({ merge_zones: base.map.merge_zones ?? [] }), {}).d_read, CONTACT_READ_M);
});
