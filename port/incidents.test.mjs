// What the driven car did wrong (port/place-observation.mjs createIncidentJudge): on made-up events, and at real places with the
// C++ core, where its judgement of a car that follows its route is held against the core's own for one on its pedals.
import assert from "node:assert/strict";
import test from "node:test";

import { createIncidentJudge, judgedTypes } from "./place-observation.mjs";
import { handleMessage, initialState } from "./protocol.mjs";

const skip = !process.env.JUNCTION_CORE_CLI && "needs JUNCTION_CORE_CLI";

const MAP = { stop_controls: [{ movement_id: "s", min_stop_s: 0.3 }], signal_groups: [{ id: "g", red_display: "circular", movement_ids: ["m", "r"] }],
  right_turn_on_red: [{ movement_id: "r" }] };
const frame = (speed, state = "red", tick = 1) => ({ observation: { tick, signals: { g: { state } },
  agents: [{ id: "ego", velocity_mps: [speed, 0, 0] }] } });
const driven = front => ({ on_road: true, station_m: front - 2, length_m: 4,
  transitions: [{ movement_id: "s", entry_m: 10 }, { movement_id: "r", entry_m: 50 }] });
const pass = movement_id => ({ type: "signal_pass", agent_id: "ego", movement_id, signal_group_id: "g" });
const judgeOf = options => createIncidentJudge({ map: MAP, egoId: "ego", stepS: 0.1, ...options });
const step = (judge, events, { speed = 5, state = "red", front = 0, to = front, offRoadM = 0 } = {}) =>
  judge({ events, before: frame(speed, state), frame: frame(speed, state), drivenBefore: driven(front), driven: driven(to), offRoadM });
// The front goes over the stop sign's movement at 10 m.
const cross = judge => step(judge, [], { front: 9.8, to: 10.3 }).map(row => row.type);

test("a pass on red and a stop sign rolled are violations; standing long enough first is not", () => {
  const judge = judgeOf();
  assert.deepEqual(step(judge, [pass("m")]).map(row => row.type), ["red_light"]);
  assert.deepEqual(step(judge, [pass("m")], { state: "green" }), []);
  assert.deepEqual(step(judge, [pass("m")], { state: "flashing_red" }).map(row => row.type), ["stop_sign"]);
  // min_stop_s 0.3: two steps standing 2 m short of the line are not enough, the third is.
  step(judge, [], { speed: 0, front: 8 });
  step(judge, [], { speed: 0, front: 8 });
  assert.deepEqual(cross(judge), ["stop_sign"]);
  step(judge, [], { speed: 0, front: 8 });
  assert.deepEqual(cross(judge), []);
  // Standing 4 m short is not at the line.
  const far = judgeOf();
  for (let i = 0; i < 5; i++) step(far, [], { speed: 0, front: 6 });
  assert.deepEqual(cross(far), ["stop_sign"]);
  // Right on red after a full stop.
  const right = judgeOf();
  assert.equal(step(right, [pass("r")])[0].type, "red_light");
  step(right, [], { speed: 0, front: 49 });
  assert.deepEqual(step(right, [pass("r")]), []);
});

test("the lower road of a junction law that stops it must stop; where it only gives way it need not", () => {
  const map = rule => ({ movements: [{ id: "minor", incoming_lane_id: "a", outgoing_lane_id: "x", conflict_movement_ids: ["major"] },
    { id: "major", incoming_lane_id: "b", outgoing_lane_id: "y" }],
    unsignalized_junctions: [{ rule, approaches: [{ lane_ids: ["a"], road_rank: 1 }, { lane_ids: ["b"], road_rank: 3 }],
      movements: [{ movement_id: "minor" }, { movement_id: "major" }] }] });
  for (const [rule, id, expected] of [["stop_by_class", "minor", ["stop_sign"]], ["tw_article_102", "minor", ["stop_sign"]],
    ["stop_by_class", "major", []], ["give_way_by_class", "minor", []]]) {
    const judge = createIncidentJudge({ map: map(rule), egoId: "ego", stepS: 0.1 });
    const at = front => ({ on_road: true, station_m: front - 2, length_m: 4, transitions: [{ movement_id: id, entry_m: 10 }] });
    assert.deepEqual(judge({ events: [], before: frame(5), frame: frame(5), drivenBefore: at(9.8), driven: at(10.3) })
      .map(row => row.type), expected, `${rule} ${id}`);
  }
});

