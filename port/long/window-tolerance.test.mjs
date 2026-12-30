// flow-7 (v08-coupling-design.md 9.4, mechanism M-c): a ghost placed at its own position is at exactly the gap the admission rule asks for
// (26.7 m = 1.7 + 25 x 1.0) behind a leader at the same speed; floating-point rounding leaves it about 2e-12 m short and the strict >= defers it for
// 5 s and then forces it in. `gap_tolerance_m` is the explicit tolerance; absent means the old comparison. The native test needs JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import test from "node:test";

import { createPlanner } from "../planners/rule.mjs";
import { LongEpisode } from "./long-episode.mjs";
import { admit } from "./window.mjs";

const CLI = process.env.JUNCTION_CORE_CLI;
const skip = CLI ? false : "JUNCTION_CORE_CLI is not set";
const DT = 0.1, V = 25, LENGTH = 4.5, NEED = 1.7 + V * 1.0, TOLERANCE = 1e-9;
const car = (id, s_m, extra = {}) => ({ id, lane_id: "through-2", s_m, speed_mps: V, length_m: LENGTH, deferred_ticks: 0, ...extra });
const agent = (id, s_m, speed = V) => ({ id, lane_id: "through-2", s_m, velocity_mps: [speed, 0], length_m: LENGTH });
const frameOf = agents => ({ observation: { agents } });
const run = (candidate, agents, option = {}) => admit([candidate], frameOf(agents), { headway_s: 1.0, defer_max_s: 5, dt_s: DT, ...option });
// The leader position that leaves the candidate at `s` short of the 26.7 m by `short_m`.
const leaderAt = (s, short_m) => s + LENGTH + (NEED - short_m);

test("flow-7 the 26.7 m boundary: a rounding deficit is refused without the tolerance, deferred for 5 s and forced in; with it, admitted", () => {
  const s = 1684.94;
  const leader = agent("L", leaderAt(s, 1.8e-12));
  const deficit = NEED - ((leader.s_m - LENGTH / 2) - (s + LENGTH / 2));
  assert.ok(deficit > 0 && deficit < 1e-11, `the fixture is a rounding deficit: ${deficit}`);

  const absent = run(car("F", s), [leader]);
  assert.deepEqual([absent.admit.length, absent.defer.length, absent.forced.length], [0, 1, 0]);
  const overdue = run(car("F", s, { deferred_ticks: 50 }), [leader]);
  assert.deepEqual([overdue.admit.length, overdue.forced.length], [0, 1]);

  const tolerant = run(car("F", s), [leader], { gap_tolerance_m: TOLERANCE });
  assert.deepEqual([tolerant.admit.length, tolerant.defer.length, tolerant.forced.length], [1, 0, 0]);
  assert.equal(tolerant.admit[0].speed_mps, V);
});

test("flow-7 the tolerance covers the follower side of the permission and nothing larger than itself", () => {
  const s = 1684.94;
  // Follower moved on by one tick: its front bumper is NEED - 1.8e-12 behind the candidate's rear.
  const follower = agent("B", s - LENGTH - (NEED - 1.8e-12) - V * DT);
  assert.equal(run(car("F", s), [follower]).admit.length, 0);
  assert.equal(run(car("F", s), [follower], { gap_tolerance_m: TOLERANCE }).admit.length, 1);
  // Real shortfalls stay refused: 1e-6 m, and the 0.99 m rear failure of 9.4 (10 km seed 101).
  for (const short of [1e-6, 0.99]) {
    assert.equal(run(car("F", s), [agent("L", leaderAt(s, short))], { gap_tolerance_m: TOLERANCE }).admit.length, 0, `short by ${short} m`);
  }
});

test("flow-7 the tolerance is off when absent: the same decisions as an explicit 0, over gaps around the boundary", () => {
  for (let k = -200; k <= 200; k++) {
    const s = 500 + k * 7.3, leader = agent("L", leaderAt(s, k * 1e-13));
    assert.deepEqual(run(car("F", s), [leader]), run(car("F", s), [leader], { gap_tolerance_m: 0 }));
  }
});

test("flow-7 LongEpisode refuses a tolerance that is not a finite number >= 0", () => {
  for (const bad of [-1e-9, NaN, Infinity, "1e-9", null]) {
    assert.throws(() => new LongEpisode({ scenarioId: "long-freeway/10km", seed: 3, demand: "heavy", cliPath: "/bin/true", gap_tolerance_m: bad }),
      /gap_tolerance_m/, `${String(bad)}`);
  }
});

// End to end on the in-sample case of 9.4 (10 km heavy seed 3, ghostFix g3, B-RULE: the forced entry at tick 73). Seeds 101 to 103 are not run.
const G3 = { version: "g3", opening_cap: true, front_lookahead: true, ahead_cap: true, own_trajectory: true };
const CASE = "ghost-through-2-car-99";
function drive(extra) {
  const policy = createPlanner();
  const episode = new LongEpisode({ scenarioId: "long-freeway/10km", seed: 3, demand: "heavy", ghostFix: G3, trace: true, ...extra });
  try {
    let result = episode.reset();
    const queued = [], frames = new Map();
    for (let step = 0; step < 90; step++) {
      result = episode.step(policy.act(result.obs));
      for (const row of episode.latest.boundary?.requested ?? []) if (row.status === "queued") queued.push(row.id);
      for (const row of episode.trace) {
        if (row.id === CASE && !frames.has(row.tick)) frames.set(row.tick, episode.latest.observation.agents.find(a => a.id === CASE));
      }
    }
    return { entry: episode.trace.find(row => row.id === CASE), agent: [...frames.values()][0], queued, long: episode.longBlock() };
  } finally { episode.close(); }
}

test("flow-7 the core takes the boundary car at its own speed: forced after 5 s without the tolerance, admitted at once with it", { skip }, () => {
  const off = drive({}), on = drive({ gap_tolerance_m: TOLERANCE });
  assert.equal(off.entry.forced, true);
  assert.equal(off.entry.deferred_ticks, 50);
  assert.ok(off.entry.gap_lead_m < NEED && NEED - off.entry.gap_lead_m < 1e-11, `rounding deficit: ${NEED - off.entry.gap_lead_m}`);
  assert.equal("gap_tolerance_m" in off.long, false, "absent in the record when the option is absent");

  assert.equal(on.entry.forced, false);
  assert.ok(on.entry.deferred_ticks < 50 && on.entry.tick < off.entry.tick, JSON.stringify(on.entry));
  assert.equal(on.long.entry_unsafe_gap.forced, 0);
  assert.equal(on.long.gap_tolerance_m, TOLERANCE);
  assert.ok(!on.queued.includes(CASE), "not queued by the core");
  assert.ok(on.agent, "in the world at the tick it was sent");
  const speed = Math.hypot(...on.agent.velocity_mps.slice(0, 2));
  assert.ok(Math.abs(speed - on.entry.speed_mps) < 0.5, `speed ${speed} against the requested ${on.entry.speed_mps}`);
});
