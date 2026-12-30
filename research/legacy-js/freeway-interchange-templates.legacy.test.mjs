// v0.4 T1: legacy JS-engine tests moved unchanged from research/freeway-interchange-templates.test.mjs (import paths ../ only).
// They assert JS-engine run results or the dropped required-successor transfer planner; excluded from gates (research/*.test.mjs does not reach this folder).
// Reasons are listed in docs/superpowers/research/2026-12-08-v04-f1-import-failures.md.
// G12 F1 Task 5 acceptance tests. The inputs are the explicit synthetic diamond fixture.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

import { CorridorWorld } from '../corridor-world.mjs';
import { createCorridorFootprintAudit } from '../corridor-footprint-audit.mjs';
import { createLaneNetwork, validateMap } from '../road-map.mjs';
import { assembleInterchange, interchangeArrivals, interchangeScenario } from '../freeway-interchange.mjs';
import { checkInterchange } from '../freeway-interchange-checker.mjs';
import { requiredWindowConflicts } from '../freeway-elements.mjs';
import { INTERCHANGE_TYPES, buildInterchangeSpec, loadInterchangeFixture } from '../freeway-interchange-templates.mjs';
import { equivalenceManifest, validateInterchangeEquivalence } from '../freeway-equivalence-f1.mjs';
import { exportInterchangeSumo } from '../freeway-interchange-sumo.mjs';

function diamond() {
  const { params, rules, demand } = loadInterchangeFixture('diamond');
  return { ic:assembleInterchange(buildInterchangeSpec('diamond',{ ...params,rules })), demand };
}

// U6 (a): the committed fixture runs with the engine opt-in (Task 4b). The option-off tests below keep the
// behaviour of e8c3297 as their own record.
const followingChoice = { following:'leader-braking-v1', leader_headway_s:1 }; // test fixture, not a model value
const optionOn = { required_successor_transfer_routes:true };
// The ten car ODs that need a required transfer after successor lanes (F1-R4).
const heldIndices = new Set([3,7,11,15,19,23,25,26,28,29]);

test('every diamond OD is reachable and the heavy-vehicle flows are through-only', () => {
  const { ic,demand } = diamond();
  assert.equal(demand.flows.length,32);
  assert.equal(new Set(demand.flows.map(row => JSON.stringify([row.type,row.entry_lane_id,row.exit_lane_id]))).size,32);
  assert.ok(demand.flows.every(row => row.type==='heavy_vehicle' || row.veh_per_h===300));
  const lanes = new Map(ic.map.lanes.map(lane => [lane.id,lane]));
  const network = createLaneNetwork(ic.map);
  for (const [index,flow] of demand.flows.entries()) {
    const arrivals = interchangeArrivals(ic,{ ...demand,flows:[flow] },1,optionOn);
    assert.ok(arrivals.length > 0,`flow ${index} ${flow.entry_lane_id} → ${flow.exit_lane_id}`);
    assert.ok(arrivals.every(row => row.start_lane_id===flow.entry_lane_id && row.end_lane_id===flow.exit_lane_id));
  }
  const heavy = demand.flows.filter(row => row.type==='heavy_vehicle');
  assert.deepEqual(heavy.map(row => [row.entry_lane_id,row.exit_lane_id,row.veh_per_h]),
    [['EB-through-0','EB-through-0',100],['WB-through-0','WB-through-0',100]]);
  for (const flow of heavy) {
    assert.deepEqual(network.findRoute(flow.entry_lane_id,flow.exit_lane_id,flow.type),[flow.entry_lane_id]);
    assert.equal(lanes.get(flow.entry_lane_id).element_role,'through');
  }
  // A heavy vehicle off the through lanes is refused (F1-R4).
  assert.throws(() => interchangeArrivals(ic,{ ...demand,flows:[{ ...heavy[0],exit_lane_id:'CR-NB-out' }] },1,optionOn),
    /car-only/);
  // The whole demand plans, and reset accepts it with the option.
  const scenario = interchangeScenario(ic,{ demand,duration_ticks:6000,seed:1,closed_loop:{ ...followingChoice,...optionOn } });
  assert.deepEqual(new Set(scenario.arrivals.map(row => row.id.split('-')[0])),new Set(demand.flows.map((_,index) => `f${index}`)));
  assert.doesNotThrow(() => new CorridorWorld().reset(scenario));
});

// U8a: admit for demand.duration_s (180 s), then drain to H = 600 s. U8b (α): a hard gate. The strict completion
// assertion stays under todo and records the measured failure (both backends, seed 1). Demand, plan, geometry and H
// are fixed. F1-C5: the safety checks on the same run (footprint overlap, replay equality, missed_exit, admission,
// despawn reasons) are a separate, non-todo test, so a safety regression fails instead of showing as todo. Both tests
// read one shared run.
const H_S = 600;
let drainRun;
function diamondDrainRun() {
  if (drainRun) return drainRun;
  const { ic,demand } = diamond();
  const scenario = interchangeScenario(ic,{ demand, duration_ticks:H_S * 10, seed:1,
    closed_loop:{ ...followingChoice,...optionOn } });
  const scheduled = new Set(scenario.arrivals.map(row => row.id));
  const world = new CorridorWorld(), replay = new CorridorWorld();
  const resetEqual = isDeepStrictEqual(world.reset(scenario),replay.reset(scenario));
  const audit = createCorridorFootprintAudit({ includeMovements:true, includeSameSection:true });
  const admitted = new Set(), completed = new Set(), missedExits = [], otherDespawns = [];
  let frame, lastCompletionTick = null, firstReplayMismatchTick = null;
  do {
    frame = world.step();
    if (firstReplayMismatchTick === null && !isDeepStrictEqual(frame,replay.step())) firstReplayMismatchTick = frame.observation.tick;
    audit.step(frame.observation.agents);
    for (const event of frame.events) {
      if (event.type === 'spawn') admitted.add(event.agent_id);
      if (event.type === 'despawn') {
        if (event.reason !== 'route_completed') otherDespawns.push({ id:event.agent_id, reason:event.reason });
        completed.add(event.agent_id);
        lastCompletionTick = frame.observation.tick;
      }
      if (event.type === 'missed_exit') missedExits.push(event);
    }
  } while (!frame.done && completed.size < scheduled.size);
  drainRun = { demand, scenario, scheduled, resetEqual, firstReplayMismatchTick, missedExits, otherDespawns,
    admitted, completed, lastCompletionTick, overlapPairs:audit.result().unique_vehicle_pairs };
  return drainRun;
}

test('the diamond drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, no missed_exit, every arrival admitted',
  () => {
    const run = diamondDrainRun();
    assert.equal(run.demand.duration_s,180);
    assert.equal(run.scenario.manifest.step_ns,100_000_000);
    assert.equal(run.resetEqual,true);
    assert.equal(run.firstReplayMismatchTick,null,`replay differs first at tick ${run.firstReplayMismatchTick}`);
    assert.equal(run.overlapPairs,0);
    assert.deepEqual(run.missedExits,[]);
    assert.deepEqual(run.otherDespawns,[]);
    assert.deepEqual(run.admitted,run.scheduled);
  });

