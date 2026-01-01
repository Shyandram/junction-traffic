// v0.5 T5/T8/T11 (with the D-b controller decision): research/v05/interchange-run.mjs and the template rule entrance_gap_policy (register W-09).
// JS only, no core binary needed: the run tests are in research/corridor-native-freeway-interchange-v05.test.mjs.
import assert from "node:assert/strict";
import test from "node:test";

import { resolveFreewayRules } from "../freeway-rules.mjs";
import { buildFreewayTemplate, freewayScenario } from "../freeway-template.mjs";
import { buildInterchangeScenario } from "../v04/interchange-run.mjs";
import { INTERCHANGE_RUN_TYPES_V05, buildInterchangeScenarioV05, configOf } from "./interchange-run.mjs";

const V = 100 / 3.6;
const MAIN = { design_speed_kph: 100, lanes: 2, length_m: 2000, road_kind: "freeway", setting: "rural", speed_limit_mps: V };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const EXIT = { kind: "exit_parallel", id: "x1", side: "right", at_m: 1500, ...RAMP };
const ENTRANCE = { kind: "entrance_parallel", id: "e1", side: "right", at_m: 300, ramp_lanes: 1, ...RAMP };
const BLOCK = { version: "g12-v1" };
const params = { mainline: MAIN, elements: [EXIT, ENTRANCE], vehicle_types: ["car"] };
const rows = (rules, closed_loop) => freewayScenario(buildFreewayTemplate(params, { acceleration_lane: "dead-end", ...rules }), { arrivals: [], duration_ticks: 10, seed: 1, closed_loop });

test("v05 the interchange run set is the eight types the v0.4 runner does not cover", () => {
  assert.deepEqual([...INTERCHANGE_RUN_TYPES_V05], ["ddi", "spui", "double_c", "basketweave", "cloverleaf_cd", "stack", "turbine", "directional_y"]);
});

test("v05 entrance_gap_policy is an optional, validated rule with no default entry", () => {
  assert.equal(Object.hasOwn(resolveFreewayRules({}), "entrance_gap_policy"), false, "no default entry: the six-key default object is unchanged");
  assert.equal(resolveFreewayRules({ entrance_gap_policy: "relative-braking-v1" }).entrance_gap_policy, "relative-braking-v1");
  assert.equal(resolveFreewayRules({ entrance_gap_policy: "off" }).entrance_gap_policy, "off");
  assert.throws(() => resolveFreewayRules({ entrance_gap_policy: true }), /Invalid entrance_gap_policy: true; expected one of off, relative-braking-v1/);
  assert.throws(() => resolveFreewayRules({ entrance_gap_policy: "fixed" }), /Invalid entrance_gap_policy/);
});

test("v05 entrance_gap_policy puts the existing zone gap policy on entrance required zones only, and leaves exit zones to exit_gap_policy", () => {
  const on = rows({ entrance_gap_policy: "relative-braking-v1" }, { freeway: BLOCK }).map.lane_change_zones;
  const entrance = on.filter(z => /^req-e1/.test(z.id)), others = on.filter(z => !/^req-e1/.test(z.id));
  assert(entrance.length >= 1, "the dead-end entrance has a required zone");
  for (const z of entrance) assert.equal(z.gap_policy, "relative-braking-v1", z.id);
  assert(others.length >= 2, "the exit has required zones");
  for (const z of others) assert.equal(Object.hasOwn(z, "gap_policy"), false, `${z.id}: exit zones keep the fixed rule unless exit_gap_policy is on`);
  const both = rows({ entrance_gap_policy: "relative-braking-v1", exit_gap_policy: "relative-braking-v1" }, { freeway: BLOCK }).map.lane_change_zones;
  for (const z of both) assert.equal(z.gap_policy, "relative-braking-v1", z.id);
});

