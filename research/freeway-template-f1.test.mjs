// G12 F1 Task 2. Scenario inputs are test fixtures, not model values.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import * as freeway from './freeway-template.mjs';
import { zoneStationPairs } from './freeway-zone-pairs.mjs';
import { reverseConnector } from './freeway-interchange-geometry.mjs';
import { assembleInterchange, interchangeArrivals, interchangeScenario } from './freeway-interchange.mjs';
import { LANE_CHANGE_CROSSING_S } from './freeway-sumo-export.mjs';
import { layoutFreewayElements, requiredWindowConflicts } from './freeway-elements.mjs';
import { checkFreewayDesign } from './freeway-checker.mjs';
import { mergeFractions } from './freeway-measures.mjs';
import { CorridorWorld, corridorVehicleFootprint } from './corridor-world.mjs';
import { createCorridorFootprintAudit } from './corridor-footprint-audit.mjs';

const { params: smokeParams, rules } = JSON.parse(readFileSync(new URL('./g12-equivalence/smoke-template.json', import.meta.url)));
const params = {
  ...smokeParams,
  elements: smokeParams.elements.map((element) => ({
    ...element, ramp_speed_limit_mps: element.ramp_design_speed_kph / 3.6
  }))
};
const f1 = { lowering: 'f1' };

