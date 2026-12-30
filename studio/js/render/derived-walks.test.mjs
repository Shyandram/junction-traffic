// Pedestrian signals derived from the vehicle signals (derived-walks.js), and where the scene stands them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createApproximateSiteScenario, planSiteScenario } from "../../../research/site-scenario.mjs";
import { placeArea } from "../../../research/site-selection.mjs";
import { countryData } from "../countries/index.js";
import { PLACES } from "../places.js";
import { buildScenery, originOf } from "../scenery/osm-scenery.js";
import { mergeOsm } from "../scenery/surroundings.js";
import { deriveWalks, derivedWalkState } from "./derived-walks.js";
import { buildScene } from "./scene-builder.js";
import { roadOptions } from "./scene-options.js";
import { countryOf } from "./signal-styles.js";

const turnPoint = ([x, y], k) => { for (let i = 0; i < k; i++) [x, y] = [-y, x]; return [x, y, 0]; };
// Four arms, k quarter turns from the west one, right-hand traffic: straight on, right and left from each, under one group an arm.
function junction({ arrows = false, slip = false } = {}) {
  const lanes = [], movements = [], stop_lines = [], groups = [];
  for (let k = 0; k < 4; k++) {
    const at = p => turnPoint(p, k);
    lanes.push({ id: `in${k}`, width_m: 3.5, centerline_m: [at([-80, -1.75]), at([-16, -1.75])] }, { id: `out${k}`, width_m: 3.5, centerline_m: [at([10, -1.75]), at([80, -1.75])] });
    stop_lines.push({ id: `s${k}`, lane_id: `in${k}`, line_m: [at([-16, -3.4]), at([-16, -0.1])] });
    const make = (id, out, ...path_m) => movements.push({ id: `${id}${k}`, incoming_lane_id: `in${k}`, outgoing_lane_id: `out${out % 4}`, path_m: path_m.map(at) });
    make("ahead", k, [-16, -1.75], [10, -1.75]);
    make("right", k + 3, [-16, -1.75], [-4, -1.75], [-1.75, -4], [-1.75, -10]);
    make("left", k + 1, [-16, -1.75], [0, -1.75], [1.75, 0], [1.75, 10]);
    groups.push({ id: `g${k}`, source_node_id: 1, stop_line_ids: [`s${k}`], movement_ids: [`ahead${k}`, ...(slip ? [] : [`right${k}`]), ...(arrows ? [] : [`left${k}`])] });
    if (arrows) groups.push({ id: `arrow${k}`, source_node_id: 1, stop_line_ids: [`s${k}`], movement_ids: [`left${k}`] });
  }
  return { topology_version: "1", coordinate_frame: { origin: { lat: 25.006, lon: 121.312, elevation_m: 0 } }, lanes, movements, stop_lines, signal_groups: groups };
}
// Over the east arm: the exit of traffic from the west, the approach of traffic from the east.
const EAST = { id: 7, line: [[13, -7, 0], [13, 7, 0]], zebra: true, signals: true };
const lights = states => id => states[id] ?? "red";

test("walk only beside a green, with nothing but turns that give way let over the crossing", () => {
  const { heads: [head], left } = deriveWalks(junction(), [EAST], true);
  assert.deepEqual(left, []);
  assert.deepEqual([head.blocks.toSorted(), head.beside.toSorted()], [["g0", "g2"], ["g1", "g3"]]);
  const shown = states => derivedWalkState(head, lights(states));
  assert.equal(shown({ g1: "green", g3: "green" }), "green");
  assert.equal(shown({ g0: "green" }), "red");
  assert.equal(shown({}), "red", "not in an all-red");
  assert.equal(shown({ g1: "yellow", g3: "yellow" }), "red", "not in the change");
  assert.equal(shown({ g1: "green", g2: "yellow" }), "red");
  assert.equal(shown({ g1: "flashing_yellow" }), "unknown", "dark at a junction that flashes");
});

test("no head where an arrow of the road beside it lets traffic over it", () => {
  const { heads, left } = deriveWalks(junction({ arrows: true }), [EAST], true);
  assert.deepEqual([heads, left], [[], [{ crossing: 7, why: "a signal beside it lets traffic over it" }]]);
});

test("no head where walking cannot be told: turns that do not give way, traffic without a signal, no signals on the map", () => {
  const why = (map, crossing, givesWay) => { const { heads, left } = deriveWalks(map, [crossing], givesWay); assert.deepEqual(heads, []); return left.map(item => item.why); };
  assert.deepEqual(why(junction(), EAST, false), ["no green runs beside it alone"]);
  assert.deepEqual(why(junction({ slip: true }), EAST, true), ["traffic without a signal crosses it"]);
  assert.deepEqual(why(junction(), { ...EAST, line: [[60, -7, 0], [60, 7, 0]] }, true), ["not at the junction's signals"]);
  assert.deepEqual(why(junction(), { ...EAST, signals: false }, true), []);
});

test("the scene stands a head at each kerb, off the road, marked derived; one with a walk group of its own is not drawn twice", () => {
  const map = junction(), walk = built => built.signalHeads.filter(head => head.kind === "pedestrian");
  const built = buildScene({ map }, { crossings: [EAST] }), heads = walk(built);
  assert.equal(heads.length, 2);
  for (const head of heads) assert.ok(head.derived && Math.abs(head.base[1]) > 3.5 && Math.abs(head.base[1]) < 9, JSON.stringify(head.base));
  assert.equal(walk(buildScene({ map })).length, 0);
  const own = { ...map, crosswalks: [{ id: "w", signal_group_id: "walk", path_m: EAST.line }], signal_groups: [...map.signal_groups, { id: "walk", crossing_role: "pedestrian" }] };
  assert.deepEqual(walk(buildScene({ map: own }, { crossings: [EAST] })).map(head => head.derived), [undefined, undefined]);
});

