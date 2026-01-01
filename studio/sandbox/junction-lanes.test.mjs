// Multi-lane setting of the signalized junction scene. fixtures/junction-default-scene.json pins the default scene:
// first captured from the pre-multi-lane code (unchanged by the setting), then regenerated once for the sourced
// geometry and signal timing (U §2.2.3 lane width, R §170/§185 cross-section, R §231 clearance, R §221 heads).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { resolveBehaviourLegacy } from "../../physics/behaviour-legacy.js";
import { SandboxWorld } from "./engine.js";
import { SCENARIOS, settingsFor } from "./scenarios.js";

const junction = SCENARIOS.find(scene => scene.id === "junction");

// The test-suite switch, resolved once (Ruling P1b-T2f), and the known failures under "off" (G27 1b Task 3, user decision 5,
// 2026-11-28; census-task-3.md "Known failures"): such a test still runs and is reported as todo under "off", and is an
// ordinary test under "pre-g27".
const SWITCH = resolveBehaviourLegacy(undefined);
const knownOff = id => (SWITCH ? false : `known failure ${id} under "off" (docs/superpowers/research/2026-11-26-g27-p1b-results/census-task-3.md, Known failures ${id})`);
const FIXTURE = new URL("./fixtures/junction-default-scene.json", import.meta.url);
// -0 is written as the string "-0" so the comparison stays strict about signed zeros.
const encode = value => JSON.parse(JSON.stringify(value, (key, item) => (Object.is(item, -0) ? "-0" : item)));
const build = (overrides = {}) => junction.create(settingsFor(junction, overrides));

test("the default junction is the pinned scene", () => {
  assert.deepEqual(encode(build()), JSON.parse(readFileSync(FIXTURE, "utf8")));
});

test("the junction offers the lane and marking settings", () => {
  const field = key => junction.settings.find(item => item.key === key);
  assert.deepEqual(field("lanesPerApproach"), { key: "lanesPerApproach", label: "每向車道數", type: "range", min: 1, max: 3, step: 1, default: 1, unit: " 線" });
  assert.equal(field("leftTurnLane").label, "左轉專用道");
  assert.equal(field("leftTurnLane").default, "off");
  assert.deepEqual(field("leftTurnLane").options.map(([value]) => value), ["off", "on"]);
  assert.deepEqual(field("laneDivider").options.map(([value]) => value), ["lane_dashed", "lane_double_solid", "none"]);
  assert.deepEqual(field("centreLine").options.map(([value]) => value), ["centre_double", "centre_solid", "centre_dashed", "none"]);
  assert.equal(field("solidBeforeStop").type, "range");
  assert.deepEqual(field("stopLineMarking").options.map(([value]) => value), ["on", "off"]);
  assert.deepEqual(field("crosswalkMarking").options.map(([value]) => value), ["on", "off"]);
});

// --- structure of a multi-lane junction -----------------------------------------------------------------------------

const APPROACHES = ["north", "south", "east", "west"];
const groupOf = name => (name === "north" || name === "south" ? "ns" : "ew");
const endHeading = line => Math.atan2(line.at(-1)[1] - line.at(-2)[1], line.at(-1)[0] - line.at(-2)[0]);
const startHeading = line => Math.atan2(line[1][1] - line[0][1], line[1][0] - line[0][0]);
const length = line => Math.hypot(line.at(-1)[0] - line[0][0], line.at(-1)[1] - line[0][1]);

// Lanes of one approach and direction ("in" or "out"), ordered left to right by their adjacency links.
function chain(map, name, direction) {
  const lanes = map.lanes.filter(lane => lane.id.startsWith(`${name}-${direction}`));
  const byId = new Map(lanes.map(lane => [lane.id, lane]));
  const leftmost = lanes.filter(lane => !lane.adjacent_left_id);
  assert.equal(leftmost.length, 1, `${name}-${direction} has one leftmost lane`);
  const ordered = [leftmost[0]];
  while (ordered.at(-1).adjacent_right_id) {
    const next = byId.get(ordered.at(-1).adjacent_right_id);
    assert(next, `${ordered.at(-1).id} links to a lane of the same approach`);
    assert.equal(next.adjacent_left_id, ordered.at(-1).id, "adjacency is reciprocal");
    ordered.push(next);
  }
  assert.equal(ordered.length, lanes.length, `${name}-${direction} lanes form one chain`);
  return ordered;
}

