// G12 F1 Task 4. Geometry, demand and timings here are test fixtures, not model values.
import assert from 'node:assert/strict';
import test from 'node:test';

import { CorridorWorld } from './corridor-world.mjs';
import { createCorridorFootprintAudit } from './corridor-footprint-audit.mjs';
import { assembleInterchange, interchangeScenario } from './freeway-interchange.mjs';
import { checkInterchange } from './freeway-interchange-checker.mjs';
import { buildSignalTerminal } from './freeway-terminal.mjs';

const lane = (id, a, b, z = 0) => ({ id, centerline_m: [[...a,z],[...b,z]], width_m: 3.5, speed_limit_mps: 12 });
const movement = (id, from_leg, to_leg) => ({ id, from_leg, to_leg });
const phase = (movement_ids) => ({ movement_ids, green_s: 25, yellow_s: 3, all_red_s: 2 });
const plan = (first, second) => ({ cycle_s: 60, offset_s: 0, phases: [phase(first),phase(second)] });

function fixture({ bridgeHeight = 0, movements = [movement('we','W','E'),movement('ew','E','W'),movement('sn','S','N')],
  timing = plan(['we','ew'],['sn']) } = {}) {
  const lanes = [
    lane('wi',[-125,-2],[-15,-2]),lane('wo',[-15,2],[-125,2]),
    lane('ei',[125,2],[15,2]),lane('eo',[15,-2],[125,-2]),
    lane('si',[2,-125],[2,-15],bridgeHeight),lane('so',[-2,-15],[-2,-125],bridgeHeight),
    lane('ni',[-2,125],[-2,15],bridgeHeight),lane('no',[2,15],[2,125],bridgeHeight)
  ];
  return { lanes, spec: { id: 'T', at: { x:0,y:0,z:0 }, legs: [
    { id:'W', heading_rad:Math.PI, in_lane:'wi', out_lane:'wo' },
    { id:'E', heading_rad:0, in_lane:'ei', out_lane:'eo' },
    { id:'S', heading_rad:-Math.PI/2, in_lane:'si', out_lane:'so' },
    { id:'N', heading_rad:Math.PI/2, in_lane:'ni', out_lane:'no' },
  ], movements, plan:timing } };
}

function build(options) {
  const { spec, lanes } = fixture(options);
  return buildSignalTerminal(spec, lanes);
}

const indications = (built, movementId, duration = 1200, step = 100_000_000) => {
  const group = built.signal_groups.find(row => row.movement_ids[0] === movementId);
  return built.intervals(duration,step).filter(row => row.signal_group_id === group.id)
    .map(({ state, tick, until_tick, source }) => [state,tick,until_tick,source]);
};

function assembly(options) {
  const { lanes, spec } = fixture(options);
  return { id:'terminal-fixture', connectors:[], terminals:[spec],
    surface:lanes.map(({ centerline_m, ...row }) => ({ ...row, points_m:centerline_m, design_speed_kph:40, successors:[] })),
    carriageways:[{ id:'F', placement:{ x:-200,y:-600,z:0,heading_rad:0 }, params:{
      mainline:{ design_speed_kph:100, lanes:2, length_m:900, road_kind:'freeway', setting:'rural', speed_limit_mps:100/3.6 },
      vehicle_types:['car'], elements:[],
    }, rules:{ acceleration_lane:'dead-end' } }] };
}

test('one group per movement and alternating green, yellow and red intervals', () => {
  const built = build();
  assert.deepEqual(built.signal_groups.map(row => row.movement_ids), [['we'],['ew'],['sn']]);
  assert.deepEqual(indications(built,'we',650), [
    ['green',0,250,'template plan'],['yellow',250,280,'template plan'],
    ['red',280,600,'template plan'],['green',600,651,'template plan'],
  ]);
  assert.deepEqual(indications(built,'sn',600), [
    ['red',0,300,'template plan'],['green',300,550,'template plan'],
    ['yellow',550,580,'template plan'],['red',580,601,'template plan'],
  ]);
});

test('a fractional offset rounds and clips a complete initial indication', () => {
  const timing = { ...plan(['we','ew'],['sn']), offset_s:24.95 };
  assert.deepEqual(indications(build({timing}),'we',35), [
    ['yellow',0,30,'template plan'],['red',30,36,'template plan'],
  ]);
});