test("the surroundings record which crossings the map puts under signals", () => {
  const node = (id, lon, tags) => ({ type: "node", id, lat: 25.006, lon, ...(tags && { tags }) }), way = (id, nodes, tags) => ({ type: "way", id, nodes, tags });
  const { crossings } = buildScenery({ elements: [node(1, 121.312), node(2, 121.3121, { highway: "crossing", crossing: "traffic_signals" }), node(3, 121.3122), node(4, 121.313), node(5, 121.3131),
    way(10, [1, 2, 3], { highway: "footway", footway: "crossing" }), way(11, [4, 5], { highway: "footway", footway: "crossing", crossing: "marked" })] }, { lat: 25.006, lon: 121.312, elevation_m: 0 });
  assert.deepEqual(crossings.map(item => [item.id, item.signals]), [[10, true], [11, undefined]]);
});

// The real places with the signal plans they run: every tick of two of the longest cycles. What a green lets over a crossing is traced
// here anew: along each path and on over what follows it without a signal, for 60 m.
const cuts = (line, [a, b]) => line.some((p, i) => i && side(line[i - 1], p, a) !== side(line[i - 1], p, b) && side(a, b, line[i - 1]) !== side(a, b, p));
const side = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0;
const bend = path => { const yaw = i => Math.atan2(path.at(i)[1] - path.at(i - 1)[1], path.at(i)[0] - path.at(i - 1)[0]), d = yaw(path.length - 1) - yaw(1); return Math.abs(Math.atan2(Math.sin(d), Math.cos(d))); };
for (const place of PLACES.filter(place => place.snapshots?.length)) {
  test(`${place.id}: over whole cycles a derived walk never meets a green but that of a turn that gives way, and shows both figures`, t => {
    const read = path => readFileSync(new URL(`../../../${path}`, import.meta.url)), bytes = read(place.snapshots[0].path), around = place.surroundings && read(place.surroundings);
    const plan = planSiteScenario(bytes, placeArea(place), { trafficProfile: "mixed", demand: "normal", drivingSide: place.drivingSide, ...(around && { walkSource: around }) });
    const { map, signalCycles, signalIntervals } = createApproximateSiteScenario(plan, { seed: 42, durationSeconds: 180, mixPlace: place });
    const osm = JSON.parse(bytes), country = countryOf(map), scenery = buildScenery(around ? mergeOsm(osm, JSON.parse(around)) : osm, originOf({ map }), { country });
    const built = buildScene({ map }, roadOptions(scenery)), heads = new Map(built.signalHeads.filter(head => head.derived).map(head => [head.groupId, head.derived]));
    const rows = Map.groupBy(signalIntervals, row => row.signal_group_id), at = tick => id => rows.get(id)?.find(row => row.tick <= tick && tick < row.until_tick)?.state;
    const groupOf = new Map(map.signal_groups.filter(group => !group.crossing_role).flatMap(group => group.movement_ids.map(id => [id, group.id])));
    const from = Map.groupBy(map.movements, movement => movement.incoming_lane_id), lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
    const givesWay = countryData(country).walk?.turnsGiveWay || countryData(country).signal?.pedestrian?.turnsGiveWay;
    const step = (path, line, left) => { for (let i = 1; i < path.length && left > 0; i++) { if (cuts(line, [path[i - 1], path[i]])) return { hit: true }; left -= Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]); } return { left }; };
    const reaches = (movement, line, left, turned) => {   // [does it turn before the crossing] for every way over it
      const first = step(movement.path_m, line, left), bent = turned || bend(movement.path_m) > Math.PI / 6;
      if (first.hit) return [bent];
      const lane = lanes.get(movement.outgoing_lane_id), next = lane && first.left > 0 ? step(lane.centerline_m, line, first.left) : {};
      if (next.hit) return [bent];
      return next.left > 0 ? (from.get(lane.id) ?? []).filter(item => !groupOf.has(item.id)).flatMap(item => reaches(item, line, next.left, bent)) : [];
    };
    const longest = Math.max(0, ...signalCycles.groups.map(group => group.cycle_ticks)), until = Math.min(2 * longest, 1800), wrong = [];
    for (const [id, derived] of heads) {
      const { line } = scenery.crossings.find(crossing => `derived:${crossing.id}` === id), seen = new Set();
      const over = map.movements.filter(movement => groupOf.has(movement.id)).flatMap(movement => reaches(movement, line, 60, false).map(turned => ({ group: groupOf.get(movement.id), turned })));
      if (!over.length) wrong.push(`${id} nothing crosses`);
      for (let tick = 0; tick < until; tick++) {
        const state = at(tick), shown = derivedWalkState(derived, state);
        seen.add(shown);
        if (shown === "green") for (const { group, turned } of over) if (state(group) !== "red" && !(turned && givesWay)) wrong.push(`${id} walk against ${group} ${state(group)}`);
      }
      if (![...seen].toSorted().join().match(/^green,red$/)) wrong.push(`${id} shows only ${[...seen]}`);
    }
    t.diagnostic(`${heads.size} crossings, ${until} ticks; left out ${JSON.stringify(built.signalGaps.filter(gap => gap.crossing && gap.why !== "no simulated road under it"))}`);
    assert.deepEqual([...new Set(wrong)], []);
  });
}