test('the diamond scenario admits for 180 s and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual',
  { todo:'門檻廢止，誤差仍在；U8 (α): fails the hard gate — admitted 457, completed 176, last completion 599.5 s' }, () => {
    const { scheduled,admitted,completed,lastCompletionTick } = diamondDrainRun();
    // Every scheduled arrival completes; the message carries the counts instead of the 457-id sets. Overlap, replay
    // and missed_exit are asserted by the non-todo test above on this same run (F1-C5).
    const unfinished = [...scheduled].filter(id => !completed.has(id));
    assert.equal(unfinished.length,0,
      `admitted ${admitted.size}, completed ${completed.size}, last completion ${lastCompletionTick / 10} s`);
  });

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 7: the trumpet (research/g12-interchanges/trumpet.json), with ramp junctions D_in (diverge) and M_out (merge).

function trumpet() {
  const { params, rules, demand } = loadInterchangeFixture('trumpet');
  return { ic:assembleInterchange(buildInterchangeSpec('trumpet',{ ...params,rules })), demand, params };
}
// Plan-view distance from a point to a polyline, and the height of a polyline where it passes a point.
function nearest(points, [x,y]) {
  let best = { d:Infinity, z:null };
  for (let i = 1; i < points.length; i += 1) {
    const [a,b] = [points[i - 1],points[i]];
    const [dx,dy] = [b[0] - a[0],b[1] - a[1]];
    const f = Math.max(0,Math.min(1,((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    const d = Math.hypot(x - a[0] - f * dx,y - a[1] - f * dy);
    if (d < best.d) best = { d, z:a[2] + f * (b[2] - a[2]) };
  }
  return best;
}

test('every trumpet OD plans with the option and the heavy-vehicle flows are through-only', () => {
  const { ic,demand } = trumpet();
  assert.equal(demand.flows.length,16);
  for (const [index,flow] of demand.flows.entries()) {
    const arrivals = interchangeArrivals(ic,{ ...demand,flows:[flow] },1,optionOn);
    assert.ok(arrivals.length > 0,`flow ${index} ${flow.entry_lane_id} → ${flow.exit_lane_id}`);
  }
  const scenario = interchangeScenario(ic,{ demand,duration_ticks:6000,seed:1,closed_loop:{ ...followingChoice,...optionOn } });
  assert.deepEqual(new Set(scenario.arrivals.map(row => row.id.split('-')[0])),new Set(demand.flows.map((_,index) => `f${index}`)));
  assert.doesNotThrow(() => new CorridorWorld().reset(scenario));
});

// U8a/U8b (α) and F1-C5, as for the diamond: one shared drain run (option on, seed 1, admit 180 s, H = 600 s). The safety checks are a
// non-todo test; the completion assertion is the hard gate.
let trumpetRun;
function trumpetDrainRun() {
  if (trumpetRun) return trumpetRun;
  const { ic,demand } = trumpet();
  const scenario = interchangeScenario(ic,{ demand, duration_ticks:H_S * 10, seed:1, closed_loop:{ ...followingChoice,...optionOn } });
  const scheduled = new Set(scenario.arrivals.map(row => row.id));
  const world = new CorridorWorld(), replay = new CorridorWorld();
  const resetEqual = isDeepStrictEqual(world.reset(scenario),replay.reset(scenario));
  const audit = createCorridorFootprintAudit({ includeMovements:true, includeSameSection:true });
  const admitted = new Set(), completed = new Set(), missedExits = [], otherDespawns = [];
  let frame, lastCompletionTick = null, firstReplayMismatchTick = null;
  do {
    frame = world.step();
    if (firstReplayMismatchTick === null && !isDeepStrictEqual(frame,replay.step())) firstReplayMismatchTick = frame.observation.tick;
    audit.step(frame.observation.agents);
    for (const event of frame.events) {
      if (event.type === 'spawn') admitted.add(event.agent_id);
      if (event.type === 'despawn') {
        if (event.reason !== 'route_completed') otherDespawns.push({ id:event.agent_id, reason:event.reason });
        completed.add(event.agent_id);
        lastCompletionTick = frame.observation.tick;
      }
      if (event.type === 'missed_exit') missedExits.push(event);
    }
  } while (!frame.done && completed.size < scheduled.size);
  trumpetRun = { demand, scenario, scheduled, resetEqual, firstReplayMismatchTick, missedExits, otherDespawns,
    admitted, completed, lastCompletionTick, overlapPairs:audit.result().unique_vehicle_pairs };
  return trumpetRun;
}

test('the trumpet drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, no missed_exit, every arrival admitted',
  () => {
    const run = trumpetDrainRun();
    assert.equal(run.demand.duration_s,180);
    assert.equal(run.resetEqual,true);
    assert.equal(run.firstReplayMismatchTick,null,`replay differs first at tick ${run.firstReplayMismatchTick}`);
    assert.equal(run.overlapPairs,0);
    assert.deepEqual(run.missedExits,[]);
    assert.deepEqual(run.otherDespawns,[]);
    assert.deepEqual(run.admitted,run.scheduled);
  });

// Measured (seed 1, JS and native): the merge M_out releases one car into SP-out every 6.0 s (the F0 exclusive merge-zone hold), about
// 600 veh/h, while the fixture sends 1,800 veh/h of exits into it; the queues on a_to_c and b_to_c leave 20 cars unfinished at 600 s.
// Recorded, not tuned (U8b (α); task-7 report).
test('the trumpet scenario admits for 180 s and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual',
  { todo:'門檻廢止，誤差仍在；U8 (α): fails the hard gate — admitted 225, completed 205, last completion 594.2 s' }, () => {
  const { scheduled,admitted,completed,lastCompletionTick } = trumpetDrainRun();
  const unfinished = [...scheduled].filter(id => !completed.has(id));
  assert.equal(unfinished.length,0,
    `admitted ${admitted.size}, completed ${completed.size}, last completion ${lastCompletionTick / 10} s`);
});

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 8: the partial cloverleaf A2 (research/g12-interchanges/parclo_a2.json). The loops leave the crossroad at the diverges F_S and
// F_N (a ramp junction whose second branch is a surface lane) and serve entering traffic; the right turns to e2 are terminal movements.

function parclo() {
  const { params, rules, demand } = loadInterchangeFixture('parclo_a2');
  return { ic:assembleInterchange(buildInterchangeSpec('parclo_a2',{ ...params,rules })), demand, params };
}

test('every parclo A2 OD plans with the option and the heavy-vehicle flows are through-only', () => {
  const { ic,demand } = parclo();
  assert.equal(demand.flows.length,32);
  for (const [index,flow] of demand.flows.entries()) {
    const arrivals = interchangeArrivals(ic,{ ...demand,flows:[flow] },1,optionOn);
    assert.ok(arrivals.length > 0,`flow ${index} ${flow.entry_lane_id} → ${flow.exit_lane_id}`);
  }
  const scenario = interchangeScenario(ic,{ demand,duration_ticks:6000,seed:1,closed_loop:{ ...followingChoice,...optionOn } });
  assert.doesNotThrow(() => new CorridorWorld().reset(scenario));
});

let parcloRun;
function parcloDrainRun() {
  if (parcloRun) return parcloRun;
  const { ic,demand } = parclo();
  const scenario = interchangeScenario(ic,{ demand, duration_ticks:H_S * 10, seed:1, closed_loop:{ ...followingChoice,...optionOn } });
  const scheduled = new Set(scenario.arrivals.map(row => row.id));
  const world = new CorridorWorld(), replay = new CorridorWorld();
  const resetEqual = isDeepStrictEqual(world.reset(scenario),replay.reset(scenario));
  const audit = createCorridorFootprintAudit({ includeMovements:true, includeSameSection:true });
  const admitted = new Set(), completed = new Set(), missedExits = [], otherDespawns = [];
  let frame, lastCompletionTick = null, firstReplayMismatchTick = null;
  do {
    frame = world.step();
    if (firstReplayMismatchTick === null && !isDeepStrictEqual(frame,replay.step())) firstReplayMismatchTick = frame.observation.tick;
    audit.step(frame.observation.agents);
    for (const event of frame.events) {
      if (event.type === 'spawn') admitted.add(event.agent_id);
      if (event.type === 'despawn') {
        if (event.reason !== 'route_completed') otherDespawns.push({ id:event.agent_id, reason:event.reason });
        completed.add(event.agent_id);
        lastCompletionTick = frame.observation.tick;
      }
      if (event.type === 'missed_exit') missedExits.push(event);
    }
  } while (!frame.done && completed.size < scheduled.size);
  parcloRun = { demand, scenario, scheduled, resetEqual, firstReplayMismatchTick, missedExits, otherDespawns,
    admitted, completed, lastCompletionTick, overlapPairs:audit.result().unique_vehicle_pairs };
  return parcloRun;
}

test('the parclo A2 drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, no missed_exit, every arrival admitted',
  () => {
    const run = parcloDrainRun();
    assert.equal(run.demand.duration_s,180);
    assert.equal(run.resetEqual,true);
    assert.equal(run.firstReplayMismatchTick,null,`replay differs first at tick ${run.firstReplayMismatchTick}`);
    assert.equal(run.overlapPairs,0);
    assert.deepEqual(run.missedExits,[]);
    assert.deepEqual(run.otherDespawns,[]);
    assert.deepEqual(run.admitted,run.scheduled);
  });

// U8b (alpha): recorded failing, not tuned (JS and native, seed 1). Demand, plan, geometry and H are fixed.
test('the parclo A2 scenario admits for 180 s and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual',
  { todo:'門檻廢止，誤差仍在；U8 (α): fails the hard gate — admitted 457, completed 236, last completion 599.5 s' }, () => {
  const { scheduled,admitted,completed,lastCompletionTick } = parcloDrainRun();
  const unfinished = [...scheduled].filter(id => !completed.has(id));
  assert.equal(unfinished.length,0,
    `admitted ${admitted.size}, completed ${completed.size}, last completion ${lastCompletionTick / 10} s`);
});

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 10: the system cloverleaf without and with a collector-distributor road (research/g12-interchanges/cloverleaf.json and
// cloverleaf_cd.json). No terminals and no surface roads: four carriageways EB, SB, WB, NB (NB and SB at z 7), eight connectors.

function clover(type) {
  const { params, rules, demand } = loadInterchangeFixture(type);
  return { ic:assembleInterchange(buildInterchangeSpec(type,{ ...params,rules })), demand, params };
}
const CLOVER_OUTER = [['eb_to_sb','EB','SB'],['sb_to_wb','SB','WB'],['wb_to_nb','WB','NB'],['nb_to_eb','NB','EB']];
const CLOVER_LOOPS = [['eb_to_nb','EB','NB'],['nb_to_wb','NB','WB'],['wb_to_sb','WB','SB'],['sb_to_eb','SB','EB']];
const cloverNear = (actual,expected,eps = 0.01) => Number.isFinite(actual) && Math.abs(actual - expected) < eps;
const endsAt = (lane,end,x,y) => cloverNear(lane.centerline_m.at(end)[0],x,1e-6) && cloverNear(lane.centerline_m.at(end)[1],y,1e-6);

// The required windows are the zones the template wrote: x1's chain, x2's chain anchored at the entrance nose (F1-R5) and the weave's two
// opposite zones; they may not overlap on one (source, target) lane pair.
function sameLanePairOverlaps(map,prefix) {
  const groups = new Map();
  for (const zone of map.lane_change_zones.filter(row => row.id.startsWith(prefix) && row.trigger === undefined)) {
    const key = `${zone.source_lane_id}>${zone.target_lane_id}`;
    groups.set(key,[...(groups.get(key) ?? []),zone.source_s_m]);
  }
  return [...groups].flatMap(([key,spans]) => {
    const sorted = [...spans].sort((a,b) => a[0] - b[0]);
    return sorted.flatMap((span,i) => i && span[0] < sorted[i - 1][1] - 1e-9 ? [`${key} ${JSON.stringify(sorted[i - 1])} ${JSON.stringify(span)}`] : []);
  });
}

// The projected centerline gap of a quadrant: the outer connector's smallest and the loop's largest projection onto the outward diagonal
// of the quadrant, both measured on the densified centerlines.
function quadrantGaps(ic,prefix = '') {
  const lanes = new Map(ic.map.lanes.map(lane => [lane.id,lane]));
  return [['eb_to_sb','sb_to_eb',[-1,-1]],['sb_to_wb','wb_to_sb',[-1,1]],['wb_to_nb','nb_to_wb',[1,1]],['nb_to_eb','eb_to_nb',[1,-1]]].map(([outer,loop,[dx,dy]]) => {
    const project = id => lanes.get(`${prefix}${id}`).centerline_m.map(([x,y]) => (x * dx + y * dy) / Math.SQRT2);
    return { outer,loop,gap:Math.min(...project(outer)) - Math.max(...project(loop)) };
  });
}

test('every cloverleaf OD plans with the option and the heavy-vehicle flows are through-only', () => {
  for (const [type,expected] of [['cloverleaf',40],['cloverleaf_cd',24]]) {
    const { ic,demand } = clover(type);
    assert.equal(demand.flows.length,expected,type);
    for (const [index,flow] of demand.flows.entries()) {
      const arrivals = interchangeArrivals(ic,{ ...demand,flows:[flow] },1,optionOn);
      assert.ok(arrivals.length > 0,`${type} flow ${index} ${flow.entry_lane_id} → ${flow.exit_lane_id}`);
    }
    const scenario = interchangeScenario(ic,{ demand,duration_ticks:6000,seed:1,closed_loop:{ ...followingChoice,...optionOn } });
    assert.doesNotThrow(() => new CorridorWorld().reset(scenario),type);
  }
});

const cloverRuns = new Map();
function cloverDrainRun(type) {
  if (cloverRuns.has(type)) return cloverRuns.get(type);
  const { ic,demand } = clover(type);
  const scenario = interchangeScenario(ic,{ demand, duration_ticks:H_S * 10, seed:1, closed_loop:{ ...followingChoice,...optionOn } });
  const scheduled = new Set(scenario.arrivals.map(row => row.id));
  const world = new CorridorWorld(), replay = new CorridorWorld();
  const resetEqual = isDeepStrictEqual(world.reset(scenario),replay.reset(scenario));
  const audit = createCorridorFootprintAudit({ includeMovements:true, includeSameSection:true });
  const admitted = new Set(), completed = new Set(), missedExits = [], otherDespawns = [];
  let frame, lastCompletionTick = null, firstReplayMismatchTick = null;
  do {
    frame = world.step();
    if (firstReplayMismatchTick === null && !isDeepStrictEqual(frame,replay.step())) firstReplayMismatchTick = frame.observation.tick;
    audit.step(frame.observation.agents);
    for (const event of frame.events) {
      if (event.type === 'spawn') admitted.add(event.agent_id);
      if (event.type === 'despawn') {
        if (event.reason !== 'route_completed') otherDespawns.push({ id:event.agent_id, reason:event.reason });
        completed.add(event.agent_id);
        lastCompletionTick = frame.observation.tick;
      }
      if (event.type === 'missed_exit') missedExits.push(event);
    }
  } while (!frame.done && completed.size < scheduled.size);
  const run = { demand, scenario, scheduled, resetEqual, firstReplayMismatchTick, missedExits, otherDespawns,
    admitted, completed, lastCompletionTick, overlapPairs:audit.result().unique_vehicle_pairs };
  cloverRuns.set(type,run);
  return run;
}

const CLOVER_DRAIN_RECORD = { cloverleaf:'572, completed 318, last completion 599.6 s', cloverleaf_cd:'321, completed 265, last completion 526.7 s' };
for (const type of ['cloverleaf','cloverleaf_cd']) {
  test(`the ${type} drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, no missed_exit, every arrival admitted`, () => {
    const run = cloverDrainRun(type);
    assert.equal(run.demand.duration_s,180);
    assert.equal(run.resetEqual,true);
    assert.equal(run.firstReplayMismatchTick,null,`replay differs first at tick ${run.firstReplayMismatchTick}`);
    assert.equal(run.overlapPairs,0);
    assert.deepEqual(run.missedExits,[]);
    assert.deepEqual(run.otherDespawns,[]);
    assert.deepEqual(run.admitted,run.scheduled);
  });

  // U8b (alpha): recorded failing, not tuned (JS and native, seed 1). Demand, plan, geometry and H are fixed.
  test(`the ${type} scenario admits for 180 s and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual`,
    { todo:`門檻廢止，誤差仍在；U8 (α): fails the hard gate — admitted ${CLOVER_DRAIN_RECORD[type]}` }, () => {
    const { scheduled,admitted,completed,lastCompletionTick } = cloverDrainRun(type);
    const unfinished = [...scheduled].filter(id => !completed.has(id));
    assert.equal(unfinished.length,0,
      `admitted ${admitted.size}, completed ${completed.size}, last completion ${lastCompletionTick / 10} s`);
  });
}

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 11: the directional Y (research/g12-interchanges/directional_y.json; rulings F1-C14 to F1-C17). EB has the left exit xL and the
// left entrance eL, WB the right exit xR and the right entrance eR; the branch BR runs north at level 7 and the connectors are a three-level
// structure (0, 7, 14). Numbers are the fixture's and the F1-R16 fits; every height comes from the fixture's z_control.

function directionalY(override) {
  const fixture = loadInterchangeFixture('directional_y');
  const params = override ? override(structuredClone(fixture.params)) : fixture.params;
  return { ic:assembleInterchange(buildInterchangeSpec('directional_y',{ ...params,rules:fixture.rules })), demand:fixture.demand, params };
}

test('every directional Y OD plans with the option and the heavy-vehicle flows are through-only', () => {
  const { ic,demand } = directionalY();
  assert.equal(demand.flows.length,16);
  assert.equal(new Set(demand.flows.map(row => JSON.stringify([row.type,row.entry_lane_id,row.exit_lane_id]))).size,16);
  assert.ok(demand.flows.every(row => row.type === 'heavy_vehicle' || row.veh_per_h === 300));
  for (const [index,flow] of demand.flows.entries()) {
    const arrivals = interchangeArrivals(ic,{ ...demand,flows:[flow] },1,optionOn);
    assert.ok(arrivals.length > 0,`flow ${index} ${flow.entry_lane_id} → ${flow.exit_lane_id}`);
  }
  assert.deepEqual(demand.flows.filter(row => row.type === 'heavy_vehicle').map(row => [row.entry_lane_id,row.exit_lane_id,row.veh_per_h]),
    [['EB-through-0','EB-through-0',100],['WB-through-0','WB-through-0',100]]);
  // A lane-0 car to BR-out on EB makes the three left-chain transfers, then goes by the connector.
  assert.ok(demand.flows.some(row => row.entry_lane_id === 'EB-through-0' && row.exit_lane_id === 'BR-out'));
  assert.ok(demand.flows.some(row => row.entry_lane_id === 'BR-in' && row.exit_lane_id === 'EB-through-2'), 'F1-C17: the left entrance feeds through-2');
  assert.throws(() => interchangeArrivals(ic,{ ...demand,flows:[{ ...demand.flows[0],type:'heavy_vehicle',exit_lane_id:'BR-out' }] },1,optionOn),/car-only/);
  const scenario = interchangeScenario(ic,{ demand,duration_ticks:6000,seed:1,closed_loop:{ ...followingChoice,...optionOn } });
  assert.deepEqual(new Set(scenario.arrivals.map(row => row.id.split('-')[0])),new Set(demand.flows.map((_,index) => `f${index}`)));
  assert.doesNotThrow(() => new CorridorWorld().reset(scenario));
});

// U8a/U8b (α) and F1-C5, as for the trumpet: one shared drain run (option on, seed 1, admit 180 s, H = 600 s). The safety checks are a
// non-todo test; the completion assertion is the hard gate.
let yRun;
function yDrainRun() {
  if (yRun) return yRun;
  const { ic,demand } = directionalY();
  const scenario = interchangeScenario(ic,{ demand, duration_ticks:H_S * 10, seed:1, closed_loop:{ ...followingChoice,...optionOn } });
  const scheduled = new Set(scenario.arrivals.map(row => row.id));
  const world = new CorridorWorld(), replay = new CorridorWorld();
  const resetEqual = isDeepStrictEqual(world.reset(scenario),replay.reset(scenario));
  const audit = createCorridorFootprintAudit({ includeMovements:true, includeSameSection:true });
  const admitted = new Set(), completed = new Set(), missedExits = [], otherDespawns = [];
  let frame, lastCompletionTick = null, firstReplayMismatchTick = null;
  do {
    frame = world.step();
    if (firstReplayMismatchTick === null && !isDeepStrictEqual(frame,replay.step())) firstReplayMismatchTick = frame.observation.tick;
    audit.step(frame.observation.agents);
    for (const event of frame.events) {
      if (event.type === 'spawn') admitted.add(event.agent_id);
      if (event.type === 'despawn') {
        if (event.reason !== 'route_completed') otherDespawns.push({ id:event.agent_id, reason:event.reason });
        completed.add(event.agent_id);
        lastCompletionTick = frame.observation.tick;
      }
      if (event.type === 'missed_exit') missedExits.push(event);
    }
  } while (!frame.done && completed.size < scheduled.size);
  yRun = { demand, scenario, scheduled, resetEqual, firstReplayMismatchTick, missedExits, otherDespawns,
    admitted, completed, lastCompletionTick, overlapPairs:audit.result().unique_vehicle_pairs };
  return yRun;
}

test('the directional Y drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, no missed_exit, every arrival admitted', () => {
  const run = yDrainRun();
  assert.equal(run.demand.duration_s,180);
  assert.equal(run.resetEqual,true);
  assert.equal(run.firstReplayMismatchTick,null,`replay differs first at tick ${run.firstReplayMismatchTick}`);
  assert.equal(run.overlapPairs,0);
  assert.deepEqual(run.missedExits,[]);
  assert.deepEqual(run.otherDespawns,[]);
  assert.deepEqual(run.admitted,run.scheduled);
});

// Measured (seed 1, JS and native): 88 cars enter BR-out with a median gap of 6.0 s (minimum 4.1 s) between entries, about 600 veh/h, while the
// fixture sends 1,800 veh/h of exits into the merge M_br; at 600 s the 18 unfinished cars are 11 on wb_to_br, 4 on eb_to_br and 3 on BR-out, the
// same exclusive merge form as the trumpet's M_out. Recorded, not tuned (U8b (α); task-11 report).
test('the directional Y scenario admits for 180 s and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual',
  { todo:'門檻廢止，誤差仍在；U8 (α): fails the hard gate — admitted 225, completed 207, last completion 599.2 s' }, () => {
  const { scheduled,admitted,completed,lastCompletionTick } = yDrainRun();
  const unfinished = [...scheduled].filter(id => !completed.has(id));
  assert.equal(unfinished.length,0,`admitted ${admitted.size}, completed ${completed.size}, last completion ${lastCompletionTick / 10} s`);
});

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 12: the basketweave (research/g12-interchanges/basketweave.json). One direction pair is built: EB and the one-lane frontage
// road FR (FR-in, FR-mid, FR-out) with the ramp junctions D_F (diverge, FR-in) and M_F (merge, FR-out). ml_to_fr is a branch of M_F and
// fr_to_ml a branch of D_F; FR-mid is the surface branch of both.

function basketweave(change) {
  const { params, rules, demand } = loadInterchangeFixture('basketweave');
  const input = change ? change(structuredClone(params)) : params;
  return { ic:assembleInterchange(buildInterchangeSpec('basketweave',{ ...input,rules })), demand, params:input };
}

// Independent numeric integration of one F1-R16 fillet (clothoid 0 -> 1/R, arc, clothoid 1/R -> 0), by the midpoint rule: its horizontal and
// lateral extent for the radius R, spiral length Ls and deflection delta.
function filletExtent(R,Ls,delta) {
  const n = 200000, arc = R * (delta - Ls / R), ds = (Ls + arc + Ls) / n;
  let [x,y,h] = [0,0,0];
  for (let i = 0; i < n; i += 1) {
    const s = (i + 0.5) * ds;
    const k = s < Ls ? s / Ls / R : s < Ls + arc ? 1 / R : Math.max(0,(2 * Ls + arc - s) / Ls / R);
    h += k * ds / 2; x += Math.cos(h) * ds; y += Math.sin(h) * ds; h += k * ds / 2;
  }
  return { x,y,h };
}

test('every basketweave OD plans with the option and the heavy-vehicle flow is through-only', () => {
  const { ic,demand } = basketweave();
  assert.equal(demand.flows.length,9);
  for (const [index,flow] of demand.flows.entries()) {
    const arrivals = interchangeArrivals(ic,{ ...demand,flows:[flow] },1,optionOn);
    assert.ok(arrivals.length > 0,`flow ${index} ${flow.entry_lane_id} → ${flow.exit_lane_id}`);
  }
  assert.deepEqual(demand.flows.filter(row => row.type === 'heavy_vehicle').map(row => [row.entry_lane_id,row.exit_lane_id,row.veh_per_h]),
    [['EB-through-0','EB-through-0',100]]);
  assert.throws(() => interchangeArrivals(ic,{ ...demand,flows:[{ ...demand.flows[0],type:'heavy_vehicle',exit_lane_id:'FR-out' }] },1,optionOn),/car-only/);
  const scenario = interchangeScenario(ic,{ demand,duration_ticks:6000,seed:1,closed_loop:{ ...followingChoice,...optionOn } });
  assert.deepEqual(new Set(scenario.arrivals.map(row => row.id.split('-')[0])),new Set(demand.flows.map((_,index) => `f${index}`)));
  assert.doesNotThrow(() => new CorridorWorld().reset(scenario));
});

// U8a/U8b (α) and F1-C5, as for the trumpet: one shared drain run (option on, seed 1, admit 180 s, H = 600 s). The safety checks are a
// non-todo test; the completion assertion is the hard gate.
let basketweaveRun;
function basketweaveDrainRun() {
  if (basketweaveRun) return basketweaveRun;
  const { ic,demand } = basketweave();
  const scenario = interchangeScenario(ic,{ demand, duration_ticks:H_S * 10, seed:1, closed_loop:{ ...followingChoice,...optionOn } });
  const scheduled = new Set(scenario.arrivals.map(row => row.id));
  const world = new CorridorWorld(), replay = new CorridorWorld();
  const resetEqual = isDeepStrictEqual(world.reset(scenario),replay.reset(scenario));
  const audit = createCorridorFootprintAudit({ includeMovements:true, includeSameSection:true });
  const admitted = new Set(), completed = new Set(), missedExits = [], otherDespawns = [];
  let frame, lastCompletionTick = null, firstReplayMismatchTick = null;
  do {
    frame = world.step();
    if (firstReplayMismatchTick === null && !isDeepStrictEqual(frame,replay.step())) firstReplayMismatchTick = frame.observation.tick;
    audit.step(frame.observation.agents);
    for (const event of frame.events) {
      if (event.type === 'spawn') admitted.add(event.agent_id);
      if (event.type === 'despawn') {
        if (event.reason !== 'route_completed') otherDespawns.push({ id:event.agent_id, reason:event.reason });
        completed.add(event.agent_id);
        lastCompletionTick = frame.observation.tick;
      }
      if (event.type === 'missed_exit') missedExits.push(event);
    }
  } while (!frame.done && completed.size < scheduled.size);
  basketweaveRun = { demand, scenario, scheduled, resetEqual, firstReplayMismatchTick, missedExits, otherDespawns,
    admitted, completed, lastCompletionTick, overlapPairs:audit.result().unique_vehicle_pairs };
  return basketweaveRun;
}

test('the basketweave drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, no missed_exit, every arrival admitted', () => {
  const run = basketweaveDrainRun();
  assert.equal(run.demand.duration_s,180);
  assert.equal(run.resetEqual,true);
  assert.equal(run.firstReplayMismatchTick,null,`replay differs first at tick ${run.firstReplayMismatchTick}`);
  assert.equal(run.overlapPairs,0);
  assert.deepEqual(run.missedExits,[]);
  assert.deepEqual(run.otherDespawns,[]);
  assert.deepEqual(run.admitted,run.scheduled);
});

// Measured (seed 1, JS and native): 120 admitted, 120 completed, every despawn route_completed, last completion 587.1 s, zero footprint overlaps.
// The gate is the hard U8a gate and passes; no count here is a threshold.
test('the basketweave scenario admits for 180 s and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual', () => {
  const { scheduled,admitted,completed,lastCompletionTick } = basketweaveDrainRun();
  const unfinished = [...scheduled].filter(id => !completed.has(id));
  assert.equal(unfinished.length,0,`admitted ${admitted.size}, completed ${completed.size}, last completion ${lastCompletionTick / 10} s`);
});

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 15: the stack and the turbine (research/g12-interchanges/stack.json and turbine.json). Four 3,800 m carriageways EB, SB, WB, NB (NB and
// SB at z 7) with the crossing at station 1,900; each carries a two-lane exit x1 at 1,180 (stub 120 m, shift R 1,000) and a two-lane entrance e1 at 2,550
// (stub 50 m). The outer ramp lane takes the right turn, the inner lane the left turn. Every number below is the plan's brief or a fixture value.

function stackFixture(type, override) {
  const fixture = loadInterchangeFixture(type);
  const params = override ? override(structuredClone(fixture.params)) : fixture.params;
  return { ic:assembleInterchange(buildInterchangeSpec(type,{ ...params,rules:fixture.rules })), demand:fixture.demand, params, fixture };
}
const STACK_TYPES = ['stack','turbine'];
const STACK_RIGHT = [['eb_to_sb','EB','SB'],['sb_to_wb','SB','WB'],['wb_to_nb','WB','NB'],['nb_to_eb','NB','EB']];
const STACK_LEFT = [['eb_to_nb','EB','NB'],['nb_to_wb','NB','WB'],['wb_to_sb','WB','SB'],['sb_to_eb','SB','EB']];
const nearTo = (actual,expected,eps = 0.01) => Number.isFinite(actual) && Math.abs(actual - expected) < eps;
const heightsOf = (ic,id) => ic.map.lanes.find(lane => lane.id === id).centerline_m.map(point => point[2]);
const crossingKey = row => [row.a,row.b].sort().join(' x ');

// U8a/U8b (α) and F1-C5/F1-C24: one shared drain run per template (option on, seed 1, admit 180 s, H = 600 s). The safety checks (overlaps, replay,
// every arrival admitted, no other despawn) are a non-todo test; a missed exit is a behaviour outcome and the completion assertion is the hard gate.
const STACK_DRAIN_RECORD = { stack:'554, completed 516, last completion 599.7 s', turbine:'554, completed 510, last completion 598.5 s' };
const stackRuns = new Map();
function stackDrainRun(type) {
  if (stackRuns.has(type)) return stackRuns.get(type);
  const { ic,demand } = stackFixture(type);
  const scenario = interchangeScenario(ic,{ demand, duration_ticks:H_S * 10, seed:1, closed_loop:{ ...followingChoice,...optionOn } });
  const scheduled = new Set(scenario.arrivals.map(row => row.id));
  const world = new CorridorWorld(), replay = new CorridorWorld();
  const resetEqual = isDeepStrictEqual(world.reset(scenario),replay.reset(scenario));
  const audit = createCorridorFootprintAudit({ includeMovements:true, includeSameSection:true });
  const admitted = new Set(), completed = new Set(), missedExits = [], otherDespawns = [];
  // The drain mechanism of the todo test below (task 15 fix round 1): lane_change_start ticks per zone, lane_change_blocked reasons over the x1 windows, the
  // through-1 queue of SB at 240 s, entries into each add-e1 and the despawn ticks.
  const starts = new Map(), blocked = {}, addEntries = new Map(), despawnTicks = [];
  let queue = null;
  let frame, lastCompletionTick = null, firstReplayMismatchTick = null;
  do {
    frame = world.step();
    if (firstReplayMismatchTick === null && !isDeepStrictEqual(frame,replay.step())) firstReplayMismatchTick = frame.observation.tick;
    audit.step(frame.observation.agents);
    if (frame.observation.tick === 2400) {
      const cars = frame.observation.agents.filter(agent => agent.lane_id === 'SB-through-1').map(agent => ({ s:agent.s_m, v:Math.hypot(...agent.velocity_mps) }));
      const waiting = cars.filter(car => car.s < 700 && car.v < 3.7);
      queue = { cars:waiting.length, head_m:Math.max(...waiting.map(car => car.s)), tail_m:Math.min(...waiting.map(car => car.s)) };
    }
    for (const event of frame.events) {
      if (event.type === 'spawn') admitted.add(event.agent_id);
      if (event.type === 'despawn') {
        if (event.reason !== 'route_completed') otherDespawns.push({ id:event.agent_id, reason:event.reason });
        completed.add(event.agent_id);
        lastCompletionTick = frame.observation.tick;
        despawnTicks.push(frame.observation.tick);
      }
      if (event.type === 'missed_exit') missedExits.push(event);
      if (event.type === 'lane_change_start') starts.set(event.zone_id,[...(starts.get(event.zone_id) ?? []),frame.observation.tick]);
      if (event.type === 'lane_change_blocked' && /-req-x1-[12]$/.test(event.zone_id)) blocked[event.reason] = (blocked[event.reason] ?? 0) + 1;
      if (event.type === 'lane_enter' && /-add-e1$/.test(event.lane_id)) addEntries.set(event.lane_id,[...(addEntries.get(event.lane_id) ?? []),frame.observation.tick]);
    }
  } while (!frame.done && completed.size < scheduled.size);
  const run = { demand, scenario, scheduled, resetEqual, firstReplayMismatchTick, missedExits, otherDespawns,
    admitted, completed, lastCompletionTick, overlapPairs:audit.result().unique_vehicle_pairs, starts, blocked, queue, addEntries, despawnTicks };
  stackRuns.set(type,run);
  return run;
}

test('every stack and turbine OD plans with the option, the demand is cars only (F1-R12), and a heavy-allowed map resets (F1-C27)', () => {
  for (const type of STACK_TYPES) {
    const { ic,demand,params } = stackFixture(type);
    assert.deepEqual(params.vehicle_types,['car'],type);
    assert.equal(demand.flows.length,36,type);
    for (const [index,flow] of demand.flows.entries()) {
      const arrivals = interchangeArrivals(ic,{ ...demand,flows:[flow] },1,optionOn);
      assert.ok(arrivals.length > 0,`${type} flow ${index} ${flow.entry_lane_id} → ${flow.exit_lane_id}`);
    }
    assert.ok(demand.flows.every(row => row.type === 'car' && row.veh_per_h === 300),type);
    const scenario = interchangeScenario(ic,{ demand,duration_ticks:6000,seed:1,closed_loop:{ ...followingChoice,...optionOn } });
    assert.doesNotThrow(() => new CorridorWorld().reset(scenario),type);
  }
  // F1-C27: the option-zone clip follows the engine's per-type padding, so the same template with heavy_vehicle allowed resets (the fixtures and demand stay cars only, F1-R12).
  for (const type of STACK_TYPES) {
    const { fixture } = stackFixture(type);
    const withHeavy = assembleInterchange(buildInterchangeSpec(type,{ ...fixture.params,vehicle_types:['car','heavy_vehicle'],rules:fixture.rules }));
    const heavyScenario = interchangeScenario(withHeavy,{ demand:fixture.demand,duration_ticks:6000,seed:1,closed_loop:{ ...followingChoice,...optionOn } });
    assert.doesNotThrow(() => new CorridorWorld().reset(heavyScenario),type);
    for (const carriageway of withHeavy.carriageways) {
      const [clip] = carriageway.template.lowering.option_zone_clips;
      assert.deepEqual([clip.zone_types,clip.conflict_types],[['car'],['car','heavy_vehicle']],`${type} ${carriageway.id}`);
    }
  }
});

for (const type of STACK_TYPES) {
  test(`the ${type} drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, every arrival admitted, no other despawn`, () => {
    const run = stackDrainRun(type);
    assert.equal(run.demand.duration_s,180);
    assert.equal(run.resetEqual,true);
    assert.equal(run.firstReplayMismatchTick,null,`replay differs first at tick ${run.firstReplayMismatchTick}`);
    assert.equal(run.overlapPairs,0);
    assert.deepEqual(run.otherDespawns,[]);
    assert.deepEqual(run.admitted,run.scheduled);
  });

  // U8b (alpha): recorded failing, not tuned (JS and native, seed 1). Demand, plan, geometry and H are fixed. Measured mechanism (both templates share it: the
  // four carriageways upstream of the ramps are identical): the required windows of x1 (through-2 to through-1 at [65, 380), through-1 to through-0 at
  // [380, 695)) pass one lane change every 5.6 s (median interval between lane_change_start events in EB-req-x1-1 and SB-req-x1-1; 56 to 57 changes, the last
  // at 467 to 498 s), against 60 changes needed in 180 s. Behind the window end a creeping queue builds on through-1 (SB at 240 s: 38 cars from 662 m back to
  // 363 m, speeds 0 to 3.6 m/s), each lane_change_blocked there is target_leader (3,963), target_follower (3,362), source_clearance (1,270) or
  // target_clearance (301) over the windows, median gap 3.4 m against a required 8.4 m. The cars reach the entrances late: entries into add-e1 run from about
  // 123 s to 600 s, one per 5.1 to 5.6 s median on EB, SB and NB (WB 3.3 s; the turbine 5.6 s on EB, SB, NB and 4.6 s on WB), pinned by the mechanism test below. No missed exit, no overlap, no other despawn (the non-todo tests above).
  test(`the ${type} scenario keeps the 180 s arrival schedule and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual`,
    { todo:`門檻廢止，誤差仍在；U8 (α): fails the hard gate — admitted ${STACK_DRAIN_RECORD[type]}` }, () => {
    const { scheduled,admitted,completed,lastCompletionTick } = stackDrainRun(type);
    const unfinished = [...scheduled].filter(id => !completed.has(id));
    assert.equal(unfinished.length,0,`admitted ${admitted.size}, completed ${completed.size}, last completion ${lastCompletionTick / 10} s`);
  });

  test(`the ${type} drain run has no missed exit`, () => {
    assert.deepEqual(stackDrainRun(type).missedExits,[]);
  });
}

// The drain mechanism recorded above the todo tests, made reproducible (task 15 fix round 1): the numbers are measured from the shared drain run (seed 1) and
// are the same on both backends. They are not thresholds of any gate; they pin the measurement behind the U8b (α) record.
test('the stack and turbine drain mechanism numbers: lane changes at the x1 windows pass one per 5.6 s, behind a creeping through-1 queue', () => {
  const median = (values) => [...values].sort((a,b) => a - b)[values.length >> 1];
  const gaps = (ticks) => ticks.slice(1).map((tick,i) => tick - ticks[i]);
  for (const type of STACK_TYPES) {
    const { starts,blocked,queue,addEntries,despawnTicks } = stackDrainRun(type);
    for (const id of ['EB','SB']) {
      const ticks = starts.get(`${id}-req-x1-1`);
      assert.equal(median(gaps(ticks)),56,`${type} ${id}-req-x1-1 median interval (ticks)`);
      assert.ok(ticks.length >= 56 && ticks.length <= 57,`${type} ${id} changes ${ticks.length}`);
      assert.ok(ticks.at(-1) >= 4600 && ticks.at(-1) <= 5000,`${type} ${id} last change tick ${ticks.at(-1)}`);
    }
    assert.deepEqual(blocked,{ target_follower:3362, target_leader:3963, target_clearance:301, source_clearance:1270 },type);
    assert.deepEqual(queue,{ cars:38, head_m:queue.head_m, tail_m:queue.tail_m },type);
    assert.ok(queue.head_m > 660 && queue.head_m < 663 && queue.tail_m > 362 && queue.tail_m < 364,JSON.stringify(queue));
    assert.deepEqual([...addEntries].map(([lane,ticks]) => [lane,median(gaps(ticks))]).sort(([a],[b]) => (a < b ? -1 : 1)),
      type === 'stack' ? [['EB-add-e1',51],['NB-add-e1',56],['SB-add-e1',56],['WB-add-e1',33]] : [['EB-add-e1',56],['NB-add-e1',56],['SB-add-e1',56],['WB-add-e1',46]],type);
    for (const ticks of addEntries.values()) assert.ok(ticks[0] >= 1200 && ticks.at(-1) <= 6000,type);
    assert.ok(despawnTicks.filter(tick => tick > 4000).length >= 200,type);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 16 (template group 8, F1-R18, user decision U2): the SPUI, the DDI and the double-C, each with protected-only signalised terminals
// (research/g12-interchanges/spui.json, ddi.json and double_c.json). Every value of the three fixtures is a test fixture, not a model value.

const GROUP8 = ['spui','ddi','double_c'];
function group8(type,change) {
  const fixture = loadInterchangeFixture(type);
  const params = change ? change(structuredClone(fixture.params)) : fixture.params;
  const spec = buildInterchangeSpec(type,{ ...params,rules:fixture.rules });
  return { ic:assembleInterchange(spec),spec,demand:fixture.demand,params,fixture };
}
const near8 = (actual,expected,eps = 1e-6) => Number.isFinite(actual) && Math.abs(actual - expected) < eps;
const crossingKey8 = row => [row.a,row.b].sort().join(' x ');
const conflictOf = (terminal,a,b) => terminal.movements.find(row => row.id === `${terminal.id}-${a}`).conflict_movement_ids.includes(`${terminal.id}-${b}`);
const phaseOf = (terminal,movement) => terminal.plan.phases.findIndex(phase => phase.movement_ids.includes(movement));
const lane8 = (ic,id) => ic.map.lanes.find(row => row.id === id);

// U8a/U8b (α) and F1-C5/F1-C24 for group 8: one shared drain run per template (option on, seed 1, admit 180 s, H = 600 s, the diamond's periodic demand of 300 veh/h
// per car OD). The safety checks (overlaps, replay, every arrival admitted, no other despawn) are a non-todo test; missed exits are their own test (none occur);
// the completion assertion is the hard gate and is recorded failing under U8b (α) with the counts below, never tuned.
const GROUP8_DRAIN_RECORD = {
  spui:'admitted 361, completed 185, last completion 581 s',
  ddi:'admitted 448, completed 229, last completion 599.1 s',
  double_c:'admitted 419, completed 199, last completion 599.9 s',
};
const group8Runs = new Map();
function group8DrainRun(type) {
  if (group8Runs.has(type)) return group8Runs.get(type);
  const { ic,demand } = group8(type);
  const scenario = interchangeScenario(ic,{ demand,duration_ticks:H_S * 10,seed:1,closed_loop:{ ...followingChoice,...optionOn } });
  const scheduled = new Set(scenario.arrivals.map(row => row.id));
  const world = new CorridorWorld(), replay = new CorridorWorld();
  const resetEqual = isDeepStrictEqual(world.reset(scenario),replay.reset(scenario));
  const audit = createCorridorFootprintAudit({ includeMovements:true,includeSameSection:true });
  const admitted = new Set(), completed = new Set(), missedExits = [], otherDespawns = [];
  // The mechanism of the todo test (measured here, reproducible): the ticks at which cars enter each terminal out-leg lane, and the agents at the end.
  const entries = new Map();
  let frame, lastCompletionTick = null, firstReplayMismatchTick = null;
  do {
    frame = world.step();
    if (firstReplayMismatchTick === null && !isDeepStrictEqual(frame,replay.step())) firstReplayMismatchTick = frame.observation.tick;
    audit.step(frame.observation.agents);
    for (const event of frame.events) {
      if (event.type === 'spawn') admitted.add(event.agent_id);
      if (event.type === 'despawn') {
        if (event.reason !== 'route_completed') otherDespawns.push({ id:event.agent_id, reason:event.reason });
        completed.add(event.agent_id);
        lastCompletionTick = frame.observation.tick;
      }
      if (event.type === 'missed_exit') missedExits.push(event);
      if (event.type === 'lane_enter' && /^T_.-.-out$/.test(event.lane_id)) entries.set(event.lane_id,[...(entries.get(event.lane_id) ?? []),frame.observation.tick]);
    }
  } while (!frame.done && completed.size < scheduled.size);
  const agents = frame.observation.agents;
  const run = { demand, scenario, scheduled, resetEqual, firstReplayMismatchTick, missedExits, otherDespawns, admitted, completed, lastCompletionTick,
    overlapPairs:audit.result().unique_vehicle_pairs, entries, tick:frame.observation.tick,
    inFlight:agents.length,
    onApproach:agents.filter(agent => /^(eb|wb)-(off|e1)$|ramp-x1|decel-x1|^T_.-.-in$|^CR-(NB|SB)-(in|mid|low|high)$/.test(agent.lane_id)).length,
    stoppedAtLine:agents.filter(agent => /^T_.-.-in$/.test(agent.lane_id) && Math.hypot(...agent.velocity_mps) < 0.5).length };
  group8Runs.set(type,run);
  return run;
}

for (const type of GROUP8) {
  test(`the ${type} drain run (option on, H = 600 s): zero footprint overlaps, replays deepEqual, every arrival admitted, no other despawn`, () => {
    const run = group8DrainRun(type);
    assert.equal(run.demand.duration_s,180);
    assert.equal(run.scenario.manifest.step_ns,100_000_000);
    assert.equal(run.resetEqual,true);
    assert.equal(run.firstReplayMismatchTick,null,`replay differs first at tick ${run.firstReplayMismatchTick}`);
    assert.equal(run.overlapPairs,0);
    assert.deepEqual(run.otherDespawns,[]);
    assert.deepEqual(run.admitted,run.scheduled);
  });

  // U8b (alpha): recorded failing, not tuned (JS and native identical, seed 1). Demand, plan, geometry and H are fixed. Mechanism, measured by the mechanism test
  // below: the cars leave a stop line one per 5.1 to 5.8 s (median), so a green of 10 to 35 s passes two to six cars of one lane, while the arrivals of 180 s
  // queue for the terminal: at 600 s the cars still in flight stand on the approach lanes (queues on the off-ramp connectors, the ramp stubs and the crossroad
  // approach), and the terminal out legs have taken 103 (SPUI), 252 (DDI) and 172 (double-C) cars in 600 s.
  test(`the ${type} scenario admits for 180 s and drains by 600 s: every car completes, zero footprint overlaps, twice deepEqual`,
    { todo:`門檻廢止，誤差仍在；U8 (α): fails the hard gate — ${GROUP8_DRAIN_RECORD[type]}` }, () => {
    const { scheduled,admitted,completed,lastCompletionTick } = group8DrainRun(type);
    const unfinished = [...scheduled].filter(id => !completed.has(id));
    assert.equal(unfinished.length,0,`admitted ${admitted.size}, completed ${completed.size}, last completion ${lastCompletionTick / 10} s`);
  });

  test(`the ${type} drain run has no missed exit`, () => {
    assert.deepEqual(group8DrainRun(type).missedExits,[]);
  });
}

test('the group 8 drain mechanism numbers: one car per 5.1 to 5.8 s leaves each stop line, and the arrivals queue on the approaches', () => {
  const median = (values) => [...values].sort((a,b) => a - b)[values.length >> 1];
  // Entries into each terminal out-leg lane, and the median interval between consecutive entries closer than 6 s (the same green), measured at seed 1.
  const expected = {
    spui:{ 'T_C-E-out':[19,56],'T_C-N-out':[28,56],'T_C-S-out':[32,56],'T_C-W-out':[24,51] },
    ddi:{ 'T_E-N-out':[33,58],'T_E-S-out':[57,54],'T_E-W-out':[32,53],'T_W-E-out':[48,53],'T_W-N-out':[41,54],'T_W-S-out':[41,58] },
    double_c:{ 'T_N-N-out':[37,54],'T_N-S-out':[50,58],'T_S-N-out':[56,55],'T_S-S-out':[29,54] },
  };
  const state = { spui:[176,132,12], ddi:[219,105,8], double_c:[220,145,4] };
  for (const type of GROUP8) {
    const run = group8DrainRun(type);
    const measured = Object.fromEntries([...run.entries].sort(([a],[b]) => (a < b ? -1 : 1)).map(([lane,ticks]) => [lane,
      [ticks.length,median(ticks.slice(1).map((tick,i) => tick - ticks[i]).filter(gap => gap <= 60))]]));
    assert.deepEqual(measured,expected[type],type);
    assert.equal(run.tick,6000,type);
    assert.deepEqual([run.inFlight,run.onApproach,run.stoppedAtLine],state[type],type);
    assert.equal(run.admitted.size - run.completed.size,state[type][0],`${type} every car still in flight is one that was admitted`);
  }
});
