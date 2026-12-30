// Signal plans of an imported place with a demand level: opposing approaches share a stage, the change between stages follows the
// country's published rule, and cycle and splits follow the demand (design: docs/superpowers/specs/2026-12-24-place-demand-design.md).
// No junction is coordinated with another: no published offsets are used. Without a demand level the importer's old plan stays.
//
// TW: 道路交通標誌標線號誌設置規則 §231 (law.moj.gov.tw K0040014, the attached table read 2026-12-24): all-red for through traffic
//     (W+L)/V, W from the near stop line to the far road, L = 6 m, V the speed limit in m/s; at least 1 s; pedestrians walk 1.0 m/s.
// US: ITE red clearance (W+L)/V with L = 20 ft, between 1 and 6 s (MUTCD 4F.17).
// GB: Traffic Signs Manual ch. 6: intergreen from table 6-1 by the difference x of the distances to the collision point (6.6.2);
//     minimum green 7 s (6.11.3); lost time = intergreens less 1 s each (7.4.1); cycles over 120 s not recommended (6.2.1);
//     motor cycle 0.4 PCU (table 7-1).
// Protected lefts: an approach with a left-turn lane of its own, whose left volume x opposing volume passes 50,000 (one opposing lane) or
//     100,000 (two or more; Colorado DOT Left Turn Treatment Guidelines 2023, the same in Utah UT-19.04; US figures, ASSUMED elsewhere: no
//     Taiwanese figure found in 公路容量手冊 ch. 11), turns on an arrow after the through stage. Taiwan: the arrow comes with a 左彎待轉區線
//     (設置規則 §184, §230), so the map names the stage pair (import_metadata.left_wait).
//     A junction with published splits (PUBLISHED_SPLITS) has its arrows from them whatever the volume, and turns on the round green
//     before the arrow too, giving way.
// Everywhere: Webster's cycle C = (1.5 L + 5) / (1 - Y) and green in proportion to y. ASSUMED: saturation 1900 PCU per lane and hour,
// the GB figures (7 s, 120 s, lost time, PCU) in other countries, and a walk of 7 s plus the crossing at 1.0 m/s beside each green
// (crossings are not all mapped, and people cross anyway).
import { signalTimingFor } from "../studio/js/country-coarse.js";
import { countryData } from "../studio/js/countries/index.js";
import { pathsMeet } from "./site-priority-controls.mjs";
import { publishedJunction, splitPhases, splitsAt } from "./site-signal-published.mjs";

const SATURATION_PCU_H = 1900;
export const MOTORCYCLE_PCU = 0.4;
const MIN_GREEN_S = 7, WALK_S = 7, WALK_MPS = 1, MAX_CYCLE_S = 120;
const INTERGREEN_GB = [[9, 5], [18, 6], [27, 7], [37, 8], [46, 9], [55, 10], [64, 11], [Infinity, 12]];
const OPPOSING_RAD = 150 * Math.PI / 180;
const ACROSS_RAD = Math.PI / 4, U_TURN_RAD = 2.9;
// The gap and look-ahead of signed give-way junctions (site-priority-controls.mjs), for a turn across the opposing stream.
export const MIN_GAP_S = 3, LOOKAHEAD_M = 30;
const PROTECT_PCU2 = { one: 50000, more: 100000 };

const headingOf = (from, to) => Math.atan2(to[1] - from[1], to[0] - from[0]);
const between = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const lengthOf = path => path.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - path[i][0], p[1] - path[i][1]), 0);

// Turn of a movement, positive to the left.
function turnOf(movement, lanes) {
  const from = lanes.get(movement.incoming_lane_id).centerline_m, to = lanes.get(movement.outgoing_lane_id).centerline_m;
  return between(headingOf(from.at(-2), from.at(-1)), headingOf(to[0], to[1]));
}

/** The stages of every signalled node: opposing approaches together where each of their meeting movements is a turn across the other,
 *  and the map with that said: across-turns give way, and only movements that meet exclude each other inside a stage. With the demand
 *  (flows: movement id -> PCU per hour; hour: of the day) a heavy left turn with its own lane gets a stage of its own. */