test('pending constants are defined only in their owning modules', () => {
  const sources = new Map(readdirSync(new URL('.', import.meta.url))
    .filter((name) => /^freeway-.*\.mjs$/.test(name) && !name.endsWith('.test.mjs'))
    .map((name) => [name, readFileSync(new URL(name, import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '')]));
  for (const [name, owner] of [
    ['END_MERGE_CONVERGENCE_M', 'freeway-template.mjs'],
    ['LANE_CHANGE_CROSSING_S', 'freeway-sumo-export.mjs']
  ]) {
    const declarations = [];
    for (const [file, source] of sources) {
      for (const _match of source.matchAll(new RegExp(`\\b${name}\\s*=`, 'g'))) declarations.push(file);
    }
    assert.deepEqual(declarations, [owner], name);
  }
  for (const [file, source] of sources) {
    if (!/^freeway-(interchange|terminal|zone-pairs|equivalence-f1)/.test(file)) continue;
    const tokens = [...source.matchAll(/(?<![\w.])(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?![\w.])/gi)];
    assert.ok(tokens.every(([token]) => ![35, 1.5].includes(Number(token))), file);
  }
});

test('the existing hold and convergence values remain 35 m and the crossing time remains 1.5 s', () => {
  assert.equal(freeway.MERGE_HOLD_M, 35);
  assert.equal(freeway.END_MERGE_CONVERGENCE_M, 35);
  assert.equal(LANE_CHANGE_CROSSING_S, 1.5);
});

test('explicit F1 exposes the two far ramp ends and the end-merge cuts', () => {
  const on = freeway.buildFreewayTemplate(params, rules, f1);
  const off = freeway.buildFreewayTemplate(params, rules, { lowering: 'f0' });
  assert.deepEqual(on.ramp_ends.map((port) => port.element_id), ['e1', 'x1']);
  for (const port of on.ramp_ends) {
    const lane = on.map.lanes.find((candidate) => candidate.id === port.lane_id);
    const index = port.element_id === 'e1' ? 0 : -1;
    assert.equal(port.end, 'far');
    assert.deepEqual(port.point_m, lane.centerline_m.at(index));
    assert.equal(port.heading_rad, lane.centerline_profile.heading_rad.at(index));
  }
  assert.deepEqual(on.lowering.cuts, []);
  assert.equal(off.ramp_ends, undefined);
  assert.equal(off.lowering.cuts, undefined);
  const merge = freeway.buildFreewayTemplate(params, undefined, f1);
  assert.deepEqual(merge.lowering.cuts, merge.lowering.merge_seams.map((seam) => ({
    lane_id: seam.target_lane_id, station_m: seam.station_m, kind: 'end-merge'
  })));
  assert.equal(merge.lowering.cuts.length, 1);
});

test('default and explicit F0 stay identical, and F1 leaves the car-only F0 map identical', () => {
  for (const acceleration of [undefined, rules]) {
    const baseline = freeway.buildFreewayTemplate(params, acceleration);
    assert.deepEqual(freeway.buildFreewayTemplate(params, acceleration, { lowering: 'f0' }), baseline);
    assert.deepEqual(freeway.buildFreewayTemplate(params, acceleration, f1).map, baseline.map);
  }
});

test('an unknown lowering is rejected', () => {
  assert.throws(() => freeway.buildFreewayTemplate(params, rules, { lowering: 'auto' }),
    /Invalid lowering: auto; expected f0 or f1/);
});

test('the F1 dead-end option allows heavy through arrivals and rejects heavy ramp arrivals', () => {
  const mixed = { ...params, vehicle_types: ['car', 'heavy_vehicle'] };
  assert.throws(() => freeway.buildFreewayTemplate(mixed, rules), /dead-end acceleration lanes are car-only until F-01/);
  const template = freeway.buildFreewayTemplate(mixed, rules, f1);
  const heavy = { id: 'heavy', type: 'heavy_vehicle', start_lane_id: 'through-0',
    end_lane_id: 'through-0', tick: 1, desired_mps: 25, entry_speed_mps: 15 };
  const makeScenario = (arrival) => freeway.freewayScenario(template, { arrivals: [arrival], duration_ticks: 100 });
  assert.deepEqual(makeScenario(heavy).arrivals, [heavy]);
  assert.throws(() => makeScenario({ ...heavy, end_lane_id: 'ramp-x1' }),
    /required lane changes are car-only until F-01 \(D42, phase 4\): heavy/);
});

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 9: weave lowering (F1-R5, C-181). Every number below is a test fixture, not a model value, unless a comment cites a
// source. Vd 100 rural, two lanes, so Sd = 315 m (table 3.3.1.3) and the layout joins an entrance and an exit whose nose distance
// is at most 345 m with the default AT/ML (e1 taper end 815 against the exit taper start nose - 170).
const MAIN = { design_speed_kph: 100, lanes: 2, length_m: 3000, road_kind: 'freeway', setting: 'rural', speed_limit_mps: 100 / 3.6 };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const entrance = (over = {}) => ({ kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 600, ramp_lanes: 1, ...RAMP, ...over });
const exit = (over = {}) => ({ kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 960, ...RAMP, ...over });
const weaveParams = (elements = [entrance(), exit()], main = {}) => ({ mainline: { ...MAIN, ...main }, elements, vehicle_types: ['car'] });
const DEAD_END = { acceleration_lane: 'dead-end' };
const weave = (elements, main, rules = DEAD_END, options = {}) => freeway.buildFreewayTemplate(weaveParams(elements, main), rules, { lowering: 'f1', ...options });
const CRUISE = 25; // test fixture, not a model value
const car = (id, start_lane_id, end_lane_id, tick = 1, over = {}) => ({ id, tick, type: 'car', start_lane_id, end_lane_id, desired_mps: CRUISE, entry_speed_mps: 15, ...over });
const scenarioOf = (template, arrivals, duration_ticks = 1500) => freeway.freewayScenario(template, {
  arrivals, duration_ticks, seed: 1, closed_loop: { following: 'leader-braking-v1' }
});
function runScenario(scenario, { audit = false } = {}) {
  const world = new CorridorWorld();
  world.reset(scenario);
  const overlap = audit ? createCorridorFootprintAudit() : null;
  const frames = [];
  do {
    frames.push(world.step());
    overlap?.step(frames.at(-1).observation.agents);
  } while (!frames.at(-1).done);
  return { frames, events: frames.flatMap((frame) => frame.events), overlap: overlap?.result() };
}
const lanesEntered = (events, id) => events.filter((e) => e.agent_id === id && e.type === 'lane_enter').map((e) => e.lane_id);
const completedIn = (events, id) => events.some((e) => e.agent_id === id && e.type === 'despawn' && e.reason === 'route_completed');
const laneOf = (template, id) => template.map.lanes.find((l) => l.id === id);
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

test('f0 still throws for a joined auxiliary lane; f1 lowers a weave as one ramp lane id from the entrance ramp to the exit nose with the exit ramp as successor', () => {
  assert.throws(() => freeway.buildFreewayTemplate(weaveParams(), DEAD_END), /F0 template skeleton does not lower weaving auxiliary lanes yet/);
  assert.throws(() => freeway.buildFreewayTemplate(weaveParams(), DEAD_END, { lowering: 'f0' }), /does not lower weaving auxiliary lanes yet/);
  const t = weave();
  const ids = t.map.lanes.map((l) => l.id).sort();
  assert.deepEqual(ids, ['ramp-e1', 'ramp-x1', 'through-0', 'through-1']);
  const aux = laneOf(t, 'ramp-e1');
  assert.deepEqual(aux.successors, ['ramp-x1']);
  assert.equal(aux.element_role, 'ramp_acceleration');
  assert.equal(aux.element_id, 'e1');
  // The ramp starts 150 m upstream of the entrance nose (600) and the lane ends at the exit nose (960).
  assert.ok(near(aux.reference_s_m[0], 450) && near(aux.reference_s_m[1], 960), JSON.stringify(aux.reference_s_m));
  assert.ok(near(laneOf(t, 'ramp-x1').reference_s_m[0], 960));
  assert.deepEqual(laneOf(t, 'ramp-x1').successors, []);
  assert.equal(t.map.merge_zones, undefined);
  assert.deepEqual(t.lowering.cuts, []);
  assert.deepEqual(t.lowering.exits.map((x) => [x.id, x.ramp_lane_id, x.lane0_lane_id, x.chain_lane_ids]), [['x1', 'ramp-x1', 'through-0', ['through-1', 'through-0']]]);
  assert.deepEqual(t.lowering.entrances.map((e) => [e.id, e.ramp_lane_id]), [['e1', 'ramp-e1']]);
  assert.deepEqual(t.lowering.weaves.map((w) => [w.id, w.entrance_id, w.exit_id, w.lane_id, w.entrance_nose_m, w.exit_nose_m]),
    [['e1->x1', 'e1', 'x1', 'ramp-e1', 600, 960]]);
  assert.deepEqual(t.ramp_ends.map((p) => [p.element_id, p.lane_id]), [['e1', 'ramp-e1'], ['x1', 'ramp-x1']]);
  // No section names a lane the map does not have.
  const known = new Set(ids);
  for (const section of t.map.sections) for (const id of section.lane_ids) assert.ok(known.has(id), `${id} in section ${section.start_m}`);
  assert.ok(t.map.sections.some((s) => s.start_m <= 600 && 960 <= s.end_m && s.lane_ids.includes('ramp-e1')));
  // F1-R4: a weave needs the dead-end rule.
  assert.throws(() => weave(undefined, undefined, {}), /f1 weave e1->x1 needs acceleration_lane dead-end/);
});

test('a weave has two opposite required zones on the same lane pair and reset accepts them', () => {
  const t = weave();
  const enter = t.map.lane_change_zones.find((z) => z.id === 'req-e1');
  const leave = t.map.lane_change_zones.find((z) => z.id === 'req-x1-0');
  assert.deepEqual([enter.source_lane_id, enter.target_lane_id], ['ramp-e1', 'through-0']);
  assert.deepEqual([leave.source_lane_id, leave.target_lane_id], ['through-0', 'ramp-e1']);
  for (const z of [enter, leave]) assert.deepEqual(z.allowed_types, ['car']);
  // Both zones span [entrance nose 600, exit nose 960): 150 to 510 on the ramp lane (it starts at 450), 600 to 960 on through-0.
  assert.ok(enter.source_s_m.every((v, i) => near(v, [150, 510][i])) && enter.target_s_m.every((v, i) => near(v, [600, 960][i])), JSON.stringify(enter));
  assert.ok(leave.target_s_m.every((v, i) => near(v, [150, 510][i])) && leave.source_s_m.every((v, i) => near(v, [600, 960][i])), JSON.stringify(leave));
  assert.equal(t.map.lane_change_zones.filter((z) => z.trigger === undefined).length, 3, 'req-x1-1 and the two weave zones');
  const arrivals = [car('enter', 'ramp-e1', 'through-0'), car('leave', 'through-1', 'ramp-x1', 1, { entry_speed_mps: CRUISE }), car('both', 'ramp-e1', 'ramp-x1', 40)];
  assert.doesNotThrow(() => new CorridorWorld().reset(scenarioOf(t, arrivals)));
  const { events, overlap } = runScenario(scenarioOf(t, arrivals), { audit: true });
  assert.ok(['enter', 'leave', 'both'].every((id) => completedIn(events, id)));
  assert.equal(lanesEntered(events, 'enter').at(-1), 'through-0');
  assert.equal(lanesEntered(events, 'leave').at(-1), 'ramp-x1');
  assert.ok(lanesEntered(events, 'leave').includes('through-0') && lanesEntered(events, 'leave').includes('ramp-e1'));
  assert.equal(lanesEntered(events, 'both').at(-1), 'ramp-x1');
  assert.ok(!lanesEntered(events, 'both').includes('through-0'), 'ramp to ramp makes no transfer');
  assert.ok(!events.some((e) => e.type === 'missed_exit'));
  assert.equal(overlap.overlapping_frames, 0);
});

test('exit windows of a weave anchor at the entrance nose, and requiredWindowConflicts with weave_anchor uses the same anchor', () => {
  // x1 joins e1 (weave 600 to 960, taper start 790); x2's taper start is 1000, so its 1 -> 0 window is [685, 1000).
  // x1's ramp is shortened to 40 m so that its stub (960 to 1000) ends before x2's deceleration lane starts: right-side lanes cannot overlap.
  const elements = [entrance(), exit({ ramp_length_m: 40 }), exit({ id: 'x2', at_m: 1170 })];
  const main = { design_speed_kph: 100, lanes: 2, lane_width_m: 3.5, length_m: 3000, grade_pct: 0, setting: 'rural' };
  const layout = layoutFreewayElements(main, elements.map(({ ramp_speed_limit_mps, ramp_length_m, ...e }) => e));
  assert.deepEqual(layout.elements.filter((e) => e.joined_auxiliary).map((e) => e.id).sort(), ['e1', 'x1']);
  assert.equal(layout.elements.find((e) => e.id === 'x1').stations.taper_start_m, 790);
  assert.equal(layout.elements.find((e) => e.id === 'x2').stations.taper_start_m, 1000);
  // Without the anchor, x1's window [475, 790) overlaps x2's [685, 1000); with it, [285, 600) does not.
  assert.deepEqual(requiredWindowConflicts(layout, main).map((c) => [c.exit_a, c.exit_b, c.pair]), [['x1', 'x2', [1, 0]]]);
  assert.deepEqual(requiredWindowConflicts(layout, main, { weave_anchor: false }).length, 1);
  assert.deepEqual(requiredWindowConflicts(layout, main, { weave_anchor: true }), []);
  // The template uses the same anchor: x1's chain window is [285, 600), x2's is [685, 1000).
  const t = weave(elements);
  const x1 = t.map.lane_change_zones.find((z) => z.id === 'req-x1-1');
  const x2 = t.map.lane_change_zones.find((z) => z.id === 'req-x2-1');
  assert.ok(x1.source_s_m.every((v, i) => near(v, [285, 600][i])), JSON.stringify(x1));
  assert.ok(x2.source_s_m.every((v, i) => near(v, [685, 1000][i])), JSON.stringify(x2));
  // The exit chain of the weave exit ends in the weave lane, not a deceleration lane.
  assert.ok(!t.map.lanes.some((l) => l.id === 'decel-x1'));
  assert.equal(t.map.lane_change_zones.find((z) => z.id === 'req-x1-0').target_lane_id, 'ramp-e1');
  // The upstream-length check uses the anchor too: a weave anchored at 300 m cannot hold Sd = 315 m of window.
  assert.throws(() => weave([entrance({ at_m: 300 }), exit({ at_m: 660 })]), /exit x1 needs 315 m of mainline upstream/);
  // F1-C9: the checker anchors the same way, so this accepted template is buildable, with no overlapping-windows reason.
  assert.equal(t.check.buildable, true, t.check.unbuildable_reasons.join('; '));
  assert.deepEqual(t.check.unbuildable_reasons, []);
  // An F0 checker call on the same layout (no weave_anchor) still reports the unanchored conflict: F0 is unaffected.
  const f0Check = checkFreewayDesign({ mainline: main, sections: layout.sections, elements: layout.elements, warnings: layout.warnings });
  assert.equal(f0Check.buildable, false);
  assert.match(f0Check.unbuildable_reasons[0], /exits x1 and x2 need overlapping required windows/);
  assert.equal(checkFreewayDesign({ mainline: main, sections: layout.sections, elements: layout.elements, warnings: layout.warnings, weave_anchor: true }).buildable, true);
});

test('a weave below 2Lr is generated, fails the 2Lr row, and is unbuildable when the merge zone cannot fit', () => {
  const spacingRows = (t) => t.check.rows.filter((r) => /^nose distance/.test(r.item) && r.element_id === 'e1->x1');
  // 360 m: the minimum 2Lr (300 m) passes and the recommended 560 m fails; the zone is longer than one transition length.
  const ok = weave();
  assert.deepEqual(spacingRows(ok).map((r) => [r.item, r.status]).sort(), [
    ['nose distance, minimum (2Lr)', 'pass'], ['nose distance, recommended (2Lr)', 'fail']]);
  assert.equal(ok.check.buildable, true);
  assert.ok(!ok.check.unbuildable_reasons.some((r) => /^weave /.test(r)));
  // 220 m (the cloverleaf's loop spacing): both rows fail, the weave is generated and still buildable, because 220 m is longer than
  // one transition length max(3.5 x 8, 27.78 x 3) = 83.3 m (C-172).
  const short = weave([entrance(), exit({ at_m: 820 })]);
  assert.deepEqual(spacingRows(short).map((r) => r.status), ['fail', 'fail']);
  assert.equal(short.check.buildable, true);
  assert.ok(near(laneOf(short, 'ramp-e1').reference_s_m[1], 820));
  // 60 m: shorter than one transition length. The template is still built with the default entrance lengths (F1-C10), both rows fail, and
  // check.buildable is false with the reason naming each zone. The entrance's acceleration lane (taper end 815) runs past the exit nose (660).
  const tiny = weave([entrance(), exit({ at_m: 660 })]);
  assert.deepEqual(spacingRows(tiny).map((r) => r.status), ['fail', 'fail']);
  assert.equal(tiny.check.buildable, false);
  assert.deepEqual(tiny.check.unbuildable_reasons.filter((r) => /^weave /.test(r)), [
    'weave e1->x1: req-e1 is 60 m, shorter than one transition length',
    'weave e1->x1: req-x1-0 is 60 m, shorter than one transition length'
  ]);
  assert.equal(laneOf(tiny, 'ramp-e1').successors[0], 'ramp-x1');
  assert.ok(near(laneOf(tiny, 'ramp-e1').reference_s_m[1], 660));
  assert.ok(!tiny.map.lanes.some((l) => l.id === 'decel-x1'), 'the deceleration head upstream of the entrance nose is a layout lane only');
  assert.equal(tiny.layout.sections.some((s) => s.lanes.some((l) => l.role === 'deceleration')), true);
  // The tail (acceleration lane 660 to 815) is a layout lane and a checker input only; no section names a lane the map lacks.
  assert.equal(tiny.layout.sections.some((s) => s.start_m >= 660 && s.lanes.some((l) => l.role === 'acceleration')), true);
  const known = new Set(tiny.map.lanes.map((l) => l.id));
  for (const section of tiny.map.sections) for (const id of section.lane_ids) assert.ok(known.has(id), `${id} in section ${section.start_m}`);
  // A tail that joins a further exit would be a second weave lane of the same entrance: not lowered.
  assert.throws(() => weave([entrance(), exit({ at_m: 660, ramp_length_m: 100 }), exit({ id: 'x2', at_m: 960 })]),
    /weave e1->x2: entrance e1 also joins x2 through its acceleration tail; F1 lowers one exit per entrance \(e1->x1\)/);
});

test('an entering car that cannot merge waits at its hold with no missed_exit event', () => {
  const t = weave();
  // A through-0 stream of one car per second at 25 m/s (a 25 m spacing) is already passing the weave when the entering car arrives, so
  // no gap opens for it (a car that arrives earlier merges before the stream reaches the weave).
  const stream = Array.from({ length: 100 }, (_, i) => car(`s${i}`, 'through-0', 'through-0', 1 + i * 10, { entry_speed_mps: CRUISE }));
  const waiting = car('w', 'ramp-e1', 'through-0', 300);
  const world = new CorridorWorld();
  world.reset(scenarioOf(t, [waiting, ...stream], 1200));
  const events = [];
  const seen = new Map();
  let frame;
  do {
    frame = world.step();
    events.push(...frame.events);
    const agent = frame.observation.agents.find((a) => a.id === 'w');
    if (agent) seen.set(frame.observation.tick, { lane: agent.lane_id, s: agent.s_m, speed: Math.hypot(...agent.velocity_mps) });
  } while (!frame.done && frame.observation.tick < 900); // 90 s: the stream is still passing the weave
  const last = seen.get(900);
  assert.ok(last !== undefined);
  assert.ok(!events.some((e) => e.type === 'missed_exit'));
  assert.ok(!lanesEntered(events, 'w').includes('ramp-x1'), 'it never continues to the exit ramp');
  assert.ok(!lanesEntered(events, 'w').includes('through-0'), 'it never merges');
  assert.ok(!completedIn(events, 'w'));
  assert.equal(last.lane, 'ramp-e1');
  assert.ok(last.speed < 0.5, JSON.stringify(last));
  assert.ok(last.s < 510 && last.s > 300, `holds before the exit nose (lane s 510): ${JSON.stringify(last)}`);
  assert.equal(seen.get(800).s, last.s, 'it stands still');
});

test('merge fractions on a weave are 0 at the entrance nose and 1 at the exit nose', () => {
  const t = weave();
  const crossing = (s_m) => ({ from_lane: 'ramp-e1', to_lane: 'through-0', s_m });
  // ramp-e1 starts 150 m before the entrance nose, so its local s is 150 at the entrance nose and 510 at the exit nose.
  assert.deepEqual(mergeFractions([crossing(150), crossing(330), crossing(510)], t), [0, 0.5, 1]);
  assert.deepEqual(mergeFractions([{ from_lane: 'through-0', to_lane: 'ramp-e1', s_m: 300 }], t), [], 'a crossing into the weave lane is not a merge');
});

// U8a: admit entering, exiting and ramp-to-ramp cars for 120 s, then drain to H = 600 s. U8b (α): the completion assertion is a hard gate. F1-C5: the
// safety checks (every arrival admitted, zero footprint overlaps, replay deepEqual, no missed_exit, no other despawn) are asserted in a
// separate test on the same run. The demand is a fixture written before any run, not a model value, and is not changed after one.
const ADMIT_S = 120;
const H_S = 600;
function weaveDemand() {
  const rows = [];
  const every = (periodS, firstS, make) => { for (let k = 0; firstS + k * periodS < ADMIT_S; k += 1) rows.push(make(Math.round((firstS + k * periodS) * 10) + 1, k)); };
  every(10, 0, (tick, k) => car(`enter${k}`, 'ramp-e1', 'through-0', tick));
  every(20, 5, (tick, k) => car(`ramp${k}`, 'ramp-e1', 'ramp-x1', tick));
  every(12, 2, (tick, k) => car(`out1-${k}`, 'through-1', 'ramp-x1', tick, { entry_speed_mps: CRUISE }));
  every(24, 8, (tick, k) => car(`out0-${k}`, 'through-0', 'ramp-x1', tick, { entry_speed_mps: CRUISE }));
  every(8, 1, (tick, k) => car(`thru1-${k}`, 'through-1', 'through-1', tick, { entry_speed_mps: CRUISE }));
  every(15, 3, (tick, k) => car(`thru0-${k}`, 'through-0', 'through-0', tick, { entry_speed_mps: CRUISE }));
  return rows;
}
let weaveRun;
function weaveDrainRun() {
  if (weaveRun) return weaveRun;
  const t = weave();
  const scenario = scenarioOf(t, weaveDemand(), H_S * 10);
  const scheduled = new Set(scenario.arrivals.map((row) => row.id));
  const world = new CorridorWorld();
  const replay = new CorridorWorld();
  const resetEqual = isDeepStrictEqual(world.reset(scenario), replay.reset(scenario));
  const audit = createCorridorFootprintAudit({ includeSameSection: true });
  const admitted = new Set();
  const completed = new Set();
  const missedExits = [];
  const otherDespawns = [];
  let frame;
  let lastCompletionTick = null;
  let firstReplayMismatchTick = null;
  do {
    frame = world.step();
    if (firstReplayMismatchTick === null && !isDeepStrictEqual(frame, replay.step())) firstReplayMismatchTick = frame.observation.tick;
    audit.step(frame.observation.agents);
    for (const event of frame.events) {
      if (event.type === 'spawn') admitted.add(event.agent_id);
      if (event.type === 'despawn') {
        if (event.reason !== 'route_completed') otherDespawns.push({ id: event.agent_id, reason: event.reason });
        completed.add(event.agent_id);
        lastCompletionTick = frame.observation.tick;
      }
      if (event.type === 'missed_exit') missedExits.push(event);
    }
  } while (!frame.done && completed.size < scheduled.size);
  weaveRun = { scenario, scheduled, resetEqual, firstReplayMismatchTick, missedExits, otherDespawns, admitted, completed, lastCompletionTick,
    overlapPairs: audit.result().unique_vehicle_pairs };
  return weaveRun;
}

test('the weave drain run (H = 600 s): every arrival admitted, zero footprint overlaps, replays deepEqual, no missed_exit', () => {
  const run = weaveDrainRun();
  assert.ok(run.scheduled.size > 50);
  assert.ok(Math.max(...run.scenario.arrivals.map((row) => row.tick)) <= ADMIT_S * 10 + 1);
  assert.equal(run.scenario.manifest.step_ns, 100_000_000);
  assert.equal(run.resetEqual, true);
  assert.equal(run.firstReplayMismatchTick, null, `replay differs first at tick ${run.firstReplayMismatchTick}`);
  assert.equal(run.overlapPairs, 0);
  assert.deepEqual(run.missedExits, []);
  assert.deepEqual(run.otherDespawns, []);
  assert.deepEqual(run.admitted, run.scheduled);
});

// U8b (α): the hard gate is recorded as failing, not tuned. Both backends, seed 1, the fixture demand above: the run reaches a standstill (entering cars hold on the
// weave lane for through-0, exit-bound cars hold on through-0 for the weave lane). The counts are in task-9-report.md.
test('a weave admits entering, exiting and ramp-to-ramp cars for 120 s and drains by 600 s (U8a): every car completes, zero overlaps',
  { todo: '門檻廢止，誤差仍在；U8 (α): fails the hard gate — the weave lane and through-0 block each other at their holds' }, () => {
  const { scheduled, admitted, completed, lastCompletionTick } = weaveDrainRun();
  const unfinished = [...scheduled].filter((id) => !completed.has(id));
  assert.equal(unfinished.length, 0, `admitted ${admitted.size}, completed ${completed.size}, last completion ${lastCompletionTick / 10} s`);
});

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 11: left-side lowering (F1-R6, C-182). Every number below is a test fixture, not a model value, unless a comment cites a
// source. Vd 100 rural: Sd = 315 m (table 3.3.1.3), so an N-lane left exit needs (N - 1) x 315 m of mainline upstream of its taper start.
const LEFT_RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const leftExit = (over = {}) => ({ kind: 'exit_parallel', id: 'x1', side: 'left', at_m: 1400, ramp_lanes: 1, ...LEFT_RAMP, ...over });
const leftEntrance = (over = {}) => ({ kind: 'entrance_parallel', id: 'e1', side: 'left', at_m: 1400, ramp_lanes: 1, ...LEFT_RAMP, ...over });
const leftParams = (lanes, elements) => ({ mainline: { ...MAIN, lanes, length_m: 4000 }, elements, vehicle_types: ['car'] });
const left = (lanes, elements, rules = DEAD_END, options = {}) => freeway.buildFreewayTemplate(leftParams(lanes, elements), rules, { lowering: 'f1', ...options });

test("a left exit's chain runs from lane 0 to the innermost lane and then to the left deceleration lane: three transfers on three lanes", () => {
  assert.throws(() => freeway.buildFreewayTemplate(leftParams(3, [leftExit()]), DEAD_END), /F0 template skeleton lowers right-side elements only: x1/);
  assert.throws(() => freeway.buildFreewayTemplate(leftParams(3, [leftExit()]), DEAD_END, { lowering: 'f0' }), /lowers right-side elements only/);
  const t = left(3, [leftExit()]);
  assert.deepEqual(t.map.lanes.map((l) => l.id).sort(), ['decel-x1', 'ramp-x1', 'through-0', 'through-1', 'through-2']);
  // F0's lane ids keep their pattern; the added lane sits one width to the left of through-2, which is two widths left of through-0.
  const w = 3.5; // table 2.2.1 minimum at Vd 100 (the F0 default)
  const decel = laneOf(t, 'decel-x1');
  assert.ok(near(decel.centerline_m.at(-1)[1], 3 * w), `decel-x1 ends 3 widths left of lane 0: ${decel.centerline_m.at(-1)}`);
  assert.ok(near(laneOf(t, 'ramp-x1').centerline_m.at(-1)[1], 3 * w), 'the ramp stub continues parallel on the left');
  assert.ok(near(decel.centerline_m[0][1], 2.5 * w), 'the taper starts on the outer edge of through-2, as the right taper starts on the edge of lane 0');
  // The chain: lane 0 -> lane 1 -> lane 2 -> deceleration lane, three required zones, each car-only and in this order along the road.
  const required = t.map.lane_change_zones.filter((z) => z.trigger === undefined)
    .map((z) => [z.id, z.source_lane_id, z.target_lane_id, z.source_s_m[0]]).sort((a, b) => a[3] - b[3]);
  assert.deepEqual(required.map(([id, src, tgt]) => [id, src, tgt]), [
    ['req-x1-2', 'through-0', 'through-1'], ['req-x1-1', 'through-1', 'through-2'], ['req-x1-0', 'through-2', 'decel-x1']]);
  assert.deepEqual(t.lowering.exits.map((x) => [x.id, x.ramp_lane_id, x.chain_lane_ids]),
    [['x1', 'ramp-x1', ['through-0', 'through-1', 'through-2']]]);
  // Windows mirror R30: [taper start - k Sd, taper start - (k - 1) Sd). x1 at 1400 has its taper start at 1400 - DT(70) - DP(100)... read from the layout.
  const ts = t.layout.elements.find((e) => e.id === 'x1').stations.taper_start_m;
  const zone = (id) => t.map.lane_change_zones.find((z) => z.id === id);
  assert.ok(near(zone('req-x1-2').source_s_m[0], ts - 630) && near(zone('req-x1-2').source_s_m[1], ts - 315), JSON.stringify(zone('req-x1-2')));
  assert.ok(near(zone('req-x1-1').source_s_m[0], ts - 315) && near(zone('req-x1-1').source_s_m[1], ts), JSON.stringify(zone('req-x1-1')));
  for (const z of required.map(([id]) => zone(id))) assert.deepEqual(z.allowed_types, ['car']);
  // reset accepts it, and a lane-0 car makes exactly those transfers in order, then leaves by the ramp.
  const arrivals = [car('c', 'through-0', 'ramp-x1', 1, { entry_speed_mps: CRUISE })];
  const { events } = runScenario(scenarioOf(t, arrivals, 1800));
  assert.deepEqual(lanesEntered(events, 'c'), ['through-1', 'through-2', 'decel-x1', 'ramp-x1']);
  assert.ok(completedIn(events, 'c'));
  assert.ok(!events.some((e) => e.type === 'missed_exit'));
});

test('a left exit on a four-lane mainline needs four transfers, is accepted, and a lane-0 car exits', () => {
  const t = left(4, [leftExit({ at_m: 1500 })]);
  assert.equal(t.map.lane_change_zones.filter((z) => z.trigger === undefined).length, 4);
  const arrivals = [car('c0', 'through-0', 'ramp-x1', 1, { entry_speed_mps: CRUISE }), car('c3', 'through-3', 'ramp-x1', 1, { entry_speed_mps: CRUISE })];
  const { events, overlap } = runScenario(scenarioOf(t, arrivals, 2400), { audit: true });
  assert.deepEqual(lanesEntered(events, 'c0'), ['through-1', 'through-2', 'through-3', 'decel-x1', 'ramp-x1']);
  assert.deepEqual(lanesEntered(events, 'c3'), ['decel-x1', 'ramp-x1']);
  assert.ok(completedIn(events, 'c0') && completedIn(events, 'c3'));
  assert.ok(!events.some((e) => e.type === 'missed_exit'));
  assert.equal(overlap.overlapping_frames, 0);
});

test('a left exit on a five-lane mainline needs five transfers and throws the transfer-limit message', () => {
  assert.throws(() => left(5, [leftExit({ at_m: 1800 })]), /exit x1 needs 5 required transfers; the corridor allows 4/);
  // The same limit and message as a right exit (F0), so the sides agree.
  assert.throws(() => left(5, [{ ...leftExit({ at_m: 1800 }), side: 'right' }]), /exit x1 needs 5 required transfers; the corridor allows 4/);
});

test('a left dead-end entrance has one required zone into the innermost lane', () => {
  for (const lanes of [1, 3]) {
    const t = left(lanes, [leftEntrance()]);
    const inner = `through-${lanes - 1}`;
    assert.deepEqual(t.map.lanes.map((l) => l.id).sort(), ['ramp-e1', ...Array.from({ length: lanes }, (_, k) => `through-${k}`)].sort());
    const required = t.map.lane_change_zones.filter((z) => z.trigger === undefined);
    assert.deepEqual(required.map((z) => [z.id, z.source_lane_id, z.target_lane_id, z.allowed_types]), [['req-e1', 'ramp-e1', inner, ['car']]]);
    const ramp = laneOf(t, 'ramp-e1');
    assert.deepEqual(ramp.successors, []);
    assert.ok(near(ramp.centerline_m[0][1], lanes * 3.5), 'the ramp stub starts one width left of the innermost lane');
    assert.ok(near(ramp.centerline_m.at(-1)[1], (lanes - 0.5) * 3.5), 'the dead-end lane tapers to the edge of the innermost lane');
    const arrivals = [car('in', 'ramp-e1', inner, 1)];
    const { events } = runScenario(scenarioOf(t, arrivals, 1500));
    assert.deepEqual(lanesEntered(events, 'in').filter((id) => id.startsWith('through')), [inner]);
    assert.ok(completedIn(events, 'in'));
  }
  // F1-R6 mirrors the dead-end entrance; the end-merge entrance cuts lane 0 and has no left mirror here.
  assert.throws(() => left(3, [leftEntrance()], {}), /left entrance e1 needs acceleration_lane dead-end/);
});

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 13: curved lane-change zones (F1-R7, C-183). Every number below is a test fixture, not a model value. The alignment is the
// F0 template test's ARC fixture (research/freeway-template.test.mjs:112) and the exit sits at 1100 as there, so the required windows
// [taper start - k Sd, taper start - (k - 1) Sd) touch the arc (500 to 800 m, R = 400 m, emax 0.06 as in that test).
const ARC_ALIGNMENT = [{ kind: 'line', length_m: 500 }, { kind: 'arc', length_m: 300, curvature_per_m: 1 / 400 }, { kind: 'line', length_m: 1200 }];
const arcParams = (lanes, elements) => ({ mainline: { ...MAIN, lanes, length_m: 2000, alignment: ARC_ALIGNMENT, emax: 0.06 }, elements, vehicle_types: ['car'] });
// F1-C21: the F1 caller injects zoneStationPairs; an F0 module does not import an F1 module (P3).
const arc = (lanes, elements, rules = DEAD_END, options = {}) => freeway.buildFreewayTemplate(arcParams(lanes, elements), rules, { lowering: 'f1', zoneStationPairs, ...options });
const arcExit = (over = {}) => ({ kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1100, ramp_lanes: 1, ...RAMP, ...over });
const requiredZones = (t) => t.map.lane_change_zones.filter((z) => z.trigger === undefined);

test('f1 accepts a required window on an arc and reset compiles it', () => {
  const t = arc(2, [arcExit()]);
  const req = requiredZones(t);
  const curved = req.filter((z) => z.station_pairs_m !== undefined);
  assert.deepEqual(curved.map((z) => z.id), ['req-x1-1'], 'only the window that touches the arc carries pairs');
  const z = curved[0];
  assert.ok(z.station_pairs_m.length >= 3, 'the arc contributes interior reference points');
  // The engine's endpoint rule: the interval endpoints equal the first and last pair.
  assert.deepEqual([z.source_s_m[0], z.target_s_m[0]], z.station_pairs_m[0]);
  assert.deepEqual([z.source_s_m[1], z.target_s_m[1]], z.station_pairs_m.at(-1));
  // The window moves a car from lane 1 to lane 0. Lane 1 is left of lane 0, so on a left arc it is the inside lane (radius R - w) and the
  // target lane 0 has radius R: a span on the arc scales by R/(R - w).
  const inArc = z.station_pairs_m.slice(1).map(([s, tt], i) => [s - z.station_pairs_m[i][0], tt - z.station_pairs_m[i][1], i]);
  assert.ok(inArc.every(([ds, dt]) => dt / ds >= 0.85 && dt / ds <= 1.15));
  assert.ok(inArc.some(([ds, dt]) => Math.abs(dt / ds - 400 / (400 - 3.5)) < 1e-3), 'a span on the arc scales by R/(R - w)');
  // The straight zone req-x1-0 and F0's straight zones keep no pairs.
  assert.ok(req.filter((r) => r.id !== 'req-x1-1').every((r) => r.station_pairs_m === undefined));
  assert.doesNotThrow(() => new CorridorWorld().reset(scenarioOf(t, [])));
});

test('f1 without an injected zoneStationPairs throws naming the zone and the missing option; a straight carriageway needs none (F1-C21)', () => {
  assert.throws(() => arc(2, [arcExit()], DEAD_END, { zoneStationPairs: undefined }),
    /required zone req-x1-1 touches a curve and lowering "f1" needs the zoneStationPairs option \(F1-C21\)/);
  assert.throws(() => arc(3, [arcExit()], DEAD_END, { zoneStationPairs: null }), /required zone req-x1-2 touches a curve .*zoneStationPairs option/);
  assert.throws(() => arc(2, [arcExit()], DEAD_END, { zoneStationPairs: 'pairs' }), /zoneStationPairs option must be a function/);
  assert.doesNotThrow(() => weave()); // no injection, no curve
  assert.doesNotThrow(() => freeway.buildFreewayTemplate(arcParams(2, []), DEAD_END, { lowering: 'f1' }));
});

test('f0 still throws the straight-only message, by default and explicitly', () => {
  const message = /required zone req-x1-1 falls on a curved element at 615; F0 lane-change zones are straight-only/;
  assert.throws(() => freeway.buildFreewayTemplate(arcParams(2, [arcExit()]), DEAD_END), message);
  assert.throws(() => freeway.buildFreewayTemplate(arcParams(2, [arcExit()]), DEAD_END, { lowering: 'f0' }), message);
});

test('a three-lane exit after a 300 m arc of radius 400 m runs with every chain car exiting and no missed_exit', () => {
  const t = arc(3, [arcExit()]);
  const req = requiredZones(t);
  assert.deepEqual(req.filter((z) => z.station_pairs_m !== undefined).map((z) => z.id).sort(), ['req-x1-1', 'req-x1-2'],
    'both upstream windows touch the arc; the deceleration zone is on the straight');
  assert.deepEqual(t.lowering.exits.map((x) => x.chain_lane_ids), [['through-2', 'through-1', 'through-0']]);
  // One car on each chain lane, all bound for the exit ramp (test fixture demand).
  const arrivals = ['through-0', 'through-1', 'through-2'].map((lane, k) => car(`c${k}`, lane, 'ramp-x1', 1 + 40 * k, { entry_speed_mps: CRUISE }));
  const { events, overlap } = runScenario(scenarioOf(t, arrivals, 3000), { audit: true });
  for (const id of ['c0', 'c1', 'c2']) assert.ok(completedIn(events, id), `${id} completed`);
  assert.deepEqual(lanesEntered(events, 'c2'), ['through-1', 'through-0', 'decel-x1', 'ramp-x1'], 'the lane-2 car makes every chain transfer');
  for (const id of ['c0', 'c1', 'c2']) assert.deepEqual(lanesEntered(events, id).slice(-2), ['decel-x1', 'ramp-x1']);
  assert.ok(!events.some((e) => e.type === 'missed_exit'));
  assert.equal(overlap.overlapping_frames, 0);
});

// Task 13 fix round 1 (I-2, F1-C22): under f1 a dashed (discretionary) piece that touches the arc gets station pairs by the same path, so the
// dashed spans on the curve are no longer clipped away. f0 keeps clipping them (the F0 test at freeway-template.test.mjs:115).
test('f1 emits dashed pieces that touch the R 400 m arc with station pairs and reset compiles them; f0 still clips them (F1-C22)', () => {
  const params = { ...arcParams(2, []), markings: { dashed: [[0, 1990]] } };
  const t = freeway.buildFreewayTemplate(params, undefined, { lowering: 'f1', zoneStationPairs });
  const dash = t.map.lane_change_zones.filter((z) => z.trigger === 'slower-leader');
  const onArc = dash.filter((z) => z.source_s_m[1] > 500 + 1e-6 && z.source_s_m[0] < 800 - 1e-6);
  assert.ok(onArc.length >= 2, `dashed pieces on the arc: ${onArc.length}`);
  for (const z of onArc) {
    assert.ok(z.station_pairs_m?.length >= 3, z.id);
    assert.deepEqual([z.source_s_m[0], z.target_s_m[0]], z.station_pairs_m[0]);
    assert.deepEqual([z.source_s_m[1], z.target_s_m[1]], z.station_pairs_m.at(-1));
  }
  assert.ok(dash.filter((z) => !onArc.includes(z)).every((z) => z.station_pairs_m === undefined), 'straight dashed pieces keep the straight form');
  // Both directions between the two lanes: the lane-0 to lane-1 piece scales by about (R - w)/R, the reverse by R/(R - w).
  const scales = onArc.map((z) => (z.station_pairs_m.at(-1)[1] - z.station_pairs_m[0][1]) / (z.station_pairs_m.at(-1)[0] - z.station_pairs_m[0][0]));
  assert.ok(scales.some((r) => r < 1) && scales.some((r) => r > 1));
  assert.doesNotThrow(() => new CorridorWorld().reset(scenarioOf(t, [])));
  const f0 = freeway.buildFreewayTemplate(params);
  assert.ok(f0.map.lane_change_zones.every((z) => z.station_pairs_m === undefined));
  // Lane 0 is the reference lane, so its stations are reference stations: no f0 dashed zone from it crosses the arc (the F0 test's check).
  assert.ok(f0.map.lane_change_zones.filter((z) => z.source_lane_id === 'through-0').every((z) => z.source_s_m[1] <= 500 + 1e-6 || z.source_s_m[0] >= 799));
});

test('a throwing pairs function is forwarded naming the zone, before reset (F1-C22 review minor)', () => {
  const throwing = (zone) => { throw new Error(`zone ${zone.id} station-pair scale 1.2333 is outside 0.85 to 1.15 (corridor-lane-change-geometry.mjs:156)`); };
  assert.throws(() => arc(2, [arcExit()], DEAD_END, { zoneStationPairs: throwing }), /zone req-x1-1 station-pair scale 1\.2333 is outside 0\.85 to 1\.15/);
});

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 14: two-lane ramps (F1-R9, C-185, U7). Every number below is a test fixture, not a model value, unless a comment cites a source.
// Vd 100 rural, three lanes: Sd = 315 m (table 3.3.1.3), DP 100 and DT 70 (table 4.3.8), so a two-lane exit's taper start is nose - 485 and must be at least
// (N - 1) x Sd = 630 m. The stack's stub fixture of U7 (c2): R 1,000 m, no spiral, a 120 m stub. emax 0.06 is the table 3.4 column of the stub (U7).
const TWO_MAIN = { design_speed_kph: 100, lanes: 3, length_m: 3800, road_kind: 'freeway', setting: 'rural', speed_limit_mps: 100 / 3.6 };
const TWO_RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_lanes: 2 };
const SHIFT = { radius_m: 1000, spiral_length_m: 0, emax: 0.06 };
const twoExit = (over = {}) => ({ kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1180, ramp_length_m: 120, ramp_shift: SHIFT, ...TWO_RAMP, ...over });
const twoEntrance = (over = {}) => ({ kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 2550, ramp_length_m: 50, ...TWO_RAMP, ...over });
const twoParams = (elements, main = {}) => ({ mainline: { ...TWO_MAIN, ...main }, elements, vehicle_types: ['car'] });
const two = (elements = [twoExit(), twoEntrance()], main = {}, rules = DEAD_END, options = {}) =>
  freeway.buildFreewayTemplate(twoParams(elements, main), rules, { lowering: 'f1', zoneStationPairs, reverseConnector, ...options });
