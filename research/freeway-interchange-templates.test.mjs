// G12 F1 Task 5 acceptance tests. The inputs are the explicit synthetic diamond fixture.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

import { CorridorWorld } from './corridor-world.mjs';
import { createCorridorFootprintAudit } from './corridor-footprint-audit.mjs';
import { createLaneNetwork, validateMap } from './road-map.mjs';
import { assembleInterchange, interchangeArrivals, interchangeScenario } from './freeway-interchange.mjs';
import { checkInterchange } from './freeway-interchange-checker.mjs';
import { requiredWindowConflicts } from './freeway-elements.mjs';
import { INTERCHANGE_TYPES, buildInterchangeSpec, loadInterchangeFixture } from './freeway-interchange-templates.mjs';
import { equivalenceManifest, validateInterchangeEquivalence } from './freeway-equivalence-f1.mjs';
import { exportInterchangeSumo } from './freeway-interchange-sumo.mjs';

function diamond() {
  const { params, rules, demand } = loadInterchangeFixture('diamond');
  return { ic:assembleInterchange(buildInterchangeSpec('diamond',{ ...params,rules })), demand };
}

test('INTERCHANGE_TYPES is the D11 order', () => {
  assert.deepEqual(INTERCHANGE_TYPES,['diamond','trumpet','parclo_a2','cloverleaf','cloverleaf_cd','directional_y',
    'basketweave','stack','turbine','spui','ddi','double_c']);
  assert.ok(Object.isFrozen(INTERCHANGE_TYPES));
  // Task 16 built the last three types (spui, ddi, double_c), so no listed type is unbuilt any more: the probe now names a type outside the list, and every listed
  // type has a builder and a committed fixture.
  assert.throws(() => buildInterchangeSpec('roundabout',{}), /interchange type roundabout is not built yet/);
  assert.throws(() => loadInterchangeFixture('roundabout'), /interchange type roundabout is not built yet/);
  for (const type of INTERCHANGE_TYPES) {
    const { params,rules } = loadInterchangeFixture(type);
    assert.doesNotThrow(() => buildInterchangeSpec(type,{ ...params,rules }),type);
  }
});

test('the diamond has two carriageways, four connectors and two terminals, and validates', () => {
  const { ic } = diamond();
  assert.doesNotThrow(() => validateMap(ic.map));
  assert.deepEqual(ic.carriageways.map(row => row.id),['EB','WB']);
  assert.deepEqual(ic.connectors.map(row => row.id),['eb-off','eb-on','wb-off','wb-on']);
  assert.deepEqual(ic.terminals.map(row => row.id),['T_S','T_N']);
  assert.equal(ic.map.movements.length,12);
  assert.equal(ic.map.signal_groups.length,12);
  assert.equal(ic.map.path_conflicts,undefined);
});

test('the diamond crossings are the crossroad over both carriageways, with gaps of 7 m', () => {
  const { ic } = diamond();
  const bridge = ic.crossings.filter(row => row.a.startsWith('CR-') || row.b.startsWith('CR-'));
  assert.equal(bridge.length,12);
  assert.deepEqual(new Set(bridge.map(({ a,b }) => (a.startsWith('CR-') ? b : a).split('-')[0])),new Set(['EB','WB']));
  assert.ok(bridge.every(row => Math.abs(row.dz_m - 7)<1e-9));
});

test('the diamond check gives the table values', () => {
  const { ic } = diamond();
  const result = checkInterchange(ic);
  assert.equal(result.buildable,true);
  const near = (actual, expected) => Number.isFinite(actual) && Math.abs(actual - expected) < 0.01;
  const has = (item,table,id,value,limit,exact = true) => {
    const row = result.rows.find(row => row.item === item && row.table === table && row.status === 'pass' &&
      (exact ? row.element_id === id : row.element_id.startsWith(`${id}/`)) &&
      near(row.value,value) && near(row.limit,limit));
    assert.ok(row,`${id} ${table} ${item}: ${value} vs ${limit}`);
  };
  for (const prefix of ['EB','WB']) {
    for (const [name,table,length,element] of [
      ['DT','4.3.8.2',70,'x1'],['DP','4.3.8.2',100,'x1'],['DL','4.3.8.1',120,'x1'],
      ['AT','4.3.8.4',85,'e1'],['ML','4.3.8.4',130,'e1'],['AL','4.3.8.4',250,'e1'],['BL','4.3.8.4',70,'e1'],
    ]) has(`${name} length, minimum`,table,`${prefix}-${element}`,length,length);
    for (const [kind,limit] of [['minimum',75],['recommended',140]]) {
      has(`nose distance, ${kind} (Lr/2)`,'4.3.9',`${prefix}-x1->e1`,700,limit);
    }
  }
  for (const { id,record } of ic.connectors) {
    has('connector arc minimum radius','3.4',id,140,140,false);
    for (const [item,table,limit] of [
      ['spiral length, recommended','3.6.1',59.68],['spiral length, minimum','3.6.1',41.03],
      ['spiral length vs runoff, minimum','3.5.5',33.33],['spiral length vs runoff, recommended','3.5.5',50],
    ]) has(`connector ${item}`,table,id,59.68,limit,false);
    has('connector ramp grade, maximum','4.3.6.1',id,record.max_grade_pct,8,false);
    has('connector ramp grade, recommended','4.3.6.1',id,record.max_grade_pct,5,false);
    has('connector ramp design speed, minimum','4.3.6',id,60,50);
    has('connector ramp design speed, maximum','4.3.6',id,60,80);
    has('connector ramp design speed, type floor (不宜)','4.3.6',id,60,60);
  }
  assert.equal(result.summary.fail,0);
});

// U6 (a): the committed fixture runs with the engine opt-in (Task 4b). The option-off tests below keep the
// behaviour of e8c3297 as their own record.
const followingChoice = { following:'leader-braking-v1', leader_headway_s:1 }; // test fixture, not a model value
const optionOn = { required_successor_transfer_routes:true };
// The ten car ODs that need a required transfer after successor lanes (F1-R4).
const heldIndices = new Set([3,7,11,15,19,23,25,26,28,29]);

test('with the option off, the ten downstream-transfer diamond ODs keep their explicit diagnostics', () => {
  const { ic,demand } = diamond();
  for (const [index,flow] of demand.flows.entries()) {
    for (const option of [{},{ required_successor_transfer_routes:false }]) {
      const plan = () => interchangeArrivals(ic,{ ...demand,flows:[flow] },1,option);
      if (heldIndices.has(index)) {
        assert.throws(plan, error => error.message ===
          `interchange flow 0 requires a lane change after successor lanes: ${flow.entry_lane_id} → ${flow.exit_lane_id}`);
      } else assert.ok(plan().length > 0);
    }
  }
});