// Turn of a movement from the change of heading between its lanes (right-hand traffic: right is clockwise).
function turnOf(map, movement) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const a = endHeading(lanes.get(movement.incoming_lane_id).centerline_m);
  const b = startHeading(lanes.get(movement.outgoing_lane_id).centerline_m);
  const delta = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return Math.abs(delta) < Math.PI / 4 ? "through" : delta < 0 ? "right" : "left";
}

// The movements each incoming lane may use under the brief's rules, as a set of "incoming>outgoing" pairs.
function permittedPairs(map, leftTurnLane) {
  const pairs = new Set();
  for (const name of APPROACHES) {
    const incoming = chain(map, name, "in");
    const through = leftTurnLane ? incoming.slice(1) : incoming;
    for (const movement of map.movements.filter(item => incoming.some(lane => lane.id === item.incoming_lane_id))) {
      const lane = incoming.find(item => item.id === movement.incoming_lane_id);
      const turn = turnOf(map, movement);
      const ok = turn === "through" ? through.includes(lane) : turn === "left" ? lane === incoming[0] : lane === incoming.at(-1);
      if (ok) pairs.add(`${movement.incoming_lane_id}>${movement.outgoing_lane_id}`);
    }
  }
  return pairs;
}

function checkStructure(map, lanesPerApproach, leftTurnLane) {
  const pairs = map.movements.map(movement => `${movement.incoming_lane_id}>${movement.outgoing_lane_id}`);
  assert.equal(new Set(pairs).size, pairs.length, "every incoming>outgoing pair is unique");
  assert.equal(new Set(map.movements.map(movement => movement.id)).size, map.movements.length, "movement ids are unique");
  assert.equal(new Set(map.lanes.map(lane => lane.id)).size, map.lanes.length, "lane ids are unique");
  const stops = new Map(map.stop_lines.map(stop => [stop.lane_id, stop]));
  const groupOfStop = new Map(map.signal_groups.flatMap(group => group.stop_line_ids.map(id => [id, group.id])));
  for (const name of APPROACHES) {
    const incoming = chain(map, name, "in");
    const outgoing = chain(map, name, "out");
    assert.equal(incoming.length, lanesPerApproach + (leftTurnLane ? 1 : 0), `${name} incoming lanes`);
    assert.equal(outgoing.length, lanesPerApproach, `${name} outgoing lanes`);
    const through = leftTurnLane ? incoming.slice(1) : incoming;
    for (const lane of incoming) {
      const own = map.movements.filter(movement => movement.incoming_lane_id === lane.id);
      const expected = [];
      if (through.includes(lane)) expected.push("through");
      if (lane === incoming[0]) expected.push("left");
      if (lane === incoming.at(-1)) expected.push("right");
      assert.deepEqual(own.map(movement => turnOf(map, movement)).sort(), expected.sort(), `${lane.id} movements`);
      assert.deepEqual([...lane.successors].sort(), own.map(movement => movement.outgoing_lane_id).sort(), `${lane.id} successors`);
      const stop = stops.get(lane.id);
      assert(stop, `${lane.id} has a stop line`);
      assert.equal(groupOfStop.get(stop.id), groupOf(name), `${stop.id} is in its approach's signal group`);
      for (const movement of own) {
        const turn = turnOf(map, movement);
        const target = map.lanes.find(item => item.id === movement.outgoing_lane_id);
        const targetChain = chain(map, target.id.split("-")[0], "out");
        if (turn === "right") assert.equal(target, targetChain.at(-1), "right turns end in the rightmost lane");
        if (turn === "left") assert.equal(target, targetChain[0], "left turns end in the leftmost lane");
        if (turn === "through") assert.equal(targetChain.indexOf(target), through.indexOf(lane), "through keeps its lane");
        assert(map.signal_groups.find(group => group.id === groupOf(name)).movement_ids.includes(movement.id));
      }
    }
  }
}

