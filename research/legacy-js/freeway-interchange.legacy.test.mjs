// v0.4 T1: legacy JS-engine tests moved unchanged from research/freeway-interchange.test.mjs (import paths ../ only).
// They assert JS-engine run results or the dropped required-successor transfer planner; excluded from gates (research/*.test.mjs does not reach this folder).
// Reasons are listed in docs/superpowers/research/2026-12-08-v04-f1-import-failures.md.
// G12 F1 Task 3. Geometry inputs here are test fixtures, not model values.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CHORD_TOLERANCE_M, densifyAlignment } from '../freeway-geometry.mjs';
import { connectorDefaults, filletConnector, reverseConnector } from '../freeway-interchange.mjs';

const pose = (x, y, heading_rad = 0) => ({ x, y, z: 0, heading_rad });
const lengthOf = (elements) => elements.reduce((length, element) => length + element.length_m, 0);
const assertClose = (actual, expected, tolerance = 1e-9) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} ≠ ${expected} (±${tolerance})`);
};
const assertCloses = (start, end, elements) => {
  const last = densifyAlignment(start, elements).centerline_m.at(-1);
  assert.ok(Math.hypot(last[0] - end.x, last[1] - end.y) <= CHORD_TOLERANCE_M);
};

const mainline = { design_speed_kph: 100, lanes: 2, length_m: 2000, road_kind: 'freeway', setting: 'rural', speed_limit_mps: 100 / 3.6 };
const carriageway = (id, x, y, z, elements, heading_rad = 0) => ({
  id, placement: { x, y, z, heading_rad },
  params: { mainline, elements, vehicle_types: ['car', 'heavy_vehicle'] },
  rules: { acceleration_lane: 'dead-end' }
});
const ramp = (kind, id, at_m) => ({
  kind, id, at_m, side: 'right', ramp_lanes: 1, ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150
});
const connector = {
  id: 'ramp-link', type: 'direct', turn: 'reverse', design_speed_kph: 60, emax: 0.06, speed_limit_mps: 60 / 3.6,
  spiral_length_m: 30, // match the isolated 40 m reverse-curve fixture
  from: { carriageway: 'EB', element_id: 'x1' }, to: { carriageway: 'WB', element_id: 'e1' }
};
const interchange = () => ({
  id: 'fixture',
  carriageways: [carriageway('EB', 0, 0, 0, [ramp('exit_parallel', 'x1', 1500)]),
    carriageway('WB', 2200, 40, 0, [ramp('entrance_parallel', 'e1', 300)])],
  connectors: [connector]
});
const surface = (id, points_m) => ({ id, points_m, design_speed_kph: 60, speed_limit_mps: 10, successors: [] });
const crossingInterchange = (absoluteHeight, beforeCrossing = undefined) => ({
  id: 'crossing-fixture',
  carriageways: [carriageway('EB', 200, 100, 0, [])],
  connectors: [{
    ...connector, from: { surface: 'south', lane_id: 'south', end: 'end' },
    to: { surface: 'north', lane_id: 'north', end: 'start' },
    ...(beforeCrossing === undefined ? {} : { z_control: [[0, 0], [0.4, beforeCrossing], [1, absoluteHeight]] })
  }],
  surface: [
    surface('south', [[-100, 0, 0], [0, 0, 0]]),
    surface('north', [[100, 0, absoluteHeight], [200, 0, absoluteHeight]]),
    surface('crossing', [[50, -50, 0], [50, 50, 0]])
  ]
});
const closed_loop = { following: 'leader-braking-v1', leader_headway_s: 1 }; // fixture
const demand = { duration_s: 20,
  flows: [{ entry_lane_id: 'EB-through-1', exit_lane_id: 'WB-ramp-e1', type: 'car', veh_per_h: 180 }] };

test('an exit-to-entrance trip across the connector completes', async () => {
  // Task 4b (U6 a): the trip ends on WB's mainline through the dead-end acceleration lane's required transfer.
  const { assembleInterchange, interchangeScenario } = await import('../freeway-interchange.mjs');
  const { CorridorWorld } = await import('../corridor-world.mjs');
  const { createCorridorFootprintAudit } = await import('../corridor-footprint-audit.mjs');
  const result = assembleInterchange(interchange());
  const full = { ...demand, flows: [{ ...demand.flows[0], exit_lane_id: 'WB-through-0' }] };
  const options = { demand: full, seed: 1, duration_ticks: 3000,
    closed_loop: { ...closed_loop, required_successor_transfer_routes: true } };
  const scenario = interchangeScenario(result, options);
  assert.ok(scenario.arrivals.length > 0);
  assert.deepEqual(scenario.manifest.closed_loop.required_successor_transfer_routes, { cuts: result.cuts });
  const run = () => {
    const world = new CorridorWorld();
    const audit = createCorridorFootprintAudit();
    world.reset(scenario);
    const events = [];
    const lastSeen = {};
    let frame;
    do {
      frame = world.step();
      audit.step(frame.observation.agents);
      for (const agent of frame.observation.agents) lastSeen[agent.id] = { lane_id: agent.lane_id, s_m: agent.s_m };
      events.push(...frame.events);
    } while (!frame.done);
    return { events, lastSeen, overlaps: audit.result().unique_vehicle_pairs };
  };
  const first = run();
  assert.deepEqual(first, run());
  // Each car is last seen on WB-through-0 within one tick of travel of WB's end.
  const { engineStations } = await import('../freeway-geometry.mjs');
  const wbEnd = engineStations(result.map.lanes.find((lane) => lane.id === 'WB-through-0').centerline_m).at(-1);
  for (const arrival of scenario.arrivals) {
    const seen = first.lastSeen[arrival.id];
    assert.equal(seen.lane_id, 'WB-through-0');
    assert.ok(seen.s_m > wbEnd - arrival.desired_mps * 0.1 && seen.s_m <= wbEnd, `${arrival.id} last seen at ${seen.s_m} of ${wbEnd}`);
  }
  assert.equal(first.overlaps, 0);
  assert.ok(first.events.some((event) => event.type === 'lane_enter' && event.lane_id === 'ramp-link'));
  assert.ok(first.events.some((event) => event.type === 'lane_change_end' && event.source_lane_id === 'WB-ramp-e1' &&
    event.target_lane_id === 'WB-through-0'));
  assert.equal(first.events.filter((event) => event.type === 'despawn' && event.reason === 'route_completed').length,
    scenario.arrivals.length);
  assert.ok(!first.events.some((event) => event.type === 'missed_exit'));
});

// G12 F1 Task 7: ramp junctions (F1-R8). The geometry below is a test fixture, not a model value.
const flatRoad = (id, points_m) => ({ id, points_m, design_speed_kph: 60, speed_limit_mps: 10, successors: [] });
const junctionConnector = (id, from, to, turn, extra = {}) => ({
  id, type: 'direct', design_speed_kph: 60, emax: 0.06, speed_limit_mps: 60 / 3.6, from, to, turn, ...extra
});
// A stem heading north to (0, 0) splits into two 90° fillets of R 140 with no spirals: one to the west, one to the east.
const divergeFixture = () => ({
  id: 'diverge-fixture',
  carriageways: [carriageway('EB', 0, -1000, 0, [])],
  surface: [flatRoad('stem', [[0, -100, 0], [0, 0, 0]]), flatRoad('west', [[-200, 200, 0], [-300, 200, 0]]),
    flatRoad('east', [[200, 200, 0], [300, 200, 0]])],
  junctions: [{ id: 'D', kind: 'diverge', lane: 'stem', branches: ['br-left', 'br-right'] }],
  connectors: [
    junctionConnector('br-left', { junction: 'D' }, { surface: 'west', end: 'start' }, 'left', { radius_m: 140, spiral_length_m: 0 }),
    junctionConnector('br-right', { junction: 'D' }, { surface: 'east', end: 'start' }, 'right', { radius_m: 140, spiral_length_m: 0 })
  ]
});
// Two connectors merge into the surface lane `joined` (from x = 900, heading east), which feeds EB's dead-end entrance e1.
const mergeFixture = () => ({
  id: 'merge-fixture',
  carriageways: [carriageway('EB', 0, 0, 0, [ramp('entrance_parallel', 'e1', 1500)])],
  surface: [flatRoad('a-in', [[500, -63.5, 0], [600, -63.5, 0]]), flatRoad('b-in', [[500, -30, 0], [600, -30, 0]]),
    flatRoad('joined', [[900, -60, 0], [1000, -60, 0]])],
  junctions: [{ id: 'M', kind: 'merge', lane: 'joined', branches: ['cw', 'cs'] }],
  connectors: [
    junctionConnector('cw', { surface: 'a-in', end: 'end' }, { junction: 'M' }, 'reverse', { spiral_length_m: 30 }),
    junctionConnector('cs', { surface: 'b-in', end: 'end' }, { junction: 'M' }, 'reverse', { spiral_length_m: 30 }),
    junctionConnector('cj', { surface: 'joined', end: 'end' }, { carriageway: 'EB', element_id: 'e1' }, 'reverse', { spiral_length_m: 30 })
  ]
});

test('an arrival needing a required chain across a ramp merge is rejected naming the end-merge cut', async () => {
  const { assembleInterchange, interchangeArrivals, interchangeScenario } = await import('../freeway-interchange.mjs');
  const { CorridorWorld } = await import('../corridor-world.mjs');
  const result = assembleInterchange(mergeFixture());
  // a-in reaches EB-through-0 only by crossing the merge into `joined` and then transferring from the dead-end entrance lane.
  const across = { duration_s: 30, flows: [{ entry_lane_id: 'a-in', exit_lane_id: 'EB-through-0', type: 'car', veh_per_h: 600 }] };
  const cutMessage = /end-merge cut at 0 on joined makes EB-through-0 unreachable from a-in by transfers/;
  assert.throws(() => interchangeArrivals(result, across, 1), cutMessage);
  assert.throws(() => interchangeArrivals(result, across, 1, { required_successor_transfer_routes: true }), cutMessage);
  // The engine planner refuses the same chain with the same cut when the scenario carries the cuts.
  const ok = { duration_s: 30, flows: [{ entry_lane_id: 'a-in', exit_lane_id: 'EB-ramp-e1', type: 'car', veh_per_h: 600 }] };
  const scenario = interchangeScenario(result, { demand: ok, seed: 1, duration_ticks: 600,
    closed_loop: { ...closed_loop, required_successor_transfer_routes: true } });
  scenario.arrivals = scenario.arrivals.map((arrival) => ({ ...arrival, end_lane_id: 'EB-through-0', desired_mps: 100 / 3.6 }));
  assert.throws(() => new CorridorWorld().reset(scenario), cutMessage);
  // A trip across the merge that needs no transfer is accepted.
  assert.ok(interchangeArrivals(result, ok, 1).length > 0);
});