export function signalStages(map, { flows, hour } = {}) {
  return stagesFor(map, pairApproaches(map, hour), flows);
}

/** What of the stages no flow decides: for each node the approaches that run together, what of each could turn on an arrow of its own
 *  (rest, arrow: the group in two parts; limit: the volume product above which it does, null: always), and who gives way to whom. */
export function pairApproaches(map, hour) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const movements = new Map(map.movements.map(movement => [movement.id, movement]));
  const left = map.import_metadata.driving_side === "left";
  const { country } = signalTimingFor(map.import_metadata.area.origin), { uTurnAcross } = countryData(country).signalPlan;
  // A U-turn comes out as half a turn to either side; it is always made across the opposing stream. Not yet in Taiwan, where it
  // changes the measured plans of A05 and Hsinchu (their opposing approaches run one after the other because of it).
  const across = movement => {
    const turn = turnOf(movement, lanes);
    return uTurnAcross && Math.abs(turn) > U_TURN_RAD || (left ? -1 : 1) * turn > ACROSS_RAD;
  };
  const free = new Map(); // movement id -> movements it no longer excludes
  const groups = map.signal_groups.filter(group => !group.crossing_role);
  const nodes = [...Map.groupBy(groups, group => group.source_node_id)].map(([node, list]) => {
    const rows = list.map(group => {
      const own = group.movement_ids.map(id => movements.get(id));
      const line = lanes.get(own[0].incoming_lane_id).centerline_m;
      return { group, own, heading: headingOf(line.at(-2), line.at(-1)) };
    });
    // Pairs that can run together, most nearly opposite first.
    const pairs = rows.flatMap((a, i) => rows.slice(i + 1).map(b => ({ a, b, angle: Math.abs(between(a.heading, b.heading)) })))
      .filter(({ a, b, angle }) => angle >= OPPOSING_RAD &&
        a.own.every(x => b.own.every(y => !pathsMeet(x, y) || across(x) || across(y))))
      .sort((p, q) => q.angle - p.angle);
    const taken = new Set(), together = [];
    const published = publishedJunction(map, list, hour);
    const splits = splitsAt(map, rows.map(row => lanes.get(row.own[0].incoming_lane_id).centerline_m.at(-1)));
    for (const { a, b } of pairs) {
      if (taken.has(a) || taken.has(b)) continue;
      taken.add(a).add(b);
      const sides = [[a, b], [b, a]].map(([mine, theirs]) => {
        const lefts = mine.own.filter(across);
        const lanesOf = new Set(mine.own.map(movement => movement.incoming_lane_id));
        const own = [...lanesOf].filter(lane => mine.own.every(movement => movement.incoming_lane_id !== lane || across(movement)));
        const opposing = theirs.own.filter(movement => !across(movement));
        const limit = new Set(opposing.map(movement => movement.incoming_lane_id)).size > 1 ? PROTECT_PCU2.more : PROTECT_PCU2.one;
        if (published || !own.length || own.length === lanesOf.size) return { group: mine.group };
        const part = (id, lanes) => ({ ...mine.group, id,
          movement_ids: mine.group.movement_ids.filter(key => lanes.has(movements.get(key).incoming_lane_id)),
          stop_line_ids: mine.group.stop_line_ids?.filter(key => lanes.has(key.slice("stop:".length))) });
        return { group: mine.group, own, lefts: lefts.map(movement => movement.id), opposing: opposing.map(movement => movement.id), limit: splits ? null : limit,
          rest: part(mine.group.id, new Set([...lanesOf].filter(lane => !own.includes(lane)))), arrow: part(`${mine.group.id}:left`, new Set(own)) };
      });
      const yields = [];
      for (const [mine, theirs] of [[a.own, b.own], [b.own, a.own]]) for (const x of mine) for (const y of theirs) {
        if (!pathsMeet(x, y)) free.set(x.id, (free.get(x.id) ?? new Set()).add(y.id));
        else if (across(x) && !across(y)) yields.push([x.id, y.id]);
      }
      together.push({ sides, yields });
    }
    return { node, pairs: together, alone: rows.filter(row => !taken.has(row)).map(row => row.group) };
  });
  const changed = map.movements.map(movement => !free.has(movement.id) || !movement.conflict_movement_ids ? movement :
    { ...movement, conflict_movement_ids: movement.conflict_movement_ids.filter(id => !free.get(movement.id).has(id)) });
  return { nodes, movements: changed, leftWait: countryData(country).signalPlan.leftWait };
}