test("a contact and leaving the road are reported once, when they begin", () => {
  const judge = judgeOf();
  const hit = { type: "contact", agent_ids: ["a", "ego"], relative_speed_mps: 3 };
  assert.deepEqual(step(judge, [hit]).map(row => [row.type, row.other_ids]), [["collision", ["a"]]]);
  assert.deepEqual(step(judge, [hit]), []);
  step(judge, []);
  assert.equal(step(judge, [hit]).length, 1);
  assert.deepEqual(step(judge, [], { offRoadM: 0.4 }).map(row => row.type), ["off_road"]);
  assert.deepEqual(step(judge, [], { offRoadM: 0.6 }), []);
});

test("on its pedals the core's events are told and nothing is judged twice", () => {
  const found = step(judgeOf({ pedals: true }), [pass("m"),
    { type: "vehicle_signal_violation", agent_id: "ego", movement_id: "m" },
    { type: "right_of_way_violation", agent_id: "ego", movement_id: "m", reason: "yield" }]);
  assert.deepEqual(found.map(row => row.type), ["red_light", "right_of_way"]);
  assert.ok(!judgedTypes({ pedals: false, onRoute: true }).includes("right_of_way"));
  assert.ok(judgedTypes({ pedals: true, onRoute: true }).includes("right_of_way"));
  assert.deepEqual(judgedTypes({ pedals: true, onRoute: false }), ["collision", "off_road"]);
});

// --- at real places --------------------------------------------------------------------------------------------------------

function session(place, { actionLevel = "L0", options = {} } = {}) {
  let { state } = handleMessage(initialState({ engine: { source_sha256: "0" } }), { type: "hello", protocol_version: "1.0" });
  const send = message => {
    const result = handleMessage(state, message);
    state = result.state;
    assert.notEqual(result.reply.type, "error", JSON.stringify(result.reply));
    return result.reply;
  };
  const first = send({ type: "reset", place, action_level: actionLevel, options });
  let tick = 0;
  return { first, step: action => send({ type: "step", tick: ++tick, action }), close: () => state.episode.close() };
}

// Drives until `until` says so or the episode ends.
function drive(car, action, until) {
  let reply = car.first;
  for (let i = 0; i < 8000; i++) {
    reply = car.step(typeof action === "function" ? action(reply) : action);
    if (until(reply) || reply.terminated || reply.truncated) return reply;
  }
  return assert.fail("no end");
}

// Along the route at about 5 m/s on the car's own wheels, stopping for nothing.
function followRoute(reply) {
  const [x, y] = reply.obs.route?.points_ahead_m?.[2] ?? [10, 0];
  const slow = reply.obs.ego.speed_mps < 5;
  return { steer_rad: Math.atan(2 * 2.7 * y / Math.max(1, x * x + y * y)), throttle: slow ? 0.3 : 0, brake: 0 };
}

test("a real place: a junction whose law stops this road says so in the observation", { skip }, t => {
  const car = session({ id: "hsinchu", traffic: "none" });
  t.after(() => car.close());
  assert.equal(car.first.obs.route.junction.must_stop, true);
  assert.equal(car.first.obs.route.junction.control, "unsignalized");
});