test("v05 entrance_gap_policy off or absent leaves the scenario byte-identical, and it is refused without a closed_loop.freeway block", () => {
  const base = JSON.stringify(rows({}, { freeway: BLOCK }));
  assert.equal(JSON.stringify(rows({ entrance_gap_policy: "off" }, { freeway: BLOCK })), base);
  assert.throws(() => rows({ entrance_gap_policy: "relative-braking-v1" }, {}), /entrance_gap_policy relative-braking-v1 needs a closed_loop\.freeway block/);
  rows({ entrance_gap_policy: "off" }, {}); // off needs no block, like exit_gap_policy off
});

test("v05 the recommended configuration is rec, and rec + entrance adds only the one rule", () => {
  assert.deepEqual(configOf("rec"), { missed_exit: "exit-zones", exit_lc: "room+gap", entrance_gap: false });
  assert.deepEqual(configOf("rec+entrance"), { missed_exit: "exit-zones", exit_lc: "room+gap", entrance_gap: true });
  assert.throws(() => configOf("tuned"), /unknown configuration/);
});

test("v05 buildInterchangeScenarioV05 without the entrance rule equals the v0.4 builder, for all eight types", () => {
  for (const type of INTERCHANGE_RUN_TYPES_V05) {
    const a = buildInterchangeScenarioV05({ type, seed: 1, ...configOf("rec") });
    const b = buildInterchangeScenario({ type, seed: 1, missed_exit: "exit-zones", exit_lc: "room+gap" });
    assert.equal(JSON.stringify(a.scenario), JSON.stringify(b.scenario), type);
  }
});

test("v05 the entrance rule changes only gap_policy on entrance zones of the built interchange", () => {
  for (const type of INTERCHANGE_RUN_TYPES_V05) {
    const a = buildInterchangeScenarioV05({ type, seed: 1, ...configOf("rec") }).scenario;
    const b = buildInterchangeScenarioV05({ type, seed: 1, ...configOf("rec+entrance") }).scenario;
    const strip = scenario => JSON.stringify({ ...scenario, map: { ...scenario.map, lane_change_zones: scenario.map.lane_change_zones.map(({ gap_policy, ...z }) => z) } });
    assert.equal(strip(a), strip(b), `${type}: only gap_policy differs`);
    const changed = b.map.lane_change_zones.filter((z, i) => z.gap_policy !== a.map.lane_change_zones[i].gap_policy);
    assert(changed.length > 0, `${type}: at least one entrance zone gets the policy`);
    for (const z of changed) assert.equal(z.gap_policy, "relative-braking-v1");
  }
});

test("v05 gateRow names a failing gate and its stall mechanism instead of hiding it", async () => {
  const { evaluateGates } = await import("../v04/interchange-gates.mjs");
  const { gateRow } = await import("./interchange-run.mjs");
  const agent = (x) => ({ id: "a", type: "car", lane_id: "L0", s_m: x, position_m: [x, 0, 0], speed_mps: 0, wait_reason: "required_lane_change" });
  const frames = Array.from({ length: 700 }, (_, i) => ({ tick: i + 1, agents: [agent(5)] }));
  const run = { type: "double_c", seed: 3, config: "rec", exit_code: 0, end_reason: "duration_reached", step_s: 0.1, hash: "h", repeat_hash: "h", admitted: 1, pending_final: 0, frames,
    events: [{ tick: 1, type: "spawn", agent_id: "a", agent_type: "car" }], lanes: [{ id: "L0", speed_limit_mps: 20, allowed_types: ["car"] }], arrivals: [{ id: "a", missed_exit_end_lane_id: "L0" }], through_lane_ids: ["L0"] };
  const row = gateRow(run, evaluateGates(run, { through_lane_ids: run.through_lane_ids }));
  assert.equal(row.gates.A4, false);
  assert.equal(row.gates.A1, true);
  assert.deepEqual(row.stalls.map(s => [s.lane_id, s.wait_reason]), [["L0", "required_lane_change"]]);
  assert.ok(row.stalls[0].seconds > 60);
  assert.equal(row.exit_bound, 1);
  assert.equal(row.exits_taken, 1);
});
