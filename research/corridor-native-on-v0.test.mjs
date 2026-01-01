// v0.3 ON on ordinary traffic (docs/superpowers/research/2026-12-07-v03-on-v0-regressions.md). With closed_loop.interaction on, two v0 templates
// regressed: narrow-road/meeting (the yielding car was admitted at an instant-braking speed, overran its hold line with the jerk ramp and lost
// the hold) and unsignalized/all-way-stop (the buffered stationary limit decays geometrically, so a car at a stop line never reaches rest).
// These tests pin the fixes: the admission speed carries the response buffer, a car past its single-lane hold line without permission keeps
// the hold, and the rest snap also covers the buffered stationary approach.
import assert from "node:assert/strict";
import test from "node:test";

import { nativeCore } from "../physics/native-core.js";
import { Episode } from "../port/episode.mjs";
import { buildScenario } from "../port/suite/v1/index.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const skip = cli && nativeCore ? false : "JUNCTION_CORE_CLI and JUNCTION_NATIVE_CORE are needed";
const SEEDS = [1, 2, 3, 4, 5];

function run(id, seed, patch = {}) {
  const build = buildScenario(id, seed, { interaction: "on" });
  Object.assign(build.scenario.manifest.closed_loop.interaction, patch);
  const episode = new Episode({ build, backend: "cpp" });
  let result = episode.reset();
  while (!episode.ended) result = episode.step(null);
  return { episode, frames: episode.frames(), end: episode.endReason };
}
const contacts = frames => frames.flatMap(frame => frame.events ?? []).filter(event => event.type === "contact" || event.counts_as_collision);

for (const seed of SEEDS) {
  test(`narrow-road/meeting ON, seed ${seed}: no contact, goal reached`, { skip }, () => {
    const { frames, end } = run("narrow-road/meeting", seed);
    assert.deepEqual(contacts(frames), []);
    assert.equal(end, "goal_reached");
  });
  test(`unsignalized/all-way-stop ON, seed ${seed}: goal reached`, { skip }, () => {
    const { end, episode } = run("unsignalized/all-way-stop", seed);
    assert.equal(end, "goal_reached");
    assert.ok(episode.worldTick < 200, `reached the goal at tick ${episode.worldTick}`); // 120 to 175 with the switch on, 240 (time limit) before the fix
  });
}

// The meeting with the oncoming car arriving earlier or later than the template has it (the permission flips while the yielding car is already
// near the hold line). Before the fixes the ON runs ended in contact or in a deadlock (both cars holding) in 30 of 45 runs.
test("narrow-road/meeting ON: the oncoming arrival shifted by -8 to +30 ticks never gives a contact or a deadlock", { skip }, () => {
  for (const shift of [-8, 4, 12, 20, 30]) for (const seed of SEEDS) {
    const build = buildScenario("narrow-road/meeting", seed, { interaction: "on" });
    const rows = [...build.schedule.entries()];
    const index = rows.findIndex(([, row]) => (row.arrivals ?? []).some(arrival => arrival.id === "oncoming"));
    const [tick, row] = rows[index];
    const next = new Map(rows.filter((_, at) => at !== index));
    const target = tick + shift;
    const entry = next.get(target) ?? { target_tick: target };
    entry.arrivals = [...(entry.arrivals ?? []), ...row.arrivals.filter(arrival => arrival.id === "oncoming")];
    next.set(target, entry);
    const others = row.arrivals.filter(arrival => arrival.id !== "oncoming");
    if (others.length) next.set(tick, { ...row, arrivals: others });
    build.schedule = new Map([...next].sort(([a], [b]) => a - b));
    const episode = new Episode({ build, backend: "cpp" });
    let result = episode.reset();
    while (!episode.ended) result = episode.step(null);
    assert.deepEqual(contacts(episode.frames()), [], `shift ${shift}, seed ${seed}`);
    assert.equal(episode.endReason, "goal_reached", `shift ${shift}, seed ${seed}`);
  }
});

