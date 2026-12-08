import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { FD_K400 } from "./ctm-analytic.mjs";

const here = (name) => new URL(`./${name}`, import.meta.url);
const bytes = (name) => readFileSync(here(name));
const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");
const tolerances = JSON.parse(bytes("tolerances.json"));
const lock = JSON.parse(bytes("tolerance-lock.json"));
const register = readFileSync(new URL("../../docs/superpowers/research/2026-12-11-v08-rules-register.md", import.meta.url), "utf8");

test("v08 tolerances: the lock holds the sha256 of tolerances.json and of the two data files", () => {
  assert.equal(lock.file, "research/v08/tolerances.json");
  assert.equal(lock.sha256, sha256(bytes("tolerances.json")));
  for (const [name, hash] of Object.entries(lock.also_locked)) assert.equal(hash, sha256(bytes(name)), name);
  assert.deepEqual(Object.keys(lock.also_locked).sort(), ["meso-scenario-catalog.json", "node-examples.json"]);
});

test("v08 tolerances: every group names a register row that exists in the register, and the plan's keys are all present", () => {
  const groups = Object.entries(tolerances).filter(([, value]) => value !== null && typeof value === "object" && !Array.isArray(value));
  for (const [name, group] of groups) {
    assert.match(group.row, /^K-\d+[ab]?$/, name);
    assert.ok(register.includes(`K-${group.row.slice(2)}`) || register.includes(group.row), `${name}: ${group.row} is not in the register`);
  }
  for (const key of ["parity", "sumo_meso_ltm", "non_vacuous", "hole_return", "queue_tail", "ctm_shock", "ctm_fan", "node", "handoff", "coupling"]) assert.ok(key in tolerances, key);
  for (const key of ["density_mae_over_kj", "time_s", "unmatched", "completed_fraction", "travel_time_rel"]) assert.equal(typeof tolerances.sumo_meso_ltm[key], "number", key);
  assert.deepEqual(Object.keys(tolerances.queue_tail).filter((k) => ["rel_tol", "discharge_rel_tol", "min_sections"].includes(k)).sort(), ["discharge_rel_tol", "min_sections", "rel_tol"]);
  for (const key of ["target_valid", "confirm_valid_strict", "rear_held_ticks_max", "confirm_seeds", "adopt_margin_front", "adopt_margin_bcap"]) assert.ok(key in tolerances.coupling, key);
  for (const key of ["no_queue_density", "wave_rel_tol", "neg_control_capacity", "bottleneck_capacity"]) assert.ok(key in tolerances.handoff, key);
  for (const key of ["tol", "random_nodes", "seed"]) assert.ok(key in tolerances.node, key);
});

test("v08 tolerances: the derived numbers agree with the registered FD and the test seeds stay in the dev range", () => {
  assert.ok(Math.abs(tolerances.road_field.k_j_veh_per_m_lane - FD_K400.k_j_veh_per_m_lane) < 1e-15);
  const { sumo_map: map, coupling } = tolerances;
  assert.ok(Math.abs(map.tauff_s - (1 / FD_K400.capacity_veh_per_s_lane - map.vtype_length_m / FD_K400.v_f_mps)) < 1e-9);
  assert.ok(Math.abs(map.taujj_s - 7.5 / FD_K400.w_mps) < 1e-12);
  assert.equal(map.sink_free_traversal_s, map.sink_length_m / map.edge_speed_mps);
  const seeds = [...coupling.confirm_seeds, ...coupling.sample_seeds, ...coupling.bcap_seeds];
  assert.ok(seeds.every((s) => Number.isInteger(s) && s >= 1 && s <= coupling.dev_seed_max));
  assert.equal(coupling.test_seed_min, 1000001);
  assert.ok(coupling.sample_seeds.every((s) => !coupling.confirm_seeds.includes(s)));
  assert.equal(coupling.samples, coupling.sample_seeds.length * coupling.distances_km.length);
  assert.equal(coupling.bcap_runs, coupling.bcap_seeds.length * coupling.distances_km.length);
});