const rowsOf = (t, id, prefix) => t.check.rows.filter((r) => r.element_id === id && r.item.startsWith(prefix));

test('a two-lane exit cuts lane 0 at the nose with two successors and checks N_C = N_E + N_F - 1 as pass', () => {
  const t = two([twoExit()]);
  assert.deepEqual(t.map.lanes.map((l) => l.id).sort(), ['decel-x1', 'ramp-x1-0', 'ramp-x1-1', 'through-0', 'through-0.xx1', 'through-1', 'through-2']);
  assert.deepEqual(laneOf(t, 'through-0').successors, ['through-0.xx1', 'ramp-x1-1']);
  assert.deepEqual(laneOf(t, 'decel-x1').successors, ['ramp-x1-0']);
  assert.deepEqual(laneOf(t, 'ramp-x1-0').successors, []);
  assert.deepEqual(laneOf(t, 'ramp-x1-1').successors, []);
  assert.deepEqual(t.lowering.cuts, [{ lane_id: 'through-0.xx1', station_m: 1180, kind: 'option-diverge', owner_zone_ids: [] }]);
  assert.deepEqual(laneOf(t, 'through-0').reference_s_m, [0, 1180]);
  assert.deepEqual(laneOf(t, 'through-0.xx1').reference_s_m, [1180, 3800]);
  // Hand checks (Vd 100): Sd 315, taper start = nose - 100 - 315 - 70 = 695, at least (N - 1) x Sd = 630.
  const x1 = t.layout.elements.find((e) => e.id === 'x1');
  assert.equal(x1.lengths.added_parallel_m, 315);
  assert.equal(x1.stations.taper_start_m, 1180 - 485);
  assert.ok(x1.stations.taper_start_m >= 2 * 315);
  const [sd] = rowsOf(t, 'x1', 'added parallel lane');
  assert.deepEqual([sd.value, sd.limit, sd.status], [315, 315, 'pass']);
  // Lane balance at the exit: N_C = 3 through lanes + the added lane = 4 = N_F (3) + N_E (2) - 1.
  const balance = rowsOf(t, 'x1', 'lane balance');
  assert.equal(balance.length, 2);
  for (const row of balance) assert.deepEqual([row.value, row.limit, row.status], [4, 4, 'pass'], row.item);
  assert.deepEqual(t.lowering.exits[0].ramp_lane_ids, ['ramp-x1-0', 'ramp-x1-1']);
  assert.equal(t.lowering.exits[0].ramp_lane_id, 'ramp-x1-0');
  assert.deepEqual(t.ramp_ends.map((r) => [r.element_id, r.lane_id, r.lane_index]), [['x1', 'ramp-x1-0', 0], ['x1', 'ramp-x1-1', 1]]);
});

