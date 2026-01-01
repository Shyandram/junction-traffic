// The hybrid corridor with the LTM meso (plan Task 13). FIFO stays the default until M2 (決定紀錄 Q7).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import test from "node:test";

import { createExplorationTrial, HybridCorridorWorld, InvalidMesoSpeed } from "./exploration-corridor.mjs";
import { MesoLtmNetwork } from "./meso-ltm-network.mjs";

const roundTrip = value => JSON.parse(JSON.stringify(value));
const accounted = state => state.completed + state.upstream.pending + state.upstream.in_sections + state.downstream.pending +
  state.downstream.in_sections + state.micro_active + state.micro_pending + state.in_transfer;

test("ltm mode conserves trips through the closure and completes all 96", () => {
  const trial = createExplorationTrial({ mesoModel: "ltm" });
  assert.deepEqual(trial.meso, { model: "ltm", holes: true, speedMps: 13 });
  assert.ok(trial.sections.every(section => Number.isSafeInteger(section.hole_ticks) && /^[0-9a-f]{64}$/.test(section.fd_sha256)));
  const world = new HybridCorridorWorld();
  world.reset(trial);
  let holesSeen = 0;
  let closedSeen = false;
  let result;
  do {
    result = world.step();
    const state = result.observation.exploration;
    assert.equal(state.requested, accounted(state), `tick ${result.observation.tick}`);
    holesSeen = Math.max(holesSeen, state.upstream.holes + state.downstream.holes);
    if (state.downstream_closed) closedSeen = true;
  } while (!result.done);
  assert.ok(closedSeen, "the closure reached the downstream meso");
  assert.ok(holesSeen > 0, "holes travelled in the meso sections");
  assert.equal(result.observation.exploration.completed, 96);
});

// T2 (G27 1b Task 7C): see the same twin in exploration-checkpoint.test.mjs. In "off" the window move at tick 6000 is not deferred (the deferral guard has its own small case there), and
// rule C-EX1 caps the speed of each trip a window move brings into micro (without it trip-1-8 came in at speed behind trip-1-7 at rest: a contact at 6935 that closed chunks 7 and 8 for good).
// So there is no vehicle contact and all 132 trips complete, as in pre-g27. The checkpoints still resume identical frames. The pre-g27 original is kept (the test-only switch pins it).
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`ltm checkpoints resume identical frames through closure, handoff, a deferred move and extension${suffix}`, () => {
  const saved_env = process.env.JUNCTION_BEHAVIOUR_LEGACY; // the test-only switch (unset is "off")
  if (legacy === "off") delete process.env.JUNCTION_BEHAVIOUR_LEGACY;
  else process.env.JUNCTION_BEHAVIOUR_LEGACY = legacy;
  try {
    const growth = [{ tick: 2800, chunks: 2 }, { tick: 6900, chunks: 4 }];
    const movement = [{ tick: 6000, micro_from: 3 }, { tick: 6920, micro_from: 6 }];
    const trial = createExplorationTrial({ mergeIndex: 0, extensions: growth, windowMoves: movement, mesoModel: "ltm" });
    const original = new HybridCorridorWorld();
    original.reset(trial);
    const savedConditions = new Set();
    const contacts = [];
    const shifts = [];
    let copy;
    let frame;
    do {
      frame = original.step();
      if (copy) assert.deepEqual(copy.step(), frame);
      contacts.push(...frame.events.filter(event => event.type === "vehicle_contact"));
      shifts.push(...frame.events.filter(event => event.type === "window_shift").map(event => [frame.observation.tick, event.to_indexes, event.to_micro]));
      const { tick, exploration, closed_lane_ids } = frame.observation;
      const condition = frame.events.some(event => event.type === "merge_zone_enter") && !savedConditions.has("merge") ? "merge" :
        tick === 2801 ? "closure" : exploration.in_transfer && !savedConditions.has("handoff") ? "handoff" :
        tick === 6001 ? "deferred" : tick === 6901 ? "extension" : null;
      if (!condition) continue;
      if (condition === "closure") assert(closed_lane_ids.length > 0);
      if (condition === "deferred") {
        assert.equal(exploration.requested_window_index, legacy === "off" ? undefined : 3);
        if (legacy === "off") assert.deepEqual(exploration.window_indexes, [3, 4, 5, 6]);
      }
      savedConditions.add(condition);
      copy = new HybridCorridorWorld();
      const saved = roundTrip(original.checkpoint());
      assert.equal(saved.version, 1, "the exploration envelope stays version 1 (R12)");
      assert.equal(saved.payload.upstream.version, 2);
      assert.equal(saved.payload.trial.mesoModel, "ltm");
      assert.deepEqual(copy.restore(saved), frame.observation);
      assert.deepEqual(copy.getScene(), original.getScene());
      assert.deepEqual(copy.checkpoint(), saved);
    } while (!frame.done);
    assert.deepEqual(savedConditions, new Set(["merge", "closure", "handoff", "deferred", "extension"]));
    if (legacy === "off") assert.deepEqual(shifts, [[6001, [3, 4, 5, 6], 55], [6921, [6, 7, 8, 9], 12]]);
    assert.deepEqual(contacts, []);
    assert.equal(frame.observation.exploration.completed, 132);
    assert(copy.done);
  } finally {
    if (saved_env === undefined) delete process.env.JUNCTION_BEHAVIOUR_LEGACY;
    else process.env.JUNCTION_BEHAVIOUR_LEGACY = saved_env;
  }
});

