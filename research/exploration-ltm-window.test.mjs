// Hole rules for moving the microscopic window in LTM mode (plan Task 14, R14, spec §6.5).
import assert from "node:assert/strict";
import test from "node:test";

import { corridorVehicleSpacing, CorridorWorld } from "./corridor-world.mjs";
import { restoreMeso } from "./exploration-checkpoint.mjs";
import { createExplorationTrial, HybridCorridorWorld } from "./exploration-corridor.mjs";
import { reconstructSection, repartitionWindow, selectWindow, windowScenario } from "./exploration-window.mjs";

const car = corridorVehicleSpacing("car");
const trip = id => ({ id, type: "car", request_tick: 1, desired_mps: 12 });
const ready = (ids, tick) => ids.map(id => ({ trip: trip(id), ready_tick: tick }));
// A section with no downstream micro vehicle: the lead rear is unbounded, as in repartitionWindow.
const info = ({ length_m, storage, hole_ticks }) => ({ length_m, storage, hole_ticks, hold_m: length_m, lead_rear_m: Infinity,
  speed_per_tick: 1.3 });
// A hole due at arrival has travelled (tick − (arrival − hole_ticks)) · L / hole_ticks from the downstream end.
const holeAt = (distance_m, { length_m, hole_ticks }, tick) => tick + hole_ticks - distance_m * hole_ticks / length_m;

test("a hole ahead of a queued vehicle becomes one jam spacing", () => {
  const section = { length_m: 100, storage: 10, hole_ticks: 100 };
  const tick = 1000;
  const queue = ready(["v1", "v2", "v3"], tick);
  const plain = reconstructSection(queue, [], info(section), tick);
  const [f1, f2, f3] = plain.rows.map(row => row.front_m);
  assert.deepEqual([f1, f2, f3].map(value => +value.toFixed(9)), [100, 100 - 6.33, 100 - 2 * 6.33].map(value => +value.toFixed(9)));
  // One hole 10 m from the downstream end: behind v2's front (6.33 m) and ahead of v3's (12.66 m).
  const holes = [holeAt(10, section, tick)];
  assert.ok(Number.isSafeInteger(holes[0]) && holes[0] > tick && holes[0] <= tick + section.hole_ticks);
  assert.ok(queue.length + holes.length <= section.storage);
  const built = reconstructSection(queue, holes, info(section), tick);
  assert.equal(built.consumed_holes, 1);
  assert.deepEqual(built.rows.slice(0, 2), plain.rows.slice(0, 2));
  const secondRear = f2 - car.length_m;
  assert.equal(built.rows[2].front_m, secondRear - 10 - car.gap_m);
  assert.equal(built.rows[2].queued, true);
  const occupied = queue.length * (car.length_m + car.gap_m);
  assert.ok(occupied + built.consumed_holes * (section.length_m / section.storage) <= section.length_m);
  assert.equal(built.rear_m, built.rows[2].front_m - car.length_m);
});

test("holes upstream of every vehicle are dropped without moving vehicles", () => {
  const section = { length_m: 100, storage: 10, hole_ticks: 100 };
  const tick = 1000;
  const queue = ready(["v1", "v2", "v3"], tick);
  const plain = reconstructSection(queue, [], info(section), tick);
  const holes = [holeAt(60, section, tick), holeAt(50, section, tick)];
  const built = reconstructSection(queue, holes, info(section), tick);
  assert.equal(built.consumed_holes, 0);
  assert.deepEqual(built.rows, plain.rows);
  assert.equal(built.rear_m, plain.rear_m);
  // An empty queue consumes nothing and leaves the lead rear as given.
  assert.deepEqual(reconstructSection([], holes, { ...info(section), lead_rear_m: 42 }, tick), { rows: [], consumed_holes: 0, rear_m: 42 });
});

test("a hole that would push a vehicle off the section defers the move", () => {
  // 15 m, storage 3: jam spacing 5 m. Without the hole both cars fit; with a hole between them the second front is
  // rear1 − 5 − gap = 3.67 m < its 4.63 m length.
  const section = { length_m: 15, storage: 3, hole_ticks: 15 };
  const tick = 100;
  const queue = ready(["v1", "v2"], tick);
  assert.ok(reconstructSection(queue, [], info(section), tick));
  const holes = [holeAt(3, section, tick)];
  assert.ok(queue.length + holes.length <= section.storage);
  assert.equal(reconstructSection(queue, holes, info(section), tick), null);
});

// G27 1b Task 5 (Ruling 1b-X, 2026-12-02: a known failure). Under "off" the first window move (to window -1 at tick 2750) never happens: a trip handed off
// to the downstream meso section (chunk 2) at about tick 2489 meets the entry headway and then the closure that starts at 2500, so it stays in the
// downstream pending list until tick 5240, and `repartitionWindow` refuses any move while a pending trip's entry section is inside the new window (its
// backlog check). Under pre-g27 the trip arrives later, waits in the micro world and enters the meso section at tick 4020, so the move succeeds. The
// original is pinned to pre-g27 through the test-only switch; the "(g27-1b)" test runs the same assertions under "off" and is a registered known
// failure (todo). Design deferred: the limitation is recorded in the census (Ruling 1b-X) and the inventory (C-93 notes).
const KNOWN_LTM_BACKLOG = 'known failure under "off" (user decision 2026-12-02, Ruling 1b-X; docs/superpowers/research/2026-11-26-g27-p1b-results/census-task-5.md, "ltm-window :67"): ' +
  "a hand-off to the downstream meso section just before a closure leaves a pending trip that blocks window moves (repartitionWindow backlog check) until it enters";

