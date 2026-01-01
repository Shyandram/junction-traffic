// Default-mode pin for G17 M1 (plan Review Focus 3, 決定紀錄 Q7): the old FIFO meso stays the default, so
// default trials must keep their trace hashes and checkpoints byte-for-byte until M2.
// Literals recorded on 116aa66 (ruling F25: pinned at HEAD; c8c7fda is only the last exploration-code change).
// JS and native mode gave identical hashes, so the literals are not keyed by mode.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { HybridCorridorWorld, createExplorationTrial, runExplorationComparison } from "./exploration-corridor.mjs";

const PINNED = {
  default: {
    options: {},
    hybrid: "9dfa78c64476b5f97fcc1778b3b0beef4d4b6d1f8036ef44f8d6a144f7581c01",
    full_micro: "5d37da93b2c059ac6c19bc9f0249f9a26fa027e053cc25ece64c95a5dbf6dd0b",
  },
  no_closure: {
    options: { closure: false },
    hybrid: "76306c7f4db608be3fa017a23edc5a606be83a4e00414d19b32d49d928b0890e",
    full_micro: "80efa87d411c71a87504174ab7069ae0a732676aa8a0f2907bd7147312d6b6c8",
  },
  merge0: {
    options: { mergeIndex: 0 },
    hybrid: "cb91c9ff7834caeb55b84ee3609d50b37788c066c5311be6b2598178875a4099",
    full_micro: "f2a2f2498504533e8cbe2d5a500010001714f37d60a74b613d0c59b4c6684141",
  },
  extension: {
    options: { mergeIndex: 0, extensions: [{ tick: 2800, chunks: 2 }, { tick: 6900, chunks: 4 }],
      windowMoves: [{ tick: 6000, micro_from: 3 }, { tick: 6920, micro_from: 6 }] },
    hybrid: "2cd11db4a3ab6fec85f90af2846e9143b07fe21c628f33ff2d2ec5448005b632",
  },
};

test("default trials keep their pre-M1 trace hashes", () => {
  // G27 1b Task 5 (T1 foreign pin): these hashes predate D58 (a stationary wall behind every car). The pin is the test-only switch,
  // not a manifest key: the extension runs emit scene messages that carry the manifest, so a key would change the traced bytes.
  const saved = process.env.JUNCTION_BEHAVIOUR_LEGACY;
  process.env.JUNCTION_BEHAVIOUR_LEGACY = "pre-g27";
  try {
    for (const [name, { options, hybrid, full_micro }] of Object.entries(PINNED)) {
      const result = runExplorationComparison(createExplorationTrial(options));
      assert.equal(result.hybrid.trace_sha256, hybrid, `${name} hybrid`);
      if (full_micro) assert.equal(result.full_micro.trace_sha256, full_micro, `${name} full_micro`);
      else assert.equal(result.full_micro, undefined, `${name} has no full_micro run`);
    }
  } finally {
    if (saved === undefined) delete process.env.JUNCTION_BEHAVIOUR_LEGACY;
    else process.env.JUNCTION_BEHAVIOUR_LEGACY = saved;
  }
});

// Recorded on 116aa66 and on 176e591, JS and native: identical.
const CHECKPOINT_900_SHA256 = "691afc755e64a22d305ea1fa651726a542f410abcd1ade93fa5c99c831a7109b";
const DEFAULT_GENERATION = {
  version: "corridor-chunks-v1", seed: 47, indexes: [-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5], micro_indexes: [-2, -1, 0, 1],
  closure: { lane_id: "chunk:47:2:main", tick: 2500, until_tick: 4650 },
  road_classes: ["town", "ramp", "bridge", "bridge", "ramp", "rural", "ramp", "tunnel", "tunnel", "ramp", "rural"],
};

// T2 (G27 1b Task 7C, ruling 1b-AD): the "off" checkpoint is an exact checkpoint, and it carries `onset_facts` ({closed, bodies, slot_zero}, empty sets after 900 ticks) once the
// first step has run. That is its only structural difference from the pre-g27 one, so the full-JSON hash differs. The key cannot be omitted when empty: a missing key restores as "no
// previous tick", which classifies the first post-restore onset differently from the uninterrupted run. The hash is the same in JS and native.
const CHECKPOINT_900_SHA256_OFF = "f447fd71bc375b8b38133134dd7a5459df47a05f7d9dd2cfae6048533eb79295";
for (const [legacy, suffix, pin] of [["pre-g27", "", CHECKPOINT_900_SHA256], ["off", " (g27-1b)", CHECKPOINT_900_SHA256_OFF]]) test(`default checkpoints carry no meso keys${suffix}`, () => {
  const saved_env = process.env.JUNCTION_BEHAVIOUR_LEGACY; // the test-only switch (unset is "off")
  if (legacy === "off") delete process.env.JUNCTION_BEHAVIOUR_LEGACY;
  else process.env.JUNCTION_BEHAVIOUR_LEGACY = legacy;
  try {
    const trial = createExplorationTrial();
    assert.deepEqual(trial.manifest.generation, DEFAULT_GENERATION);
    const world = new HybridCorridorWorld();
    world.reset(trial);
    for (let tick = 1; tick <= 900; tick++) world.step();
    const checkpoint = world.checkpoint();
    const saved = JSON.stringify(checkpoint);
    assert.ok(!saved.includes('"mesoModel"'));
    assert.ok(!saved.includes('"version":2'));
    assert.equal(saved.includes('"onset_facts":{"closed":[],"bodies":[],"slot_zero":[]}'), legacy === "off");
    assert.equal(createHash("sha256").update(saved).digest("hex"), pin);
  } finally {
    if (saved_env === undefined) delete process.env.JUNCTION_BEHAVIOUR_LEGACY;
    else process.env.JUNCTION_BEHAVIOUR_LEGACY = saved_env;
  }
});