test("meso options other than the model require ltm", () => {
  const message = /Meso hole and speed options require mesoModel ltm/;
  assert.throws(() => createExplorationTrial({ mesoHoles: false }), message);
  assert.throws(() => createExplorationTrial({ mesoSpeedMps: 12 }), message);
  assert.throws(() => createExplorationTrial({ mesoModel: "fifo", mesoHoles: true }), message);
  assert.throws(() => createExplorationTrial({ mesoModel: "ctm" }), /meso model/i);
  assert.throws(() => createExplorationTrial({ mesoModel: "ltm", mesoHoles: "no" }), /meso/i);
  assert.throws(() => createExplorationTrial({ mesoModel: "ltm", mesoSpeedMps: 0 }), /meso/i);

  const off = createExplorationTrial({ mesoModel: "ltm", mesoHoles: false });
  assert.deepEqual(off.options.mesoModel, "ltm");
  assert.equal(off.options.mesoHoles, false);
  assert.ok(!("mesoSpeedMps" in off.options));
  assert.deepEqual(off.manifest.generation.meso, { model: "ltm", holes: false, speed_mps: 13 });
  assert.ok(off.sections.every(section => section.hole_ticks === null));
  const slow = createExplorationTrial({ mesoModel: "ltm", mesoSpeedMps: 11 });
  assert.equal(slow.options.mesoSpeedMps, 11);
  assert.ok(!("mesoHoles" in slow.options));
  assert.deepEqual(slow.meso, { model: "ltm", holes: true, speedMps: 11 });
  // R13: w = C/(k_j − C/v_f) with k_j = 1/8, C = 1/(headway·0.1); 15-tick headway at 13 m/s gives w ≈ 9.04 m/s.
  const ltm = createExplorationTrial({ mesoModel: "ltm" });
  const fifo = createExplorationTrial();
  for (const [at, section] of ltm.sections.entries()) {
    const { length_m } = ltm.sectionInfo.get(section.id);
    const capacity = 1 / (section.headway_ticks * 0.1);
    const w = capacity / (1 / 8 - capacity / 13);
    assert.equal(section.hole_ticks, Math.ceil(Number((length_m / w / 0.1).toFixed(6))));
    assert.deepEqual(Object.keys(section), ["id", "successor_id", "storage", "travel_ticks", "headway_ticks", "hole_ticks", "fd_sha256"]);
    assert.deepEqual([section.id, section.successor_id, section.storage, section.headway_ticks],
      [fifo.sections[at].id, fifo.sections[at].successor_id, fifo.sections[at].storage, fifo.sections[at].headway_ticks]);
  }
  const headway15 = 1 / 1.5;
  assert.ok(Math.abs(headway15 / (1 / 8 - headway15 / 13) - 9.04) < 0.01);
  assert.ok(new MesoLtmNetwork(ltm.sections));
});

