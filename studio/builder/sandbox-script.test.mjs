import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { BRAKING_MPS2, createScripter } from "./sandbox-script.mjs";

// The crash scene's script as scenarios.js writes it (defaults), with the follower distracted.
const SCRIPT = { time: 30, type: "sudden_brake", lane_id: "right", near_s: 360, decel: 7.5, hold: 5, distract_follower: 2.2 };
const agent = (id, s, speed, extra = {}) => ({ id, type: "car", lane_id: "right", s_m: s, velocity_mps: [speed, 0, 0], length_m: 4.63, ...extra });
const frame = (tick, agents) => ({ type: "frame", observation: { tick, agents }, events: [], done: false });
const at = (seconds, agents) => frame(Math.round(seconds * 10), agents);

test("v06 the core braking table the script uses equals the core's profile table", () => {
  const header = readFileSync(new URL("../../native/core/world/profile.h", import.meta.url), "utf8");
  for (const [type, braking] of Object.entries(BRAKING_MPS2)) {
    const row = header.split("\n").find(line => line.includes(`{"${type}",`));
    assert.ok(row, type);
    const numbers = row.replace(/.*\{"[a-z_]+",/u, "").split(",").map(Number);
    assert.equal(numbers[5], braking, `${type}: braking_mps2 is the sixth value after the name`);
  }
});

test("v06 nothing is sent before brakeTime", () => {
  const scripter = createScripter([SCRIPT]);
  assert.equal(scripter.next(at(10, [agent("a", 200, 15), agent("b", 180, 15)])), null);
  assert.equal(scripter.next(at(29.9, [agent("a", 200, 15), agent("b", 180, 15)])), null);
});

test("v06 the car nearest near_s brakes at brakeTime and the follower behind it holds its acceleration for the distraction time", () => {
  const scripter = createScripter([{ ...SCRIPT, distract_follower: 0 }]);
  // a is 5 m from the middle, b 40 m: a brakes; the follower of a is not asked to do anything (no distraction)
  const action = scripter.next(at(30, [agent("a", 365, 15), agent("b", 400, 15), agent("c", 330, 15), agent("early", 20, 15)]));
  assert.deepEqual(action, { accelerations: [{ agent_id: "a", acceleration_mps2: -7.5 }] });
});

test("v06 with a distracted follower the pair is held back until the follower cannot stop in time, then both are commanded", () => {
  const scripter = createScripter([SCRIPT]);
  const wide = [agent("lead", 365, 15), agent("follow", 285, 15)]; // 80 m apart: far too much room
  assert.equal(scripter.next(at(30, wide)), null, "a pair is found but the follower could still stop: wait");
  assert.equal(scripter.next(at(40, wide)), null);
  const close = [agent("lead", 365, 15), agent("follow", 345, 15)]; // 20 m apart (15.4 m bumper to bumper)
  const action = scripter.next(at(41, close));
  assert.deepEqual(action.accelerations.map(row => row.agent_id), ["lead", "follow"]);
  assert.equal(action.accelerations[0].acceleration_mps2, -7.5);
  assert.equal(action.accelerations[1].acceleration_mps2, 0, "a steady follower holds a zero acceleration");
});

test("v06 a tight pair anywhere on the lane goes at once, even when the pair nearest the middle has room", () => {
  const scripter = createScripter([SCRIPT]);
  const roomy = [agent("mid", 365, 15), agent("midfollow", 285, 15)];
  const tight = [agent("far", 150, 15), agent("farfollow", 130, 15)];
  const action = scripter.next(at(30, [...roomy, ...tight]));
  assert.deepEqual(action.accelerations.map(row => row.agent_id), ["far", "farfollow"]);
});

test("v06 the wait for a fitting pair ends 25 s after the pair was found, and 40 s without a pair", () => {
  const wide = [agent("lead", 365, 15), agent("follow", 285, 15)];
  const first = createScripter([SCRIPT]);
  assert.equal(first.next(at(30, wide)), null);
  assert.equal(first.next(at(54.9, wide)), null);
  const action = first.next(at(55, wide));
  assert.deepEqual(action.accelerations.map(row => row.agent_id), ["lead", "follow"], "25 s later it goes anyway");
  const lonely = createScripter([SCRIPT]);
  assert.equal(lonely.next(at(30, [agent("only", 365, 15)])), null);
  assert.equal(lonely.next(at(69.9, [agent("only", 365, 15)])), null);
  assert.deepEqual(lonely.next(at(70, [agent("only", 365, 15)])), { accelerations: [{ agent_id: "only", acceleration_mps2: -7.5 }] }, "40 s without a pair: the car brakes alone");
});

test("v06 the follower keeps the throttle it had, never a braking value, for exactly distractFollower seconds", () => {
  const scripter = createScripter([SCRIPT]);
  assert.equal(scripter.next(at(40.9, [agent("lead", 365, 15), agent("follow", 285, 14.5)])), null); // far behind: still waiting
  // the follower sped up from 14.5 to 15 in 0.1 s: +5 m/s2 at the moment the distraction starts
  const start = scripter.next(at(41, [agent("lead", 365, 15), agent("follow", 345, 15)]));
  assert.equal(start.accelerations.find(row => row.agent_id === "follow").acceleration_mps2, 5);
  let ticks = 1;
  for (let tick = 411; tick < 440; tick++) {
    const action = scripter.next(frame(tick, [agent("lead", 365, 10), agent("follow", 346, 15)]));
    if (action.accelerations.some(row => row.agent_id === "follow")) ticks += 1;
    assert.equal(action.accelerations.filter(row => row.agent_id === "follow").every(row => row.acceleration_mps2 === 5), true);
  }
  assert.equal(ticks, 22, "2.2 s of 0.1 s ticks");
});

test("v06 the lead brakes until it stops, holds still for hold seconds, then is released", () => {
  const scripter = createScripter([{ ...SCRIPT, distract_follower: 0 }]);
  scripter.next(at(30, [agent("lead", 365, 15)]));
  assert.deepEqual(scripter.next(at(31, [agent("lead", 380, 5)])), { accelerations: [{ agent_id: "lead", acceleration_mps2: -7.5 }] });
  // stopped (speed below 0.1 m/s): hold with a zero acceleration for 5 s
  assert.deepEqual(scripter.next(at(32, [agent("lead", 390, 0)])), { accelerations: [{ agent_id: "lead", acceleration_mps2: 0 }] });
  assert.deepEqual(scripter.next(at(36.9, [agent("lead", 390, 0)])), { accelerations: [{ agent_id: "lead", acceleration_mps2: 0 }] });
  assert.equal(scripter.next(at(37, [agent("lead", 390, 0)])), null, "released after 5 s");
  assert.equal(scripter.next(at(38, [agent("lead", 390, 0)])), null);
});

test("v06 motorcycles, pedestrians, other lanes and crashed vehicles are never picked", () => {
  const scripter = createScripter([{ ...SCRIPT, distract_follower: 0 }]);
  const agents = [agent("moto", 360, 15, { type: "motorcycle" }), agent("walker", 360, 1, { type: "pedestrian" }), agent("other", 360, 15, { lane_id: "left" }),
    agent("wreck", 361, 0, { physics_state: "settled" }), agent("ok", 300, 15)];
  const action = scripter.next(at(30, agents));
  assert.deepEqual(action.accelerations.map(row => row.agent_id), ["moto"], "without a distracted follower the nearest vehicle in the lane brakes, as in the sandbox");
  const picky = createScripter([SCRIPT]);
  assert.equal(picky.next(at(30, agents.filter(row => row.id !== "moto"))), null, "pairing needs a non-motorcycle target");
});

test("v06 the same frames give the same actions", () => {
  const run = () => {
    const scripter = createScripter([SCRIPT]);
    return [30, 40, 41, 41.1].map(time => scripter.next(at(time, [agent("lead", 365, 15), agent("follow", time < 41 ? 285 : 345, 15)])));
  };
  assert.deepEqual(run(), run());
});

test("v06 a lead that left the road ends the script quietly", () => {
  const scripter = createScripter([{ ...SCRIPT, distract_follower: 0 }]);
  scripter.next(at(30, [agent("lead", 365, 15)]));
  assert.equal(scripter.next(at(31, [agent("other", 100, 15)])), null);
});