test("two lanes per approach: linked lanes, turns from the outer lanes only, a stop line per lane", () => {
  checkStructure(build({ lanesPerApproach: 2 }).map, 2, false);
});

test("three lanes per approach have the same structure", () => {
  checkStructure(build({ lanesPerApproach: 3 }).map, 3, false);
});

test("a dedicated left-turn lane carries only the left turn and the other lanes have none", () => {
  for (const lanes of [1, 2, 3]) checkStructure(build({ lanesPerApproach: lanes, leftTurnLane: "on" }).map, lanes, true);
});

test("the default keeps all three turns on its single lane", () => {
  checkStructure(build().map, 1, false);
});

// Lateral extent of lanes across an approach, measured along the approach's right-hand normal.
const project = (point, axis) => point[0] * axis[0] + point[1] * axis[1];
function span(lanes, axis) {
  const values = lanes.flatMap(lane => [...lane.left_boundary_m, ...lane.right_boundary_m]).map(point => project(point, axis));
  return [Math.min(...values), Math.max(...values)];
}

test("crosswalks and stop lines span the whole approach, and stop lines stay clear of the crossing street", () => {
  for (const settings of [{}, { lanesPerApproach: 2 }, { lanesPerApproach: 3, leftTurnLane: "on" }, { leftTurnLane: "on" }]) {
    const { map } = build(settings);
    for (const name of APPROACHES) {
      const incoming = chain(map, name, "in");
      const outgoing = chain(map, name, "out");
      const line = incoming[0].centerline_m;
      const along = [(line.at(-1)[0] - line[0][0]) / length(line), (line.at(-1)[1] - line[0][1]) / length(line)];
      const normal = [along[1], -along[0]];
      const [inMin, inMax] = span(incoming, normal);
      const [outMin] = span(outgoing, normal);
      assert(Math.abs(inMin) < 1e-9 && Math.abs(outMin) < 1e-9, `${name}: lanes start at the centre line and lie right of it`);
      const cross = map.crosswalks.find(item => item.id === `cross-${name}`).polygon_m.map(point => project(point, normal));
      // Outgoing lanes of an approach are the other side of the same arm when seen from the opposite approach.
      const opposite = { north: "south", south: "north", east: "west", west: "east" }[name];
      const [oppositeOutMin] = span(chain(map, opposite, "out"), normal);
      assert(Math.max(...cross) >= inMax + 1.5 - 1e-9, `cross-${name} reaches the right kerb`);
      assert(Math.min(...cross) <= oppositeOutMin - 1.5 + 1e-9, `cross-${name} reaches the left kerb`);
      for (const lane of incoming) {
        const stop = map.stop_lines.find(item => item.lane_id === lane.id).line_m.map(point => project(point, normal));
        const [lo, hi] = span([lane], normal);
        assert(Math.abs(Math.max(...stop) - hi) < 1e-9 && Math.abs(Math.min(...stop) - (lo + 0.1)) < 1e-9, `${lane.id} stop line spans its lane`);
      }
      // The stop line lies at least 7.5 m (the default's 12.5 m minus its 5 m half road) beyond the crossing street.
      const crossing = groupOf(name) === "ns" ? ["east", "west"] : ["north", "south"];
      const reach = Math.max(...crossing.flatMap(other => [...chain(map, other, "in"), ...chain(map, other, "out")])
        .flatMap(lane => [...lane.left_boundary_m, ...lane.right_boundary_m]).map(point => Math.abs(project(point, along))));
      const stopDistance = Math.abs(project(line.at(-1), along));
      assert(stopDistance - reach >= 7.5 - 1e-9, `${name} stop line is clear of the crossing street (${stopDistance} vs ${reach})`);
    }
  }
});