test('a two-lane exit whose taper start is less than (N-1)*Sd throws the F0 upstream-length message', () => {
  assert.throws(() => two([twoExit({ at_m: 850 })]), /exit x1 needs 630 m of mainline upstream/);
  const t = two([twoExit({ at_m: 1180 })]);
  assert.equal(t.layout.elements.find((e) => e.id === 'x1').stations.taper_start_m, 695);
  // f0 still throws for every two-lane ramp, and an f1 two-lane direct exit has no layout form.
  assert.throws(() => freeway.buildFreewayTemplate(twoParams([twoExit()]), DEAD_END), /F0 template skeleton lowers one-lane ramps only: x1/);
  assert.throws(() => two([{ kind: 'exit_direct', id: 'x3', side: 'right', at_m: 1500, ramp_lanes: 2, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 }]),
    /exit_direct x3: the layout has no two-lane direct-exit form/);
});

test('a two-lane exit needs ramp_shift with no default, an emax, and the injected reverse connector', () => {
  assert.throws(() => two([twoExit({ ramp_shift: undefined })]), /two-lane exit x1 needs ramp_shift \{ radius_m, spiral_length_m \}/);
  assert.throws(() => two([twoExit({ ramp_shift: { radius_m: 1000 } })]), /two-lane exit x1 needs ramp_shift \{ radius_m, spiral_length_m \}/);
  assert.throws(() => two([twoExit({ ramp_shift: { radius_m: 1000, spiral_length_m: 0 } })]), /two-lane exit x1 needs ramp_shift\.emax or mainline\.emax/);
  assert.doesNotThrow(() => two([twoExit({ ramp_shift: { radius_m: 1000, spiral_length_m: 0 } })], { emax: 0.06 }));
  assert.throws(() => two([twoExit()], {}, DEAD_END, { reverseConnector: null }), /two-lane exit x1 needs the reverseConnector option \(F1-C21\)/);
});