test('two movements from one incoming lane do not conflict and share its stop line', () => {
  const through = movement('we','W','E'), right = movement('ws','W','S');
  const built = build({ movements:[through,right], timing:plan(['we','ws'],[]) });
  assert.deepEqual(built.conflicts, []);
  assert.equal(built.stop_lines.length, 1);
  assert.deepEqual(built.signal_groups.map(row => row.stop_line_ids), [[built.stop_lines[0].id],[built.stop_lines[0].id]]);
});

test('two movements into one outgoing lane conflict', () => {
  const built = build({ movements:[movement('we','W','E'),movement('se','S','E')], timing:plan(['we'],['se']) });
  assert.deepEqual(built.conflicts, [['we','se']]);
  assert.deepEqual(built.movements.map(row => row.conflict_movement_ids), [['se'],['we']]);
});

test('crossing paths at one level conflict; a path passing over at 7 m does not', () => {
  assert.deepEqual(build().conflicts, [['we','sn'],['ew','sn']]);
  assert.deepEqual(build({bridgeHeight:7, timing:plan(['we','ew','sn'],[])}).conflicts, []);
});

test('parallel through movements and a shared through-and-right lane fit one phase', () => {
  const movements = [movement('we','W','E'),movement('ew','E','W'),movement('ws','W','S')];
  const assembled = assembleInterchange(assembly({ movements, timing:plan(['we','ew','ws'],[]) }));
  assert.deepEqual(assembled.map.movements.map(row => row.conflict_movement_ids), [[],[],[]]);
  assert.deepEqual(assembled.map.lanes.find(row => row.id === 'wi').successors, ['eo','so']);
  assert.equal(assembled.map.path_conflicts, undefined);
  const rows = checkInterchange(assembled).rows.filter(row => row.item.startsWith('terminal plan:'));
  assert.deepEqual(rows.map(row => [row.item,row.element_id,row.status]), [
    ['terminal plan: protected-only','T','pass'],['terminal plan: every movement served','T','pass'],
  ]);
});

test('left sharing a phase with opposing through throws the protected-only message', () => {
  assert.throws(() => build({ movements:[movement('wn','W','N'),movement('ew','E','W')], timing:plan(['wn','ew'],[]) }),
    /terminal T: movements wn and ew conflict and share phase 1; F1 terminals are protected-only/);
});

test('a movement absent from every phase throws', () => {
  assert.throws(() => build({ timing:plan(['we','ew'],[]) }), /terminal T: movement sn never gets green/);
});

test('a shifted or nonintegral cycle throws the required timing error', () => {
  const message = /terminal T: cycle_s must equal the sum of its phases and be a multiple of the step/;
  assert.throws(() => build({ timing:{ ...plan(['we','ew'],['sn']), cycle_s:61 } }),message);
  assert.throws(() => build().intervals(100,700_000_000),message);
});

test('a terminal without a plan throws', () => {
  const { spec, lanes } = fixture();
  delete spec.plan;
  assert.throws(() => buildSignalTerminal(spec,lanes), /terminal T: plan is required/);
});

function scenario(arrivals) {
  const assembled = assembleInterchange(assembly());
  const model = interchangeScenario(assembled,{ demand:{ duration_s:120, flows:[] }, duration_ticks:1200, seed:1,
    closed_loop:{ following:'leader-braking-v1', leader_headway_s:1 } });
  return { ...model, arrivals };
}

const car = (id,tick,start_lane_id,end_lane_id) => ({ id,tick,start_lane_id,end_lane_id,type:'car',desired_mps:12,entry_speed_mps:12 });
function run(model) {
  const world = new CorridorWorld();
  world.reset(model);
  return Array.from({ length:model.manifest.duration_ticks }, () => world.step());
}

test('a car stops before the red stop line and enters only on green', () => {
  const frames = run(scenario([car('sn',1,'si','no')]));
  const stopped = frames[210].observation.agents.find(row => row.id === 'sn');
  assert.equal(stopped.lane_id,'si');
  assert.equal(frames[210].applied_actions.sn.speed_mps,0);
  assert.ok(stopped.position_m[1] < -15);
  const entry = frames.findIndex(frame => frame.observation.agents.some(row => row.id === 'sn' && row.movement_id === 'T-sn'));
  assert.ok(entry >= 299 && entry < 550);
  const departure = frames.findIndex(frame => frame.events.some(row => row.type === 'lane_enter' && row.agent_id === 'sn' && row.lane_id === 'no'));
  assert.ok(departure >= 300 && departure < 550);
  assert.ok(frames.flatMap(row => row.events).some(row => row.type === 'despawn' && row.reason === 'route_completed'));
});