test("lane widths: the single mixed lane is 4.5 m (U §2.2.3), multi-lane approaches 3.5 m (U §2.2.1, H Table 2.2.1)", () => {
  assert(build().map.lanes.every(lane => lane.width_m === 4.5));
  for (const settings of [{ lanesPerApproach: 2 }, { lanesPerApproach: 3, leftTurnLane: "on" }]) {
    const widths = new Set(build(settings).map.lanes.map(lane => lane.width_m));
    assert.deepEqual([...widths], [3.5]);
  }
  assert(build().map.lanes.every(lane => lane.speed_limit_mps === 50 / 3.6), "50 km/h stored exactly");
});

// --- §170 / §185 cross-section, §231 signals, §221 far-side heads ----------------------------------------------------

test("stop line 2 m clear of the crosswalk (§170), crosswalk 3.5 m from the cross-street edge (§185)", () => {
  for (const settings of [{}, { lanesPerApproach: 3, leftTurnLane: "on" }]) {
    const { map } = build(settings);
    for (const name of APPROACHES) {
      const lane = chain(map, name, "in")[0];
      const line = lane.centerline_m;
      const along = [(line.at(-1)[0] - line[0][0]) / length(line), (line.at(-1)[1] - line[0][1]) / length(line)];
      const stop = project(line.at(-1), along);
      const cross = map.crosswalks.find(item => item.id === `cross-${name}`).polygon_m.map(point => project(point, along));
      const clear = Math.min(...cross) - (stop + 0.20);
      assert(Math.abs(clear - 2) < 1e-9, `${name}: clear ${clear}`);
      const crossing = groupOf(name) === "ns" ? ["east", "west"] : ["north", "south"];
      const edge = Math.max(...crossing.flatMap(other => [...chain(map, other, "in"), ...chain(map, other, "out")])
        .flatMap(item => [...item.left_boundary_m, ...item.right_boundary_m]).map(point => Math.abs(project(point, along))));
      assert(Math.abs(-Math.max(...cross) - edge - 3.5) < 1e-9, `${name}: crosswalk setback`);
    }
  }
});

const stateTime = (cycle, state) => cycle.filter(([name]) => name === state).reduce((sum, [, s]) => sum + s, 0);
const cycleLength = cycle => cycle.reduce((sum, [, s]) => sum + s, 0);

test("§231: pedestrian clearance lasts kerb-to-kerb width / 1.0 m/s and ends with the parallel vehicle green", () => {
  for (const settings of [{}, { lanesPerApproach: 2 }, { lanesPerApproach: 3, leftTurnLane: "on" }, { greenNS: 8, greenEW: 8 }]) {
    const { map, signals } = build(settings);
    const cross = map.crosswalks[0].polygon_m;
    const kerbToKerb = Math.hypot(cross[1][0] - cross[0][0], cross[1][1] - cross[0][1]) - 3;
    const lengths = Object.values(signals).map(signal => cycleLength(signal.cycle));
    assert(lengths.every(value => Math.abs(value - lengths[0]) < 1e-9), "all groups share the cycle");
    assert(Object.values(signals).every(signal => signal.cycle.every(([, s]) => s >= 0)));
    for (const [walk, vehicle] of [["walk-ns", "ns"], ["walk-ew", "ew"]]) {
      assert(Math.abs(stateTime(signals[walk].cycle, "yellow") - kerbToKerb / 1.0) < 1e-9, `${walk} clearance`);
      assert(stateTime(signals[walk].cycle, "green") >= 4);
      // Walk (green + clearance) starts and ends with the vehicle green.
      const start = cycle => { let t = 0; for (const [state, s] of cycle) { if (state !== "red") return t; t += s; } return t; };
      assert(Math.abs(start(signals[walk].cycle) - start(signals[vehicle].cycle)) < 1e-9);
      assert(Math.abs(stateTime(signals[walk].cycle, "green") + stateTime(signals[walk].cycle, "yellow") - stateTime(signals[vehicle].cycle, "green")) < 1e-9);
      assert.equal(stateTime(signals[vehicle].cycle, "yellow"), 3, "§231 yellow at ≤ 50 km/h");
    }
  }
  const { signals } = build();
  assert.equal(stateTime(signals.ns.cycle, "green"), 22, "the default greens fit the crossing");
  assert.equal(stateTime(signals.ew.cycle, "green"), 18);
});