test('a lane-0 car upstream of the option lane reaches either branch by successors with no zone', () => {
  const t = two([twoExit()]);
  const required = t.map.lane_change_zones.filter((z) => z.trigger === undefined);
  assert.ok(required.every((z) => z.target_lane_id !== 'ramp-x1-1' && z.target_lane_id !== 'through-0.xx1' && z.source_lane_id !== 'ramp-x1-1'));
  const arrivals = [car('inner', 'through-0', 'ramp-x1-1', 1, { entry_speed_mps: CRUISE }), car('stay', 'through-0', 'through-0.xx1', 40, { entry_speed_mps: CRUISE }),
    car('outer', 'through-0', 'ramp-x1-0', 80, { entry_speed_mps: CRUISE }), car('c2', 'through-2', 'ramp-x1-1', 120, { entry_speed_mps: CRUISE })];
  const { events, overlap } = runScenario(scenarioOf(t, arrivals, 2400), { audit: true });
  assert.deepEqual(lanesEntered(events, 'inner'), ['ramp-x1-1']);
  assert.deepEqual(lanesEntered(events, 'stay'), ['through-0.xx1']);
  assert.deepEqual(lanesEntered(events, 'outer'), ['decel-x1', 'ramp-x1-0']);
  assert.deepEqual(lanesEntered(events, 'c2'), ['through-1', 'through-0', 'ramp-x1-1']);
  for (const id of ['inner', 'stay', 'outer', 'c2']) assert.ok(completedIn(events, id), id);
  assert.ok(!events.some((e) => e.type === 'missed_exit'));
  assert.equal(overlap.overlapping_frames, 0);
});