/** The stages for the flows (movement id -> PCU per hour), and the map with them. */
export function stagesFor(map, { nodes, movements, leftWait }, flows = new Map()) {
  const stages = new Map(); // source node -> [[group]]
  const yields = new Map(); // movement id -> movements it gives way to
  const split = new Map(), waits = []; // group id -> [through part, arrow part]
  const volume = ids => ids.reduce((sum, id) => sum + (flows.get(id) ?? 0), 0);
  for (const { node, pairs, alone } of nodes) {
    const together = [];
    for (const { sides, yields: ways } of pairs) {
      const through = [], arrows = [], protectedIds = new Set();
      for (const { group, own, lefts, opposing, limit, rest, arrow } of sides) {
        if (!arrow || limit !== null && !(volume(lefts) * volume(opposing) > limit)) {
          through.push(group);
          continue;
        }
        through.push(rest);
        arrows.push(arrow);
        split.set(group.id, [rest, arrow]);
        if (limit !== null) for (const key of arrow.movement_ids) protectedIds.add(key);
        if (leftWait) waits.push({ through_stage: rest.id, left_stage: arrow.id, incoming_lane_ids: own });
      }
      together.push(through, ...(arrows.length ? [arrows] : []));
      // A left on its arrow never runs beside what it would give way to.
      for (const [id, priority] of ways) if (!protectedIds.has(id)) yields.set(id, [...yields.get(id) ?? [], priority]);
    }
    stages.set(node, [...together, ...alone.map(group => [group])]);
  }
  const rules = new Map((map.yield_rules ?? []).map(rule => [rule.movement_id, rule]));
  for (const [id, priorities] of yields) rules.set(id, rules.has(id) ?
    { ...rules.get(id), priority_movement_ids: [...new Set([...rules.get(id).priority_movement_ids, ...priorities])] } :
    { id: `yield:${id}`, movement_id: id, priority_movement_ids: priorities, min_gap_s: MIN_GAP_S, priority_lookahead_m: LOOKAHEAD_M });
  return { stages, map: { ...map, movements, ...(rules.size && { yield_rules: [...rules.values()] }),
    ...(split.size && { signal_groups: map.signal_groups.flatMap(group => split.get(group.id) ?? [group]) }),
    ...(waits.length && { import_metadata: { ...map.import_metadata, left_wait: waits } }) } };
}

// Distance along each of two paths to where they come closest (1 m samples).
function collisionDistances(a, b) {
  const samples = path => path.slice(1).reduce((list, p, i) => {
    const q = path[i], length = Math.hypot(p[0] - q[0], p[1] - q[1]), at = list.at(-1).s;
    for (let k = 1, n = Math.ceil(length); k <= n; k++) list.push({ x: q[0] + (p[0] - q[0]) * k / n, y: q[1] + (p[1] - q[1]) * k / n, s: at + length * k / n });
    return list;
  }, [{ x: path[0][0], y: path[0][1], s: 0 }]);
  let best;
  const other = samples(b);
  for (const p of samples(a)) for (const q of other) {
    const gap = Math.hypot(p.x - q.x, p.y - q.y);
    if (!best || gap < best.gap) best = { gap, a: p.s, b: q.s };
  }
  return best;
}

/** The figures of planJunction, for its C++ (native/map/place_signals.cpp). */
export const PLAN_FIGURES = { saturation_pcu_h: SATURATION_PCU_H, motorcycle_pcu: MOTORCYCLE_PCU, min_green_s: MIN_GREEN_S, walk_s: WALK_S, walk_mps: WALK_MPS,
  max_cycle_s: MAX_CYCLE_S, across_rad: ACROSS_RAD, speed_mps: 50 / 3.6, intergreen: INTERGREEN_GB.filter(([limit]) => limit < Infinity), longest_intergreen_s: INTERGREEN_GB.at(-1)[1] };

