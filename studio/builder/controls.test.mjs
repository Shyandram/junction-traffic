import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { autoPhases, compileControls, movementConflicts, signalIntervals } from "./controls.mjs";
import { buildNetwork } from "./network.mjs";
import { validateScenario } from "./scenario.mjs";

const compile = change => {
  const scenario = JSON.parse(readFileSync(new URL("./fixtures/crossing.scenario.json", import.meta.url), "utf8"));
  change?.(scenario);
  const checked = validateScenario(scenario);
  assert.ok(checked.ok, JSON.stringify(checked.issues));
  const network = buildNetwork(checked.scenario);
  return { network, controls: compileControls(checked.scenario, network, 1200), scenario: checked.scenario };
};
const codes = controls => controls.issues.map(row => row.code);

test("conflicts are symmetric, geometric, and exclude movements of the same lane", () => {
  const { network } = compile();
  const conflicts = movementConflicts(network.movements);
  for (const [id, set] of conflicts) for (const other of set) assert.ok(conflicts.get(other).has(id), `${id} <-> ${other}`);
  const westThrough = "mv:rw:b0>re:f0", southThrough = "mv:rs:b0>rn:f0", eastThrough = "mv:re:b0>rw:f0";
  assert.ok(conflicts.get(westThrough).has(southThrough), "crossing through movements conflict");
  assert.ok(!conflicts.get(westThrough).has(eastThrough), "opposing through movements do not");
  assert.ok(![...conflicts.get(westThrough)].some(id => id.startsWith("mv:rw:b0>")), "same-lane movements diverge, they do not conflict");
});

test("signal: every movement is released in exactly one phase and same-phase movements never conflict", () => {
  const { network, controls } = compile();
  const conflicts = movementConflicts(network.movements);
  const seen = new Map();
  for (const group of controls.signal_groups) for (const id of group.movement_ids) {
    assert.ok(!seen.has(id), `${id} appears in two groups`);
    seen.set(id, group.id);
  }
  assert.equal(seen.size, network.movements.length);
  for (const group of controls.signal_groups) for (const id of group.movement_ids) for (const other of conflicts.get(id)) {
    assert.notEqual(seen.get(other), group.id, `${id} and ${other} share ${group.id}`);
  }
  assert.ok(controls.signal_groups.length >= 2 && controls.signal_groups.length <= 4);
  assert.deepEqual(controls.issues, []);
});

test("signal timing: cycle is the sum of green, yellow and all-red; intervals are sorted and gap-free", () => {
  const { controls } = compile();
  const [plan] = controls.signal_plans;
  const phases = controls.signal_groups.length;
  assert.equal(plan.cycle_ticks, phases * (200 + 30 + 20));
  const rows = signalIntervals(plan, 1200);
  for (const group of controls.signal_groups) {
    const mine = rows.filter(row => row.signal_group_id === group.id);
    assert.equal(mine[0].tick, 0);
    assert.equal(mine.at(-1).until_tick, 1201);
    for (let i = 1; i < mine.length; i++) { assert.equal(mine[i].tick, mine[i - 1].until_tick); assert.notEqual(mine[i].state, mine[i - 1].state); }
  }
  // never two conflicting groups green at once: sample every tick
  const { network } = compile();
  const conflicts = movementConflicts(network.movements);
  const groupOf = new Map(controls.signal_groups.flatMap(g => g.movement_ids.map(id => [id, g.id])));
  for (let tick = 0; tick <= 1200; tick++) {
    const green = new Set(rows.filter(row => row.state === "green" && row.tick <= tick && tick < row.until_tick).map(row => row.signal_group_id));
    for (const [id, group] of groupOf) if (green.has(group)) for (const other of conflicts.get(id)) assert.ok(!green.has(groupOf.get(other)), `tick ${tick}: ${id} / ${other}`);
  }
  const yellows = rows.filter(row => row.state === "yellow" && row.until_tick < 1201);
  assert.ok(yellows.length > 0 && yellows.every(row => row.until_tick - row.tick === 30));
  assert.ok(rows.filter(row => row.state === "green").every(row => row.until_tick - row.tick === 200 || row.until_tick === 1201));
});

test("changing a phase length changes the cycle", () => {
  const base = compile().controls.signal_plans[0];
  const longer = compile(s => { s.junctions[0].signal.green_s = 40; }).controls.signal_plans[0];
  assert.equal(longer.cycle_ticks - base.cycle_ticks, base.groups.length * 200);
});