test("§221: two far-side vehicle heads per approach, ≥ 10 m past the near stop line, one each side", () => {
  for (const settings of [{}, { lanesPerApproach: 3, leftTurnLane: "on" }]) {
    const { map } = build(settings);
    assert.equal(map.signal_heads.length, 8);
    for (const name of APPROACHES) {
      const line = chain(map, name, "in")[0].centerline_m;
      const along = [(line.at(-1)[0] - line[0][0]) / length(line), (line.at(-1)[1] - line[0][1]) / length(line)];
      const normal = [along[1], -along[0]];
      const heads = map.signal_heads.filter(head => head.id.startsWith(`far-${name}-`));
      assert.equal(heads.length, 2);
      assert(heads.every(head => head.signal_group_id === groupOf(name)));
      assert(heads.every(head => project(head.position_m, along) - project(line.at(-1), along) >= 10));
      assert(heads.every(head => Math.abs(Math.atan2(Math.sin(head.yaw_rad - Math.atan2(along[1], along[0])), Math.cos(head.yaw_rad - Math.atan2(along[1], along[0])))) < 1e-9));
      const sides = heads.map(head => Math.sign(project(head.position_m, normal))).sort();
      assert.deepEqual(sides, [-1, 1]);
    }
  }
});

// --- demand -------------------------------------------------------------------------------------------------------

const turnShares = (map, routes) => {
  const counts = { through: 0, left: 0, right: 0 };
  for (const [from, to] of routes) {
    const movement = map.movements.find(item => item.incoming_lane_id === from && item.outgoing_lane_id === to);
    counts[turnOf(map, movement)]++;
  }
  return Object.fromEntries(Object.entries(counts).map(([key, value]) => [key, value / routes.length]));
};

test("demand lists every permitted lane pair and keeps the through/turn weighting", () => {
  const base = build();
  for (const settings of [{ lanesPerApproach: 2 }, { lanesPerApproach: 3 }, { lanesPerApproach: 2, leftTurnLane: "on" }, { lanesPerApproach: 3, leftTurnLane: "on", turnShare: 0.6 }]) {
    const scene = build(settings);
    const reference = settings.turnShare ? build({ turnShare: settings.turnShare }) : base;
    const permitted = permittedPairs(scene.map, settings.leftTurnLane === "on");
    for (const [index, entry] of scene.demand.entries()) {
      const routes = entry.route;
      assert(routes.every(route => permitted.has(route.join(">"))), `${entry.prefix} routes use permitted lanes`);
      const approachPairs = [...permitted].filter(pair => pair.startsWith(`${entry.prefix}-in`));
      assert.deepEqual([...new Set(routes.map(route => route.join(">")))].sort(), approachPairs.sort(), `${entry.prefix} lists every permitted pair`);
      const shares = turnShares(scene.map, routes);
      const expected = turnShares(reference.map, reference.demand[index].route);
      for (const key of ["through", "left", "right"]) assert(Math.abs(shares[key] - expected[key]) < 1e-9, `${entry.prefix} ${key} share`);
      assert.equal(entry.rate_vph, reference.demand[index].rate_vph);
    }
  }
});

// --- markings -----------------------------------------------------------------------------------------------------