test('a two-cycle, multi-approach terminal run is deterministic and overlap-free', () => {
  const model = scenario([car('west',1,'wi','eo'),car('north',1,'si','no'),car('east',30,'ei','wo'),
    car('west-late',350,'wi','eo'),car('north-late',660,'si','no'),car('east-late',680,'ei','wo')]);
  const frames = run(model);
  assert.deepEqual(frames,run(model));
  const audit = createCorridorFootprintAudit();
  for (const frame of frames) audit.step(frame.observation.agents);
  assert.equal(audit.result().unique_vehicle_pairs,0);
  assert.equal(frames.flatMap(row => row.events).filter(row => row.type === 'despawn' && row.reason === 'route_completed').length,6);
});

test('terminal ports connect to the downstream leg entry and upstream leg departure', () => {
  const spec = assembly();
  spec.surface.push({ id:'west-upstream', points_m:[[-250,-2,0],[-205,-2,0]], speed_limit_mps:12, successors:[] },
    { id:'east-downstream', points_m:[[205,-2,0],[250,-2,0]], speed_limit_mps:12, successors:[] });
  const connector = (id,from,to) => ({ id, from, to, type:'direct', turn:'reverse', design_speed_kph:60,
    emax:0.06, speed_limit_mps:12 });
  spec.connectors.push(connector('on-approach',{ surface:'west-upstream', end:'end' },{ terminal:'T', leg:'W' }),
    connector('from-departure',{ terminal:'T', leg:'E' },{ surface:'east-downstream', end:'start' }));
  const ic = assembleInterchange(spec);
  const lanes = new Map(ic.map.lanes.map(row => [row.id,row]));
  const ids = ['west-upstream','on-approach','wi','eo','from-departure','east-downstream'];
  assert.deepEqual(ids.slice(0,-1).map(id => lanes.get(id).successors),ids.slice(1).map(id => [id]));
});

test('two terminals can reuse local movement labels with isolated signal programs', () => {
  const spec = assembly();
  const mirrored = structuredClone(spec.terminals[0]);
  mirrored.id = 'T2';
  mirrored.at.y += 300;
  mirrored.plan.offset_s = 30;
  for (const leg of mirrored.legs) {
    leg.in_lane = `t2-${leg.in_lane}`;
    leg.out_lane = `t2-${leg.out_lane}`;
  }
  spec.surface.push(...spec.surface.map(lane => ({
    ...lane, id:`t2-${lane.id}`, points_m:lane.points_m.map(([x,y,z]) => [x,y+300,z])
  })));
  spec.terminals.push(mirrored);
  const ic = assembleInterchange(spec);
  assert.deepEqual(ic.map.movements.map(({ id }) => id), ['T-we','T-ew','T-sn','T2-we','T2-ew','T2-sn']);
  const model = interchangeScenario(ic,{ demand:{ duration_s:1, flows:[] }, duration_ticks:10, seed:1,
    closed_loop:{ following:'leader-braking-v1', leader_headway_s:1 } });
  const first = new Map(model.signalIntervals.filter(row => row.tick === 0).map(row => [row.signal_group_id,row.state]));
  assert.equal(first.get('T-signal-we'),'green');
  assert.equal(first.get('T2-signal-we'),'red');
});

test('a terminal rejects nonzero red-entry behavior', () => {
  const ic = assembleInterchange(assembly());
  const options = { demand:{ duration_s:1, flows:[] }, duration_ticks:10, seed:1,
    closed_loop:{ following:'leader-braking-v1', leader_headway_s:1,
      red_entry_behavior:{ seed:1, min_red_s:0, clear_s:1, approach_m:10, willingness_by_type:{ car:1 } } } };
  assert.throws(() => interchangeScenario(ic,options), /protected terminals require zero red-entry behavior/);
  options.closed_loop.red_entry_behavior.willingness_by_type.car = 0;
  assert.doesNotThrow(() => new CorridorWorld().reset(interchangeScenario(ic,options)));
});
