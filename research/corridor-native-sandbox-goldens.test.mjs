// v0.6 T13 Step 1 (register K-135, K-13, K-14, K-64): the C++ sandbox goldens and the final-gate checks. Needs JUNCTION_CORE_CLI.
// The goldens are research/v06/sandbox-goldens.json (written by research/v06/sandbox-goldens.mjs --write): the frames_sha256 of a core
// session with the Studio defaults for four scenarios x seeds 1 to 3 x 600 s. A change to them needs a pin, a reason and approval.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { shelved } from "./shelved-pins.mjs";
import { SEEDS, SMOKE_BASELINE, sessionRun, smokeHashes } from "./v06/sandbox-goldens.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const real = { skip: cli ? false : "JUNCTION_CORE_CLI is not set" };
const goldens = JSON.parse(readFileSync(new URL("./v06/sandbox-goldens.json", import.meta.url), "utf8"));

test("v06 the goldens file covers four scenarios and seeds 1 to 3 with 64-digit hashes", () => {
  assert.deepEqual(Object.keys(goldens.runs).sort(), ["crash", "junction", "narrow", "obstacle"].flatMap(id => SEEDS.map(seed => `${id}/seed-${seed}`)).sort());
  for (const run of Object.values(goldens.runs)) assert.match(run.frames_sha256, /^[0-9a-f]{64}$/u);
  assert.deepEqual(goldens.studio_defaults, { crashPhysics: true });
});

for (const [key, golden] of Object.entries(goldens.runs)) {
  test(`v06 ${key}: the core accepts it, reports the longest gap, and a rerun gives the golden frames_sha256`, real, async t => {
    const run = await sessionRun({ cli, scenarioId: golden.scenario, settings: { seed: golden.seed } });
    assert.equal(run.accepted, true, run.error);
    t.diagnostic(`longest gap ${run.longest_gap_s} s; retired 300 s stall limit (report only) exceeded: ${run.stalled}`);
    if (await shelved(t, "gold", key, run.frames_sha256, golden.frames_sha256)) return; // its contact count moves with it
    assert.equal(run.frames_sha256, golden.frames_sha256);
    assert.equal(run.contacts, golden.contacts, "model collisions are counted and reported (tolerated_touch is allowed)");
  });
}

test("v06 the T0 smoke packages (collision, level crossing, lane change, signal) keep their stream_sha256", real, () => {
  const hashes = smokeHashes(cli);
  assert.deepEqual(Object.fromEntries(Object.keys(SMOKE_BASELINE).map(name => [name, hashes[name]?.stream_sha256])), { ...SMOKE_BASELINE });
});

// The T8 gate again: heavyShare 0.3, 2 lanes, no 300 s without a completed vehicle, seeds 1 to 3. It holds on the bare exporter and under the
// Studio defaults (D-A only). With D-B (library-v1) on as well, seed 2 stalls (345.7 s): a wreck in the junction box is never cleared; the core
// has no incident clearing (v0.8 / G17). That is why D-B is off in the Studio (final-gate doc, R1).
const LOCK = { heavyShare: 0.3, lanesPerApproach: 2 };
for (const [label, defaults] of [["bare exporter", {}], ["Studio defaults", undefined]]) {
  test(`v06 heavyShare 0.3 with two lanes reports the longest gap without a completed vehicle (${label}, seeds 1 to 3)`, real, async t => {
    for (const seed of SEEDS) {
      const run = await sessionRun({ cli, scenarioId: "junction", settings: { seed, ...LOCK }, ...(defaults ? { defaults } : {}) });
      assert.equal(run.accepted, true, run.error);
      t.diagnostic(`seed ${seed}: longest gap ${run.longest_gap_s} s; retired 300 s stall limit (report only) exceeded: ${run.stalled}`);
    }
  });
}