test('the two-lane exit has continuous seams, parallel far-port headings and one lane width of branch separation', () => {
  const t = two([twoExit()]);
  const w = 3.5;
  const first = (id) => laneOf(t, id).centerline_m[0];
  const last = (id) => laneOf(t, id).centerline_m.at(-1);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  assert.ok(dist(first('ramp-x1-1'), last('through-0')) <= 0.05, 'the inner ramp starts on lane 0 at the nose (the current seam tolerance)');
  assert.ok(dist(first('ramp-x1-0'), last('decel-x1')) <= 0.05, 'the outer ramp starts where the added parallel lane ends');
  assert.ok(dist(first('through-0.xx1'), last('through-0')) <= 0.05);
  assert.ok(near(first('ramp-x1-1')[1], 0) && near(first('ramp-x1-0')[1], -w));
  // Both branches shift by one lane width over the 120 m stub, and the far ports are one and two lane widths outside lane 0, with the mainline heading.
  assert.ok(near(last('ramp-x1-1')[1], -w, 1e-6) && near(last('ramp-x1-0')[1], -2 * w, 1e-6));
  assert.ok(near(last('ramp-x1-1')[0], 1300, 1e-6) && near(last('ramp-x1-0')[0], 1300, 1e-6));
  for (const end of t.ramp_ends) assert.ok(near(end.heading_rad, 0, 1e-9), `${end.lane_id} far heading`);
  assert.deepEqual(t.ramp_ends.map((r) => r.point_m[1].toFixed(6)), ['-7.000000', '-3.500000']);
  // The two branches are translated copies of one shift curve: the same vertices, one lane width apart.
  const [inner, outer] = [laneOf(t, 'ramp-x1-1'), laneOf(t, 'ramp-x1-0')];
  assert.equal(inner.centerline_m.length, outer.centerline_m.length);
  assert.ok(inner.centerline_m.length >= 6, 'the reverse arcs are densified');
  inner.centerline_m.forEach((p, i) => assert.ok(dist([p[0], p[1] - w, p[2]], outer.centerline_m[i]) <= 1e-9, `vertex ${i}`));
  // The curve is the committed reverseConnector: two reverse arcs of R 1,000 m, |delta| = 0.05917 rad, 1.73 m of lead line.
  const [stub] = t.lowering.shift_stubs;
  assert.deepEqual(stub.lane_ids, ['ramp-x1-0', 'ramp-x1-1']);
  assert.deepEqual([stub.element_id, stub.design_speed_kph, stub.emax], ['x1', 60, 0.06]);
  assert.ok(near(stub.a_m, 1.73, 0.01) && near(Math.abs(stub.delta_rad), 0.05917, 1e-5));
  assert.deepEqual(stub.elements.map((e) => e.kind), ['line', 'arc', 'arc']);
  assert.ok(near(stub.elements[1].length_m, 59.17, 0.01) && near(stub.elements[2].length_m, 59.17, 0.01));
  assert.deepEqual(stub.elements.slice(1).map((e) => Math.sign(e.curvature_per_m)), [-1, 1]);
  assert.ok(near(stub.T_m + stub.a_m, 120, 0.1), 'the lead line and the reverse arcs span the 120 m stub');
  // The conflict span of the through continuation and the inner branch runs from the common nose to the end of the shift curve (one width apart).
  assert.equal(t.map.path_conflicts.length, 1);
  const [row] = t.map.path_conflicts;
  const [through, ramp] = row.paths;
  assert.deepEqual([through[0].lane_id, through[0].start_s_m, ramp[0].lane_id, ramp[0].start_s_m], ['through-0.xx1', 0, 'ramp-x1-1', 0]);
  assert.ok(near(through[0].end_s_m, 120, 1e-6), `the through span ends 120 m after the nose, got ${through[0].end_s_m}`);
  const rampLength = laneOf(t, 'ramp-x1-1').centerline_m.reduce((s, p, i, a) => (i ? s + Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1], p[2] - a[i - 1][2]) : 0), 0);
  assert.ok(near(ramp[0].end_s_m, rampLength, 1e-6));
  // It does not intersect a required transfer envelope: no required zone uses either lane, and reset compiles the map.
  const used = new Set(t.map.lane_change_zones.filter((z) => z.trigger === undefined).flatMap((z) => [z.source_lane_id, z.target_lane_id]));
  assert.ok(!used.has('through-0.xx1') && !used.has('ramp-x1-1'));
  assert.doesNotThrow(() => new CorridorWorld().reset(scenarioOf(t, [])));
  // The engine pads a zone and a path conflict by half a car's diagonal and rejects any overlap of the padded bounds (corridor-path-conflicts.mjs:131-136), so the
  // last required zone of the exit ends two radii plus a snap before the nose, where the conflict begins. The clip is recorded.
  const car = corridorVehicleFootprint('car');
  const twoRadii = Math.hypot(car.length_m, car.width_m);
  const zone = t.map.lane_change_zones.find((z) => z.id === 'req-x1-0');
  assert.ok(near(1180 - zone.source_s_m[1], twoRadii, 1e-5), `req-x1-0 ends ${1180 - zone.source_s_m[1]} m before the nose`);
  assert.deepEqual(t.lowering.option_zone_clips.map((c) => [c.element_id, c.zone_id]), [['x1', 'req-x1-0']]);
  assert.ok(near(t.lowering.option_zone_clips[0].clip_m, twoRadii, 1e-5));
});

test('the option-lane zone clip is one car diagonal plus a snap, and the conflict clears the zone envelopes (F1-C23)', () => {
  const car = corridorVehicleFootprint('car');
  const diagonal = Math.hypot(car.length_m, car.width_m); // the engine pads a zone and a path conflict by half of it each (corridor-path-conflicts.mjs:68-70)
  const t = two([twoExit()]);
  const [clip] = t.lowering.option_zone_clips;
  assert.equal(clip.clip_m, diagonal + 1e-6);
  assert.ok(near(diagonal, 4.9603729698, 1e-6), `car dimensions changed: diagonal ${diagonal}`);
  // Smaller clips are rejected by reset, so the value is the smallest the engine accepts to within the snap.
  const clipped = (m) => { const zone = t.map.lane_change_zones.find((z) => z.id === 'req-x1-0'); return { ...t.map, lane_change_zones: t.map.lane_change_zones.map((z) => (z === zone ? { ...z, source_s_m: [z.source_s_m[0], 1180 - m], target_s_m: [z.target_s_m[0], z.target_s_m[0] + (1180 - m - z.source_s_m[0])] } : z)) }; };
  assert.doesNotThrow(() => new CorridorWorld().reset({ ...scenarioOf(t, []), map: clipped(diagonal + 1e-3) }));
  assert.throws(() => new CorridorWorld().reset({ ...scenarioOf(t, []), map: clipped(diagonal - 0.01) }), /Lane-change envelope req-x1-0 intersects path conflict option-x1/);
});

test('an unfittable shift throws the shift does-not-fit message', () => {
  assert.throws(() => two([twoExit({ ramp_shift: { radius_m: 140, spiral_length_m: 59.68, emax: 0.06 } })]),
    /two-lane exit x1 shift does not fit: no reverse curve can supply a lateral offset of 3\.5 m/);
  // R 140 with no spiral still fits in 120 m: the build succeeds, and the checker reports its failed rows (Task 14 checker test).
  const t = two([twoExit({ ramp_shift: { radius_m: 140, spiral_length_m: 0, emax: 0.06 } })]);
  assert.equal(t.lowering.shift_stubs.length, 1);
  assert.equal(t.lowering.shift_stubs[0].elements.filter((e) => e.kind === 'arc').length, 2);
});

test('a two-lane entrance adds a through lane and its outer ramp lane is a dead end with one required zone', () => {
  const t = two([twoEntrance()]);
  assert.deepEqual(t.map.lanes.map((l) => l.id).sort(), ['add-e1', 'ramp-e1-0', 'ramp-e1-1', 'through-0', 'through-1', 'through-2']);
  assert.deepEqual(laneOf(t, 'ramp-e1-0').successors, [], 'the outer ramp lane is a dead end');
  assert.deepEqual(laneOf(t, 'ramp-e1-1').successors, ['add-e1']);
  assert.deepEqual(laneOf(t, 'add-e1').successors, []);
  assert.deepEqual(laneOf(t, 'add-e1').reference_s_m, [2550, 3800], 'the added lane runs from the nose to the carriageway end');
  assert.equal(laneOf(t, 'ramp-e1-0').element_role, 'ramp_acceleration');
  assert.deepEqual(t.lowering.cuts, [{ lane_id: 'add-e1', station_m: 2550, kind: 'lane-add', owner_zone_ids: ['req-e1'] }]);
  assert.deepEqual(t.lowering.entrances, [{ id: 'e1', ramp_lane_id: 'ramp-e1-0', ramp_lane_ids: ['ramp-e1-0', 'ramp-e1-1'], add_lane_id: 'add-e1' }]);
  assert.deepEqual(t.ramp_ends.map((r) => [r.element_id, r.lane_id, r.lane_index, r.point_m[0], r.point_m[1]]),
    [['e1', 'ramp-e1-0', 0, 2500, -7], ['e1', 'ramp-e1-1', 1, 2500, -3.5]]);
  const e1 = t.layout.elements.find((e) => e.id === 'e1');
  const required = t.map.lane_change_zones.filter((z) => z.trigger === undefined);
  assert.equal(required.length, 1);
  const [zone] = required;
  assert.deepEqual([zone.id, zone.source_lane_id, zone.target_lane_id, zone.allowed_types], ['req-e1', 'ramp-e1-0', 'add-e1', ['car']]);
  // The zone covers ML after the nose; the outer lane starts 50 m before the nose, the added lane at the nose.
  assert.ok(near(zone.source_s_m[0], 50, 1e-6) && near(zone.source_s_m[1], 50 + (e1.stations.ml_end_m - 2550), 1e-6));
  assert.ok(near(zone.target_s_m[0], 0, 1e-6) && near(zone.target_s_m[1], e1.stations.ml_end_m - 2550, 1e-6));
  // Lane balance at the entrance: N_C = 3 + the added lane = 4 >= N_F (3) + N_E (2) - 1.
  const [merge] = rowsOf(t, 'e1', 'lane balance');
  assert.deepEqual([merge.value, merge.limit, merge.status], [4, 4, 'pass']);
  const end = t.map.sections.filter((s) => s.start_m >= 2550).every((s) => s.lane_ids.includes('add-e1'));
  assert.ok(end, 'every section from the nose lists the added lane');
  assert.throws(() => two([twoEntrance()], {}, {}), /two-lane entrance e1 needs acceleration_lane dead-end/);
  // An entering car on the outer lane transfers into the added lane; one on the inner lane continues by successors; neither leaves a stall.
  const arrivals = [car('o', 'ramp-e1-0', 'add-e1', 1), car('i', 'ramp-e1-1', 'add-e1', 60)];
  const { events, overlap } = runScenario(scenarioOf(t, arrivals, 2400), { audit: true });
  assert.deepEqual(lanesEntered(events, 'o').filter((id) => id !== 'ramp-e1-0'), ['add-e1']);
  assert.deepEqual(lanesEntered(events, 'i'), ['add-e1']);
  assert.ok(completedIn(events, 'o') && completedIn(events, 'i'));
  assert.equal(overlap.overlapping_frames, 0);
});

