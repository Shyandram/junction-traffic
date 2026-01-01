// v0.4 Task 1. The interchange arrivals no longer call the JS planner unless the caller asks for "js-precheck".
// Geometry inputs are test fixtures, not model values (same shape as freeway-interchange.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { assembleInterchange, interchangeArrivals, interchangeScenario } from './freeway-interchange.mjs';
import { INTERCHANGE_TYPES, buildInterchangeSpec, loadInterchangeFixture } from './freeway-interchange-templates.mjs';

const mainline = { design_speed_kph: 100, lanes: 2, length_m: 2000, road_kind: 'freeway', setting: 'rural', speed_limit_mps: 100 / 3.6 };
const carriageway = (id, x, y, z, elements) => ({
  id, placement: { x, y, z, heading_rad: 0 },
  params: { mainline, elements, vehicle_types: ['car', 'heavy_vehicle'] },
  rules: { acceleration_lane: 'dead-end' }
});
const ramp = (kind, id, at_m) => ({
  kind, id, at_m, side: 'right', ramp_lanes: 1, ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150
});
const interchange = () => ({
  id: 'fixture',
  carriageways: [carriageway('EB', 0, 0, 0, [ramp('exit_parallel', 'x1', 1500)]),
    carriageway('WB', 2200, 40, 0, [ramp('entrance_parallel', 'e1', 300)])],
  connectors: [{
    id: 'ramp-link', type: 'direct', turn: 'reverse', design_speed_kph: 60, emax: 0.06, speed_limit_mps: 60 / 3.6,
    spiral_length_m: 30, from: { carriageway: 'EB', element_id: 'x1' }, to: { carriageway: 'WB', element_id: 'e1' }
  }]
});
const closed_loop = { following: 'leader-braking-v1', leader_headway_s: 1 };
// The trip to WB's end needs a required transfer after a successor lane (the case the JS planner used to check).
const demand = { duration_s: 20,
  flows: [{ entry_lane_id: 'EB-through-1', exit_lane_id: 'WB-through-0', type: 'car', veh_per_h: 180 }] };

// A spy with the planner's signature; it plans nothing, so a call is visible and a result is never used.
const spyPlanner = () => {
  const calls = [];
  const planner = (scenario) => {
    calls.push(scenario);
    return new Map(scenario.arrivals.map(({ id }) => [id, { lane_ids: ['EB-through-1'], required_lane_change_zone_ids: [] }]));
  };
  return { calls, planner };
};

test('v04 interchangeArrivals skips the JS planner unless js-precheck is set', () => {
  const ic = assembleInterchange(interchange());
  for (const option of [undefined, false, true]) {
    const { calls, planner } = spyPlanner();
    const run = () => interchangeArrivals(ic, demand, 1, { required_successor_transfer_routes: option, planner });
    if (option === true) assert.ok(run().every(({ desired_mps }) => desired_mps === 100 / 3.6));
    else assert.throws(run, /requires a lane change after successor lanes/); // the option off keeps its F1 message
    assert.equal(calls.length, 0, `option ${option}: the planner is not called`);
  }
  const { calls, planner } = spyPlanner();
  interchangeArrivals(ic, demand, 1, { required_successor_transfer_routes: 'js-precheck', planner });
  assert.equal(calls.length, 1, 'js-precheck calls the planner once');
  assert.deepEqual(calls[0].manifest.closed_loop.required_successor_transfer_routes, { cuts: ic.cuts });
});

test('v04 key true plans a successor transfer without the JS planner and emits { cuts }', () => {
  const ic = assembleInterchange(interchange());
  const arrivals = interchangeArrivals(ic, demand, 1, { required_successor_transfer_routes: true });
  assert.ok(arrivals.length > 0);
  assert.ok(arrivals.every((arrival) => arrival.end_lane_id === 'WB-through-0' && arrival.desired_mps === 100 / 3.6));
  assert.throws(() => interchangeArrivals(ic, demand, 1), /requires a lane change after successor lanes/);
  const scenario = interchangeScenario(ic, { demand, seed: 1, duration_ticks: 3000,
    closed_loop: { ...closed_loop, required_successor_transfer_routes: true } });
  assert.deepEqual(scenario.manifest.closed_loop.required_successor_transfer_routes, { cuts: ic.cuts });
  const scenarioJs = interchangeScenario(ic, { demand, seed: 1, duration_ticks: 3000, planner: spyPlanner().planner,
    closed_loop: { ...closed_loop, required_successor_transfer_routes: 'js-precheck' } });
  assert.deepEqual(scenarioJs.manifest.closed_loop.required_successor_transfer_routes, { cuts: ic.cuts });
  assert.deepEqual(scenarioJs.arrivals, scenario.arrivals);
});

test('v04 js-precheck without a planner names the missing export instead of a TypeError', async () => {
  const corridor = await import('./corridor-world.mjs');
  if (typeof corridor.planCorridorArrivals === 'function') return; // an engine that has it needs no message
  const ic = assembleInterchange(interchange());
  assert.throws(() => interchangeArrivals(ic, demand, 1, { required_successor_transfer_routes: 'js-precheck' }),
    /js-precheck needs planCorridorArrivals from research\/corridor-world\.mjs/);
});

// The engine-free part of the F1 "every OD plans with the option" tests (their engine reset moved to research/legacy-js/).
for (const type of INTERCHANGE_TYPES) {
  test(`v04 every ${type} OD plans without the JS planner and the scenario carries { cuts }`, () => {
    const { params, rules, demand: fixtureDemand } = loadInterchangeFixture(type);
    const ic = assembleInterchange(buildInterchangeSpec(type, { ...params, rules }));
    for (const [index, flow] of fixtureDemand.flows.entries()) {
      const arrivals = interchangeArrivals(ic, { ...fixtureDemand, flows: [flow] }, 1, { required_successor_transfer_routes: true });
      assert.ok(arrivals.length > 0, `flow ${index} ${flow.entry_lane_id} -> ${flow.exit_lane_id}`);
      assert.ok(arrivals.every((row) => row.start_lane_id === flow.entry_lane_id && row.end_lane_id === flow.exit_lane_id));
    }
    const scenario = interchangeScenario(ic, { demand: fixtureDemand, duration_ticks: 6000, seed: 1,
      closed_loop: { ...closed_loop, required_successor_transfer_routes: true } });
    assert.deepEqual(new Set(scenario.arrivals.map((row) => row.id.split('-')[0])), new Set(fixtureDemand.flows.map((_, index) => `f${index}`)));
    // The engine cuts are the assembled cuts minus those whose every required zone is the cut's own (F1-C25).
    const { cuts } = scenario.manifest.closed_loop.required_successor_transfer_routes;
    assert.ok(Array.isArray(cuts) && cuts.every((cut) => ic.cuts.some((own) => isDeepStrictEqual(own, cut))));
  });
}
