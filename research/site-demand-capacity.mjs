// Demand against capacity at a place, from published values and not from the run: the degree of saturation of every signalled
// approach (flow x cycle / (saturation flow x green)) and of every give-way movement (gap-acceptance capacity). Descriptive.
//   node research/site-demand-capacity.mjs CASE [--level normal] [--seed 1] [--snapshots DIR]
import { parseArgs } from "node:util";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { caseInput } from "./site-demand-case.mjs";

const SATURATION = 1900; // HCM base, pc/h/ln
const MOTORCYCLE_PCU = 0.4;
const CRITICAL_GAP_S = 5.5, FOLLOW_UP_S = 3; // ASSUMED: inside HCM's 4.1-7.5 s and 2.2-3.5 s

const { values, positionals: [id] } = parseArgs({ allowPositionals: true,
  options: { level: { type: "string", default: "normal" }, seed: { type: "string", default: "1" }, snapshots: { type: "string" } } });
const { bytes, area, place, settings } = await caseInput(id, values.level, values.snapshots);
const scenario = createApproximateSiteScenario(planSiteScenario(bytes, area, settings), { seed: Number(values.seed), durationSeconds: 1800, mixPlace: place });
const { map, arrivals, signalCycles } = scenario;
const stepS = scenario.manifest.step_ns / 1e9, seconds = scenario.manifest.duration_ticks * stepS;
const flows = new Map();
for (const { type, route_lane_ids: lanes } of arrivals) for (let index = 1; index < lanes.length; index++) {
  const movement = `join:${lanes[index - 1]}>${lanes[index]}`;
  flows.set(movement, (flows.get(movement) ?? 0) + (type === "motorcycle" ? MOTORCYCLE_PCU : 1) * 3600 / seconds);
}
const timing = new Map((signalCycles.groups ?? []).map(row => [row.signal_group_id, row]));
const round = value => Math.round(value * 100) / 100;

const signalled = [];
for (const group of map.signal_groups ?? []) {
  const phase = timing.get(group.id);
  if (!phase || group.crossing_role) continue;
  const own = map.movements.filter(movement => group.movement_ids.includes(movement.id));
  const lanes = new Set(own.map(movement => movement.incoming_lane_id));
  const flow = own.reduce((sum, movement) => sum + (flows.get(movement.id) ?? 0), 0);
  const cycle = phase.cycle_ticks * stepS;
  const green = ((phase.green_until_tick - phase.green_from_tick + phase.cycle_ticks) % phase.cycle_ticks) * stepS;
  signalled.push({ group: group.id, lanes: lanes.size, pcu_h: Math.round(flow), green_s: green, cycle_s: cycle,
    x: round(flow * cycle / (SATURATION * lanes.size * green)), source: phase.source });
}
// Permissive lefts (signalled movements that give way) against the cross-product rule of US practice (Colorado DOT, Left Turn
// Treatment Guidelines 2023; the same figures in Utah UT-19.04): protected phasing is considered where left volume x opposing
// volume exceeds 50,000 with one opposing lane, 100,000 with two or more.
const byId = new Map(map.movements.map(movement => [movement.id, movement]));
const signalMovements = new Set((map.signal_groups ?? []).flatMap(group => group.movement_ids));
const permissive = (map.yield_rules ?? []).filter(rule => signalMovements.has(rule.movement_id) && flows.get(rule.movement_id))
  .map(rule => {
    const left = flows.get(rule.movement_id);
    const against = rule.priority_movement_ids.reduce((sum, id) => sum + (flows.get(id) ?? 0), 0);
    const lanes = new Set(rule.priority_movement_ids.map(id => byId.get(id)?.incoming_lane_id)).size;
    return { movement: rule.movement_id, left_pcu_h: Math.round(left), against_pcu_h: Math.round(against), opposing_lanes: lanes,
      product: Math.round(left * against), protect: left * against > (lanes > 1 ? 100000 : 50000) };
  });
const giveWay = [];
for (const rule of map.yield_rules ?? []) {
  const flow = flows.get(rule.movement_id);
  if (!flow || signalMovements.has(rule.movement_id)) continue;
  const against = rule.priority_movement_ids.reduce((sum, movement) => sum + (flows.get(movement) ?? 0), 0) / 3600;
  const capacity = against > 0 ?
    3600 * against * Math.exp(-against * CRITICAL_GAP_S) / (1 - Math.exp(-against * FOLLOW_UP_S)) : 3600 / FOLLOW_UP_S;
  giveWay.push({ movement: rule.movement_id, pcu_h: Math.round(flow), against_pcu_h: Math.round(against * 3600), x: round(flow / capacity) });
}
// Two movements that each give way to the other: a ring of the rules themselves, before any vehicle.
const gives = new Map((map.yield_rules ?? []).map(rule => [rule.movement_id, new Set(rule.priority_movement_ids)]));
const mutual = [...gives].flatMap(([a, others]) => [...others].filter(b => a < b && gives.get(b)?.has(a)).map(b => [a, b]));
const worst = list => list.sort((a, b) => b.x - a.x);
console.log(JSON.stringify({ case: id, level: values.level, signalled: worst(signalled), give_way: worst(giveWay),
  mutual_yields: mutual, permissive_lefts: permissive.sort((a, b) => b.product - a.product), over_capacity: signalled.filter(row => row.x > 1).length + giveWay.filter(row => row.x > 1).length }));