// Ruling (Tasks 15+16): R13's w = C/(k_j − C/v_f) needs v_f > C/k_j. At or below it the old errors were opaque ("Invalid tick
// conversion", "w_mps must be positive"); just above it holes are near-instant, which is FIFO in disguise.
test("an LTM speed at or below C/k_j fails with a named error naming the section and both values", () => {
  const trial = createExplorationTrial();
  const first = trial.sections.find(section => section.headway_ticks === 15);
  const tunnel = trial.sections.find(section => section.headway_ticks === 19);
  assert.ok(first && tunnel, "the default corridor has open and tunnel sections");
  const limit = (1 / 1.5) / (1 / 8); // 15-tick headway: C/k_j = 16/3 m/s
  for (const [speed, holes] of [[5, true], [limit, true], [limit, false], [1, false]]) {
    assert.throws(() => createExplorationTrial({ mesoModel: "ltm", mesoSpeedMps: speed, mesoHoles: holes }), error => {
      assert.ok(error instanceof InvalidMesoSpeed, error.message);
      assert.equal(error.name, "InvalidMesoSpeed");
      assert.equal(error.speed_mps, speed);
      assert.ok(error.limit_mps >= 8 / 1.9 && error.limit_mps <= limit + 1e-12);
      assert.match(error.message, new RegExp(`section ${error.section_id}`));
      assert.ok(trial.sections.some(section => section.id === error.section_id));
      assert.ok(error.message.includes(String(speed)) && error.message.includes(String(error.limit_mps)), error.message);
      return true;
    });
  }
  // 5 m/s passes the tunnel limit 8/1.9 ≈ 4.21 m/s but not the 16/3 m/s of a 15-tick section: the first one is named.
  assert.throws(() => createExplorationTrial({ mesoModel: "ltm", mesoSpeedMps: 5 }), error =>
    error.section_id === first.id && error.limit_mps === limit);
  assert.ok(createExplorationTrial({ mesoModel: "ltm", mesoSpeedMps: limit + 0.5 }).sections.every(section => section.hole_ticks >= 1));
  // FIFO never builds an FD, so it never checks.
  assert.ok(createExplorationTrial());
});

test("--meso ltm reaches the manifest", async t => {
  const firstLine = async args => {
    const child = spawn(process.execPath, ["research/exploration-cli.mjs", ...args], { stdio: ["ignore", "pipe", "pipe"] });
    t.after(() => { if (child.exitCode === null) child.kill(); });
    for await (const line of createInterface({ input: child.stdout })) {
      child.kill();
      return JSON.parse(line);
    }
    return null;
  };
  const ltm = await firstLine(["--meso", "ltm", "--stream"]);
  assert.equal(ltm.type, "scene");
  assert.deepEqual(ltm.manifest.generation.meso, { model: "ltm", holes: true, speed_mps: 13 });
  const fifo = await firstLine(["--meso", "fifo", "--stream"]);
  assert.equal(fifo.manifest.generation.meso, undefined);
  const invalid = spawn(process.execPath, ["research/exploration-cli.mjs", "--meso", "ctm"], { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  invalid.stderr.on("data", data => { stderr += data; });
  assert.equal(await new Promise(resolve => invalid.once("close", resolve)), 1);
  assert.match(stderr, /meso/i);
});

test("fifo trials expose no meso keys", () => {
  const trial = createExplorationTrial();
  assert.ok(!("mesoModel" in trial.options));
  assert.ok(!("mesoHoles" in trial.options) && !("mesoSpeedMps" in trial.options));
  assert.equal(trial.manifest.generation.meso, undefined);
  assert.deepEqual(trial.meso, { model: "fifo", holes: false, speedMps: 13 });
  assert.deepEqual(Object.keys(trial.sections[0]), ["id", "successor_id", "storage", "travel_ticks", "headway_ticks"]);
  assert.deepEqual(createExplorationTrial({ mesoModel: "fifo" }).options, trial.options);
});