test("dividers get a solid no-lane-change section before the stop line; marking settings reach the map", () => {
  const { map } = build({ lanesPerApproach: 2, solidBeforeStop: 30 });
  for (const name of APPROACHES) {
    const [left, right] = chain(map, name, "in");
    assert.equal(left.left_marking, undefined, "the centre line keeps the derived double yellow");
    const total = length(right.centerline_m);
    assert.deepEqual(right.left_marking, [
      { style: "lane_dashed", from_m: 0, to_m: total - 30 }, { style: "lane_double_solid", from_m: total - 30, to_m: total }]);
    for (const lane of chain(map, name, "out")) assert.equal(lane.left_marking, undefined);
  }
  const none = build({ lanesPerApproach: 2, solidBeforeStop: 0, laneDivider: "none", centreLine: "centre_solid" }).map;
  for (const name of APPROACHES) {
    const [left, right] = chain(none, name, "in");
    assert.equal(right.left_marking, "none");
    assert.equal(left.left_marking, "centre_solid");
    const [outLeft, outRight] = chain(none, name, "out");
    assert.equal(outRight.left_marking, "none");
    assert.equal(outLeft.left_marking, "centre_solid");
  }
  const plain = build({ lanesPerApproach: 2, solidBeforeStop: 0 }).map;
  assert(plain.lanes.every(lane => lane.left_marking === undefined && lane.right_marking === undefined), "dashed with no solid section is derived");
  const hidden = build({ stopLineMarking: "off", crosswalkMarking: "off" }).map;
  assert(hidden.stop_lines.every(stop => stop.painted === false));
  assert(hidden.crosswalks.every(crossing => crossing.painted === false));
  const shown = build({ lanesPerApproach: 3 }).map;
  assert(shown.stop_lines.every(stop => !("painted" in stop)) && shown.crosswalks.every(crossing => !("painted" in crossing)));
});

// --- closed-loop runs ---------------------------------------------------------------------------------------------

function run(settings, durationS) {
  const world = new SandboxWorld(junction, settingsFor(junction, { seed: 7, maxFrames: 0, ...settings }));
  const permitted = permittedPairs(world.map, settings.leftTurnLane === "on");
  const types = new Map();
  const seen = new Set();
  const completions = [];
  while (world.time < durationS) {
    const { events } = world.step({ observe: false });
    for (const event of events) {
      if (event.type === "spawn") types.set(event.agent_id, event.agent_type);
      if (event.type === "despawn" && types.has(event.agent_id) && types.get(event.agent_id) !== "pedestrian") completions.push(world.time);
    }
    for (const agent of world.agents.values()) {
      if (agent.type === "pedestrian" || !agent.route || seen.has(agent.id)) continue;
      seen.add(agent.id);
      const ids = agent.route.laneIds;
      if (ids.length === 2) assert(permitted.has(ids.join(">")), `${agent.id} spawned on a permitted lane pair (${ids.join(">")})`);
    }
  }
  return { completions, spawned: seen.size, world };
}

for (const settings of [{ lanesPerApproach: 2 }, { lanesPerApproach: 3 }, { lanesPerApproach: 2, leftTurnLane: "on" }, { lanesPerApproach: 3, leftTurnLane: "on" }]) {
  // Only the three-lane case without a left-turn lane is a known failure (K3-R2).
  const known = settings.lanesPerApproach === 3 && settings.leftTurnLane === undefined ? knownOff("K3-R2") : false;
  test(`600 s at ${JSON.stringify(settings)} keeps completing trips on permitted lanes`, { todo: known }, () => {
    const { completions, spawned } = run(settings, 600);
    assert(spawned > 100, `vehicles spawned (${spawned})`);
    const marks = [0, ...completions, 600];
    let longest = 0;
    for (let i = 1; i < marks.length; i++) longest = Math.max(longest, marks[i] - marks[i - 1]);
    assert(longest < 180, `longest stretch without a completed trip ${longest.toFixed(1)} s (${completions.length} completed)`);
  });
}

test("rules.describe() still finds one signalized junction with every incoming lane", () => {
  const world = new SandboxWorld(junction, settingsFor(junction, { seed: 7, maxFrames: 0, lanesPerApproach: 3, leftTurnLane: "on" }));
  const { junctions } = world.rules.describe();
  assert.equal(junctions.length, 1);
  assert(junctions[0].signalized);
  assert.equal(junctions[0].approaches.length, 16);
});