function windowMovesLtm() {
  const windowMoves = [{ tick: 2750, micro_from: -1 }, { tick: 4000, micro_from: -3 }, { tick: 5200, micro_from: -2 }];
  const trial = createExplorationTrial({ windowMoves, mesoModel: "ltm" });
  const world = new HybridCorridorWorld();
  world.reset(trial);
  const shifts = [];
  const finished = [];
  const originalRequests = new Map(trial.demand.map(row => [row.id, row.request_tick]));
  let holesBeforeShift = 0;
  let previous;
  let result;
  let probed = false;
  const PROBE_TICK = 5206;
  do {
    // The state the third move actually shifts from (decision tick 5206, asserted below), with holes in the upstream LTM
    // sections: the move to window −2 reconstructs the promoted trips further upstream than the same snapshot without holes.
    if (result?.observation.tick === PROBE_TICK) {
      probed = true;
      const saved = JSON.parse(JSON.stringify(world.checkpoint())).payload;
      const current = selectWindow(trial, saved.window_index);
      const moved = strip => {
        const [up, down] = [structuredClone(saved.upstream), structuredClone(saved.downstream)];
        if (strip) for (const section of [...up.sections, ...down.sections]) section.holes = [];
        const micro = new CorridorWorld();
        micro.restoreExactFlow(windowScenario(trial, current), saved.micro);
        return repartitionWindow({ trial, window: selectWindow(trial, -2), micro, upstream: restoreMeso(up, { migrated: true }),
          downstream: restoreMeso(down, { migrated: true }), trips: new Map(trial.demand.map(row => [row.id, row])), decisionClosed: undefined });
      };
      assert.ok(saved.upstream.sections.some(section => section.holes.length > 0), "holes in flight at the probe");
      const [withHoles, without] = [moved(false), moved(true)];
      assert.ok(withHoles && without && withHoles.toMicro.length > 0);
      const position = next => new Map(next.micro.checkpointFlow().active.map(row => [row.id, row.s_m]));
      const [a, b] = [position(withHoles), position(without)];
      const promoted = withHoles.toMicro.map(id => [a.get(id), b.get(id)]);
      assert.ok(promoted.every(([held, free]) => held <= free + 1e-9), "holes only push trips upstream");
      assert.ok(promoted.some(([held, free]) => held < free - 1e-9), "some hole became spacing");
    }
    result = world.step();
    const { exploration: state, agents } = result.observation;
    const { upstream, downstream } = state;
    assert.equal(state.requested, state.completed + upstream.pending + upstream.in_sections + downstream.pending +
      downstream.in_sections + state.micro_active + state.micro_pending + state.in_transfer);
    assert.equal(new Set(agents.map(agent => agent.id)).size, agents.length);
    assert(agents.every(agent => agent.request_tick === originalRequests.get(agent.id)));
    for (const event of result.events) {
      if (event.type === "window_shift") {
        shifts.push(event);
        holesBeforeShift += previous.upstream.holes + previous.downstream.holes;
      }
      if (event.type === "network_exit") finished.push(event.agent_id);
    }
    previous = state;
  } while (!result.done);
  assert.deepEqual(shifts.map(event => event.to_indexes[0]), [-1, -3, -2]);
  assert(shifts.every(event => event.holes_reset === true));
  assert(shifts.every((event, at) => event.decision_tick >= windowMoves[at].tick && event.decision_tick < windowMoves[at].tick + 200));
  assert(shifts.some(event => event.to_micro > 0) && shifts.some(event => event.to_meso > 0));
  assert(holesBeforeShift > 0, "some move happened with holes in flight");
  assert(probed);
  assert.equal(shifts[2].decision_tick, PROBE_TICK, "the probe is the real third shift");
  assert.deepEqual(finished, trial.demand.map(row => row.id));
  assert.equal(finished.length, 96);
}

function withSwitch(value, run) {
  const saved = process.env.JUNCTION_BEHAVIOUR_LEGACY;
  // The switch knows "pre-g27" and unset; "off" is the unset state.
  if (value === undefined || value === "off") delete process.env.JUNCTION_BEHAVIOUR_LEGACY; else process.env.JUNCTION_BEHAVIOUR_LEGACY = value;
  try { return run(); } finally { if (saved === undefined) delete process.env.JUNCTION_BEHAVIOUR_LEGACY; else process.env.JUNCTION_BEHAVIOUR_LEGACY = saved; }
}

test("window moves in ltm mode mark holes_reset and keep FIFO order", () => withSwitch("pre-g27", windowMovesLtm));

test("window moves in ltm mode mark holes_reset and keep FIFO order (g27-1b)", { todo: KNOWN_LTM_BACKLOG }, () => withSwitch("off", windowMovesLtm));

