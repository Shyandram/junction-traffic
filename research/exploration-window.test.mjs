// Rule C-EX1 (G27 1b Task 7C, delegated ruling 2026-12-02): the speed cap on vehicles a window move newly brings into micro.
import assert from "node:assert/strict";
import test from "node:test";

import { canStopBefore, stationarySafeSpeed } from "./corridor-longitudinal.mjs";
import { corridorVehicleBraking, corridorVehicleSpacing, CorridorWorld } from "./corridor-world.mjs";
import { createExplorationTrial } from "./exploration-corridor.mjs";
import { selectWindow, windowScenario } from "./exploration-window.mjs";

const car = corridorVehicleSpacing("car");
const braking = corridorVehicleBraking("car"); // capability at grip 1 (U5: capabilityOf equals profile.braking * grip bit for bit)

function withLegacy(legacy, body) {
  const saved = process.env.JUNCTION_BEHAVIOUR_LEGACY; // the test-only switch (unset is "off")
  if (legacy === "off") delete process.env.JUNCTION_BEHAVIOUR_LEGACY;
  else process.env.JUNCTION_BEHAVIOUR_LEGACY = legacy;
  try {
    return body();
  } finally {
    if (saved === undefined) delete process.env.JUNCTION_BEHAVIOUR_LEGACY;
    else process.env.JUNCTION_BEHAVIOUR_LEGACY = saved;
  }
}

// A leader at rest mid-lane on the window's first section and a follower `clear` metres behind its rear at 12 m/s, restored as a window move
// would restore them (the follower is the new import when `importClearance` is given).
function restorePair(clear, options) {
  const trial = createExplorationTrial({ closure: false });
  const window = selectWindow(trial, -2);
  const lane = window.route.start;
  const leaderCenter = trial.sectionInfo.get(lane).length_m / 2;
  const followerFront = leaderCenter - car.length_m / 2 - clear;
  const row = (id, center, speed) => ({ id, type: "car", tick: 1, desired_mps: 13, lane_id: lane, s_m: center, speed_mps: speed, wait_reason: null });
  const world = new CorridorWorld();
  world.restoreFlow(windowScenario(trial, window), { tick: 10, start_lane_id: window.route.start, end_lane_id: window.route.end,
    active: [row("leader", leaderCenter, 0), row("import", followerFront - car.length_m / 2, 12)], pending: [] }, options);
  const speed = () => world.checkpointFlow().active.find(agent => agent.id === "import").speed_mps;
  return { world, speed, dt: trial.manifest.step_ns / 1e9 };
}

test("a window import behind a leader at rest with a short gap is capped to a stoppable speed (C-EX1)", () => withLegacy("off", () => {
  const room = 5; // clear distance minus the standstill gap
  const { world, speed, dt } = restorePair(room + car.gap_m, { importClearance: new Map([["import", room + car.gap_m]]) });
  assert.equal(canStopBefore(room, 12, braking, dt, 0), false, "the meso nominal speed could not stop");
  const capped = speed();
  assert.equal(capped, stationarySafeSpeed(room, braking, dt, 1e-9));
  assert(capped > 0 && capped < 12);
  assert.equal(canStopBefore(room, capped, braking, dt, 0), true);
  // Stepped on, the import stops behind the leader: no contact and no overrun.
  for (let tick = 0; tick < 200; tick++) {
    const { events } = world.step();
    assert.deepEqual(events.filter(event => event.type === "vehicle_contact" || /overrun/.test(event.type)), []);
  }
}));

test("a window import with a long gap keeps its speed, and restores without a window import are unchanged (C-EX1)", () => {
  withLegacy("off", () => {
    assert.equal(restorePair(150, { importClearance: new Map([["import", 150]]) }).speed(), 12);
    assert.equal(restorePair(150, { importClearance: new Map([["import", Infinity]]) }).speed(), 12); // no leader in micro
    // The general restore and flow-import contract (R35): without importClearance a deliberately unstoppable state is built as given.
    assert.equal(restorePair(5 + car.gap_m).speed(), 12);
    assert.throws(() => restorePair(150, { importClearance: new Map([["missing", 150]]) }), /Invalid window import clearance: missing/);
  });
  // pre-g27 keeps the legacy hand-off speed.
  withLegacy("pre-g27", () => assert.equal(restorePair(5 + car.gap_m, { importClearance: new Map([["import", 5 + car.gap_m]]) }).speed(), 12));
});