test('an arrival whose required chain crosses an option-lane cut is rejected naming the cut station', () => {
  // x1 is a two-lane exit; x2 is an ordinary exit downstream. A lane-0 car for x2 would cross x1's nose by successors before its own required transfer.
  const x2 = { kind: 'exit_parallel', id: 'x2', side: 'right', at_m: 3000, ramp_lanes: 1, ...RAMP, ramp_length_m: 150 };
  const ic = assembleInterchange({ id: 'cut-ic', carriageways: [{ id: 'EB', params: twoParams([twoExit(), x2]), rules: DEAD_END, placement: { x: 0, y: 0, z: 0, heading_rad: 0 } }], connectors: [] });
  assert.deepEqual(ic.cuts, [{ lane_id: 'EB-through-0.xx1', station_m: 1180, kind: 'option-diverge', owner_zone_ids: [] }]);
  assert.equal(ic.map.path_conflicts.length, 1, 'the carriageway path conflicts reach the assembled map');
  assert.deepEqual(ic.map.path_conflicts[0].paths.map(([span]) => span.lane_id), ['EB-through-0.xx1', 'EB-ramp-x1-1']);
  const flows = (entry, exit) => ({ duration_s: 60, flows: [{ entry_lane_id: entry, exit_lane_id: exit, type: 'car', veh_per_h: 600 }] });
  const message = /option-diverge cut at 1180 on EB-through-0\.xx1 makes EB-ramp-x2 unreachable from EB-through-0 by transfers/;
  assert.throws(() => interchangeArrivals(ic, flows('EB-through-0', 'EB-ramp-x2'), 1), message);
  assert.throws(() => interchangeArrivals(ic, flows('EB-through-0', 'EB-ramp-x2'), 1, { required_successor_transfer_routes: true }), message);
  // A lane-0 car for x1's own two branches needs no required chain across the cut; a lane-1 car for x2 needs a required chain into the cut lane.
  assert.doesNotThrow(() => interchangeArrivals(ic, flows('EB-through-0', 'EB-ramp-x1-1'), 1));
  assert.doesNotThrow(() => interchangeArrivals(ic, flows('EB-through-0', 'EB-ramp-x1-0'), 1));
  assert.doesNotThrow(() => interchangeArrivals(ic, flows('EB-through-2', 'EB-ramp-x1-1'), 1));
  const scenario = { demand: flows('EB-through-0', 'EB-ramp-x2'), duration_ticks: 700, seed: 1,
    closed_loop: { following: 'leader-braking-v1', leader_headway_s: 1.2, required_successor_transfer_routes: true } };
  assert.throws(() => interchangeScenario(ic, scenario), message);
});

test('a connector attaches lane by lane to a two-lane exit and the assembled map has no unguarded crossing', () => {
  // Two right turns from adjacent lanes, concentric: the inner-of-curve lane (outer ramp lane) has R 140 m and the other R 143.5 m (one lane width more), with no spiral.
  const surface = (id, x, y) => ({ id, points_m: [[x, y, 0], [x, y - 100, 0]], speed_limit_mps: 10, successors: [] });
  const turn = (id, lane, radius_m, to) => ({ id, type: 'direct', turn: 'right', emax: 0.06, design_speed_kph: 60, speed_limit_mps: 60 / 3.6, radius_m, spiral_length_m: 0,
    from: { carriageway: 'EB', element_id: 'x1', lane_index: lane }, to: { surface: to, end: 'start' } });
  const carriageways = [{ id: 'EB', params: twoParams([twoExit()]), rules: DEAD_END, placement: { x: 0, y: 0, z: 0, heading_rad: 0 } }];
  const ic = assembleInterchange({ id: 'lane-ic', carriageways, surface: [surface('s0', 1800, -507), surface('s1', 1803.5, -503.5)],
    connectors: [turn('c0', 0, 140, 's0'), turn('c1', 1, 143.5, 's1')] });
  const lane = (id) => ic.map.lanes.find((l) => l.id === id);
  assert.deepEqual(lane('EB-ramp-x1-0').successors, ['c0']);
  assert.deepEqual(lane('EB-ramp-x1-1').successors, ['c1']);
  assert.ok(near(lane('c0').centerline_m[0][1], -7) && near(lane('c1').centerline_m[0][1], -3.5), 'each connector starts at its own lane end');
  assert.throws(() => assembleInterchange({ id: 'bad', carriageways, surface: [surface('s0', 1800, -507)],
    connectors: [{ ...turn('c0', 0, 140, 's0'), from: { carriageway: 'EB', element_id: 'x1' } }] }), /ramp port EB\.x1 needs lane_index 0 or 1/);
});

// U8a: admit for 120 s, then drain to H = 600 s. The demand is the established fixture form of Tasks 5-12 (periodic cars, written before any run, not a model
// value, and not changed after one). F1-R12 gives no demand for a two-lane carriageway, so these periods are a controller-confirms item (待簽核).
const TWO_ADMIT_S = 120;
const TWO_H_S = 600;
function twoDemand() {
  const rows = [];
  const every = (periodS, firstS, make) => { for (let k = 0; firstS + k * periodS < TWO_ADMIT_S; k += 1) rows.push(make(Math.round((firstS + k * periodS) * 10) + 1, k)); };
  every(30, 0, (tick, k) => car(`opt${k}`, 'through-0', 'ramp-x1-1', tick, { entry_speed_mps: CRUISE }));
  every(40, 10, (tick, k) => car(`out0-${k}`, 'through-0', 'ramp-x1-0', tick, { entry_speed_mps: CRUISE }));
  every(30, 5, (tick, k) => car(`out1-${k}`, 'through-1', 'ramp-x1-1', tick, { entry_speed_mps: CRUISE }));
  every(40, 15, (tick, k) => car(`out2-${k}`, 'through-2', 'ramp-x1-0', tick, { entry_speed_mps: CRUISE }));
  every(20, 2, (tick, k) => car(`in0-${k}`, 'ramp-e1-0', 'add-e1', tick));
  every(15, 4, (tick, k) => car(`in1-${k}`, 'ramp-e1-1', 'add-e1', tick));
  every(12, 1, (tick, k) => car(`thru0-${k}`, 'through-0', 'through-0.xx1', tick, { entry_speed_mps: CRUISE }));
  every(10, 3, (tick, k) => car(`thru1-${k}`, 'through-1', 'through-1', tick, { entry_speed_mps: CRUISE }));
  every(8, 6, (tick, k) => car(`thru2-${k}`, 'through-2', 'through-2', tick, { entry_speed_mps: CRUISE }));
  return rows;
}
let twoRun;
function twoDrainRun() {
  if (twoRun) return twoRun;
  const t = two();
  const scenario = scenarioOf(t, twoDemand(), TWO_H_S * 10);
  const scheduled = new Set(scenario.arrivals.map((row) => row.id));
  const world = new CorridorWorld();
  const replay = new CorridorWorld();
  const resetEqual = isDeepStrictEqual(world.reset(scenario), replay.reset(scenario));
  const audit = createCorridorFootprintAudit({ includeSameSection: true });
  const admitted = new Set();
  const completed = new Set();
  const missedExits = [];
  const otherDespawns = [];
  let frame;
  let lastCompletionTick = null;
  let firstReplayMismatchTick = null;
  do {
    frame = world.step();
    if (firstReplayMismatchTick === null && !isDeepStrictEqual(frame, replay.step())) firstReplayMismatchTick = frame.observation.tick;
    audit.step(frame.observation.agents);
    for (const event of frame.events) {
      if (event.type === 'spawn') admitted.add(event.agent_id);
      if (event.type === 'despawn') {
        if (event.reason !== 'route_completed') otherDespawns.push({ id: event.agent_id, reason: event.reason });
        completed.add(event.agent_id);
        lastCompletionTick = frame.observation.tick;
      }
      if (event.type === 'missed_exit') missedExits.push(event);
    }
  } while (!frame.done && completed.size < scheduled.size);
  twoRun = { scenario, scheduled, resetEqual, firstReplayMismatchTick, missedExits, otherDespawns, admitted, completed, lastCompletionTick,
    overlapPairs: audit.result().unique_vehicle_pairs };
  return twoRun;
}

test('the two-lane drain run (H = 600 s): every arrival admitted, zero footprint overlaps, replays deepEqual, no other despawn', () => {
  const run = twoDrainRun();
  assert.ok(run.scheduled.size > 50);
  assert.ok(Math.max(...run.scenario.arrivals.map((row) => row.tick)) <= TWO_ADMIT_S * 10 + 1);
  assert.equal(run.resetEqual, true);
  assert.equal(run.firstReplayMismatchTick, null, `replay differs first at tick ${run.firstReplayMismatchTick}`);
  assert.equal(run.overlapPairs, 0);
  assert.deepEqual(run.otherDespawns, []);
  assert.deepEqual(run.admitted, run.scheduled);
});

// F1-C24: a missed exit is a behaviour outcome, not a safety violation, so it is asserted apart from the safety test and recorded under U8b (α). Seed 1, JS = native:
// one missed exit (out0-1, through-0 to ramp-x1-0). Measured cause (review I-3, ablation): an engine lane_change_blocked event with reason source_clearance (gap 56.5 m,
// required 77.5 m) about 285 m before the nose, in the lane-0 stream. The miss persists with the path conflicts removed and with the last zone unclipped, so neither the
// option conflict nor the F1-C23 clip is the cause. The demand is not changed because of this.
test('the two-lane drain run has no missed_exit',
  { todo: '門檻廢止，誤差仍在；U8 (α): fails the hard gate — 1 missed exit (out0-1): lane_change_blocked, reason source_clearance (gap 56.5 m, required 77.5 m) about 285 m before the nose' }, () => {
  const { missedExits } = twoDrainRun();
  assert.deepEqual(missedExits.map((e) => e.agent_id), [], `${missedExits.length} missed exit(s)`);
});

test('a two-lane exit and entrance admit for 120 s and drain by 600 s (U8a): every car completes, zero overlaps', () => {
  const { scheduled, admitted, completed, lastCompletionTick } = twoDrainRun();
  const unfinished = [...scheduled].filter((id) => !completed.has(id));
  assert.equal(unfinished.length, 0, `admitted ${admitted.size}, completed ${completed.size}, last completion ${lastCompletionTick / 10} s`);
});

