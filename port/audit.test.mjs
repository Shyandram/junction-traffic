import assert from "node:assert/strict";
import test from "node:test";

import { AUDIT_PLANNER, FIRST_TEST_SEED, auditTemplate } from "./audit.mjs";
import { listScenarios } from "./suite/index.mjs";

const FIRST = listScenarios()[0].id;
const NATIVE = process.env.JUNCTION_NATIVE_CORE || null;

test("audit on one template is consistent", () => {
  const row = auditTemplate(FIRST, { nativeCore: NATIVE });
  assert.equal(row.scenario_id, FIRST);
  assert.equal(row.seed, FIRST_TEST_SEED);
  assert.equal(row.planner, AUDIT_PLANNER);
  assert.equal(row.js.length, 3);
  // Every JS leg ran in its own process on the JavaScript core.
  for (const run of row.js) assert.equal(run.core, "js");
  const [first] = row.js;
  assert.match(first.frames_sha256, /^[0-9a-f]{64}$/);
  for (const run of row.js) {
    assert.equal(run.frames_sha256, first.frames_sha256);
    assert.equal(run.actions_sha256, first.actions_sha256);
  }
  assert.equal(row.replay.frames_sha256, first.frames_sha256);
  // The replay reads the actions.jsonl the first JS leg wrote; its bytes hash to that leg's actions_sha256.
  assert.equal(row.replay.actions_file_sha256, first.actions_sha256);
  if (NATIVE) {
    assert.equal(row.native.core, "native");
    assert.equal(row.native.frames_sha256, first.frames_sha256);
    assert.equal(row.native_equals_js, true);
  } else {
    assert.equal(row.native.status, "skipped");
    assert.equal(row.native_equals_js, null);
  }
  assert.equal(row.consistent, true);
});

test("a deliberately perturbed action log is detected as inconsistent", () => {
  let changed = null;
  const row = auditTemplate(FIRST, {
    nativeCore: null,
    // One speed cap in actions.jsonl moves by 1e-9 before the replay reads it.
    perturb(actions) {
      const line = actions.find(entry => entry.proposals.some(proposal => Number.isFinite(proposal.max_speed_mps)));
      const proposal = line.proposals.find(entry => Number.isFinite(entry.max_speed_mps));
      changed = { tick: line.input.target_tick, from: proposal.max_speed_mps };
      proposal.max_speed_mps += 1e-9;
      return actions;
    },
  });
  assert.ok(changed, "the action log holds a speed cap to perturb");
  // The reruns still agree with each other; only the replay of the altered log differs.
  for (const run of row.js) assert.equal(run.frames_sha256, row.js[0].frames_sha256);
  assert.notEqual(row.replay.actions_file_sha256, row.js[0].actions_sha256);
  assert.notEqual(row.replay.frames_sha256, row.js[0].frames_sha256);
  assert.equal(row.consistent, false);
  assert.equal(row.perturbed, true);
});