// The ticks between the car being at rest in practice (under 0.02 m/s at the line) and the core counting the full stop. Without the buffered
// rest snap the speed decays geometrically (40 to 120 ticks of creep); with it the car stops in 3 to 14 ticks (the larger the buffer, the slower the last 2 cm), against 40 to 120 before.
for (const [name, patch] of [["jerk", { reaction: false, intrusion: false, sidestep: false }], ["reaction", { jerk: false, intrusion: false, sidestep: false }], ["all flags", {}]]) {
  test(`all-way-stop ON (${name}): the full stop is counted within 20 ticks of the car coming to rest`, { skip }, () => {
    for (const seed of [3, 4]) {
      const { frames } = run("unsignalized/all-way-stop", seed, patch);
      const speed = frame => { const agent = frame.observation.agents.find(row => row.id === "ego"); return agent ? Math.hypot(...agent.velocity_mps) : null; };
      const slow = frames.find(frame => speed(frame) !== null && speed(frame) < 0.02)?.observation.tick;
      const counted = frames.find(frame => (frame.events ?? []).some(event => event.type === "stop_sign_full_stop" && event.agent_id === "ego"))?.observation.tick;
      assert.ok(slow !== undefined && counted !== undefined, `seed ${seed}: stopped and counted`);
      assert.ok(counted - slow <= 20, `seed ${seed}: ${counted - slow} ticks from v < 0.02 m/s (tick ${slow}) to the counted stop (tick ${counted})`);
    }
  });
}

// Kernel: advanceLongitudinalVehicle with the response buffer (19th argument, `stationary_response_s`). The room is measured to the stop line, no
// leader. Argument order as corridor-longitudinal.mjs plus mode, contact room, response buffer, brake jerk, previous brake.
function kernel(over = {}) {
  const a = { speed: 0.08, free: 13, room: 0.03, stopping: 0.03, braking: 4, preferred: 4, paced: Infinity, spacing: Infinity, leaderSpeed: 0, leaderBraking: 4,
    headway: 0, position: 10, limit: 100, snap: 0.1, mode: 1, contact: Infinity, buffer: 0.3, jerk: 0, previous: 0, ...over };
  return nativeCore.advanceLongitudinalVehicle(a.speed, a.free, a.room, a.stopping, a.braking, a.preferred, 0.1, 1e-8, a.paced, a.spacing, a.leaderSpeed,
    a.leaderBraking, a.headway, a.position, a.limit, a.snap, a.mode, a.contact, a.buffer, a.jerk, a.previous);
}

for (const [name, jerk] of [["no ramp", 0], ["with the brake ramp", 8]]) {
  test(`rest snap, buffered stationary stop (${name}): the car reaches exact rest within a few ticks, short of the line by under 5 mm`, { skip }, () => {
    for (const buffer of [0.2, 0.35, 0.7]) {
      let room = 0.03, position = 10, speed = 0.08, ticks = 0, brake = 0.3;
      for (; ticks < 40; ticks++) {
        const step = kernel({ speed, room, stopping: room, position, buffer, jerk, previous: brake });
        const moved = step.nextPosition - position;
        assert.ok(moved <= room + 1e-9, `moved ${moved} past the room ${room}`);
        brake = Math.max(0, (speed - step.nextSpeed) / 0.1);
        room = Math.max(0, room - moved);
        position = step.nextPosition;
        speed = step.nextSpeed;
        if (speed === 0) break;
      }
      assert.equal(speed, 0, `buffer ${buffer} s: at rest after ${ticks} ticks`);
      assert.ok(ticks <= 20, `buffer ${buffer} s: ${ticks} ticks to rest`);
      assert.ok(room <= 0.005 + 1e-9, `buffer ${buffer} s: stopped ${room} m short of the line`);
      // and it stays at rest
      assert.equal(kernel({ speed: 0, room, stopping: room, position, buffer, jerk, previous: 0 }).nextSpeed, 0);
    }
  });
}

test("rest snap: without the response buffer the kernel is unchanged (18 and 21 arguments agree)", { skip }, () => {
  const a = kernel({ buffer: 0 });
  const b = nativeCore.advanceLongitudinalVehicle(0.08, 13, 0.03, 0.03, 4, 4, 0.1, 1e-8, Infinity, Infinity, 0, 4, 0, 10, 100, 0.1, 1, Infinity);
  assert.deepEqual(a, b);
  assert.ok(a.nextSpeed > 0.1, "the instant-braking plan, not a snap");
});