/** country: ISO code or null; flows: movement id -> PCU per hour; timing: signalTimingFor's row; yellowS(group). */
export function planJunction(map, { stages, country, flows, redYellowS, yellowS, walkBeside }) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const movements = new Map(map.movements.map(movement => [movement.id, movement]));
  const of = stage => stage.flatMap(group => group.movement_ids.map(id => movements.get(id)));
  const speed = movement => lanes.get(movement.incoming_lane_id).source_speed_mps ?? 50 / 3.6;
  // Amber and all-red after stage i, before stage i + 1.
  const change = stages.map((stage, i) => {
    const yellow = Math.max(...stage.map(yellowS));
    if (stages.length === 1) return { yellow, allRed: 1 };
    if (countryData(country).signalPlan.intergreenByDistance) {
      let x = 0;
      for (const a of of(stage)) for (const b of of(stages[(i + 1) % stages.length])) {
        const hit = collisionDistances(a.path_m, b.path_m);
        if (hit.gap < 2) x = Math.max(x, hit.a - hit.b);
      }
      const intergreen = INTERGREEN_GB.find(([limit]) => x <= limit)[1];
      return { yellow, allRed: Math.max(0, intergreen - yellow - redYellowS) };
    }
    const through = of(stage).filter(movement => Math.abs(turnOf(movement, lanes)) <= ACROSS_RAD);
    const clear = Math.max(...(through.length ? through : of(stage)).map(movement =>
      (lengthOf(movement.path_m) + countryData(country).signalPlan.vehicle_m) / speed(movement)));
    const allRed = Math.max(1, Math.ceil(clear));
    const most = countryData(country).signalPlan.maxAllRed_s;
    return { yellow, allRed: most ? Math.min(most, allRed) : allRed };
  });
  // Flow per lane of the busiest approach of each stage, as a share of saturation.
  const y = stages.map(stage => Math.max(...stage.map(group => {
    const own = group.movement_ids.map(id => movements.get(id));
    return own.reduce((sum, movement) => sum + (flows.get(movement.id) ?? 0), 0) /
      (new Set(own.map(movement => movement.incoming_lane_id)).size * SATURATION_PCU_H);
  })));
  // The road a stage's walkers cross is the widest of the other stages' roads, both directions.
  const width = group => {
    const lane = lanes.get(movements.get(group.movement_ids[0]).incoming_lane_id);
    return map.lanes.filter(row => row.source_segment_id === lane.source_segment_id).reduce((sum, row) => sum + row.width_m, 0);
  };
  const minimum = stages.map((stage, i) => {
    if (stage.every(group => group.id.endsWith(":left"))) return MIN_GREEN_S; // no one walks beside an arrow
    const crossed = stages.flatMap((other, j) => j === i ? [] : other.map(width));
    return walkBeside && crossed.length ? Math.max(MIN_GREEN_S, WALK_S + Math.max(...crossed) / WALK_MPS) : MIN_GREEN_S;
  });
  const lost = change.reduce((sum, row) => sum + Math.max(0, row.yellow + row.allRed + redYellowS - 1), 0);
  const total = y.reduce((sum, value) => sum + value, 0);
  const webster = total < 1 ? (1.5 * lost + 5) / (1 - total) : MAX_CYCLE_S;
  const cycle = Math.min(MAX_CYCLE_S, webster);
  const greens = y.map((value, i) => Math.max(minimum[i], total > 0 ? (cycle - lost) * value / total - 1 : 0));
  return { change, greens, critical_ratio: Math.round(total * 100) / 100, over_capacity: total >= 0.9 };
}

/** The phases of one node by its published splits, or null; change: of planJunction. */
export function splitJunction(map, stages, change, hour) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane])), movements = new Map(map.movements.map(movement => [movement.id, movement]));
  const lineOf = group => lanes.get(movements.get(group.movement_ids[0]).incoming_lane_id).centerline_m;
  const plan = splitsAt(map, stages.flat().map(group => lineOf(group).at(-1)));
  return plan && hour !== undefined ? splitPhases(plan, stages.map(groups => ({ groups, heading: headingOf(...lineOf(groups[0]).slice(-2)),
    arrow: groups.every(group => group.id.endsWith(":left")) })), change, hour) : null;
}