test('with the option off, the other diamond ODs admit all arrivals, replay exactly and avoid footprint overlap for 600 seconds', () => {
  const { ic,demand } = diamond();
  // Zero-rate slots preserve the original seed index for each supported OD.
  const flows = demand.flows.map((flow,index) => heldIndices.has(index) ? { ...demand.flows[0],veh_per_h:0 } : flow);
  const scenario = interchangeScenario(ic,{ demand:{ ...demand,flows }, duration_ticks:6000, seed:1,
    closed_loop:followingChoice });
  assert.equal(scenario.manifest.closed_loop.required_successor_transfer_routes,undefined);
  const world = new CorridorWorld(), replay = new CorridorWorld();
  assert.deepEqual(world.reset(scenario),replay.reset(scenario));
  const audit = createCorridorFootprintAudit({ includeMovements:true, includeSameSection:true });
  const admitted = new Set(), movements = new Set();
  let frame;
  do {
    frame = world.step();
    assert.deepEqual(frame,replay.step());
    audit.step(frame.observation.agents);
    for (const event of frame.events) {
      if (event.type === 'spawn') admitted.add(event.agent_id);
      if (event.type === 'movement_enter') movements.add(event.movement_id);
      assert.notEqual(event.type,'missed_exit');
    }
  } while (!frame.done);
  assert.equal(frame.observation.tick,6000);
  assert.deepEqual(admitted,new Set(scenario.arrivals.map(row => row.id)));
  assert.deepEqual(movements,new Set(['T_S','T_N'].flatMap(terminal =>
    ['off_left','off_right','cross_through_sb','cross_through_nb'].map(movement => `${terminal}-${movement}`))));
  assert.equal(audit.result().unique_vehicle_pairs,0);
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

test('the trumpet validates, its loop closes, its crossings are found with gaps above 4.25 m, and its check gives the loop rows above', () => {
  const { ic,params } = trumpet();
  const width = 3.5;
  assert.doesNotThrow(() => validateMap(ic.map));
  assert.deepEqual(ic.carriageways.map(row => row.id),['EB','WB']);
  assert.deepEqual(ic.connectors.map(row => row.id).sort(),['a_to_c','b_to_c','c_to_a','c_to_b']);
  assert.equal(ic.terminals,undefined);
  const lanes = new Map(ic.map.lanes.map(lane => [lane.id,lane]));
  // The spur and its ramp junctions.
  assert.deepEqual(lanes.get('SP-in').centerline_m,[[1.75,-700,0],[1.75,-250,0]]);
  assert.deepEqual(lanes.get('SP-out').centerline_m,[[-1.75,-250,0],[-1.75,-700,0]]);
  assert.deepEqual(lanes.get('SP-in').successors,['c_to_a','c_to_b']);
  assert.deepEqual(ic.map.path_conflicts.map(row => row.id),['D_in']);
  assert.deepEqual(ic.map.merge_zones.filter(row => row.target_lane_id === 'SP-out'),
    [{ target_lane_id:'SP-out', approach_lane_ids:['a_to_c','b_to_c'], hold_distance_m:35 }]);
  assert.deepEqual(ic.cuts.filter(row => row.lane_id === 'SP-out'),[{ lane_id:'SP-out', station_m:0, kind:'end-merge' }]);
  // The diverge spans end after c_to_a's 65.39 m straight lead and before c_to_b's spiral ends (F1-R16 hand check below).
  for (const [span] of ic.map.path_conflicts[0].paths) assert.ok(span.end_s_m > 65.39 && span.end_s_m < 92.89 + 59.69,`${span.lane_id} ${span.end_s_m}`);
  // Each branch's own span (review mutant Md): recomputed here, on the assembled centrelines, as the first engine station where the branch
  // is one lane width (3.5 m) from the other branch in plan view. The two spans differ, so a swap is caught.
  const separation = (id,otherId) => {
    const points = lanes.get(id).centerline_m, other = lanes.get(otherId).centerline_m;
    const at = (i,u) => points[i - 1].map((v,axis) => v + u * (points[i][axis] - v));
    let s = 0;
    for (let i = 1; i < points.length; i += 1) {
      const step = Math.hypot(...points[i].map((v,axis) => v - points[i - 1][axis]));
      if (nearest(other,points[i]).d >= width) {
        let [lo,hi] = [0,1];
        for (let k = 0; k < 60; k += 1) { const mid = (lo + hi) / 2; if (nearest(other,at(i,mid)).d >= width) hi = mid; else lo = mid; }
        return s + hi * step;
      }
      s += step;
    }
    return null;
  };
  const spans = Object.fromEntries(ic.map.path_conflicts[0].paths.map(([span]) => [span.lane_id,span.end_s_m]));
  const expected = { c_to_a:separation('c_to_a','c_to_b'), c_to_b:separation('c_to_b','c_to_a') };
  assert.ok(Math.abs(expected.c_to_a - expected.c_to_b) > 0.1);
  for (const id of ['c_to_a','c_to_b']) assert.ok(Math.abs(spans[id] - expected[id]) < 1e-6,`${id} ${spans[id]} vs ${expected[id]}`);
  // F1-R16 hand check: the loop turns right 270° with T ≈ −65.6 m (R 90, Ls 51.39), a ≈ 217.3 m; c_to_b and a_to_c have T ≈ 170.86 m.
  const part = id => ic.connectors.find(row => row.id === id).parts[0];
  const loop = part('b_to_c');
  assert.ok(Math.abs(loop.delta_rad + 1.5 * Math.PI) < 1e-9);
  assert.ok(Math.abs(loop.T_m + 65.59) < 0.01 && Math.abs(loop.a_m - 217.34) < 0.01);
  assert.equal(loop.halves.length,2);
  for (const id of ['c_to_b','a_to_c','c_to_a']) assert.ok(Math.abs(part(id).T_m - 170.86) < 0.01,id);
  assert.ok(Math.abs(part('c_to_b').a_m - (263.75 - 170.856)) < 0.01);
  // The loop closes on M_out, and a_to_c converges onto it over the last END_MERGE_CONVERGENCE_M from one lane width west.
  assert.deepEqual(lanes.get('b_to_c').centerline_m.at(-1),[-1.75,-250,0]);
  assert.deepEqual(lanes.get('a_to_c').centerline_m.at(-1),[-1.75,-250,0]);
  assert.deepEqual(lanes.get('a_to_c').centerline_m.at(-2).map(v => Math.round(v * 1e9) / 1e9),[-5.25,-215,0]);
  // The two merge branches are distinct upstream of the guarded span: a_to_c stays at least one lane width from the loop there.
  const toc = lanes.get('a_to_c').centerline_m;
  const stations = toc.reduce((out,p,i) => [...out,i ? out[i - 1] + Math.hypot(p[0] - toc[i - 1][0],p[1] - toc[i - 1][1],p[2] - toc[i - 1][2]) : 0],[]);
  for (const [i,p] of toc.entries()) {
    if (stations.at(-1) - stations[i] > 35 + 1e-9) assert.ok(nearest(lanes.get('b_to_c').centerline_m,p).d >= width - 1e-6,`a_to_c point ${i}`);
  }
  // Heights on the fitted paths: the loop holds 7 over WB and EB and is back to 0 by y = −100; c_to_b reaches 7 by y = −160.
  assert.ok(Math.abs(nearest(lanes.get('b_to_c').centerline_m,[-1.75,-100]).z) < 1e-9);
  for (const y of [13.75,10.25,3.25,-3.25,-10.25]) assert.ok(Math.abs(nearest(lanes.get('b_to_c').centerline_m.slice(-40),[-1.75,y]).z - 7) < 1e-9,`loop at y ${y}`);
  assert.ok(Math.abs(nearest(lanes.get('c_to_b').centerline_m,[1.75,-160]).z - 7) < 1e-9);
  // Crossings: every gap is above 4.25 m; the enumerated ones are present.
  assert.ok(ic.crossings.length > 0 && ic.crossings.every(row => row.dz_m > 4.25));
  const pair = (a,b) => ic.crossings.filter(row => (row.a === a && row.b === b) || (row.a === b && row.b === a));
  const [self] = pair('b_to_c','b_to_c');
  assert.ok(self && Math.abs(self.x + 1.75) < 1e-6 && Math.abs(self.y - 13.75) < 1e-6 && Math.abs(self.dz_m - 7) < 1e-9);
  const [loopUnder] = pair('b_to_c','c_to_b');
  assert.ok(loopUnder && Math.abs(loopUnder.y + 100) < 5 && loopUnder.dz_m > 6.5,`loop × c_to_b ${JSON.stringify(loopUnder)}`);
  // The plan's hand check lists an a_to_c × c_to_b crossing; the fitted paths have none. a_to_c's ends, (−230, −13.75) and the
  // seam (−1.75, −250), lie on the same side of c_to_b (south of its westward straight at y = 13.75, west of its lead at x = 1.75),
  // so the two cannot cross once; north of y = −150 they stay more than 7 m apart in plan (task-7 report, concern 1).
  assert.equal(pair('a_to_c','c_to_b').length,0);
  for (const p of lanes.get('a_to_c').centerline_m.filter(([,y]) => y > -150)) assert.ok(nearest(lanes.get('c_to_b').centerline_m,p).d > 7);
  for (const c of ['EB','WB']) for (const k of [0,1,2]) {
    assert.equal(pair('b_to_c',`${c}-through-${k}`).length,1,`loop over ${c}-through-${k}`);
    assert.equal(pair('c_to_b',`${c}-through-${k}`).length,1,`c_to_b over ${c}-through-${k}`);
  }
  // The check: EB as the diamond, WB.x1 DL at V′ 50, WB.e1 AL and BL, and the loop rows.
  const result = checkInterchange(ic);
  assert.equal(result.buildable,true);
  const near = (actual,expected) => Number.isFinite(actual) && Math.abs(actual - expected) < 0.01;
  const has = (item,table,id,value,limit,status = 'pass',exact = true) => {
    const row = result.rows.find(row => row.item === item && row.table === table && row.status === status &&
      (exact ? row.element_id === id : row.element_id.startsWith(`${id}/`)) && near(row.value,value) && near(row.limit,limit));
    assert.ok(row,`${id} ${table} ${item}: ${value} vs ${limit} (${status})`);
  };
  for (const [name,table,length,element] of [
    ['DT','4.3.8.2',70,'x1'],['DP','4.3.8.2',100,'x1'],['DL','4.3.8.1',120,'x1'],
    ['AT','4.3.8.4',85,'e1'],['ML','4.3.8.4',130,'e1'],['AL','4.3.8.4',250,'e1'],['BL','4.3.8.4',70,'e1'],
  ]) has(`${name} length, minimum`,table,`EB-${element}`,length,length);
  has('nose distance, recommended (Lr/2)','4.3.9','EB-x1->e1',560,140);
  has('DL length, minimum','4.3.8.1','WB-x1',135,135);
  has('AL length, minimum','4.3.8.4','WB-e1',250,250);
  has('BL length, minimum','4.3.8.4','WB-e1',70,70);
  has('connector arc minimum radius','3.4','b_to_c',90,90,'pass',false);
  for (const [item,table,limit] of [
    ['spiral length, recommended','3.6.1',51.39],['spiral length, minimum','3.6.1',34.77],
    ['spiral length vs runoff, recommended','3.5.5',41.67],['spiral length vs runoff, minimum','3.5.5',27.78],
  ]) has(`connector ${item}`,table,'b_to_c',51.39,limit,'pass',false);
  const loopGrade = ic.connectors.find(row => row.id === 'b_to_c').record.max_grade_pct;
  assert.ok(Math.abs(loopGrade - 7.8) < 0.01);
  has('connector ramp grade, maximum','4.3.6.1','b_to_c',loopGrade,8.5,'pass',false);
  has('connector ramp grade, recommended','4.3.6.1','b_to_c',loopGrade,5.5,'fail',false);
  has('connector ramp design speed, type floor (不宜)','4.3.6','b_to_c',50,40);
  const climb = ic.connectors.find(row => row.id === 'c_to_b').record.max_grade_pct;
  assert.ok(Math.abs(climb - 7.78) < 0.01);
  has('connector ramp grade, maximum','4.3.6.1','c_to_b',climb,8,'pass',false);
  has('connector ramp grade, recommended','4.3.6.1','c_to_b',climb,5,'fail',false);
  // The only failed rows are those two recommended-grade rows: reported, not thrown (spec §5.2).
  assert.deepEqual(result.rows.filter(row => row.status === 'fail').map(row => row.element_id).sort(),['b_to_c/grade-4','c_to_b/grade-1']);
  assert.equal(params.level_separation_m,7);
});

test('a trumpet z_control level other than 0 or level_separation_m is refused', () => {
  // Review mutant Mf. Fixture copy with one level changed (test input, not a model value).
  const { params,rules } = loadInterchangeFixture('trumpet');
  const changed = structuredClone(params);
  changed.connectors.c_to_b.z_control[1] = [0.137744,6];
  assert.throws(() => buildInterchangeSpec('trumpet',{ ...changed,rules }),
    /^Error: trumpet connector c_to_b z_control levels must be 0 or level_separation_m$/);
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

function parclo() {
  const { params, rules, demand } = loadInterchangeFixture('parclo_a2');
  return { ic:assembleInterchange(buildInterchangeSpec('parclo_a2',{ ...params,rules })), demand, params };
}

test('parclo A2 places e1 490 m after x1 and e2 440 m after e1, and reports the 4.3.9 rows above', () => {
  const { ic } = parclo();
  assert.doesNotThrow(() => validateMap(ic.map));
  assert.deepEqual(ic.carriageways.map(row => row.id),['EB','WB']);
  assert.deepEqual(ic.connectors.map(row => row.id).sort(),['eb-e1','eb-e2','eb-off','wb-e1','wb-e2','wb-off']);
  assert.deepEqual(ic.terminals.map(row => row.id),['T_S','T_N']);
  const lanes = new Map(ic.map.lanes.map(lane => [lane.id,lane]));
  // The crossroad: terminals at y = ∓260 and z 7, diverges at (∓1.75, ∓30, 7).
  assert.deepEqual(lanes.get('T_S-W-in').centerline_m.map(p => p[1]),[-260,-260]);
  assert.deepEqual(lanes.get('T_N-E-in').centerline_m.map(p => p[1]),[260,260]);
  assert.ok(lanes.get('T_S-W-in').centerline_m.every(p => p[2] === 7) && lanes.get('T_N-E-in').centerline_m.every(p => p[2] === 7));
  assert.deepEqual(lanes.get('CR-SB-mid').centerline_m.at(-1),[-1.75,-30,7]);
  assert.deepEqual(lanes.get('CR-NB-mid').centerline_m.at(-1),[1.75,30,7]);
  assert.deepEqual(ic.junctions.map(row => [row.id,row.kind,row.lane,row.branches]),
    [['F_N','diverge','CR-NB-mid',['wb-e1','CR-NB-high']],['F_S','diverge','CR-SB-mid',['eb-e1','CR-SB-low']]]);
  assert.deepEqual(lanes.get('CR-SB-mid').successors,['eb-e1','CR-SB-low']);
  assert.deepEqual(lanes.get('CR-NB-mid').successors,['wb-e1','CR-NB-high']);
  assert.deepEqual(ic.map.path_conflicts.map(row => row.id),['F_N','F_S']);
  // F1-R16 hand check (plan Task 8): the SB loop turns right 270° with R 90 and the PI at (−1.75, −13.75), so the lead from F_S is
  // d0 = −16.25 m, T ≈ −65 m and a ≈ 48.75 m; its end tangent point is at x ≈ −66.75, short of the stub start at x = −60 (b ≥ 0).
  const part = id => ic.connectors.find(row => row.id === id).parts[0];
  const loop = part('eb-e1');
  assert.ok(Math.abs(loop.delta_rad + 1.5 * Math.PI) < 1e-9);
  assert.ok(Math.abs(loop.T_m + 65.59) < 0.01,`T ${loop.T_m}`);
  assert.ok(Math.abs(loop.a_m - 48.75 - (65.59 - 65)) < 0.5,`a ${loop.a_m}`);
  assert.ok(loop.b_m >= 0,`b ${loop.b_m}`);
  assert.equal(ic.connectors.find(row => row.id === 'eb-e1').record.radius_m,90);
  const xs = lanes.get('eb-e1').centerline_m.map(p => p[0]), ys = lanes.get('eb-e1').centerline_m.map(p => p[1]);
  assert.ok(Math.min(...xs) > -184 && Math.min(...xs) < -182 && Math.max(...xs) < -1.75 + 1e-9,`x ${Math.min(...xs)}`);
  assert.ok(Math.min(...ys) > -196 && Math.min(...ys) < -194,`y ${Math.min(...ys)}`);
  // The loop descends from 7 at F_S to 0 at the EB.e1 stub; the NB loop is the half-turn mirror of it.
  assert.equal(lanes.get('eb-e1').centerline_m[0][2],7);
  assert.equal(lanes.get('eb-e1').centerline_m.at(-1)[2],0);
  const mirror = ([x,y,z]) => [-x,-y,z];
  const south = lanes.get('eb-e1').centerline_m.map(mirror), north = lanes.get('wb-e1').centerline_m;
  assert.equal(south.length,north.length);
  for (const [i,p] of south.entries()) for (const k of [0,1,2]) assert.ok(Math.abs(p[k] - north[i][k]) < 1e-6,`mirror ${i}`);
  // The off-ramp passes outside the loop circle, and every crossing is found with a gap above 4.25 m.
  const movementIds = new Set(ic.map.movements.map(row => row.id));
  const laneCrossings = ic.crossings.filter(row => !movementIds.has(row.a) && !movementIds.has(row.b));
  assert.ok(laneCrossings.length > 0 && laneCrossings.every(row => row.dz_m > 4.25),JSON.stringify(laneCrossings.filter(row => row.dz_m <= 4.25)));
  const off = lanes.get('eb-off').centerline_m, circle = { x:-1.75 - 90 - 0.25,y:-78.75 };
  assert.deepEqual(off[0].slice(0,2),[-450,-13.75]);
  assert.deepEqual(off.at(-1).slice(0,2),[-30,-260]);
  assert.ok(off.every(p => Math.hypot(p[0] - circle.x,p[1] - circle.y) > 90),'the off-ramp stays outside the loop circle');
  // The check rows.
  const result = checkInterchange(ic);
  assert.equal(result.buildable,true);
  const near = (actual,expected) => Number.isFinite(actual) && Math.abs(actual - expected) < 0.01;
  const has = (item,table,id,value,limit,status = 'pass',exact = true) => {
    const row = result.rows.find(row => row.item === item && row.table === table && row.status === status &&
      (exact ? row.element_id === id : row.element_id.startsWith(`${id}/`)) && near(row.value,value) && near(row.limit,limit));
    assert.ok(row,`${id} ${table} ${item}: ${value} vs ${limit} (${status})`);
  };
  for (const prefix of ['EB','WB']) {
    has('nose distance, minimum (Lr/2)','4.3.9',`${prefix}-x1->e1`,490,75);
    has('nose distance, recommended (Lr/2)','4.3.9',`${prefix}-x1->e1`,490,140);
    has('nose distance, minimum (Lr)','4.3.9',`${prefix}-e1->e2`,440,150);
    has('nose distance, recommended (Lr)','4.3.9',`${prefix}-e1->e2`,440,280);
    has('AL length, minimum','4.3.8.4',`${prefix}-e1`,300,300);
    has('BL length, minimum','4.3.8.4',`${prefix}-e1`,120,120);
    has('AL length, minimum','4.3.8.4',`${prefix}-e2`,250,250);
    has('BL length, minimum','4.3.8.4',`${prefix}-e2`,70,70);
    has('DL length, minimum','4.3.8.1',`${prefix}-x1`,120,120);
  }
  has('connector arc minimum radius','3.4','eb-e1',90,90,'pass',false);
  has('connector ramp design speed, type floor (不宜)','4.3.6','eb-e1',50,40);
});

test('two consecutive dead-end acceleration lanes each have one required zone and no overlap', () => {
  const { ic } = parclo();
  for (const prefix of ['EB','WB']) {
    const required = id => ic.map.lane_change_zones.filter(zone => zone.id.startsWith(`${prefix}-req-`) && zone.source_lane_id === `${prefix}-ramp-${id}`);
    const [first] = required('e1'), [second] = required('e2');
    assert.equal(required('e1').length,1,`${prefix}.e1`);
    assert.equal(required('e2').length,1,`${prefix}.e2`);
    // Each zone moves its ramp lane onto through-0 over the template's 130 m, and the two zones' stations on through-0 do not overlap.
    for (const zone of [first,second]) {
      assert.equal(zone.target_lane_id,`${prefix}-through-0`);
      assert.ok(zone.target_s_m[1] > zone.target_s_m[0]);
    }
    assert.ok(first.target_s_m[1] <= second.target_s_m[0],`${JSON.stringify(first.target_s_m)} vs ${JSON.stringify(second.target_s_m)}`);
    // The other required zones (x1's) lie upstream of both, and each ramp lane is the source of that one zone only.
    for (const zone of ic.map.lane_change_zones.filter(row => row.id.startsWith(`${prefix}-req-x1`))) assert.ok(zone.source_s_m[1] <= 1000 + 1e-9);
    assert.equal(ic.map.lane_change_zones.filter(zone => [first,second].some(row => row.source_lane_id === zone.source_lane_id)).length,2);
  }
});

test('every crossroad-to-freeway movement is a right turn (a diverge or a terminal right)', () => {
  const { ic } = parclo();
  const lanes = new Map(ic.map.lanes.map(lane => [lane.id,lane]));
  const cross = (a,b) => a[0] * b[1] - a[1] * b[0];
  const entrances = ic.connectors.filter(row => /-e[12]$/.test(row.id));
  assert.deepEqual(entrances.map(row => row.id).sort(),['eb-e1','eb-e2','wb-e1','wb-e2']);
  for (const { id } of entrances) {
    const lane = lanes.get(id);
    const source = ic.map.lanes.find(other => other.successors.includes(id));
    if (id.endsWith('e1')) {
      // The loop is a diverge branch from the crossroad: a right turn of 270°.
      assert.ok(ic.junctions.some(row => row.kind === 'diverge' && row.branches.includes(id) && row.lane === source.id),id);
      assert.equal(ic.connectors.find(row => row.id === id).parts[0].delta_rad < 0,true,`${id} turns right`);
    } else {
      // The e2 ramp is fed by a terminal movement; that movement is a right turn (the heading change is clockwise).
      const movement = ic.map.movements.find(row => row.outgoing_lane_id === source.id);
      assert.ok(movement && movement.id.endsWith('cross_right_to_e2'),id);
      const [a,b] = [lanes.get(movement.incoming_lane_id).centerline_m.slice(-2),lanes.get(movement.outgoing_lane_id).centerline_m.slice(0,2)]
        .map(([p,q]) => [q[0] - p[0],q[1] - p[1]]);
      assert.ok(cross(a,b) < 0,`${movement.id} turns right`);
    }
    assert.ok(lane.centerline_m[0][2] === 7 || id.endsWith('e2'),id);
  }
  // No terminal movement reaches an entrance except the two rights, and no left-turn movement exists.
  assert.deepEqual(ic.map.movements.map(row => row.id).filter(id => /left_to/.test(id)),[]);
  assert.equal(ic.map.movements.filter(row => row.id.endsWith('cross_right_to_e2')).length,2);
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

function clover(type) {
  const { params, rules, demand } = loadInterchangeFixture(type);
  return { ic:assembleInterchange(buildInterchangeSpec(type,{ ...params,rules })), demand, params };
}
const CLOVER_OUTER = [['eb_to_sb','EB','SB'],['sb_to_wb','SB','WB'],['wb_to_nb','WB','NB'],['nb_to_eb','NB','EB']];
const CLOVER_LOOPS = [['eb_to_nb','EB','NB'],['nb_to_wb','NB','WB'],['wb_to_sb','WB','SB'],['sb_to_eb','SB','EB']];
const cloverNear = (actual,expected,eps = 0.01) => Number.isFinite(actual) && Math.abs(actual - expected) < eps;
const endsAt = (lane,end,x,y) => cloverNear(lane.centerline_m.at(end)[0],x,1e-6) && cloverNear(lane.centerline_m.at(end)[1],y,1e-6);

test('the cloverleaf has four carriageways, four loops, four outer connectors and four weaves', () => {
  const { ic } = clover('cloverleaf');
  assert.doesNotThrow(() => validateMap(ic.map));
  assert.deepEqual(ic.carriageways.map(row => row.id),['EB','SB','WB','NB']);
  assert.deepEqual(ic.connectors.map(row => row.id).sort(),[...CLOVER_OUTER,...CLOVER_LOOPS].map(row => row[0]).sort());
  assert.equal(ic.terminals,undefined);
  assert.deepEqual(ic.carriageways.map(row => row.placement.z),[0,7,0,7]);
  assert.deepEqual(ic.carriageways.map(row => row.placement.heading_rad),[0,-Math.PI / 2,Math.PI,Math.PI / 2]);
  const lanes = new Map(ic.map.lanes.map(lane => [lane.id,lane]));
  // Every carriageway is 4,600 m with the crossing at 2,300; EB starts at (-2300, -10.25).
  assert.deepEqual(lanes.get('EB-through-0').centerline_m.at(0),[-2300,-10.25,0]);
  assert.deepEqual(lanes.get('SB-through-0').centerline_m.at(0),[-10.25,2300,7]);
  assert.deepEqual(lanes.get('WB-through-0').centerline_m.at(0),[2300,10.25,0]);
  assert.deepEqual(lanes.get('NB-through-0').centerline_m.at(0),[10.25,-2300,7]);
  for (const [id,from,to] of [...CLOVER_OUTER,...CLOVER_LOOPS]) {
    const connector = ic.connectors.find(row => row.id === id), outer = CLOVER_OUTER.some(row => row[0] === id);
    const lane = lanes.get(id);
    assert.equal(connector.record.type,outer ? 'direct' : 'loop',id);
    assert.equal(connector.record.element_id,outer ? 'x1' : 'x2',id);
    assert.equal(connector.record.carriageway_id,from,id);
    assert.equal(lane.successors.length,1,id);
    assert.ok(lanes.get(lane.successors[0]).id.startsWith(`${to}-ramp-${outer ? 'e2' : 'e1'}`),`${id} ends on ${to}`);
    assert.ok(lanes.get(`${from}-ramp-${outer ? 'x1' : 'x2'}`).successors.includes(id),id);
    // The turn: right 90° for an outer connector, right 270° for a loop; its levels are those of its two carriageways.
    assert.ok(Math.abs(connector.parts[0].delta_rad + (outer ? 0.5 : 1.5) * Math.PI) < 1e-9,`${id} ${connector.parts[0].delta_rad}`);
    assert.deepEqual([lane.centerline_m[0][2],lane.centerline_m.at(-1)[2]],
      [ic.carriageways.find(row => row.id === from).placement.z,ic.carriageways.find(row => row.id === to).placement.z],id);
  }
  // Four weaves, one per carriageway, each joining e1 to x2 as one lane id.
  for (const carriageway of ic.carriageways) {
    assert.deepEqual(carriageway.template.lowering.weaves.map(row => [row.id,row.entrance_id,row.exit_id,row.entrance_nose_m,row.exit_nose_m]),
      [['e1->x2','e1','x2',2190,2410]],carriageway.id);
    assert.deepEqual(lanes.get(`${carriageway.id}-ramp-e1`).successors,[`${carriageway.id}-ramp-x2`]);
  }
  assert.equal(ic.cuts.length,0);
  // F1-R16 hand check: EB.x1 to SB.e2 runs from (-1150, -13.75) to (-13.75, -1150) with T = 1125.09 m and 11.16 m of straight at each end;
  // the EB.x2 to NB.e1 loop has T = -159.58 m and 13.33 m of straight at each end.
  assert.ok(endsAt(lanes.get('eb_to_sb'),0,-1150,-13.75),'eb_to_sb start');
  assert.ok(endsAt(lanes.get('eb_to_sb'),-1,-13.75,-1150),'eb_to_sb end');
  const part = id => ic.connectors.find(row => row.id === id).parts[0];
  assert.ok(cloverNear(part('eb_to_sb').T_m,1125.09) && cloverNear(part('eb_to_sb').a_m,11.16) && cloverNear(part('eb_to_sb').b_m,11.16));
  assert.ok(cloverNear(part('eb_to_nb').T_m,-159.58) && cloverNear(part('eb_to_nb').a_m,13.33) && cloverNear(part('eb_to_nb').b_m,13.33));
  assert.ok(endsAt(lanes.get('eb_to_nb'),0,160,-13.75),'eb_to_nb start');
  assert.ok(endsAt(lanes.get('eb_to_nb'),-1,13.75,-160),'eb_to_nb end');
  // The other loops are the first one turned by 90°, 180° and 270° (the heading changes of the carriageways), so their fits are identical.
  for (const [id] of CLOVER_LOOPS) assert.ok(cloverNear(part(id).T_m,-159.58) && cloverNear(part(id).a_m,13.33) && cloverNear(part(id).b_m,13.33),id);
  for (const [id] of CLOVER_OUTER) assert.ok(cloverNear(part(id).T_m,1125.09) && cloverNear(part(id).a_m,11.16) && cloverNear(part(id).b_m,11.16),id);
  // Every crossing is a carriageway over another at the 7 m level separation (found automatically, gap above 4.25 m, F1-R15).
  assert.ok(ic.crossings.length > 0 && ic.crossings.every(row => row.dz_m > 4.25 && cloverNear(row.dz_m,7,1e-9)),
    JSON.stringify(ic.crossings.filter(row => row.dz_m <= 4.25)));
  assert.deepEqual([...new Set(ic.crossings.map(row => [row.a,row.b].map(id => id.split('-')[0]).sort().join('/')))].sort(),
    ['EB/NB','EB/SB','NB/WB','SB/WB']);
});

test('the cloverleaf spacing rows are the values above, with both 2Lr rows failing and buildable still true', () => {
  const { ic } = clover('cloverleaf');
  const result = checkInterchange(ic);
  assert.equal(result.buildable,true);
  const has = (item,id,value,limit,status) => {
    const row = result.rows.find(row => row.item === item && row.element_id === id);
    assert.ok(row,`${id} ${item}`);
    assert.ok(cloverNear(row.value,value) && cloverNear(row.limit,limit) && row.status === status,`${id} ${item}: ${JSON.stringify(row)}`);
  };
  for (const id of ['EB','SB','WB','NB']) {
    for (const pair of ['x1->e1','x2->e2']) {
      has('nose distance, minimum (Lr/2)',`${id}-${pair}`,1090,75,'pass');
      has('nose distance, recommended (Lr/2)',`${id}-${pair}`,1090,140,'pass');
    }
    has('nose distance, minimum (2Lr)',`${id}-e1->x2`,220,300,'fail');
    has('nose distance, recommended (2Lr)',`${id}-e1->x2`,220,560,'fail');
  }
  // Exactly the eight 2Lr rows fail (four weaves, two rows each); nothing else in the template fails.
  const failed = result.rows.filter(row => row.status === 'fail');
  assert.deepEqual(failed.map(row => row.item).sort(),Array(4).fill(['nose distance, minimum (2Lr)','nose distance, recommended (2Lr)']).flat().sort());
  assert.deepEqual(result.unbuildable_reasons,[]);
  // The weave (220 m) is above one transition length of C-172, so it is generated and buildable.
  for (const carriageway of ic.carriageways) assert.equal(carriageway.template.check.buildable,true);
});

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

test("the cloverleaf's required windows do not overlap on any lane pair", () => {
  const { ic } = clover('cloverleaf');
  const window = (id) => ic.map.lane_change_zones.find(row => row.id === id).source_s_m;
  for (const prefix of ['EB','SB','WB','NB']) {
    // Sd 315: x1's taper starts at 930 (2 -> 1 [300, 615), 1 -> 0 [615, 930)); x2's anchor is 2190 ([1560, 1875), [1875, 2190)).
    assert.deepEqual(window(`${prefix}-req-x1-2`),[300,615]);
    assert.deepEqual(window(`${prefix}-req-x1-1`),[615,930]);
    assert.deepEqual(window(`${prefix}-req-x2-2`),[1560,1875]);
    assert.deepEqual(window(`${prefix}-req-x2-1`),[1875,2190]);
    assert.deepEqual(sameLanePairOverlaps(ic.map,`${prefix}-req-`),[],prefix);
  }
  // The F0 checker, given the weave anchor, finds no overlap either (F1-C9); without it the unanchored x2 window would reach back.
  for (const carriageway of ic.carriageways) {
    assert.deepEqual(carriageway.template.check.unbuildable_reasons,[]);
    assert.ok(!carriageway.template.check.rows.some(row => row.status === 'fail' && /window|conflict/i.test(row.item)));
  }
});

// The projected centerline gap of a quadrant: the outer connector's smallest and the loop's largest projection onto the outward diagonal
// of the quadrant, both measured on the densified centerlines.
function quadrantGaps(ic,prefix = '') {
  const lanes = new Map(ic.map.lanes.map(lane => [lane.id,lane]));
  return [['eb_to_sb','sb_to_eb',[-1,-1]],['sb_to_wb','wb_to_sb',[-1,1]],['wb_to_nb','nb_to_wb',[1,1]],['nb_to_eb','eb_to_nb',[1,-1]]].map(([outer,loop,[dx,dy]]) => {
    const project = id => lanes.get(`${prefix}${id}`).centerline_m.map(([x,y]) => (x * dx + y * dy) / Math.SQRT2);
    return { outer,loop,gap:Math.min(...project(outer)) - Math.max(...project(loop)) };
  });
}

test('both cloverleaf layouts fit all horizontal joins and keep the outer connector separated from the loop in every quadrant', () => {
  for (const [type,prefix,gapMinimum] of [['cloverleaf','',20.64],['cloverleaf_cd','cd_',20.60]]) {
    const { ic } = clover(type);
    // Every connector part fits (F1-R16: a and b are the leftover straights, nonnegative); b is 0 on a reverse curve.
    for (const connector of ic.connectors) for (const part of connector.parts) {
      assert.ok(part.a_m >= 0 && part.b_m >= 0,`${type} ${connector.id} a ${part.a_m} b ${part.b_m}`);
    }
    const gaps = quadrantGaps(ic,prefix);
    assert.equal(gaps.length,4);
    for (const { outer,loop,gap } of gaps) assert.ok(gap > 20 && gap >= gapMinimum,`${type} ${outer} / ${loop}: ${gap}`);
    // The four quadrants are quarter turns of one another, so their gaps agree.
    assert.ok(gaps.every(row => Math.abs(row.gap - gaps[0].gap) < 1e-6));
    // All F1-R15 height gaps: every crossing is separated by the 7 m between the two levels.
    assert.ok(ic.crossings.every(row => row.dz_m > 4.25),type);
  }
  // The CD mainline-to-CD reverse curves of the plan: 420 m longitudinal, 76.5 m lateral, 52.56 m and 106.13 m of leading straight.
  const { ic } = clover('cloverleaf_cd');
  const part = id => ic.connectors.find(row => row.id === id).parts[0];
  assert.ok(cloverNear(part('eb_xc').a_m,52.56) && cloverNear(part('eb_ec').a_m,106.13));
  for (const prefix of ['eb','sb','wb','nb']) {
    assert.ok(cloverNear(part(`${prefix}_xc`).a_m,52.56) && cloverNear(part(`${prefix}_ec`).a_m,106.13),prefix);
  }
  const lanes = new Map(ic.map.lanes.map(lane => [lane.id,lane]));
  assert.ok(endsAt(lanes.get('eb_xc'),0,-2020,-13.75),'eb_xc start');
  assert.ok(endsAt(lanes.get('eb_xc'),-1,-1600,-90.25),'eb_xc end');
  assert.ok(endsAt(lanes.get('eb_ec'),0,1600,-90.25),'eb_ec start');
  assert.ok(endsAt(lanes.get('eb_ec'),-1,2020,-13.75),'eb_ec end');
  // CD-to-CD joins: the loop from (200, -93.75) to (93.75, -200) with 53.33 m of straight, the outer connector with 35.35 m.
  assert.ok(endsAt(lanes.get('cd_eb_to_nb'),0,200,-93.75),'cd_eb_to_nb start');
  assert.ok(endsAt(lanes.get('cd_eb_to_nb'),-1,93.75,-200),'cd_eb_to_nb end');
  assert.ok(cloverNear(part('cd_eb_to_nb').a_m,53.33) && cloverNear(part('cd_eb_to_nb').b_m,53.33));
  assert.ok(cloverNear(part('cd_eb_to_sb').a_m,35.35) && cloverNear(part('cd_eb_to_sb').b_m,35.35));
});

test('the CD road reports the §4.3.7 band row, carries the weave, and its mainline exit and entrance use V′ 80 and V′ 70', () => {
  const { ic,params } = clover('cloverleaf_cd');
  assert.doesNotThrow(() => validateMap(ic.map));
  assert.deepEqual(ic.carriageways.map(row => row.id),['EB','SB','WB','NB','CD_EB','CD_SB','CD_WB','CD_NB']);
  assert.equal(ic.connectors.length,16);
  assert.deepEqual(ic.carriageways.map(row => row.placement.z),[0,7,0,7,0,7,0,7]);
  // The EB CD road is placed at (-1600, -90.25, 0, 0) and the others are its quarter turns at their parent's level.
  assert.deepEqual(['x','y','z','heading_rad'].map(key => ic.carriageways[4].placement[key]),[-1600,-90.25,0,0]);
  assert.deepEqual(['x','y','z'].map(key => ic.carriageways[5].placement[key]),[-90.25,1600,7]);
  assert.deepEqual(['x','y','z'].map(key => ic.carriageways[6].placement[key]),[1600,90.25,0]);
  assert.deepEqual(['x','y','z'].map(key => ic.carriageways[7].placement[key]),[90.25,-1600,7]);
  assert.equal(params.cd.mainline.lanes,1);
  assert.equal(params.cd.mainline.design_speed_kph,80);
  const result = checkInterchange(ic);
  assert.equal(result.buildable,true);
  const row = (item,id) => result.rows.find(r => r.item === item && r.element_id.startsWith(id));
  // The CD speed band: Vd 80 against §4.3.7 60 to 80 (宜), minimum and maximum rows both pass, for the mainline-to-CD connectors.
  for (const id of ['eb_xc','eb_ec','sb_xc','wb_ec','nb_xc']) {
    const minimum = row('connector ramp design speed, minimum (宜)',id), maximum = row('connector ramp design speed, maximum (宜)',id);
    assert.ok(minimum && maximum,id);
    assert.deepEqual([minimum.table,minimum.limit,minimum.status,maximum.table,maximum.limit,maximum.status],['4.3.7',60,'pass','4.3.7',80,'pass'],id);
    assert.equal(row('connector ramp design speed, type floor (不宜)',id),undefined,'a CD road has no type floor');
  }
  assert.equal(row('connector ramp design speed, minimum (宜)','eb_xc').value,80);
  assert.equal(row('connector ramp design speed, minimum (宜)','eb_ec').value,70);
  // The mainline exit and entrance: xc is V′ 80 and ec is V′ 70, ec with AL 190 and BL 10 (table 4.3.8.4 has no V′ 80 row at Vd 100).
  const elements = new Map(ic.carriageways[0].template.layout.elements.map(element => [element.id,element]));
  assert.deepEqual([elements.get('xc').ramp_design_speed_kph,elements.get('ec').ramp_design_speed_kph],[80,70]);
  assert.deepEqual([elements.get('xc').stations.taper_start_m,elements.get('xc').stations.nose_m],[760,930]);
  assert.deepEqual(params.elements.map(element => [element.id,element.kind,element.ramp_design_speed_kph,element.at_m]),
    [['xc','exit_parallel',80,930],['ec','entrance_parallel',70,5070]]);
  const length = (item,id) => result.rows.find(r => r.item === item && r.element_id === id);
  assert.equal(length('AL length, minimum','EB-ec').value,190);
  assert.equal(length('BL length, minimum','EB-ec').value,10);
  assert.equal(result.rows.some(r => r.element_id === 'EB-xc' && r.table === '4.3.8.4'),false,'the exit has no 4.3.8.4 row');
  // xc's taper starts at 760, so its required windows cover [130, 760); no required window on EB other than xc's own and ec's.
  const windows = ic.map.lane_change_zones.filter(zone => zone.id.startsWith('EB-req-xc-') && zone.id !== 'EB-req-xc-0').map(zone => zone.source_s_m);
  assert.deepEqual(windows.sort((a,b) => a[0] - b[0]),[[130,445],[445,760]]);
  // The CD road carries the weave: e1 at 1450, x2 at 1750, 300 m apart, joined as one lane id; the e1 taper ends at 1620 and the x2 taper starts at 1615.
  const cdEb = ic.carriageways.find(item => item.id === 'CD_EB');
  assert.deepEqual(cdEb.template.lowering.weaves.map(item => [item.id,item.entrance_nose_m,item.exit_nose_m]),[['e1->x2',1450,1750]]);
  const lanes = new Map(ic.map.lanes.map(lane => [lane.id,lane]));
  assert.deepEqual(lanes.get('CD_EB-ramp-e1').successors,['CD_EB-ramp-x2']);
  const stationOf = (id,key) => cdEb.template.layout.elements.find(item => item.id === id).stations[key];
  assert.equal(stationOf('e1','taper_end_m'),1620);
  assert.equal(stationOf('x2','taper_start_m'),1615);
  // Spacing: the weave's 300 m fails the recommended 2Lr row (450) and passes the minimum (240); both outer spacings are 1150 against Lr/2 112.5 and 60.
  const spacing = (item,id) => result.rows.find(r => r.item === item && r.element_id === `CD_EB-${id}`);
  assert.deepEqual([spacing('nose distance, minimum (2Lr)','e1->x2').value,spacing('nose distance, minimum (2Lr)','e1->x2').limit,spacing('nose distance, minimum (2Lr)','e1->x2').status],[300,240,'pass']);
  assert.deepEqual([spacing('nose distance, recommended (2Lr)','e1->x2').limit,spacing('nose distance, recommended (2Lr)','e1->x2').status],[450,'fail']);
  for (const pair of ['x1->e1','x2->e2']) {
    assert.ok(cloverNear(spacing('nose distance, recommended (Lr/2)',pair).value,1150) && cloverNear(spacing('nose distance, recommended (Lr/2)',pair).limit,112.5));
    assert.ok(cloverNear(spacing('nose distance, minimum (Lr/2)',pair).limit,60));
    assert.equal(spacing('nose distance, recommended (Lr/2)',pair).status,'pass');
  }
  // The CD elements: DL 95, DT 55, DP 80, AT 70, ML 100, AL 130, BL 10.
  for (const [item,id,value] of [['DL length, minimum','CD_EB-x1',95],['DT length, minimum','CD_EB-x1',55],['DP length, minimum','CD_EB-x1',80],
    ['AT length, minimum','CD_EB-e1',70],['ML length, minimum','CD_EB-e1',100],['AL length, minimum','CD_EB-e1',130],['BL length, minimum','CD_EB-e1',10]]) {
    assert.ok(cloverNear(length(item,id)?.value,value),`${id} ${item}: ${length(item,id)?.value}`);
  }
  // No same-pair required windows overlap on the mainline or on the CD road.
  for (const prefix of ['EB','SB','WB','NB','CD_EB','CD_SB','CD_WB','CD_NB']) assert.deepEqual(sameLanePairOverlaps(ic.map,`${prefix}-req-`),[],prefix);
  // The only failing rows: the four CD weaves' recommended 2Lr row, and the plan's Ls 73.16 m on the four ec curves, which is 0.0016 m below
  // the recommended spiral length of 73.1616 m (the plan rounds the fitted value down; see the Task 10 report).
  const failed = result.rows.filter(r => r.status === 'fail');
  assert.deepEqual([...new Set(failed.map(r => r.item))].sort(),['connector spiral length, recommended','nose distance, recommended (2Lr)']);
  const spirals = failed.filter(r => r.item === 'connector spiral length, recommended');
  assert.ok(spirals.length > 0 && spirals.every(r => /^(eb|sb|wb|nb)_ec\//.test(r.element_id) && r.limit > r.value && r.limit - r.value < 0.004),
    JSON.stringify(spirals.map(r => [r.element_id,r.value,r.limit])));
  assert.equal(failed.filter(r => r.item === 'nose distance, recommended (2Lr)').length,4);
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
function directionalY(override) {
  const fixture = loadInterchangeFixture('directional_y');
  const params = override ? override(structuredClone(fixture.params)) : fixture.params;
  return { ic:assembleInterchange(buildInterchangeSpec('directional_y',{ ...params,rules:fixture.rules })), demand:fixture.demand, params };
}

test('the directional Y has EB and WB with their left and right ramps, a branch with a diverge and a merge, and four connectors, and validates', () => {
  const { ic } = directionalY();
  assert.doesNotThrow(() => validateMap(ic.map));
  assert.deepEqual(ic.carriageways.map(row => row.id),['EB','WB']);
  assert.deepEqual(ic.connectors.map(row => row.id).sort(),['br_to_eb','br_to_wb','eb_to_br','wb_to_br']);
  assert.equal(ic.terminals,undefined);
  const lanes = new Map(ic.map.lanes.map(lane => [lane.id,lane]));
  const w = 3.5;
  // Median 8.0: Y0 = 2 x 3.5 + (3.5 + 8) / 2 = 12.75. EB's left added lane is at y = -12.75 + 3 x 3.5 = -2.25, WB's right added lane at 12.75 + 3.5.
  const close = (actual,expected) => assert.ok(actual.every((v,i) => Math.abs(v - expected[i]) < 1e-9),`${actual} vs ${expected}`);
  close(lanes.get('EB-ramp-xL').centerline_m.at(-1),[-230,-2.25,0]);
  close(lanes.get('EB-ramp-eL').centerline_m[0],[230,-2.25,0]);
  close(lanes.get('WB-ramp-xR').centerline_m.at(-1),[230,16.25,0]);
  close(lanes.get('WB-ramp-eR').centerline_m[0],[-230,16.25,0]);
  // The branch, at the branch level 7: BR-in on x = -w/2 heading south to D_br at y 200, BR-out on x = +w/2 from M_br at y 230 [F1-C14].
  assert.deepEqual(lanes.get('BR-in').centerline_m,[[-w / 2,700,7],[-w / 2,200,7]]);
  assert.deepEqual(lanes.get('BR-out').centerline_m,[[w / 2,230,7],[w / 2,700,7]]);
  assert.deepEqual(lanes.get('BR-in').successors,['br_to_eb','br_to_wb']);
  assert.deepEqual(ic.map.path_conflicts.map(row => row.id),['D_br']);
  assert.deepEqual(ic.map.merge_zones.filter(row => row.target_lane_id === 'BR-out'),
    [{ target_lane_id:'BR-out', approach_lane_ids:['wb_to_br','eb_to_br'], hold_distance_m:35 }]);
  assert.deepEqual(ic.cuts.filter(row => row.lane_id === 'BR-out'),[{ lane_id:'BR-out', station_m:0, kind:'end-merge' }]);
  // Left ramps: EB-xL leaves from through-2 (the chain climbs from lane 0), EB-eL merges into through-2 (F1-R6).
  const exitRow = ic.carriageways[0].template.lowering.exits.find(row => row.id === 'xL');
  assert.deepEqual(exitRow.chain_lane_ids,['through-0','through-1','through-2']);
  assert.deepEqual(ic.map.lane_change_zones.filter(zone => zone.id === 'EB-req-eL').map(zone => [zone.source_lane_id,zone.target_lane_id]),
    [['EB-ramp-eL','EB-through-2']]);
});

test('the directional Y rows: EB.xL has DT 70, DP 100, DL 120, EB.eL has AL 250 and BL 70, and the spacing is 560 against Lr/2', () => {
  const { ic } = directionalY();
  const result = checkInterchange(ic);
  assert.equal(result.buildable,true);
  const has = (item,table,id,value,limit) => {
    const row = result.rows.find(row => row.item === item && row.table === table && row.element_id === id && row.status === 'pass' &&
      Math.abs(row.value - value) < 0.01 && Math.abs(row.limit - limit) < 0.01);
    assert.ok(row,`${id} ${item}: ${value} vs ${limit}`);
  };
  for (const [name,table,length] of [['DT','4.3.8.2',70],['DP','4.3.8.2',100],['DL','4.3.8.1',120]]) has(`${name} length, minimum`,table,'EB-xL',length,length);
  for (const [name,table,length] of [['AL','4.3.8.4',250],['BL','4.3.8.4',70]]) has(`${name} length, minimum`,table,'EB-eL',length,length);
  has('nose distance, minimum (Lr/2)','4.3.9','EB-xL->eL',560,75);
  has('nose distance, recommended (Lr/2)','4.3.9','EB-xL->eL',560,140);
  has('nose distance, minimum (Lr/2)','4.3.9','WB-xR->eR',560,75);
  // F1-C15: the left connectors' climbs and falls exceed the recommended 5 % grade of table 4.3.6.1 (three rows fail, F1-C12 pattern); none exceeds the maximum 8 %.
  assert.deepEqual(result.rows.filter(row => row.status === 'fail').map(row => `${row.item} ${row.element_id}`).sort(),
    ['connector ramp grade, recommended br_to_eb/grade-2','connector ramp grade, recommended eb_to_br/grade-1','connector ramp grade, recommended eb_to_br/grade-3']);
  assert.ok(ic.connectors.every(row => row.record.max_grade_pct < 8));
  for (const row of ic.connectors) assert.ok(row.record.max_grade_pct > 0);
});

test('the directional Y crossings are found, all with computed gaps above 4.25 m, and the two left connectors cross at levels 14 and 7', () => {
  const { ic } = directionalY();
  const key = row => [row.a,row.b].sort().join(' x ');
  const names = ic.crossings.map(key).sort();
  assert.deepEqual(names,[
    'WB-through-0 x br_to_eb','WB-through-0 x eb_to_br','WB-through-1 x br_to_eb','WB-through-1 x eb_to_br',
    'WB-through-2 x br_to_eb','WB-through-2 x eb_to_br','br_to_eb x eb_to_br'].sort());
  assert.ok(ic.crossings.every(row => row.dz_m > 4.25),JSON.stringify(ic.crossings.map(row => [key(row),row.dz_m])));
  const left = ic.crossings.find(row => key(row) === 'br_to_eb x eb_to_br');
  assert.ok(Math.abs(left.x) < 1e-6 && Math.abs(left.y - 124.4) < 0.05,`${left.x} ${left.y}`);
  assert.ok(Math.abs(left.z_a - left.z_b) > 6.9 && Math.max(left.z_a,left.z_b) > 13.9,JSON.stringify(left)); // 14 over 7
  assert.equal(left.a === 'eb_to_br' ? left.z_a : left.z_b,Math.max(left.z_a,left.z_b),'eb_to_br is the upper connector (F1-C15)');
  // Over WB both left connectors are at 7 or more (the first WB lane crossing is above 7 for eb_to_br while it is still climbing).
  for (const row of ic.crossings.filter(row => /^WB-/.test(row.a) || /^WB-/.test(row.b))) assert.ok(row.dz_m > 6.99,`${key(row)} ${row.dz_m}`);
});

test('the directional Y heights: three levels, with the climb of eb_to_br (14 over the crossing) the smaller max grade of the two F1-C15 choices', () => {
  const { ic } = directionalY();
  const high = new Map(ic.connectors.map(row => [row.id,row.record.max_grade_pct]));
  const other = directionalY(params => {
    params.connectors.eb_to_br.z_control = [[0,0],[0.321261,7],[1,7]];
    params.connectors.br_to_eb.z_control = [[0,7],[0.203202,14],[0.652799,7],[1,0]];
    return params;
  }).ic;
  const low = new Map(other.connectors.map(row => [row.id,row.record.max_grade_pct]));
  assert.ok(Math.abs(Math.max(...high.values()) - 6.632) < 0.01 && Math.abs(Math.max(...low.values()) - 9.263) < 0.01,
    JSON.stringify([...high,...low]));
  assert.ok(Math.max(...high.values()) < Math.max(...low.values()));
  const z = id => ic.map.lanes.find(lane => lane.id === id).centerline_m.map(point => point[2]);
  for (const id of ['eb_to_br','wb_to_br']) assert.deepEqual([z(id)[0],z(id).at(-1)],[0,7]);
  for (const id of ['br_to_eb','br_to_wb']) assert.deepEqual([z(id)[0],z(id).at(-1)],[7,0]);
  assert.ok(Math.abs(Math.max(...z('eb_to_br')) - 14) < 1e-9 && Math.max(...z('br_to_eb')) === 7);
  // directionalYSpec alone accepts the 14 m level; the other templates keep their 0-or-7 rule (Task 7 unchanged).
  assert.throws(() => directionalY(params => { params.connectors.eb_to_br.z_control = [[0,0],[0.5,3],[1,7]]; return params; }),
    /^Error: directional Y connector eb_to_br z_control levels must be 0, level_separation_m or twice it$/);
  const trumpetFixture = loadInterchangeFixture('trumpet');
  const bad = structuredClone(trumpetFixture.params);
  bad.connectors.c_to_b.z_control = [[0,0],[0.5,14],[1,0]];
  assert.throws(() => buildInterchangeSpec('trumpet',{ ...bad,rules:trumpetFixture.rules }),/trumpet connector c_to_b z_control levels must be 0 or level_separation_m/);
});

test('the directional Y merge seam: 230 m fits, the plan\'s 200 m does not (F1-C14), and the first merge branch is wb_to_br', () => {
  assert.throws(() => directionalY(params => { params.branch.merge_y_m = 200; return params; }),/connector wb_to_br does not fit: needs T=170\.85/);
  // 222.106 is the smallest fitting seam (16.25 + 170.8558 + 35); 222 does not fit by 0.1 m.
  assert.throws(() => directionalY(params => { params.branch.merge_y_m = 222; return params; }),/connector wb_to_br does not fit/);
  assert.doesNotThrow(() => directionalY(params => { params.branch.merge_y_m = 223; return params; }));
  const { ic } = directionalY();
  const wb = ic.connectors.find(row => row.id === 'wb_to_br');
  assert.deepEqual(wb.record.convergence,{ length_m:35, offset_m:3.5 });
  assert.equal(ic.connectors.find(row => row.id === 'eb_to_br').record.convergence,undefined);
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

function basketweave(change) {
  const { params, rules, demand } = loadInterchangeFixture('basketweave');
  const input = change ? change(structuredClone(params)) : params;
  return { ic:assembleInterchange(buildInterchangeSpec('basketweave',{ ...input,rules })), demand, params:input };
}

test('the braided connectors cross once, with a computed gap above 4.25 m, and the mainline sees exit then entrance', () => {
  const { ic } = basketweave();
  assert.doesNotThrow(() => validateMap(ic.map));
  assert.deepEqual(ic.carriageways.map(row => row.id),['EB']);
  assert.deepEqual(ic.connectors.map(row => row.id).sort(),['fr_to_ml','ml_to_fr']);
  assert.equal(ic.terminals,undefined);
  const lanes = new Map(ic.map.lanes.map(lane => [lane.id,lane]));
  const pair = (a,b) => ic.crossings.filter(row => (row.a === a && row.b === b) || (row.a === b && row.b === a));
  // FR: three lanes at y = -70.25 and z 0, joined by the junctions.
  assert.deepEqual(lanes.get('FR-in').centerline_m,[[-1500,-70.25,0],[-400,-70.25,0]]);
  assert.deepEqual(lanes.get('FR-mid').centerline_m,[[-400,-70.25,0],[400,-70.25,0]]);
  assert.deepEqual(lanes.get('FR-out').centerline_m,[[400,-70.25,0],[1500,-70.25,0]]);
  assert.deepEqual(lanes.get('FR-in').successors,['fr_to_ml','FR-mid']);
  assert.deepEqual(lanes.get('FR-mid').successors,['FR-out']);
  assert.deepEqual(ic.map.path_conflicts.map(row => row.id),['D_F']);
  assert.deepEqual(ic.map.merge_zones.filter(row => row.target_lane_id === 'FR-out'),
    [{ target_lane_id:'FR-out', approach_lane_ids:['FR-mid','ml_to_fr'], hold_distance_m:35 }]);
  assert.deepEqual(ic.cuts.filter(row => row.lane_id === 'FR-out'),[{ lane_id:'FR-out', station_m:0, kind:'end-merge' }]);
  // The braid: exactly one crossing between the two connectors, and every crossing in the map is above the 4.25 m clearance band. The fitted
  // ml_to_fr runs straight along the stub line y = -13.75 (a = 380.34 m, the curve ending at the left taper start 35 m before the seam, F1-C19) over the end of fr_to_ml, which arrives at the e1 stub start
  // (-50, -13.75), and over the e1 ramp lane (collinear overlap, one row); each of the two crossings is 7 m high.
  const key = row => [row.a,row.b].sort().join(' x ');
  assert.deepEqual(ic.crossings.map(key).sort(),['EB-ramp-e1 x ml_to_fr','fr_to_ml x ml_to_fr']);
  assert.ok(ic.crossings.every(row => row.dz_m > 4.25),JSON.stringify(ic.crossings.map(row => [key(row),row.dz_m])));
  const [braid] = pair('ml_to_fr','fr_to_ml');
  assert.equal(pair('ml_to_fr','fr_to_ml').length,1);
  const upper = braid.a === 'ml_to_fr' ? braid.z_a : braid.z_b, lower = braid.a === 'ml_to_fr' ? braid.z_b : braid.z_a;
  assert.ok(Math.abs(upper - 7) < 1e-9 && Math.abs(lower) < 1e-9,`ml_to_fr is at 7 over fr_to_ml at 0: ${JSON.stringify(braid)}`);
  assert.ok(Math.abs(braid.x + 50) < 1e-6 && Math.abs(braid.y + 13.75) < 1e-6 && braid.dz_m > 4.25,JSON.stringify(braid));
  // The mainline sees the exit before the entrance: x1 (EB station 1200) comes before e1 (1500), in the same direction of travel.
  const exit = ic.carriageways[0].template.ramp_ends.find(row => row.element_id === 'x1');
  const entrance = ic.carriageways[0].template.ramp_ends.find(row => row.element_id === 'e1');
  assert.ok(exit && entrance && exit.point_m[0] < entrance.point_m[0],`x1 ${exit?.point_m} before e1 ${entrance?.point_m}`);
  // ml_to_fr rises to 7 and falls back; fr_to_ml stays at 0.
  const z = id => lanes.get(id).centerline_m.map(point => point[2]);
  assert.deepEqual([z('ml_to_fr')[0],Math.max(...z('ml_to_fr')),z('ml_to_fr').at(-1)],[0,7,0]);
  assert.equal(Math.max(...z('fr_to_ml').map(Math.abs)),0);
});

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

test('the basketweave reverse curves match a numeric integration: 56.5 m of lateral offset in two fillets, above the ≈ 49 m minimum at R 140', () => {
  const { ic,params } = basketweave();
  const R = 140, Ls = 59.68; // table 3.4 at V′ 60 and emax 0.06; the checker's recommended spiral length row (3.6.1), as in the diamond test
  const offset = params.frontage.y_m - -13.75;
  assert.equal(offset,-56.5);
  // The minimum lateral offset of a reverse curve is at the smallest deflection 2θs = Ls / R (no arc); the plan's "≈ 49 m" is this value rounded down (integrated: 49.89 m).
  const minimum = 2 * filletExtent(R,Ls,Ls / R + 1e-9).y;
  assert.ok(minimum > 49 && minimum < 50 && minimum < 56.5,`${minimum}`);
  // ml_to_fr ends on the left taper start, 35 m before the seam and 3.5 m north of FR (F1-C19), so its fillets span 615 m by 53 m; fr_to_ml 350 m by 56.5 m.
  for (const [id,dx,lateral] of [['ml_to_fr',615,53],['fr_to_ml',350,56.5]]) {
    const part = ic.connectors.find(row => row.id === id).parts[0];
    const f = filletExtent(R,Ls,Math.abs(part.delta_rad));
    assert.ok(Math.abs(2 * f.y - lateral) < 0.01,`${id} lateral ${2 * f.y}`);
    assert.ok(Math.abs(part.T_m - 2 * f.x) < 0.01,`${id} T ${part.T_m} vs ${2 * f.x}`);
    assert.ok(Math.abs(part.a_m - (dx - 2 * f.x)) < 0.01 && part.b_m === 0,`${id} a ${part.a_m}`);
  }
});

test('the exit-then-entrance spacing is reported against Lr/2', () => {
  const { ic } = basketweave();
  const result = checkInterchange(ic);
  assert.equal(result.buildable,true);
  const has = (item,table,id,value,limit,status = 'pass',exact = true) => {
    const row = result.rows.find(row => row.item === item && row.table === table && row.status === status &&
      (exact ? row.element_id === id : row.element_id.startsWith(`${id}/`)) && Math.abs(row.value - value) < 0.01 && Math.abs(row.limit - limit) < 0.01);
    assert.ok(row,`${id} ${table} ${item}: ${value} vs ${limit} (${status})`);
  };
  has('nose distance, minimum (Lr/2)','4.3.9','EB-x1->e1',300,75);
  has('nose distance, recommended (Lr/2)','4.3.9','EB-x1->e1',300,140);
  assert.ok(!result.rows.some(row => row.table === '4.3.9' && /e1->x1/.test(row.element_id)), 'no entrance-then-exit pair');
  for (const [name,table,length,element] of [['DT','4.3.8.2',70,'x1'],['DP','4.3.8.2',100,'x1'],['DL','4.3.8.1',120,'x1'],
    ['AT','4.3.8.4',85,'e1'],['ML','4.3.8.4',130,'e1'],['AL','4.3.8.4',250,'e1'],['BL','4.3.8.4',70,'e1']]) {
    has(`${name} length, minimum`,table,`EB-${element}`,length,length);
  }
  // The reverse-curve connectors at their own rows (F1-R16): R 140 at V′ 60 from table 3.4, and the 4.3.6 design-speed rows.
  for (const id of ['ml_to_fr','fr_to_ml']) {
    has('connector arc minimum radius','3.4',id,140,140,'pass',false);
    has('connector ramp design speed, type floor (不宜)','4.3.6',id,60,60);
  }
});

test('the frontage-road junctions: D_F and M_F take FR-mid as their surface branch, and the surface merge branch must continue into the merged lane', () => {
  const { ic } = basketweave();
  assert.deepEqual(ic.junctions.map(row => [row.id,row.kind,row.lane,row.branches]),
    [['D_F','diverge','FR-in',['fr_to_ml','FR-mid']],['M_F','merge','FR-out',['FR-mid','ml_to_fr']]]);
  assert.equal(ic.junctions.find(row => row.id === 'M_F').convergence_side,'left');
  // A merge branch that is a surface lane not continuing into the merged lane is refused, and a merge needs exactly two predecessors.
  const spec = () => buildInterchangeSpec('basketweave',{ ...loadInterchangeFixture('basketweave').params,rules:loadInterchangeFixture('basketweave').rules });
  const wrongBranch = spec();
  wrongBranch.junctions[1].branches = ['FR-in','ml_to_fr'];
  assert.throws(() => assembleInterchange(wrongBranch),/ramp junction M_F needs both of its branch connectors to name it/);
  const cut = spec();
  cut.surface.find(row => row.id === 'FR-mid').successors = [];
  assert.throws(() => assembleInterchange(cut),/ramp junction M_F needs both of its branch connectors to name it|merge M_F: lane FR-out must start with exactly its two branches/);
  // z_control levels are 0 or level_separation_m, as in every template but the directional Y (F1-C15).
  assert.throws(() => basketweave(params => { params.connectors.ml_to_fr.z_control = [[0,0],[0.3,14],[0.6,14],[1,0]]; return params; }),
    /^Error: basketweave connector ml_to_fr z_control levels must be 0 or level_separation_m$/);
  assert.throws(() => basketweave(params => { delete params.connectors.fr_to_ml; return params; }),/basketweave element EB\.e1 is served by no connector/);
  assert.throws(() => basketweave(params => { params.frontage.diverge_x_m = 500; return params; }),/invalid basketweave fixture placement or frontage extent/);
});

// F1-C19: M_F's junction names convergence_side "left". The one connector branch (ml_to_fr) arrives from the freeway side, the left of the one-way
// frontage road, so its END_MERGE_CONVERGENCE_M taper lies on FR-mid's left (north of y = -70.25), the mirror of the default right taper (F0-T7d).
test('the M_F merge lays the converging taper on the left of FR-mid, and the default stays on the right', () => {
  const { ic } = basketweave();
  const lane = id => ic.map.lanes.find(row => row.id === id);
  const toFr = lane('ml_to_fr').centerline_m;
  assert.deepEqual(toFr.at(-1),[400,-70.25,0]);
  assert.ok(Math.abs(toFr.at(-2)[0] - 365) < 1e-6 && Math.abs(toFr.at(-2)[1] + 66.75) < 1e-6,`taper start ${toFr.at(-2)}`); // z is still on the 7 to 0 descent
  assert.deepEqual(ic.connectors.find(row => row.id === 'ml_to_fr').record.convergence,{ length_m:35, offset_m:3.5, side:'left' });
  // The taper is the same straight line as the right-hand one, mirrored: 35 m long, one lane width of offset.
  assert.ok(Math.hypot(toFr.at(-1)[0] - toFr.at(-2)[0],toFr.at(-1)[1] - toFr.at(-2)[1]) > 35);
  // The default right taper of the trumpet is unchanged, and naming "right" explicitly gives the same map.
  const fixture = loadInterchangeFixture('trumpet');
  const spec = buildInterchangeSpec('trumpet',{ ...fixture.params,rules:fixture.rules });
  const plain = assembleInterchange(spec);
  assert.deepEqual(plain.map.lanes.find(row => row.id === 'a_to_c').centerline_m.at(-2).map(v => Math.round(v * 1e9) / 1e9),[-5.25,-215,0]);
  assert.equal(plain.connectors.find(row => row.id === 'a_to_c').record.convergence.side,undefined);
  const named = buildInterchangeSpec('trumpet',{ ...fixture.params,rules:fixture.rules });
  named.junctions.find(row => row.id === 'M_out').convergence_side = 'right';
  assert.deepEqual(assembleInterchange(named).map,plain.map);
  // convergence_side belongs to a merge and is right or left.
  for (const bad of ['up','Left']) {
    const wrong = buildInterchangeSpec('trumpet',{ ...fixture.params,rules:fixture.rules });
    wrong.junctions.find(row => row.id === 'M_out').convergence_side = bad;
    assert.throws(() => assembleInterchange(wrong),/ramp junction M_out convergence_side must be right or left and belongs to a merge/);
  }
  const diverge = buildInterchangeSpec('trumpet',{ ...fixture.params,rules:fixture.rules });
  diverge.junctions.find(row => row.id === 'D_in').convergence_side = 'left';
  assert.throws(() => assembleInterchange(diverge),/ramp junction D_in convergence_side must be right or left and belongs to a merge/);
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

test('the stack has four levels and every computed crossing gap is above 4.25 m', () => {
  const { ic } = stackFixture('stack');
  assert.doesNotThrow(() => validateMap(ic.map));
  assert.deepEqual(ic.carriageways.map(row => row.id),['EB','SB','WB','NB']);
  assert.deepEqual(ic.carriageways.map(row => row.placement.z),[0,7,0,7]);
  assert.deepEqual(ic.connectors.map(row => row.id).sort(),[...STACK_RIGHT,...STACK_LEFT].map(row => row[0]).sort());
  // Level 0: EB and WB; level 1 (7 m): NB and SB; level 2 (14 m): eb_to_nb and wb_to_sb; level 3 (21 m): nb_to_wb and sb_to_eb.
  const top = id => Math.max(...heightsOf(ic,id));
  assert.deepEqual([top('eb_to_nb'),top('wb_to_sb'),top('nb_to_wb'),top('sb_to_eb')],[14,14,21,21]);
  const levels = new Set([...ic.carriageways.map(row => row.placement.z),...STACK_LEFT.map(row => top(row[0]))]);
  assert.deepEqual([...levels].sort((a,b) => a - b),[0,7,14,21]);
  // Right turns interpolate directly between their endpoint heights.
  for (const [id,from,to] of STACK_RIGHT) {
    const z = heightsOf(ic,id), expected = [from,to].map(c => ic.carriageways.find(row => row.id === c).placement.z);
    assert.deepEqual([z[0],z.at(-1)],expected,id);
    assert.ok(z.every(v => v >= Math.min(...expected) - 1e-9 && v <= Math.max(...expected) + 1e-9),id);
  }
  // A left turn rises or falls to its listed level, holds it from station 490 through 675 m, and ends at the destination height.
  for (const [id,from,to] of STACK_LEFT) {
    const lane = ic.map.lanes.find(row => row.id === id), points = lane.centerline_m;
    const stations = lane.centerline_profile.s_m, level = top(id);
    const plateau = points.filter((point,i) => stations[i] >= 490 - 0.01 && stations[i] <= 675 + 0.01).map(point => point[2]);
    assert.ok(plateau.length >= 2 && plateau.every(v => nearTo(v,level,1e-9)),`${id} plateau ${plateau}`);
    assert.ok(nearTo(points.at(-1)[2],ic.carriageways.find(row => row.id === to).placement.z,1e-9),id);
    assert.ok(nearTo(points[0][2],ic.carriageways.find(row => row.id === from).placement.z,1e-9),id);
  }
  // The assembled crossings (found automatically, F1-R15) all have a computed gap above 4.25 m.
  assert.ok(ic.crossings.length > 0 && ic.crossings.every(row => row.dz_m > 4.25),JSON.stringify(ic.crossings.filter(row => row.dz_m <= 4.25)));
  // Any z_control level other than 0, 7, 14 or 21 is refused by stackSpec alone; the other templates keep their rules.
  assert.throws(() => stackFixture('stack',params => { params.connectors.eb_to_nb.z_control = [[0,0],[0.5,10],[1,7]]; return params; }),
    /^Error: stack connector eb_to_nb z_control levels must be 0, 7, 14 or 21 \(multiples of level_separation_m up to three times it\)$/);
  const clover = loadInterchangeFixture('cloverleaf'), badClover = structuredClone(clover.params);
  badClover.connectors.eb_to_nb.z_control = [[0,0],[0.5,14],[1,7]];
  assert.throws(() => buildInterchangeSpec('cloverleaf',{ ...badClover,rules:clover.rules }),/cloverleaf connector eb_to_nb z_control levels must be 0 or level_separation_m/);
});

test('stack and turbine carriageways are 3,800 m, x1\'s taper start is at least (N-1)·Sd, and every stub end keeps its global coordinate', () => {
  const near = (actual,expected) => assert.ok(actual.length === expected.length && actual.every((v,i) => Math.abs(v - expected[i]) < 1e-6),`${actual} vs ${expected}`);
  for (const type of STACK_TYPES) {
    const { ic,params } = stackFixture(type);
    assert.equal(params.mainline.length_m,3800,type);
    assert.deepEqual(ic.carriageways.map(row => [row.id,row.placement.x,row.placement.y,row.placement.z,row.placement.heading_rad]),[
      ['EB',-1900,-10.25,0,0],['SB',-10.25,1900,7,-Math.PI / 2],['WB',1900,10.25,0,Math.PI],['NB',10.25,-1900,7,Math.PI / 2]],type);
    for (const carriageway of ic.carriageways) {
      const t = carriageway.template;
      const last = t.map.lanes.find(lane => lane.id === 'through-1').centerline_m.at(-1)[0];
      assert.ok(nearTo(last,3800,1e-6),`${type} ${carriageway.id} through-1 ends at ${last}`);
      // x1: the nose at 1,180 and the taper start at 695 = 1,180 - 485 >= 630 = (N - 1)·Sd; the windows 2→1 [65, 380) and 1→0 [380, 695).
      const windows = id => t.map.lane_change_zones.find(zone => zone.id === id).source_s_m;
      near(windows('req-x1-2'),[65,380]);
      near(windows('req-x1-1'),[380,695]);
      const x1 = t.layout.elements.find(row => row.id === 'x1');
      assert.equal(x1.stations.taper_start_m,695,type);
      assert.ok(x1.stations.taper_start_m >= (params.mainline.lanes - 1) * 315,type);
      assert.deepEqual(requiredWindowConflicts(t.layout,{ ...params.mainline,lane_width_m:t.map.lanes[0].width_m }),[],type);
      // The far stub ends are at template x 1,300 (global -600 in the EB frame) and 2,500 (global +600).
      const ends = new Map(t.ramp_ends.map(end => [`${end.element_id}-${end.lane_index}`,end.point_m[0]]));
      assert.ok(nearTo(ends.get('x1-0'),1300,1e-6) && nearTo(ends.get('x1-1'),1300,1e-6),`${type} ${carriageway.id} x1 stub end`);
      assert.ok(nearTo(ends.get('e1-0'),2500,1e-6) && nearTo(ends.get('e1-1'),2500,1e-6),`${type} ${carriageway.id} e1 stub start`);
    }
    // In EB's frame: the connectors start at x = -600 (outer -17.25, inner -13.75) and end at x = +600 on the receiving carriageways.
    const lanes = new Map(ic.map.lanes.map(lane => [lane.id,lane]));
    near(lanes.get('eb_to_sb').centerline_m[0].slice(0,2),[-600,-17.25]);
    near(lanes.get('eb_to_sb').centerline_m.at(-1).slice(0,2),[-17.25,-600]);
    near(lanes.get('eb_to_nb').centerline_m[0].slice(0,2),[-600,-13.75]);
    near(lanes.get('eb_to_nb').centerline_m.at(-1).slice(0,2),[13.75,600]);
    // F1-R9 shift stub rows: every two-lane exit has its rows, none failing, with the one not_tabulated row (U7).
    const result = checkInterchange(ic);
    const shift = result.rows.filter(row => row.item.startsWith('two-lane exit shift '));
    assert.ok(shift.length >= 4 * 3,`${type} shift rows ${shift.length}`);
    assert.equal(shift.filter(row => row.status === 'fail').length,0,type);
    assert.equal(shift.filter(row => row.status === 'not_tabulated').length,4,type);
  }
});

test('the stack and turbine fits are the committed primitives\' values (T and the straights), and an unfitting radius throws the does-not-fit message', () => {
  const fits = (ic,id) => ic.connectors.find(row => row.id === id).parts.map(part => [part.T_m,part.a_m,part.b_m]);
  const stack = stackFixture('stack').ic;
  for (const [id] of STACK_RIGHT) { const [[T,a,b]] = fits(stack,id); assert.ok(nearTo(T,170.856,0.001) && nearTo(a,411.894,0.001) && nearTo(b,411.894,0.001),`${id} ${T} ${a} ${b}`); }
  for (const [id] of STACK_LEFT) { const [[T,a,b]] = fits(stack,id); assert.ok(nearTo(T,170.856,0.001) && nearTo(a,442.894,0.001) && nearTo(b,442.894,0.001),`${id} ${T} ${a} ${b}`); }
  const turbine = stackFixture('turbine').ic;
  for (const [id] of STACK_LEFT) {
    const [one,two] = fits(turbine,id);
    assert.ok(nearTo(one[0],67.59) && nearTo(one[1],53.02) && nearTo(one[2],104.91),`${id} link 1 ${one}`);
    assert.ok(nearTo(two[0],274.12) && nearTo(two[1],122.81) && nearTo(two[2],624.35),`${id} link 2 ${two}`);
  }
  assert.throws(() => stackFixture('stack',params => { params.connectors.eb_to_nb.radius_m = 900; return params; }),/connector eb_to_nb does not fit: needs T=/);
});

test("the turbine's left-turn connectors close, and pass the table 3.4 radius 140 rows at Vd 60", () => {
  const { ic } = stackFixture('turbine');
  assert.doesNotThrow(() => validateMap(ic.map));
  const lanes = new Map(ic.map.lanes.map(lane => [lane.id,lane]));
  const via = new Map([['eb_to_nb',[-330,-100]],['sb_to_eb',[-100,330]],['wb_to_sb',[330,100]],['nb_to_wb',[100,-330]]]);
  for (const [id,from,to] of STACK_LEFT) {
    const connector = ic.connectors.find(row => row.id === id), lane = lanes.get(id);
    assert.equal(connector.parts.length,2,id);
    assert.ok(nearTo(connector.parts[0].delta_rad,-Math.PI / 6,1e-9) && nearTo(connector.parts[1].delta_rad,2 * Math.PI / 3,1e-9),`${id} ${connector.parts.map(p => p.delta_rad)}`);
    assert.equal(connector.record.radius_m,140,id);
    assert.ok(nearTo(connector.record.spiral_length_m,59.68,0.01),id);
    // The connector ends on the successor lane of `to`'s inner entrance lane, and the lane closes on the receiving carriageway.
    assert.ok(lanes.get(lane.successors[0]).id.startsWith(`${to}-ramp-e1-1`),`${id} ends on ${to}`);
    assert.ok(lanes.get(`${from}-ramp-x1-1`).successors.includes(id),id);
    // The via pose is on the centreline: the connector passes within 1 m of it (F1-R16 fillet ends at the via).
    const [vx,vy] = via.get(id), nearest = Math.min(...lane.centerline_m.map(([x,y]) => Math.hypot(x - vx,y - vy)));
    assert.ok(nearest < 1,`${id} passes ${nearest} m from its via ${via.get(id)}`);
  }
  const result = checkInterchange(ic);
  const radius = result.rows.filter(row => /^connector arc /.test(row.item) && /minimum radius|radius/.test(row.item) && STACK_LEFT.some(([id]) => row.element_id.startsWith(`${id}/`)));
  assert.ok(radius.length >= 8,`radius rows ${radius.length}`);
  for (const row of radius) assert.ok(nearTo(row.limit,140,1e-9) && row.value >= 140 - 1e-9 && row.status === 'pass',JSON.stringify(row));
  const left = ic.connectors.filter(row => STACK_LEFT.some(([id]) => id === row.id));
  for (const row of left) assert.ok(row.record.max_grade_pct < 8 && row.record.max_grade_pct > 0,row.id);
});

test('the turbine heights follow the station tables of the brief and every computed crossing gap is above 4.25 m', () => {
  const { ic,fixture } = stackFixture('turbine');
  const tables = { EB:[0,5.25,11.5,11.5,9.05,7.09,1.21,7], WB:[0,5.25,11.5,11.5,9.05,7.09,1.21,7], NB:[7,1.61,7.84,4.12,1.67,0,0,0], SB:[7,1.61,7.84,4.12,1.67,0,0,0] };
  const stations = [0,110,630,720,770,810,930];
  for (const [id,from] of STACK_LEFT) {
    const lane = ic.map.lanes.find(row => row.id === id), s = lane.centerline_profile.s_m, length = s.at(-1);
    for (const [k,station] of stations.entries()) {
      const index = s.findIndex(value => Math.abs(value - station) < 0.01);
      assert.ok(index >= 0,`${id} has a point at station ${station}`);
      assert.ok(nearTo(lane.centerline_m[index][2],tables[from][k],0.005),`${id} @${station}: ${lane.centerline_m[index][2]} vs ${tables[from][k]}`);
    }
    assert.ok(nearTo(lane.centerline_m.at(-1)[2],tables[from].at(-1),1e-9),id);
    assert.ok(length > 930,id);
  }
  for (const [id,from,to] of STACK_RIGHT) {
    const z = heightsOf(ic,id), expected = [from,to].map(c => ic.carriageways.find(row => row.id === c).placement.z);
    assert.deepEqual([z[0],z.at(-1)],expected,id);
  }
  assert.ok(ic.crossings.length > 0 && ic.crossings.every(row => row.dz_m > 4.25),JSON.stringify(ic.crossings.filter(row => row.dz_m <= 4.25)));
  assert.equal(fixture.type,'turbine');
});

// The assembled F1-R15 audit (Task 15): every plan-view crossing of the assembled map, with its computed height gap, and every connector's grades.
// Categories: carriageway lane x carriageway lane, carriageway lane x connector, connector x connector. Counts and gaps are the measured assembled values.
test('the stack and turbine assembled crossings and grades: counts, minimum gaps, maximum grades, and no failing checker row', () => {
  const expected = {
    stack:{ total:88, categories:{ lanes:36, mixed:48, connectors:4 }, minGap:7, maxGrade:4.282, gaps:[7,14,21] },
    turbine:{ total:100, categories:{ lanes:36, mixed:48, connectors:16 }, minGap:4.5, maxGrade:4.9, gaps:null }
  };
  for (const type of STACK_TYPES) {
    const { ic } = stackFixture(type), want = expected[type];
    const isConnector = id => /^[a-z]{2}_to_[a-z]{2}$/.test(id);
    const category = row => [row.a,row.b].filter(isConnector).length;
    const counts = { lanes:ic.crossings.filter(row => category(row) === 0).length, mixed:ic.crossings.filter(row => category(row) === 1).length,
      connectors:ic.crossings.filter(row => category(row) === 2).length };
    assert.equal(ic.crossings.length,want.total,type);
    assert.deepEqual(counts,want.categories,`${type} ${JSON.stringify(counts)}`);
    assert.ok(nearTo(Math.min(...ic.crossings.map(row => row.dz_m)),want.minGap,1e-3),`${type} minimum gap ${Math.min(...ic.crossings.map(row => row.dz_m))}`);
    if (want.gaps) assert.deepEqual([...new Set(ic.crossings.map(row => Math.round(row.dz_m * 1e6) / 1e6))].sort((a,b) => a - b),want.gaps,type);
    // The brief's preview of the connector-involved crossings: stack minimum 7.0 m and maximum grade 4.28 %; turbine minimum 4.50 m and 4.90 %.
    const maxGrade = Math.max(...ic.connectors.map(row => row.record.max_grade_pct));
    assert.ok(nearTo(maxGrade,want.maxGrade,0.001),`${type} maximum grade ${maxGrade}`);
    const result = checkInterchange(ic);
    assert.equal(result.buildable,true,type);
    assert.deepEqual(result.rows.filter(row => row.status === 'fail'),[],type);
  }
});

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

test("the SPUI's single terminal is protected-only with its phases", () => {
  const { ic,spec } = group8('spui');
  assert.doesNotThrow(() => validateMap(ic.map));
  assert.deepEqual(ic.carriageways.map(row => row.id),['EB','WB']);
  assert.deepEqual(ic.connectors.map(row => row.id).sort(),['eb-off','eb-on','wb-off','wb-on']);
  assert.deepEqual(ic.terminals.map(row => row.id),['T_C']);
  assert.deepEqual(spec.terminals.map(row => row.at),[{ x:0,y:0,z:7 }]);
  const [terminal] = ic.terminals;
  assert.equal(terminal.movements.length,10);
  assert.equal(ic.map.signal_groups.length,10);
  // Four ramp legs W and E (an in and an out lane each) and the crossroad legs N and S, all at the terminal level 7 m over the freeway.
  assert.deepEqual(spec.terminals[0].legs.map(row => [row.id,row.in_lane,row.out_lane]),
    [['N','T_C-N-in','T_C-N-out'],['S','T_C-S-in','T_C-S-out'],['W','T_C-W-in','T_C-W-out'],['E','T_C-E-in','T_C-E-out']]);
  for (const leg of spec.terminals[0].legs) for (const id of [leg.in_lane,leg.out_lane]) assert.ok(lane8(ic,id).centerline_m.every(point => point[2] === 7),id);
  // The four direct connectors reach the four ramp legs: the EB and WB off-ramps end at the W and E in lanes, the on-ramps start at the E and W out lanes.
  const ends = (id) => [lane8(ic,id).centerline_m[0],lane8(ic,id).centerline_m.at(-1)];
  assert.deepEqual(lane8(ic,'eb-off').successors,['T_C-W-in']);
  assert.deepEqual(lane8(ic,'wb-off').successors,['T_C-E-in']);
  assert.deepEqual(lane8(ic,'T_C-E-out').successors,['eb-on']);
  assert.deepEqual(lane8(ic,'T_C-W-out').successors,['wb-on']);
  assert.deepEqual(ends('eb-off')[1],[-30,-1.75,7]);
  assert.deepEqual(ends('wb-off')[1],[30,1.75,7]);
  assert.deepEqual(ends('eb-on')[0],[30,-1.75,7]);
  assert.deepEqual(ends('wb-on')[0],[-30,1.75,7]);
  // Phases: cycle 90 s; crossroad through and crossroad rights 35/3/2; the opposing crossroad lefts do not cross, so one phase 15/3/2 (no split of the
  // brief's rule); each ramp's off-ramp left and right 10/3/2 (the merging pairs of the two ramps cannot share a phase).
  const { plan } = terminal;
  assert.equal(plan.cycle_s,90);
  assert.deepEqual(plan.phases.map(row => [row.green_s,row.yellow_s,row.all_red_s]),[[35,3,2],[15,3,2],[10,3,2],[10,3,2]]);
  assert.equal(plan.phases.reduce((sum,row) => sum + row.green_s + row.yellow_s + row.all_red_s,0),90);
  assert.deepEqual(plan.phases.map(row => row.movement_ids),[
    ['cross_through_nb','cross_through_sb','cross_right_nb','cross_right_sb'],['cross_left_nb','cross_left_sb'],
    ['off_left_eb','off_right_eb'],['off_left_wb','off_right_wb']]);
  // Every movement is served, and no two movements of one phase conflict (protected-only, F1-R10).
  assert.deepEqual(plan.phases.flatMap(row => row.movement_ids).sort(),terminal.movements.map(row => row.id.replace('T_C-','')).sort());
  for (const phase of plan.phases) for (const a of phase.movement_ids) for (const b of phase.movement_ids) assert.equal(conflictOf(terminal,a,b),false,`${a} ${b}`);
  // The conflicts, derived by hand from F1-R10: two movements into one out lane merge; the opposing crossroad lefts (S to W, N to E) are two quarter arcs of
  // radius 16.75 m about (−15, −15) and (15, 15), 42.4 m apart against 33.5 m of radii, so they do not cross; a crossroad left crosses the opposing through.
  for (const [a,b] of [['off_left_eb','off_right_wb'],['off_right_eb','off_left_wb'],['cross_right_nb','cross_left_sb'],['cross_right_sb','cross_left_nb'],
    ['cross_through_nb','off_left_eb'],['cross_through_sb','off_right_eb'],['cross_through_nb','cross_left_sb'],['cross_through_sb','cross_left_nb']]) {
    assert.equal(conflictOf(terminal,a,b),true,`${a} and ${b} conflict`);
    assert.equal(conflictOf(terminal,b,a),true,`${b} and ${a} conflict`);
  }
  for (const [a,b] of [['cross_left_nb','cross_left_sb'],['cross_through_nb','cross_through_sb'],['off_left_eb','off_right_eb'],['off_left_wb','off_right_wb'],
    ['off_left_eb','off_left_wb'],['off_right_eb','off_right_wb']]) assert.equal(conflictOf(terminal,a,b),false,`${a} and ${b} do not conflict`);
  assert.equal(ic.crossings.some(row => [row.a,row.b].sort().join() === ['T_C-cross_left_nb','T_C-cross_left_sb'].join()),false);
  // The brief's single off-ramp phase (all four movements at 25/3/2) is not protected-only: it throws (F1-R10).
  assert.throws(() => group8('spui',params => {
    params.terminal_plan.phases.splice(2,2,{ movement_ids:['off_left_eb','off_right_eb','off_left_wb','off_right_wb'],green_s:25,yellow_s:3,all_red_s:2 });
    return params;
  }),/terminal T_C: movements \w+ and \w+ conflict and share phase 3; F1 terminals are protected-only/);
});

test('the SPUI connector fits are the reverse-curve primitive\'s: R 417 is the smallest radius of the window and 420 is the fixture value (F1-C8)', () => {
  const R = 420, Ls = 50;
  const { ic } = group8('spui');
  // Ramp lane y = −13.75 (EB lane 0 at −10.25, one lane width outside it) to the W leg at y = −w/2 = −1.75: a lateral offset of 12 m over a lead of 270 m
  // (from the stub end at x = −300 to the leg at x = −30).
  for (const id of ['eb-off','eb-on','wb-off','wb-on']) {
    const connector = ic.connectors.find(row => row.id === id);
    assert.equal(connector.record.radius_m,R,id);
    assert.equal(connector.record.spiral_length_m,Ls,id);
    const part = connector.parts[0];
    const f = filletExtent(R,Ls,Math.abs(part.delta_rad));
    assert.ok(Math.abs(2 * f.y - 12) < 0.01,`${id} lateral ${2 * f.y}`);
    assert.ok(Math.abs(part.T_m - 2 * f.x) < 0.01,`${id} T ${part.T_m} vs ${2 * f.x}`);
    assert.ok(Math.abs(part.a_m - (270 - 2 * f.x)) < 0.01 && part.b_m === 0,`${id} a ${part.a_m}`);
  }
  // With the default minimum radius (R 140, Ls 59.68) the least lateral offset is 49.9 m, so the 12 m does not fit; the window is 417 to 959 (the lead
  // runs out above it).
  assert.throws(() => group8('spui',params => { delete params.connectors.off.radius_m; return params; }),
    /connector eb-off does not fit: no reverse curve can supply a lateral offset of 12 m/);
  assert.throws(() => group8('spui',params => { params.connectors.off.radius_m = 416; return params; }),/connector eb-off does not fit: no reverse curve can supply a lateral offset of 12 m/);
  assert.doesNotThrow(() => group8('spui',params => { params.connectors.off.radius_m = 417; params.connectors.on.radius_m = 417; return params; }));
  assert.throws(() => group8('spui',params => { params.connectors.off.radius_m = 960; return params; }),/connector eb-off does not fit: needs \d+(\.\d+)? m of lead, has 270 m/);
});

test('the SPUI crossings are found automatically, with every connector over or under the freeway lanes by more than 4.25 m', () => {
  const { ic } = group8('spui');
  const terminalPairs = ic.crossings.filter(row => row.a.startsWith('T_C-') && row.b.startsWith('T_C-'));
  const others = ic.crossings.filter(row => !terminalPairs.includes(row));
  assert.ok(terminalPairs.length > 0 && terminalPairs.every(row => row.dz_m === 0 && conflictOf(ic.terminals[0],row.a.slice(4),row.b.slice(4))),'terminal movement pairs are conflicts');
  assert.ok(others.length > 0 && others.every(row => row.dz_m > 4.25),JSON.stringify(others.filter(row => row.dz_m <= 4.25)));
  // Each of the four connectors crosses all three lanes of its own carriageway (the ramp passes over the freeway to the median), and nothing else of the
  // freeway; the crossroad over the freeway is 7 m high.
  const lanesOf = (connector,carriageway) => others.filter(row => (row.a === connector || row.b === connector) && [row.a,row.b].some(id => id.startsWith(`${carriageway}-through-`)))
    .map(row => [row.a,row.b].find(id => id.startsWith(`${carriageway}-through-`))).sort();
  for (const [connector,carriageway] of [['eb-off','EB'],['eb-on','EB'],['wb-off','WB'],['wb-on','WB']]) {
    assert.deepEqual(lanesOf(connector,carriageway),[0,1,2].map(k => `${carriageway}-through-${k}`),connector);
    assert.equal(others.filter(row => [row.a,row.b].includes(connector)).length,3,connector);
  }
  // The crossroad movements of T_C bridge the freeway at the terminal level, 7 m over every EB and WB lane they cross.
  const bridge = others.filter(row => /^T_C-/.test(row.a) !== /^T_C-/.test(row.b));
  assert.ok(bridge.length > 0 && bridge.every(row => near8(row.dz_m,7)),'the terminal movements cross the freeway at 7 m');
  // The gaps of the connectors (measured from the fixture's z_control, 0.85 and 0.45 of the length): eb-off meets through-0, through-1, through-2 in that order
  // at 4.52, 5.44 and 6.50 m, eb-on meets through-2, through-1, through-0 at 7.00, 6.25 and 4.52 m (F1-C8 pattern: the climb that clears 4.25 m, its fraction rounded to 0.05).
  const gaps = (connector,carriageway) => [0,1,2].map(k => others.find(row => [row.a,row.b].includes(connector) && [row.a,row.b].includes(`${carriageway}-through-${k}`)).dz_m);
  for (const [connector,carriageway,expected] of [['eb-off','EB',[4.521,5.439,6.502]],['wb-off','WB',[4.521,5.439,6.502]],
    ['eb-on','EB',[4.520,6.254,7.000]],['wb-on','WB',[4.520,6.254,7.000]]]) {
    gaps(connector,carriageway).forEach((gap,k) => assert.ok(Math.abs(gap - expected[k]) < 0.005,`${connector} lane ${k} gap ${gap}`));
  }
  // Grades: a two-point climb of 7 m (eb-off, wb-off: over 0.85 of the length) or fall (eb-on, wb-on: over the last 0.45); the on-ramps' 5.75 % is above the
  // recommended 5 % of 4.3.6.1 and below the 8 % maximum, so each has one fail row (F1-C12 pattern: recorded, not tuned).
  for (const [id,span] of [['eb-off',0.85],['wb-off',0.85],['eb-on',0.45],['wb-on',0.45]]) {
    const connector = ic.connectors.find(row => row.id === id);
    const length = connector.elements.reduce((sum,element) => sum + element.length_m,0);
    assert.ok(Math.abs(connector.record.max_grade_pct - 100 * 7 / (span * length)) < 1e-6,`${id} grade ${connector.record.max_grade_pct}`);
  }
  const result = checkInterchange(ic);
  assert.equal(result.buildable,true);
  assert.deepEqual(result.rows.filter(row => row.status === 'fail').map(row => [row.item,row.element_id ?? row.id]),
    [['connector ramp grade, recommended','eb-on/grade-2'],['connector ramp grade, recommended','wb-on/grade-2']]);
  assert.deepEqual(result.rows.filter(row => /ramp grade, maximum/.test(row.item) && ['eb-on/grade-2','wb-on/grade-2'].includes(row.element_id ?? row.id)).map(row => row.status),['pass','pass']);
});

test("the DDI's crossover paths cross only between phases", () => {
  const { ic,spec } = group8('ddi');
  assert.doesNotThrow(() => validateMap(ic.map));
  assert.deepEqual(ic.terminals.map(row => row.id),['T_W','T_E']);
  assert.deepEqual(spec.terminals.map(row => row.at),[{ x:0,y:-60,z:7 },{ x:0,y:60,z:7 }]);
  assert.deepEqual(ic.connectors.map(row => row.id).sort(),['eb-off','eb-on','wb-off','wb-on']);
  assert.equal(ic.map.movements.length,12);
  // Between the crossovers NB runs at x = −1.75 and SB at x = +1.75; outside them NB is at +1.75 and SB at −1.75.
  const xs = (id) => [...new Set(lane8(ic,id).centerline_m.map(point => point[0]))];
  assert.deepEqual([xs('CR-NB-mid'),xs('CR-SB-mid')],[[-1.75],[1.75]]);
  assert.deepEqual([xs('CR-NB-in'),xs('CR-NB-out'),xs('CR-SB-in'),xs('CR-SB-out')],[[1.75],[1.75],[-1.75],[-1.75]]);
  assert.deepEqual(lane8(ic,'CR-NB-mid').centerline_m.map(point => point[1]),[-30,30]);
  const keyed = new Map(ic.crossings.map(row => [crossingKey8(row),row]));
  for (const terminal of ic.terminals) {
    const t = terminal.id;
    assert.equal(terminal.plan.cycle_s,60);
    assert.deepEqual(terminal.plan.phases.map(row => [row.green_s,row.yellow_s,row.all_red_s]),[[25,3,2],[25,3,2]]);
    // The NB crossing (S in to N out) and the SB crossing (N in to S out) cross each other in plan, at one point in the terminal, and sit in different phases.
    const crossing = keyed.get([`${t}-cross_through_nb`,`${t}-cross_through_sb`].sort().join(' x '));
    assert.ok(crossing && crossing.dz_m === 0 && Math.abs(crossing.x) < 1.75 && Math.abs(crossing.y - terminal.movements[0].path_m[0][1]) < 60,`${t} crossover crossing ${JSON.stringify(crossing)}`);
    assert.notEqual(phaseOf(terminal,'cross_through_nb'),phaseOf(terminal,'cross_through_sb'),t);
    // Every pair of movements that cross or merge (the terminal's conflict rows and every crossing row at a gap of 4.25 m or less) is in different phases, and no
    // two movements of one phase conflict.
    for (const [a,b] of terminal.conflicts) assert.notEqual(phaseOf(terminal,a.replace(`${t}-`,'')),phaseOf(terminal,b.replace(`${t}-`,'')),`${a} ${b}`);
    for (const row of ic.crossings.filter(r => r.dz_m <= 4.25 && r.a.startsWith(`${t}-`) && r.b.startsWith(`${t}-`))) {
      assert.notEqual(phaseOf(terminal,row.a.replace(`${t}-`,'')),phaseOf(terminal,row.b.replace(`${t}-`,'')),`${row.a} ${row.b}`);
    }
    // The ramp movements join the crossroad between the crossovers with no opposing crossing: at T_W the off-ramp left ends on the N out lane (the start of
    // CR-NB-mid) and conflicts only with the NB crossing that ends there, the off-ramp right ends on the S out lane (outside, SB) and conflicts only with the SB crossing.
    const [left,right] = t === 'T_W' ? [['off_left','cross_through_nb'],['off_right','cross_through_sb']] : [['off_right','cross_through_nb'],['off_left','cross_through_sb']];
    assert.deepEqual(terminal.movements.find(row => row.id === `${t}-${left[0]}`).conflict_movement_ids,[`${t}-${left[1]}`],`${t} ${left[0]}`);
    assert.deepEqual(terminal.movements.find(row => row.id === `${t}-${right[0]}`).conflict_movement_ids,[`${t}-${right[1]}`],`${t} ${right[0]}`);
    // The crossings of one terminal are all inside it: no crossing row joins a terminal movement to the other terminal's.
    assert.equal(ic.crossings.some(row => /^T_W-/.test(row.a) && /^T_E-/.test(row.b)),false);
  }
  // The only crossings between a terminal movement and a lane at a gap of 4.25 m or less are the terminal's own conflicts, and there is none between the
  // connectors and the freeway: the ramps stay outside it.
  assert.ok(ic.crossings.every(row => row.dz_m > 4.25 || (/^T_[WE]-/.test(row.a) && /^T_[WE]-/.test(row.b))),'no undeclared crossing');
  assert.equal(ic.crossings.some(row => /^(eb|wb)-(on|off)$/.test(row.a) || /^(eb|wb)-(on|off)$/.test(row.b)),false);
});

test('the DDI connector fits are the reverse-curve primitive\'s: R 144 is the smallest radius of the window and 150 the fixture value (F1-C8)', () => {
  const R = 150;
  const { ic } = group8('ddi');
  // Ramp lane y = −13.75 to the W leg at y = −60: a lateral offset of 46.25 m over a lead of 270 m.
  for (const id of ['eb-off','eb-on','wb-off','wb-on']) {
    const connector = ic.connectors.find(row => row.id === id);
    assert.equal(connector.record.radius_m,R,id);
    const part = connector.parts[0];
    const f = filletExtent(R,connector.record.spiral_length_m,Math.abs(part.delta_rad));
    assert.ok(Math.abs(2 * f.y - 46.25) < 0.01,`${id} lateral ${2 * f.y}`);
    assert.ok(Math.abs(part.T_m - 2 * f.x) < 0.01,`${id} T ${part.T_m} vs ${2 * f.x}`);
    assert.ok(Math.abs(part.a_m - (270 - 2 * f.x)) < 0.01 && part.b_m === 0,`${id} a ${part.a_m}`);
  }
  assert.throws(() => group8('ddi',params => { delete params.connectors.off.radius_m; return params; }),
    /connector eb-off does not fit: no reverse curve can supply a lateral offset of 46\.25 m/);
  assert.throws(() => group8('ddi',params => { params.connectors.off.radius_m = 143; return params; }),/connector eb-off does not fit/);
  assert.doesNotThrow(() => group8('ddi',params => { for (const key of ['off','on']) params.connectors[key].radius_m = 144; return params; }));
  assert.throws(() => group8('ddi',params => { params.connectors.off.radius_m = 260; return params; }),/connector eb-off does not fit: needs \d+(\.\d+)? m of lead, has 270 m/);
  const result = checkInterchange(ic);
  assert.equal(result.buildable,true);
  assert.equal(result.summary.fail,0,JSON.stringify(result.rows.filter(row => row.status === 'fail').map(row => [row.item,row.element_id ?? row.id,row.value,row.limit])));
});

test('the double-C has two loops in opposite quadrants serving both left turns onto the freeway, and one terminal per side', () => {
  const { ic,spec,params,fixture } = group8('double_c');
  assert.doesNotThrow(() => validateMap(ic.map));
  assert.deepEqual(ic.carriageways.map(row => row.id),['EB','WB']);
  assert.deepEqual(params.elements.map(row => [row.id,row.at_m]),[['x1',1070],['e1',1490]]);
  assert.deepEqual(ic.connectors.map(row => row.id).sort(),['eb-e1','eb-off','wb-e1','wb-off']);
  assert.deepEqual(ic.terminals.map(row => row.id),['T_S','T_N']);
  assert.deepEqual(spec.terminals.map(row => row.at),[{ x:0,y:-260,z:7 },{ x:0,y:260,z:7 }]);
  for (const terminal of ic.terminals) assert.deepEqual(terminal.movements.map(row => row.id.replace(`${terminal.id}-`,'')).sort(),
    ['cross_through_nb','cross_through_sb','off_left','off_right']);
  // The loops leave the crossroad lane at the diverges F_S (SB, south of the freeway) and F_N (NB, north of it): EB.e1 is fed by a loop in the south-west
  // quadrant and WB.e1 by one in the north-east quadrant, both turning right through 270 degrees.
  assert.deepEqual(ic.junctions.map(row => row.id).sort(),['F_N','F_S']);
  for (const [id,xs,ys] of [['eb-e1',-1,-1],['wb-e1',1,1]]) {
    const points = lane8(ic,id).centerline_m;
    assert.ok(points.every(point => Math.sign(point[0] - 0.01 * xs) === xs && Math.sign(point[1]) === ys),`${id} lies in one quadrant`);
    assert.equal(ic.connectors.find(row => row.id === id).parts.reduce((sum,part) => sum + Math.abs(part.delta_rad),0) > 4.5,true,id); // 270 degrees = 4.71 rad
  }
  // The plan: cycle 60 s, crossroad through 35/3/2 and off-ramp 15/3/2.
  for (const terminal of ic.terminals) {
    assert.equal(terminal.plan.cycle_s,60);
    assert.deepEqual(terminal.plan.phases.map(row => [row.movement_ids,row.green_s,row.yellow_s,row.all_red_s]),
      [[['cross_through_nb','cross_through_sb'],35,3,2],[['off_left','off_right'],15,3,2]]);
  }
  // Both left turns onto the freeway are served (SB to EB and NB to WB) and the crossroad right turns are not (no diagonal entrance).
  const reaches = (from,to) => { try { return interchangeArrivals(ic,{ duration_s:60,flows:[{ entry_lane_id:from,exit_lane_id:to,veh_per_h:3600,type:'car' }] },1,optionOn).length > 0; } catch { return false; } };
  assert.equal(reaches('CR-SB-in','EB-through-0'),true);
  assert.equal(reaches('CR-NB-in','WB-through-0'),true);
  assert.equal(reaches('CR-NB-in','EB-through-0'),false);
  assert.equal(reaches('CR-SB-in','WB-through-0'),false);
  // F1-C30: the crossroad right turns onto the freeway are not served, and neither the drain demand nor the equivalence demand has a flow for them.
  const unserved = row => (row.entry_lane_id === 'CR-NB-in' && row.exit_lane_id === 'EB-through-0') || (row.entry_lane_id === 'CR-SB-in' && row.exit_lane_id === 'WB-through-0');
  const equivalence = JSON.parse(readFileSync(new URL('./g12-equivalence/f1/double_c.demand.json',import.meta.url),'utf8'));
  assert.equal(fixture.demand.flows.some(unserved),false);
  assert.equal(equivalence.flows.some(unserved),false);
  assert.deepEqual(equivalence.flows.filter(row => /^CR-(NB|SB)-in$/.test(row.entry_lane_id) && /^(EB|WB)-through-0$/.test(row.exit_lane_id)).map(row => [row.entry_lane_id,row.exit_lane_id,row.veh_per_h]),
    [['CR-SB-in','EB-through-0',400],['CR-NB-in','WB-through-0',400]]);
  // x1 sits at 1070: the off-ramp to the T_S leg at y = −260 needs 345.70 m of lead, so the largest fitting x1 is 1074.3 (F1-C8); 1080 throws.
  assert.throws(() => group8('double_c',params => { params.elements[0].at_m = 1080; return params; }),/connector eb-off does not fit: needs 345\.69\d* m of lead, has 340 m/);
  assert.doesNotThrow(() => group8('double_c',params => { params.elements[0].at_m = 1074; return params; }));
  const result = checkInterchange(ic);
  assert.equal(result.buildable,true);
});

test('each template has its own equivalence demand and its own manifest hash', () => {
  const hashes = new Map();
  for (const type of GROUP8) {
    const { ic,params,fixture } = group8(type);
    const demand = JSON.parse(readFileSync(new URL(`./g12-equivalence/f1/${type}.demand.json`,import.meta.url),'utf8'));
    const { _comment,...spec } = demand;
    assert.match(_comment,/F1-R12/);
    assert.equal(spec.duration_s,1200);
    assert.ok(spec.flows.every(row => JSON.stringify(row.composition) === '{"car":1}'),type);
    assert.ok(Math.abs(spec.flows.reduce((sum,row) => sum + row.veh_per_h,0) - 7400) < 1e-6,type);
    // Each exit takes 400 veh/h and each entrance adds 400 veh/h ending on through-0 (F1-R12 as written for a service interchange, 待簽核).
    for (const c of ['EB','WB']) {
      assert.ok(near8(spec.flows.filter(row => row.entry_lane_id.startsWith(`${c}-`) && row.exit_lane_id !== row.entry_lane_id).reduce((sum,row) => sum + row.veh_per_h,0),400),`${type} ${c} exit`);
      assert.ok(near8(spec.flows.filter(row => row.exit_lane_id === `${c}-through-0` && !row.entry_lane_id.startsWith(`${c}-`)).reduce((sum,row) => sum + row.veh_per_h,0),400),`${type} ${c} entrance`);
    }
    assert.doesNotThrow(() => validateInterchangeEquivalence(ic,spec),type);
    const manifest = equivalenceManifest({ params,rules:fixture.rules,demand:spec,sumo_overtake_right:true,q4_position_basis:'reference_station',
      structural_lanes:exportInterchangeSumo(ic).structural_lanes,commit:'0123456789abcdef0123456789abcdef01234567' });
    assert.match(manifest.sha256,/^[0-9a-f]{64}$/);
    hashes.set(type,manifest.sha256);
    assert.equal(equivalenceManifest({ params,rules:fixture.rules,demand:spec,sumo_overtake_right:true,q4_position_basis:'reference_station',
      structural_lanes:exportInterchangeSumo(ic).structural_lanes,commit:'0123456789abcdef0123456789abcdef01234567' }).sha256,manifest.sha256,`${type} deterministic`);
  }
  assert.equal(new Set(hashes.values()).size,3,JSON.stringify([...hashes]));
  // The demand files are three separate files, one per template.
  const texts = GROUP8.map(type => readFileSync(new URL(`./g12-equivalence/f1/${type}.demand.json`,import.meta.url),'utf8'));
  assert.equal(new Set(texts).size,3);
});

for (const type of GROUP8) {
  test(`every ${type} OD plans with the option and the demand is cars only (F1-R12)`, () => {
    const { ic,demand,params } = group8(type);
    assert.deepEqual(params.vehicle_types,['car','heavy_vehicle']);
    assert.ok(demand.flows.every(row => row.type === 'car' && row.veh_per_h === 300),type);
    for (const [index,flow] of demand.flows.entries()) {
      const arrivals = interchangeArrivals(ic,{ ...demand,flows:[flow] },1,optionOn);
      assert.ok(arrivals.length > 0,`${type} flow ${index} ${flow.entry_lane_id} → ${flow.exit_lane_id}`);
    }
  });
}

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