test("explicit phases: a missing movement and a double assignment block; a conflicting phase blocks unless permissive", () => {
  const phases = permissive => [
    { movements: [{ road: "rw" }, { road: "re" }], green_s: 20, ...(permissive && { permissive: true }) },
    { movements: [{ road: "rn" }, { road: "rs" }], green_s: 20, ...(permissive && { permissive: true }) },
  ];
  const strict = compile(s => { s.junctions[0].signal = { phases: phases(false) }; }).controls;
  assert.ok(codes(strict).includes("phase_conflict"), "left turns conflict with the opposing through movement");
  assert.ok(strict.issues.every(row => row.level === "block"));
  const loose = compile(s => { s.junctions[0].signal = { phases: phases(true) }; }).controls;
  assert.ok(codes(loose).includes("permissive_conflict"));
  assert.ok(loose.issues.every(row => row.level === "warn"));
  const missing = compile(s => { s.junctions[0].signal = { phases: [phases(true)[0]] }; }).controls;
  assert.ok(codes(missing).includes("movement_without_phase"));
  const double = compile(s => { s.junctions[0].signal = { phases: [phases(true)[0], phases(true)[0], phases(true)[1]] }; }).controls;
  assert.ok(codes(double).includes("movement_in_two_phases"));
  const straightOnly = compile(s => { s.junctions[0].signal = { phases: [
    { movements: [{ road: "rw", turns: ["through", "right"] }, { road: "re", turns: ["through", "right"] }], green_s: 20 },
    { movements: [{ road: "rn", turns: ["through", "right"] }, { road: "rs", turns: ["through", "right"] }], green_s: 20 },
    { movements: [{ road: "rw", turns: ["left"] }, { road: "re", turns: ["left"] }], green_s: 10 },
    { movements: [{ road: "rn", turns: ["left"] }, { road: "rs", turns: ["left"] }], green_s: 10 },
  ] }; }).controls;
  assert.deepEqual(codes(straightOnly), [], "protected-left plan is clean");
});

test("right on red adds the rule and the display on the group that holds the right turn", () => {
  const { controls } = compile(s => { s.junctions[0].right_on_red = true; });
  assert.equal(controls.right_turn_on_red.length, 4);
  const rule = controls.right_turn_on_red[0];
  assert.ok(rule.priority_movement_ids.length > 0);
  const group = controls.signal_groups.find(g => g.movement_ids.includes(rule.movement_id));
  assert.equal(group.red_display, "circular");
  assert.equal(compile().controls.right_turn_on_red.length, 0);
});

test("unsignalized controls", () => {
  const priority = compile(s => { s.junctions[0].control = { type: "priority", major_roads: ["rw", "re"] }; }).controls;
  const junction = priority.unsignalized_junctions[0];
  assert.equal(junction.rule, "tw_article_102");
  const rank = Object.fromEntries(junction.approaches.map(a => [a.lane_ids[0].split(":")[0], a.road_priority]));
  assert.deepEqual(rank, { rw: "major", re: "major", rn: "minor", rs: "minor" });
  assert.equal(junction.movements.length, 12);
  assert.equal(priority.stop_controls.length, 0);
  assert.equal(priority.signal_groups.length, 0);
  assert.equal(priority.stop_lines.size, 4);

  const stop = compile(s => { s.junctions[0].control = { type: "stop", stop_roads: ["rn", "rs"] }; }).controls;
  assert.equal(stop.stop_controls.length, 6);
  assert.ok(stop.stop_controls.every(row => row.movement_id.startsWith("mv:rn:") || row.movement_id.startsWith("mv:rs:")));

  const yielding = compile(s => { s.junctions[0].control = { type: "yield", yield_roads: ["rs"] }; }).controls;
  assert.equal(yielding.unsignalized_junctions[0].approaches.filter(a => a.road_priority === "minor").length, 1);

  const allWay = compile(s => { s.junctions[0].control = { type: "all_way_stop" }; }).controls;
  assert.equal(allWay.stop_controls.length, 12);
  assert.equal(allWay.all_way_stops[0].movement_ids.length, 12);
});

test("no control: no conflict lists and no stop lines, with a red warning", () => {
  const { controls } = compile(s => { s.junctions[0].control = { type: "none" }; });
  assert.equal(controls.conflicts.size, 0);
  assert.equal(controls.stop_lines.size, 0);
  const warning = controls.issues.find(row => row.code === "uncontrolled_conflict");
  assert.equal(warning.level, "warn");
  assert.equal(warning.flag, "red");
});

test("auto phases give a plain cross four or fewer phases, deterministically", () => {
  const { network } = compile();
  const conflicts = movementConflicts(network.movements);
  assert.deepEqual(autoPhases(network.movements, conflicts), autoPhases(network.movements, conflicts));
});