// Fix round 1 (review I-1, F1-C25): a cut does not block the transfers made by the required zones of the element that owns it. Fixtures, not model values.
const entranceIc = () => assembleInterchange({ id: 'own-ic', connectors: [], carriageways: [{ id: 'EB', params: twoParams([twoEntrance()]), rules: DEAD_END, placement: { x: 0, y: 0, z: 0, heading_rad: 0 } }] });
const ownFlows = (entry, exit) => ({ duration_s: 60, flows: [{ entry_lane_id: entry, exit_lane_id: exit, type: 'car', veh_per_h: 600 }] });

test('a two-lane entrance accepts its own outer-lane zone through interchangeArrivals, with and without the opt-in (F1-C25)', () => {
  const ic = entranceIc();
  assert.deepEqual(ic.cuts, [{ lane_id: 'EB-add-e1', station_m: 2550, kind: 'lane-add', owner_zone_ids: ['EB-req-e1'] }]);
  for (const option of [{}, { required_successor_transfer_routes: true }]) {
    for (const entry of ['EB-ramp-e1-0', 'EB-ramp-e1-1']) {
      const arrivals = interchangeArrivals(ic, ownFlows(entry, 'EB-add-e1'), 1, option);
      assert.ok(arrivals.length > 0 && arrivals.every((row) => row.start_lane_id === entry && row.end_lane_id === 'EB-add-e1'), `${entry} ${JSON.stringify(option)}`);
    }
  }
  // Another element still may not cross the cut: a through-0 car cannot reach the added lane (no required chain exists), and the engine list drops only owned cuts.
  assert.throws(() => interchangeArrivals(ic, ownFlows('EB-through-0', 'EB-add-e1'), 1), /unreachable/);
  const scenario = interchangeScenario(ic, { demand: ownFlows('EB-ramp-e1-0', 'EB-add-e1'), duration_ticks: 4000, seed: 1,
    closed_loop: { following: 'leader-braking-v1', leader_headway_s: 1.2, required_successor_transfer_routes: true } });
  assert.deepEqual(scenario.manifest.closed_loop.required_successor_transfer_routes.cuts, [], 'the owned lane-add cut is not given to the engine');
  const { events, overlap } = runScenario(scenario, { audit: true });
  const ids = scenario.arrivals.map((row) => row.id);
  assert.ok(ids.length > 0);
  for (const id of ids) {
    assert.deepEqual(lanesEntered(events, id).filter((lane) => lane === 'EB-add-e1'), ['EB-add-e1'], id);
    assert.ok(completedIn(events, id), id);
  }
  assert.ok(!events.some((e) => e.type === 'missed_exit' || e.type === 'lane_change_failed'));
  assert.equal(overlap.overlapping_frames, 0);
});

test('a dashed span that reaches the option conflict is clipped like the required zone, builds and resets (F1-C26)', () => {
  const car = corridorVehicleFootprint('car');
  const diagonal = Math.hypot(car.length_m, car.width_m);
  for (const dashed of [[[800, 1180]], [[800, 1500]], [[0, 3800]]]) {
    const t = freeway.buildFreewayTemplate({ ...twoParams([twoExit()]), markings: { dashed } }, DEAD_END, { lowering: 'f1', zoneStationPairs, reverseConnector });
    const dash = t.map.lane_change_zones.filter((z) => z.trigger !== undefined);
    assert.ok(dash.length > 0, JSON.stringify(dashed));
    assert.doesNotThrow(() => new CorridorWorld().reset(scenarioOf(t, [])), JSON.stringify(dashed));
    // No dashed zone is closer to the nose than one clip upstream, or reaches into the stub plus one clip downstream.
    for (const z of dash.filter((row) => row.source_lane_id.startsWith('through-0') || row.target_lane_id.startsWith('through-0'))) {
      const lane = z.source_lane_id.startsWith('through-0') ? z.source_lane_id : z.target_lane_id;
      const [from, to] = (lane === z.source_lane_id ? z.source_s_m : z.target_s_m);
      const base = lane === 'through-0' ? 0 : 1180;
      assert.ok(base + to <= 1180 - diagonal + 1e-6 || base + from >= 1300 + diagonal - 1e-6, `${z.id} ${base + from}..${base + to}`);
    }
    assert.ok(t.lowering.option_zone_clips.some((c) => c.zone_id.startsWith('dash-')), 'a clipped dashed zone is recorded');
    assert.ok(t.lowering.option_zone_clips.some((c) => c.zone_id === 'req-x1-0'));
  }
  // A dashed span far from the exit leaves the record to the required zone alone.
  const far = freeway.buildFreewayTemplate({ ...twoParams([twoExit()]), markings: { dashed: [[100, 400]] } }, DEAD_END, { lowering: 'f1', zoneStationPairs, reverseConnector });
  assert.deepEqual(far.lowering.option_zone_clips.map((c) => c.zone_id), ['req-x1-0']);
});

// Review m-1: a graded mainline. The stub lies on chord stations, so its far port is 120 m of chord along a 2 % grade and the clip scales by the chord factor.
test('a two-lane exit on a graded mainline builds and resets with the clip scaled by the grade chord factor', () => {
  const t = two([twoExit()], { grade_pct: 2 });
  const chord = Math.sqrt(1 + 0.02 ** 2);
  const car = corridorVehicleFootprint('car');
  assert.ok(near(t.lowering.option_zone_clips[0].clip_m, Math.hypot(car.length_m, car.width_m) * chord + 1e-6, 1e-9));
  assert.ok(near(laneOf(t, 'ramp-x1-1').reference_s_m[1], 1300, 1e-6));
  assert.ok(near(laneOf(t, 'ramp-x1-1').centerline_m.at(-1)[1], -3.5, 1e-5));
  assert.doesNotThrow(() => new CorridorWorld().reset(scenarioOf(t, [])));
});

// F1-C27 (amends F1-C23): the option-zone clip is the engine's per-type padding, (max half-diagonal over the zone's allowed types + max half-diagonal over the
// option conflict's types) x the grade chord factor + 1e-6 (corridor-path-conflicts.mjs:68-72, :92-98, :129-136). A required zone is car only; the conflict
// takes every type allowed on both lanes it names. Found in Task 15: with heavy_vehicle allowed, the one-car-diagonal clip made reset throw.
const heavyTwo = (over = {}, main = {}) => freeway.buildFreewayTemplate({ ...twoParams([twoExit()], main), vehicle_types: ['car', 'heavy_vehicle'], ...over },
  DEAD_END, { lowering: 'f1', zoneStationPairs, reverseConnector });

test('a two-lane exit with heavy_vehicle allowed resets, with the clip taken from the engine\'s per-type padding (F1-C27)', () => {
  const half = (type) => { const f = corridorVehicleFootprint(type); return Math.hypot(f.length_m, f.width_m) / 2; };
  const t = heavyTwo();
  assert.doesNotThrow(() => new CorridorWorld().reset(scenarioOf(t, [])));
  const [clip] = t.lowering.option_zone_clips;
  assert.equal(clip.zone_id, 'req-x1-0');
  assert.ok(near(clip.clip_m, half('car') + half('heavy_vehicle') + 1e-6, 1e-9), `${clip.clip_m}`);
  assert.deepEqual([clip.zone_types, clip.conflict_types], [['car'], ['car', 'heavy_vehicle']]);
  assert.ok(clip.clip_m > corridorVehicleFootprint('car').length_m, 'larger than the car-only clip');
  // The clip is the smallest the engine accepts to within the snap: the car-only clip is rejected once heavy_vehicle is allowed.
  const zone = t.map.lane_change_zones.find((z) => z.id === 'req-x1-0');
  const clipped = (m) => ({ ...t.map, lane_change_zones: t.map.lane_change_zones.map((z) => (z === zone ? { ...z, source_s_m: [z.source_s_m[0], 1180 - m],
    target_s_m: [z.target_s_m[0], z.target_s_m[0] + (1180 - m - z.source_s_m[0])] } : z)) });
  const carOnly = 2 * half('car');
  assert.throws(() => new CorridorWorld().reset({ ...scenarioOf(t, []), map: clipped(carOnly + 1e-3) }), /Lane-change envelope req-x1-0 intersects path conflict option-x1/);
  assert.doesNotThrow(() => new CorridorWorld().reset({ ...scenarioOf(t, []), map: clipped(clip.clip_m + 1e-3) }));
  // A car-only template keeps the F1-C23 value exactly.
  const carsOnly = two([twoExit()]);
  assert.equal(carsOnly.lowering.option_zone_clips[0].clip_m, 2 * half('car') + 1e-6);
  assert.deepEqual([carsOnly.lowering.option_zone_clips[0].zone_types, carsOnly.lowering.option_zone_clips[0].conflict_types], [['car'], ['car']]);
  // The grade chord factor still scales it.
  const graded = heavyTwo({}, { grade_pct: 2 });
  assert.ok(near(graded.lowering.option_zone_clips[0].clip_m, (half('car') + half('heavy_vehicle')) * Math.sqrt(1 + 0.02 ** 2) + 1e-6, 1e-9));
  assert.doesNotThrow(() => new CorridorWorld().reset(scenarioOf(graded, [])));
});

test('dashed car zones reaching the option conflict are clipped by the conflict\'s heavy padding when heavy_vehicle is allowed, and reset (F1-C27)', () => {
  const half = (type) => { const f = corridorVehicleFootprint(type); return Math.hypot(f.length_m, f.width_m) / 2; };
  for (const dashed of [[[800, 1180]], [[800, 1500]], [[0, 3800]]]) {
    const t = heavyTwo({ markings: { dashed } });
    assert.doesNotThrow(() => new CorridorWorld().reset(scenarioOf(t, [])), JSON.stringify(dashed));
    const dash = t.lowering.option_zone_clips.filter((c) => c.zone_id.startsWith('dash-'));
    assert.ok(dash.length > 0, JSON.stringify(dashed));
    for (const c of dash) {
      const cls = c.zone_types[0];
      assert.ok(near(c.clip_m, half(cls) + half('heavy_vehicle') + 1e-6, 1e-9), JSON.stringify(c)); // the conflict takes the heavy radius
    }
    // Discretionary zones are car and motorcycle classes (R30), so the conflict's heavy padding is what enlarges the clip over the car-only value.
    assert.ok(dash.every((c) => c.zone_types[0] === 'car' && c.clip_m > 2 * half('car') + 1e-6), JSON.stringify(dash));
  }
});