// Every line run without braking is the same stop or red light on the route, where it is judged here, as on the pedals, where the
// core judges it. A light's colour depends on when the car gets there, so reds are only compared up to the first one.
for (const id of ["place-chicago-pilsen", "hsinchu"]) {
  test(`${id}: stop signs and a red light run are seen the same on the route and on the pedals`, { skip }, t => {
    const seen = ["L0", "pedals"].map(actionLevel => {
      const car = session({ id, traffic: "none" }, { actionLevel, options: { route_points: true } });
      t.after(() => car.close());
      const found = [];
      let light = car.first.obs.route.signal;
      drive(car, actionLevel === "L0" ? { target_speed_mps: 5 } : followRoute, reply => {
        // What the route judgement rests on: with each red light the core finds, it also sends the pass, and the car saw red.
        for (const event of reply.events.filter(row => row.type === "vehicle_signal_violation")) {
          assert.ok(reply.events.some(row => row.type === "signal_pass" && row.movement_id === event.movement_id), "no pass event");
          assert.match(light?.state ?? "", /^red/);
        }
        light = reply.obs.route?.signal;
        if (actionLevel === "L0") assert.ok(!reply.events.some(event => event.type.endsWith("_violation")), "the core says nothing on the route");
        found.push(...reply.incidents.filter(row => row.type === "red_light" || row.type === "stop_sign")
          .map(row => `${row.type} ${row.movement_id}`));
        return false;
      });
      return found;
    });
    t.diagnostic(`route: ${JSON.stringify(seen[0])} pedals: ${JSON.stringify(seen[1])}`);
    const stops = rows => rows.filter(row => row.startsWith("stop_sign"));
    assert.ok(seen[1].length > 0, "the drive meets a line");
    assert.deepEqual(stops(seen[0]), stops(seen[1]));
    assert.equal(seen[0][0], seen[1][0]);
  });
}

test("a real place: a car told to drive through the traffic is told of the collision, and the caller chooses whether it ends", { skip }, t => {
  const place = { id: "place-chicago-pilsen", traffic: "peak", entry_time_s: 120, duration_s: 260 };
  let crashed = null;
  for (let seed = 1; seed <= 20 && !crashed; seed++) {
    const car = session({ ...place, seed });
    t.after(() => car.close());
    const last = drive(car, { target_speed_mps: 25 }, reply => reply.incidents.some(row => row.type === "collision"));
    if (last.incidents.some(row => row.type === "collision")) crashed = { seed, last };
  }
  assert.ok(crashed, "no collision in 20 seeds");
  assert.equal(crashed.last.end_reason, "ego_collision");
  assert.equal(crashed.last.terminated, true);
  // The same drive, going on: the same step reports it, the episode stays open, and the car can still be sent actions.
  const car = session({ ...place, seed: crashed.seed }, { options: { end_on_collision: false } });
  t.after(() => car.close());
  const hit = drive(car, { target_speed_mps: 25 }, reply => reply.incidents.some(row => row.type === "collision"));
  assert.equal(hit.tick, crashed.last.tick);
  assert.deepEqual(hit.incidents, crashed.last.incidents);
  assert.equal(hit.terminated, false);
  let after = hit, count = 1;
  for (let i = 0; i < 100 && !after.terminated && !after.truncated; i++) {
    after = car.step({ target_speed_mps: 25 });
    count += after.incidents.filter(row => row.type === "collision").length;
  }
  t.diagnostic(`seed ${crashed.seed}, after the collision: ${count} collisions, on road ${Boolean(after.obs.ego)}, ` +
    `physics ${after.obs.ego?.physics_state}, speed ${after.obs.ego?.speed_mps}, applied ${JSON.stringify(after.applied)}, end ${after.end_reason}`);
});

test("a real place: a car on its pedals may also go on after a collision", { skip }, t => {
  const place = { id: "place-chicago-pilsen", traffic: "peak", entry_time_s: 120, duration_s: 260 };
  for (let seed = 1; seed <= 30; seed++) {
    const car = session({ ...place, seed }, { actionLevel: "pedals", options: { end_on_collision: false, route_points: true } });
    t.after(() => car.close());
    const flatOut = reply => ({ ...followRoute(reply), throttle: 1 });
    const hit = drive(car, reply => (reply.obs.ego ? flatOut(reply) : { throttle: 1 }), reply => reply.incidents.some(row => row.type === "collision"));
    if (!hit.incidents.some(row => row.type === "collision")) continue;
    assert.equal(hit.terminated, false);
    let after = hit;
    for (let i = 0; i < 50 && !after.terminated && !after.truncated; i++) after = car.step({ throttle: 1 });
    t.diagnostic(`seed ${seed}, after: on road ${Boolean(after.obs.ego)}, physics ${after.obs.ego?.physics_state}, ` +
      `speed ${after.obs.ego?.speed_mps}, end ${after.end_reason}`);
    return;
  }
  assert.fail("no collision in 30 seeds");
});
