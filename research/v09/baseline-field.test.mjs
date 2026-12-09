import assert from "node:assert/strict";
import test from "node:test";

import { cycleStructure } from "./a01-feasibility.mjs";
import { createEventTally, median } from "./baseline-field.mjs";

test("v09 baseline-field tallies the collision-related events and the light of red_overrun", () => {
  const tally = createEventTally();
  for (const event of [{ type: "tolerated_touch", counts_as_collision: false }, { type: "queue_overrun", counts_as_collision: true },
    { type: "red_overrun", light: "yellow", counts_as_collision: false }, { type: "red_overrun", light: "red" }, { type: "red_overrun" },
    { type: "downstream_queue_overrun", counts_as_collision: false }, { type: "safety_brake" }, { type: "contact" }]) tally.add(event);
  const result = tally.result();
  assert.equal(result.tolerated_touch, 1);
  assert.equal(result.queue_overrun, 1);
  assert.equal(result.red_overrun, 3);
  assert.deepEqual(result.red_overrun_by_light, { yellow: 1, red: 1, none: 1 });
  assert.equal(result.all_overrun_events, 5);
  assert.equal(result.overrun_counts_as_collision, 1);
  assert.equal(result.contact, 1);
  assert.equal(result.safety_brake, 1);
});

test("v09 baseline-field median ignores non-finite values", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, null, 2, NaN]), 2);
  assert.equal(median([]), null);
});

test("v09 a01-feasibility counts complete cycles from green onsets and ignores zero-length markers", () => {
  const text = ["Timestep,Duration,AL,AT", "0,10,g,g", "10,3,y,y", "13,0,r,r", "13,27,r,r", "40,10,g,g", "50,3,y,y", "53,27,r,r", "80,10,g,g", "90,0,y,y"].join("\n");
  const result = cycleStructure(text);
  assert.equal(result.by_column.AT.green_onsets, 3);
  assert.equal(result.by_column.AT.complete_cycles, 2);
  assert.equal(result.by_column.AT.cycle_s_min, 40);
  assert.equal(result.duration_s, 90);
});

test("v09 budget follows K-503: N = min(1500, floor(8 h / t / 3)) and the 40 x D floor", async () => {
  const { evaluationsPerRestart, floorDecision } = await import("./budget.mjs");
  assert.equal(evaluationsPerRestart(1), 1500);
  assert.equal(evaluationsPerRestart(256), 37);
  assert.equal(evaluationsPerRestart(9600), 1);
  assert.throws(() => evaluationsPerRestart(0));
  assert.deepEqual(floorDecision(37, 8), { d: 8, floor: 320, n: 37, runs_de: false, max_supported_dimension: 0 });
  assert.equal(floorDecision(480, 12).runs_de, true);
  assert.equal(floorDecision(479, 12).runs_de, false);
});

test("v09 T7 results match the sha256 locked in the rules register", async () => {
  const { createHash } = await import("node:crypto");
  const { readFileSync } = await import("node:fs");
  const { dirname, join, resolve } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const register = readFileSync(join(root, "docs/superpowers/research/2026-12-09-v09-rules-register.md"), "utf8");
  for (const name of ["baseline-field-amit", "baseline-field-ankeng", "a01-feasibility", "budget"]) {
    const digest = createHash("sha256").update(readFileSync(join(root, "research/v09/results", `${name}.json`))).digest("hex");
    assert.ok(register.includes(`\`${name}.json\` \`${digest}\``), `${name}.json is not locked in the register`);
  }
});

test("v09 T7 budget numbers agree with the measured times", async () => {
  const { readFileSync } = await import("node:fs");
  const { dirname, join, resolve } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { evaluationsPerRestart } = await import("./budget.mjs");
  const dir = join(resolve(dirname(fileURLToPath(import.meta.url))), "results");
  const budget = JSON.parse(readFileSync(join(dir, "budget.json"), "utf8"));
  const locked = budget.readings[0];
  assert.equal(evaluationsPerRestart(locked.t_eval_s), locked.n_per_restart);
  assert.equal(locked.n_per_restart, 37);
  assert.equal(budget.heavy_hours.within_limit, true);
});
