// G12 F1 Task 3. Geometry inputs here are test fixtures, not model values.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CHORD_TOLERANCE_M, densifyAlignment } from './freeway-geometry.mjs';
import { connectorDefaults, filletConnector, reverseConnector } from './freeway-interchange.mjs';

const pose = (x, y, heading_rad = 0) => ({ x, y, z: 0, heading_rad });
const lengthOf = (elements) => elements.reduce((length, element) => length + element.length_m, 0);
const assertClose = (actual, expected, tolerance = 1e-9) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} ≠ ${expected} (±${tolerance})`);
};
const assertCloses = (start, end, elements) => {
  const last = densifyAlignment(start, elements).centerline_m.at(-1);
  assert.ok(Math.hypot(last[0] - end.x, last[1] - end.y) <= CHORD_TOLERANCE_M);
};

test('a 90° fillet at R = 50 has T = 50 and the expected line-arc-line length', () => {
  const start = pose(0, 0);
  const end = pose(100, 100, Math.PI / 2);
  const curve = filletConnector('right-angle', start, end, { radius_m: 50, spiral_length_m: 0, turn: 'left' });
  assertClose(curve.T_m, 50);
  assertClose(lengthOf(curve.elements), 100 + 25 * Math.PI);
  assertCloses(start, end, curve.elements);
});

test('recommended spiral defaults use jerk at R=140 and runoff at R=400', () => {
  const initial = connectorDefaults('direct', 60, 0.06, 3.5);
  const wider = connectorDefaults('direct', 60, 0.06, 3.5, { radius_m: 400 });
  assert.equal(initial.radius_m, 140);
  assertClose(initial.spiral_length_m, 59.68, 0.01);
  assertClose(wider.spiral_length_m, 50, 0.01);
  assert.equal(wider.defaults.find((row) => row.param === 'radius_m').source, 'user');
});

test('the fillet rejects tangents that do not fit', () => {
  assert.throws(() => filletConnector('short', pose(0, 0), pose(15, 15, Math.PI / 2),
    { radius_m: 50, spiral_length_m: 0, turn: 'left' }), /connector short does not fit: needs T=/);
});

test('the 270° loop has a negative tangent and two halves that retain curvature at their join', () => {
  const start = pose(0, 0);
  const end = pose(100, -100, -Math.PI / 2);
  const curve = filletConnector('loop', start, end, { radius_m: 50, spiral_length_m: 10, turn: 'left' });
  assertClose(curve.delta_rad, 1.5 * Math.PI);
  assert.ok(curve.T_m < 0);
  const [first, second] = curve.halves;
  assertClose(lengthOf(first) + lengthOf(second), lengthOf(curve.elements));
  assert.equal(first.at(-1).curvature_per_m, second[0].curvature_per_m);
  assertCloses(start, end, curve.elements);
});

test('a reverse connector between parallel poses offset by 40 m over 400 m closes', () => {
  for (const y of [40, -40]) {
    const start = pose(0, 0);
    const end = pose(400, y);
    const curve = reverseConnector('offset', start, end, { radius_m: 140, spiral_length_m: 30 });
    assert.ok(curve.a_m > 0);
    assertCloses(start, end, curve.elements);
  }
});

test('crossing rows retain height and do not duplicate a shared vertex', async () => {
  const { findCrossings } = await import('./freeway-interchange.mjs');
  const lanes = [
    { id: 'a', centerline_m: [[-2, 0, 0], [0, 0, 0], [2, 0, 0]] },
    { id: 'b', centerline_m: [[0, -2, 2], [0, 0, 3], [0, 2, 4]] }
  ];
  assert.deepEqual(findCrossings({ lanes }), [{ a: 'a', b: 'b', x: 0, y: 0, z_a: 0, z_b: 3, dz_m: 3 }]);
});

test('a proper crossing on a nonadjacent segment of a connector is reported', async () => {
  const { findCrossings } = await import('./freeway-interchange.mjs');
  const connector = { id: 'loop', element_role: 'connector',
    centerline_m: [[-2, -2, 0], [2, 2, 0], [2, -2, 7], [-2, 2, 7]] };
  assert.deepEqual(findCrossings({ lanes: [connector] }),
    [{ a: 'loop', b: 'loop', x: 0, y: 0, z_a: 0, z_b: 7, dz_m: 7 }]);
});

test('a collinear overlap reports a single midpoint and the minimum gap across both profiles', async () => {
  const { findCrossings } = await import('./freeway-interchange.mjs');
  const lanes = [
    { id: 'a', centerline_m: [[0, 0, 0], [2, 0, 0], [4, 0, 0], [10, 0, 0]] },
    { id: 'b', centerline_m: [[0, 0, -3], [1, 0, -3], [5, 0, 1], [10, 0, 2]] }
  ];
  const [crossing, extra] = findCrossings({ lanes });
  assert.equal(extra, undefined);
  assert.equal(crossing.x, 5);
  assert.equal(crossing.dz_m, 0);
});

test('a connected seam is excluded, while an earlier crossing of the same predecessor is retained', async () => {
  const { findCrossings } = await import('./freeway-interchange.mjs');
  const lane = { id: 'in', centerline_m: [[0, 0, 0], [10, 0, 0]], successors: ['out'] };
  const clean = { id: 'out', centerline_m: [[10, 0, 0], [20, 0, 0]] };
  assert.deepEqual(findCrossings({ lanes: [lane, clean] }), []);
  const crosses = { ...clean, centerline_m: [[10, 0, 0], [5, 2, 5], [5, -2, 5]] };
  assert.deepEqual(findCrossings({ lanes: [lane, crosses] }),
    [{ a: 'in', b: 'out', x: 5, y: 0, z_a: 0, z_b: 5, dz_m: 5 }]);
});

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

test('the assembled map validates, prefixes carriageway ids, and keeps rigidly transformed stations', async () => {
  const { assembleInterchange } = await import('./freeway-interchange.mjs');
  const { validateMap } = await import('./road-map.mjs');
  const { engineStations } = await import('./freeway-geometry.mjs');
  const result = assembleInterchange(interchange());
  assert.doesNotThrow(() => validateMap(result.map));
  for (const { id, template } of result.carriageways) {
    for (const local of template.map.lanes) {
      const moved = result.map.lanes.find((lane) => lane.id === `${id}-${local.id}`);
      const expected = engineStations(local.centerline_m);
      engineStations(moved.centerline_m).forEach((actual, index) => assertClose(actual, expected[index]));
    }
  }
  const [built] = result.connectors;
  assert.deepEqual(built.lane_ids, ['ramp-link']);
  assert.ok(result.map.sections.some((section) => section.lane_ids.includes('ramp-link') && section.section_fd === null));
  assert.deepEqual(result.map.lanes.find((lane) => lane.id === 'EB-ramp-x1').successors, ['ramp-link']);
});

test('assembly rejects the actual crossing height and permits the same alignment with a separated z profile', async () => {
  const { assembleInterchange } = await import('./freeway-interchange.mjs');
  assert.throws(() => assembleInterchange(crossingInterchange(7)),
    /lanes crossing and ramp-link cross at \(50, 0\) with a height gap of 3\.5 m/);
  const result = assembleInterchange(crossingInterchange(7, 7));
  assert.equal(result.crossings.length, 1);
  assert.equal(result.crossings[0].dz_m, 7);
});

test('arrivals validate transfers and use the largest route speed and entry-lane speed without a speed factor', async () => {
  const { assembleInterchange, interchangeArrivals } = await import('./freeway-interchange.mjs');
  const result = assembleInterchange(crossingInterchange(7, 7));
  const flows = [
    { entry_lane_id: 'south', exit_lane_id: 'north', type: 'car', veh_per_h: 1000 },
    { entry_lane_id: 'EB-through-1', exit_lane_id: 'EB-through-1', type: 'heavy_vehicle', veh_per_h: 1000 }
  ];
  const arrivals = interchangeArrivals(result, { duration_s: 10, flows }, 1);
  const rampArrival = arrivals.find((arrival) => arrival.start_lane_id === 'south');
  assert.ok(rampArrival);
  assert.equal(rampArrival.desired_mps, 60 / 3.6);
  assert.equal(rampArrival.entry_speed_mps, 10);
  assert.ok(arrivals.some((arrival) => arrival.type === 'heavy_vehicle'));
  assert.ok(arrivals.every((arrival) => !Object.hasOwn(arrival, 'speed_factor')));
  assert.throws(() => interchangeArrivals(result, { duration_s: 10, flows: [{ ...flows[0], type: 'heavy_vehicle' }] }, 1),
    /car-only/);
});

test('the synthetic scenario requires callers to choose following and headway', async () => {
  const { assembleInterchange, interchangeScenario } = await import('./freeway-interchange.mjs');
  const result = assembleInterchange(interchange());
  assert.throws(() => interchangeScenario(result, { demand, seed: 1, duration_ticks: 3000, closed_loop: {} }), /following and leader_headway_s/);
  const scenario = interchangeScenario(result, { demand, seed: 1, duration_ticks: 3000, closed_loop });
  assert.equal(scenario.manifest.closed_loop.model, 'lane-following-v1');
});

test('two runs through the connector to the approach of the entrance both complete deterministically', async () => {
  const { assembleInterchange, interchangeScenario } = await import('./freeway-interchange.mjs');
  const { CorridorWorld } = await import('./corridor-world.mjs');
  const result = assembleInterchange(interchange());
  const scenario = interchangeScenario(result, { demand, seed: 1, duration_ticks: 3000, closed_loop });
  assert.ok(scenario.arrivals.length > 0);
  const run = () => {
    const world = new CorridorWorld();
    world.reset(scenario);
    let done;
    const events = [];
    do {
      const step = world.step();
      events.push(...step.events);
      done = step.done;
    } while (!done);
    return events;
  };
  const events = run();
  assert.deepEqual(events, run());
  assert.ok(events.some((event) => event.type === 'lane_enter' && event.lane_id === 'ramp-link'));
  assert.equal(events.filter((event) => event.type === 'despawn' && event.reason === 'route_completed').length, scenario.arrivals.length);
  assert.ok(!events.some((event) => event.type === 'missed_exit'));
});


test('with the option off, the exit-to-entrance trip to WB\'s end is rejected before reset exactly as before', async () => {
  // Option-off behaviour of 9eca54d, kept as its own test (U6 a leaves the default unchanged).
  const { assembleInterchange, interchangeArrivals, interchangeScenario } = await import('./freeway-interchange.mjs');
  const { CorridorWorld } = await import('./corridor-world.mjs');
  const result = assembleInterchange(interchange());
  const full = { ...demand, flows: [{ ...demand.flows[0], exit_lane_id: 'WB-through-0' }] };
  const message = 'interchange flow 0 requires a lane change after successor lanes: EB-through-1 → WB-through-0';
  const exactly = (error) => error.message === message;
  assert.throws(() => interchangeArrivals(result, full, 1), exactly);
  assert.throws(() => interchangeArrivals(result, full, 1, { required_successor_transfer_routes: false }), exactly);
  for (const option of [{}, { required_successor_transfer_routes: false }]) {
    assert.throws(() => interchangeScenario(result, { demand: full, seed: 1, duration_ticks: 3000,
      closed_loop: { ...closed_loop, ...option } }), exactly);
  }
  // The engine itself still refuses the trip when the option is absent from the manifest.
  const planned = interchangeScenario(result, { demand: full, seed: 1, duration_ticks: 3000,
    closed_loop: { ...closed_loop, required_successor_transfer_routes: true } });
  const { required_successor_transfer_routes: _option, ...off } = planned.manifest.closed_loop;
  assert.throws(() => new CorridorWorld().reset({ ...planned, manifest: { ...planned.manifest, closed_loop: off } }),
    /No route or usable required transfer window for f0-0: EB-through-1 -> WB-through-0/);
});

test('interchangeArrivals checks a successor transfer with the engine planner when the option is passed', async () => {
  const { assembleInterchange, interchangeArrivals } = await import('./freeway-interchange.mjs');
  const result = assembleInterchange(interchange());
  const full = { ...demand, flows: [{ ...demand.flows[0], exit_lane_id: 'WB-through-0' }] };
  const arrivals = interchangeArrivals(result, full, 1, { required_successor_transfer_routes: true });
  assert.ok(arrivals.length > 0);
  assert.ok(arrivals.every((arrival) => arrival.desired_mps === 100 / 3.6 && arrival.end_lane_id === 'WB-through-0'));
  assert.deepEqual(arrivals, interchangeArrivals(result, full, 1, { required_successor_transfer_routes: true }));
  assert.throws(() => interchangeArrivals(result, full, 1, { required_successor_transfer_routes: 'yes' }),
    /required_successor_transfer_routes must be true or false/);
  // A flow with no chain at all keeps the existing message.
  const back = { ...demand, flows: [{ ...demand.flows[0], entry_lane_id: 'WB-through-1', exit_lane_id: 'EB-through-0' }] };
  assert.throws(() => interchangeArrivals(result, back, 1, { required_successor_transfer_routes: true }),
    /interchange flow 0 is unreachable: WB-through-1 → EB-through-0/);
});

test('the cut rule holds with the option for a transfer the start-lane planner finds', async () => {
  // Fix round 1, I-1: a synthetic interchange-shaped input (test fixture, not a model value).
  const { interchangeArrivals } = await import('./freeway-interchange.mjs');
  const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, successors, allowed_types: ['car'],
    speed_limit_mps: 20, element_role: 'through' });
  const ic = { id: 'cut-probe', cuts: [{ lane_id: 'C', station_m: 0, kind: 'end-merge' }], map: {
    topology_version: 'connected-3d-v1', movements: [], stop_lines: [], signal_groups: [],
    lanes: [lane('B', [[0, 0, 0], [300, 0, 0]]), lane('C', [[0, 3.5, 0], [300, 3.5, 0]], ['D']), lane('D', [[300, 3.5, 0], [400, 3.5, 0]])],
    lane_change_zones: [{ id: 'BC', source: 'synthetic', source_lane_id: 'B', target_lane_id: 'C', source_s_m: [0, 280],
      target_s_m: [0, 280], allowed_types: ['car'] }] } };
  const flows = { duration_s: 60, flows: [{ entry_lane_id: 'B', exit_lane_id: 'D', type: 'car', veh_per_h: 600 }] };
  const cutMessage = /end-merge cut at 0 on C makes D unreachable from B by transfers/;
  assert.throws(() => interchangeArrivals(ic, flows, 1), cutMessage);
  assert.throws(() => interchangeArrivals(ic, flows, 1, { required_successor_transfer_routes: true }), cutMessage);
});

test('a 7 m separated crossing stays clear of simulated vehicles in both directions', async () => {
  const { assembleInterchange, interchangeScenario } = await import('./freeway-interchange.mjs');
  const { CorridorWorld } = await import('./corridor-world.mjs');
  const { createCorridorFootprintAudit } = await import('./corridor-footprint-audit.mjs');
  const result = assembleInterchange(crossingInterchange(7, 7));
  const flows = [
    { entry_lane_id: 'south', exit_lane_id: 'north', type: 'car', veh_per_h: 1800 },
    { entry_lane_id: 'crossing', exit_lane_id: 'crossing', type: 'car', veh_per_h: 1800 }
  ];
  const scenario = interchangeScenario(result, { demand: { duration_s: 30, flows }, seed: 1, duration_ticks: 600, closed_loop });
  assert.deepEqual(new Set(scenario.arrivals.map((arrival) => arrival.start_lane_id)), new Set(['south', 'crossing']));
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit();
  world.reset(scenario);
  let frame;
  do {
    frame = world.step();
    audit.step(frame.observation.agents);
  } while (!frame.done);
  assert.equal(audit.result().unique_vehicle_pairs, 0);
});

test('the interchange recorder produces deterministic finite rounded positions and a digest', async () => {
  const { assembleInterchange } = await import('./freeway-interchange.mjs');
  const { runInterchange } = await import('./freeway-interchange-cli.mjs');
  const result = assembleInterchange(crossingInterchange(7, 7));
  const flows = [{ entry_lane_id: 'south', exit_lane_id: 'north', type: 'car', veh_per_h: 1800 }];
  const options = { demand: { duration_s: 10, flows }, seed: 7, duration_ticks: 600, closed_loop };
  const first = runInterchange(result, options);
  assert.deepEqual(first, runInterchange(result, options));
  assert.match(first.sha256, /^[0-9a-f]{64}$/);
  const parsed = JSON.parse(first.json);
  const frames = parsed.frames.filter((frame) => frame.agents.length);
  assert.ok(frames.length);
  for (const agent of frames[0].agents) {
    assert.ok(agent.id && agent.lane_id && agent.position_m.every(Number.isFinite));
    assert.ok(Number.isFinite(agent.speed_mps));
  }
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

test('a ramp diverge gives two successors and path_conflicts up to one lane width of separation', async () => {
  const { assembleInterchange } = await import('./freeway-interchange.mjs');
  const { engineStations } = await import('./freeway-geometry.mjs');
  const result = assembleInterchange(divergeFixture());
  const lanes = new Map(result.map.lanes.map((lane) => [lane.id, lane]));
  assert.deepEqual(lanes.get('stem').successors, ['br-left', 'br-right']);
  assert.equal(result.map.path_conflicts.length, 1);
  const [conflict] = result.map.path_conflicts;
  assert.equal(conflict.id, 'D');
  assert.deepEqual(conflict.paths.map(([span]) => [span.lane_id, span.start_s_m]), [['br-left', 0], ['br-right', 0]]);
  // Hand geometry of the two fillets: T = R tan 45° = 140, so each branch leads straight for a = 200 - 140 = 60 m, then follows its arc
  // about the centre (±R, a). A point at arc angle φ on one branch lies R (√(5 - 4 cos φ) - 1) from the other branch's circle, which
  // equals the lane width w = 3.5 at cos φ = (5 - (1 + w/R)²) / 4, i.e. at s = a + R φ = 82.297 m.
  const R = 140, w = 3.5, a = 200 - R;
  const hand = a + R * Math.acos((5 - (1 + w / R) ** 2) / 4);
  for (const [span] of conflict.paths) {
    assertClose(span.end_s_m, hand, 0.5);
    assert.ok(span.end_s_m < engineStations(lanes.get(span.lane_id).centerline_m).at(-1));
  }
  // The shared straight lead is covered by the conflict, so it is not reported as a crossing.
  assert.deepEqual(result.crossings, []);
});

// G12 F1 Task 8 (F1-R8 "a one-lane connector or surface lane"): a diverge branch may be a surface lane that continues straight.
// The stem of divergeFixture feeds the surface lane `through` (north from (0, 0)) and the left fillet br-left, both as branches of D.
test('a ramp diverge may name a surface lane as its second branch, and covers both branches up to one lane width of separation', async () => {
  const { assembleInterchange } = await import('./freeway-interchange.mjs');
  const make = () => {
    const spec = divergeFixture();
    spec.surface = [{ ...flatRoad('stem', [[0, -100, 0], [0, 0, 0]]), successors: ['through'] }, flatRoad('west', [[-200, 200, 0], [-300, 200, 0]]),
      flatRoad('through', [[0, 0, 0], [0, 100, 0]])];
    spec.junctions[0].branches = ['br-left', 'through'];
    spec.connectors = [spec.connectors[0]];
    return spec;
  };
  const result = assembleInterchange(make());
  const lanes = new Map(result.map.lanes.map((lane) => [lane.id, lane]));
  assert.deepEqual(lanes.get('stem').successors, ['br-left', 'through']);
  const [conflict] = result.map.path_conflicts;
  assert.deepEqual(conflict.paths.map(([span]) => [span.lane_id, span.start_s_m]), [['br-left', 0], ['through', 0]]);
  // Hand geometry: br-left leads 200 - 140 = 60 m north, then arcs about (-140, 60); it is one lane width w = 3.5 from the straight
  // x = 0 where R (1 - cos φ) = w, at s = 60 + R φ (no spirals), and the straight is the same distance from the arc at the same y.
  const R = 140, w = 3.5, hand = 60 + R * Math.acos(1 - w / R);
  for (const [span] of conflict.paths) assertClose(span.end_s_m, hand, 0.5);
  assert.deepEqual(result.junctions[0].branches, ['br-left', 'through']);
  assert.deepEqual(result.crossings, []);
  // A surface branch that is not a successor of the junction lane is refused with the existing message.
  const wrong = make();
  wrong.surface[0].successors = [];
  assert.throws(() => assembleInterchange(wrong), /^Error: ramp junction D needs both of its branch connectors to name it$/);
});

test('a ramp merge gives a seam, a merge zone with MERGE_HOLD_M, and converges over END_MERGE_CONVERGENCE_M', async () => {
  const { assembleInterchange } = await import('./freeway-interchange.mjs');
  const { END_MERGE_CONVERGENCE_M, MERGE_HOLD_M } = await import('./freeway-template.mjs');
  const { CorridorWorld } = await import('./corridor-world.mjs');
  const result = assembleInterchange(mergeFixture());
  const lanes = new Map(result.map.lanes.map((lane) => [lane.id, lane]));
  const joined = lanes.get('joined');
  // A zero-length seam: both branches end on the merged lane's first point and name it as their only successor.
  for (const id of ['cw', 'cs']) {
    assert.deepEqual(lanes.get(id).successors, ['joined']);
    assert.deepEqual(lanes.get(id).centerline_m.at(-1), joined.centerline_m[0]);
  }
  assert.deepEqual(result.map.merge_zones, [{ target_lane_id: 'joined', approach_lane_ids: ['cw', 'cs'], hold_distance_m: MERGE_HOLD_M }]);
  assert.deepEqual(result.cuts.filter((cut) => cut.lane_id === 'joined'), [{ lane_id: 'joined', station_m: 0, kind: 'end-merge' }]);
  // The first branch is fitted to a pose END_MERGE_CONVERGENCE_M before the seam and one lane width to the right, then converges.
  const cw = lanes.get('cw').centerline_m;
  const [x0, y0] = joined.centerline_m[0];
  assert.deepEqual(cw.at(-2).slice(0, 2).map((v) => Math.round(v * 1e9) / 1e9), [x0 - END_MERGE_CONVERGENCE_M, y0 - joined.width_m]);
  // The taper's own heading: from (865, −63.5) to the seam (900, −60) (review mutant Me).
  assertClose(lanes.get('cw').centerline_profile.heading_rad.at(-1), Math.atan2(3.5, 35), 1e-9);
  const built = result.connectors.find((row) => row.id === 'cw');
  assert.deepEqual(built.record.convergence, { length_m: END_MERGE_CONVERGENCE_M, offset_m: joined.width_m });
  // The second branch ends on the merged lane's centreline, heading along it (east).
  assertClose(lanes.get('cs').centerline_profile.heading_rad.at(-1), 0, 1e-9);
  assert.equal(lanes.get('cs').centerline_m.length > 2, true);
  // The engine accepts the seam and the hold (corridor-merge-guard.mjs).
  const flows = [
    { entry_lane_id: 'a-in', exit_lane_id: 'EB-ramp-e1', type: 'car', veh_per_h: 600 },
    { entry_lane_id: 'b-in', exit_lane_id: 'EB-ramp-e1', type: 'car', veh_per_h: 600 }
  ];
  const { interchangeScenario } = await import('./freeway-interchange.mjs');
  const scenario = interchangeScenario(result, { demand: { duration_s: 30, flows }, seed: 1, duration_ticks: 600, closed_loop });
  assert.ok(scenario.arrivals.length > 0);
  assert.doesNotThrow(() => new CorridorWorld().reset(scenario));
});

test('ramp junction specs and ports are validated with their own messages', async () => {
  const { assembleInterchange } = await import('./freeway-interchange.mjs');
  const withJunction = (fixture, change) => { const spec = fixture(); change(spec); return () => assembleInterchange(spec); };
  // Port direction (review mutant Ma): a diverge is only a start port, a merge only an end port.
  assert.throws(withJunction(divergeFixture, (spec) => { spec.connectors[0].from = { surface: 'stem', end: 'end' };
    spec.connectors[0].to = { junction: 'D' }; }), /^Error: connector br-left uses diverge D at its end$/);
  assert.throws(withJunction(mergeFixture, (spec) => { spec.connectors[0].from = { junction: 'M' }; }),
    /^Error: connector cw uses merge M at its start$/);
  assert.throws(withJunction(divergeFixture, (spec) => { spec.junctions[0].branches = ['br-left', 'other']; }),
    /^Error: connector br-right is not a branch of ramp junction D$/);
  assert.throws(withJunction(divergeFixture, (spec) => { spec.connectors[1].from = { junction: 'X' }; }),
    /^Error: unknown ramp junction X$/);
  assert.throws(withJunction(divergeFixture, (spec) => { spec.junctions[0].kind = 'weave'; }),
    /^Error: ramp junction D kind must be diverge or merge$/);
  assert.throws(withJunction(divergeFixture, (spec) => { spec.junctions[0].branches = ['br-left', 'br-left']; }),
    /^Error: ramp junction D needs a lane and two distinct branch connector ids$/);
  assert.throws(withJunction(divergeFixture, (spec) => { spec.junctions.push({ ...spec.junctions[0] }); }),
    /^Error: ramp junction ids must be valid and unique$/);
  assert.throws(withJunction(divergeFixture, (spec) => { spec.connectors[1].from = { surface: 'stem', end: 'end' }; }),
    /^Error: ramp junction D needs both of its branch connectors to name it$/);
});

// Task 10: the template states a zone boundary in its analytic stations (70.02187158309884 on the xc deceleration lane), and the engine compares
// it exactly with the station it measures on the placed polyline, where the same point sits a few 1e-14 m further along once the lane is moved
// by a rigid placement (a carriageway starting at x = -3000 hits it). assembleInterchange re-reads a boundary within 1e-6 m of a vertex of
// the placed lane as that vertex's engine station, so the zone still starts on the parallel part.
test('a placed carriageway keeps its zone boundaries on the vertices of the moved lanes (x = -3000 with a V′ 80 exit)', async () => {
  const { assembleInterchange, interchangeScenario } = await import('./freeway-interchange.mjs');
  const { CorridorWorld } = await import('./corridor-world.mjs');
  const { engineStations } = await import('./freeway-geometry.mjs');
  const mainline = { design_speed_kph: 100, lanes: 3, length_m: 6000, road_kind: 'freeway', setting: 'rural', speed_limit_mps: 100 / 3.6, emax: 0.06 };
  const elements = [{ kind: 'exit_parallel', id: 'xc', side: 'right', at_m: 930, ramp_lanes: 1, ramp_design_speed_kph: 80,
    ramp_length_m: 50, ramp_speed_limit_mps: 80 / 3.6 }];
  const make = (x) => assembleInterchange({ id: 'placed', connectors: [], carriageways: [{ id: 'EB', rules: { acceleration_lane: 'dead-end' },
    placement: { x, y: -10.25, z: 0, heading_rad: 0 }, params: { mainline, vehicle_types: ['car'], elements } }] });
  const demand = { duration_s: 5, flows: [{ entry_lane_id: 'EB-through-0', exit_lane_id: 'EB-through-0', veh_per_h: 3600, type: 'car' }] };
  for (const x of [-3000, -2999, -2300, 0]) {
    const result = make(x);
    assert.doesNotThrow(() => new CorridorWorld().reset(interchangeScenario(result, { demand, seed: 1, duration_ticks: 100, closed_loop })), `x ${x}`);
    // The deceleration zone starts exactly on the vertex where the taper meets the parallel part, in the engine's own stations.
    const decel = result.map.lanes.find((lane) => lane.id === 'EB-decel-xc');
    const zone = result.map.lane_change_zones.find((row) => row.id === 'EB-req-xc-0');
    assert.equal(zone.target_s_m[0], engineStations(decel.centerline_m)[1], `x ${x}`);
    assert.equal(zone.target_s_m[1], engineStations(decel.centerline_m).at(-1), `x ${x}`);
  }
});

// Task 13 fix round 1 (I-1): a zone with station_pairs_m must keep its first and last pair on the interval endpoints after the placement
// re-reads the boundaries on the moved polyline. The alignment is the F0 ARC fixture (R 400 m from 500 to 800 m) and a three-lane exit at 1100 m,
// so the two chain windows carry pairs; the placements are the reviewer's, with the identity as the control.
test('a placed carriageway with curved required zones keeps each zone\'s endpoints on its first and last station pair', async () => {
  const { assembleInterchange, interchangeScenario } = await import('./freeway-interchange.mjs');
  const { CorridorWorld } = await import('./corridor-world.mjs');
  const arcMain = { design_speed_kph: 100, lanes: 3, length_m: 2000, road_kind: 'freeway', setting: 'rural', speed_limit_mps: 100 / 3.6, emax: 0.06,
    alignment: [{ kind: 'line', length_m: 500 }, { kind: 'arc', length_m: 300, curvature_per_m: 1 / 400 }, { kind: 'line', length_m: 1200 }] };
  const elements = [{ kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1100, ramp_lanes: 1, ramp_design_speed_kph: 60,
    ramp_length_m: 150, ramp_speed_limit_mps: 60 / 3.6 }];
  const demand = { duration_s: 5, flows: [{ entry_lane_id: 'EB-through-0', exit_lane_id: 'EB-through-0', veh_per_h: 3600, type: 'car' }] };
  for (const placement of [{ x: 0, y: 0, z: 0, heading_rad: 0 }, { x: -3000, y: 0, z: 0, heading_rad: 0 },
    { x: -3000, y: 1234.5678, z: 0, heading_rad: 0.7 }, { x: 5000, y: -4000, z: 0, heading_rad: 2.1 }]) {
    const result = assembleInterchange({ id: 'curved', connectors: [], carriageways: [{ id: 'EB', rules: { acceleration_lane: 'dead-end' }, placement,
      params: { mainline: arcMain, vehicle_types: ['car'], elements } }] });
    const curved = result.map.lane_change_zones.filter((zone) => zone.station_pairs_m !== undefined);
    assert.deepEqual(curved.map((zone) => zone.id).sort(), ['EB-req-x1-1', 'EB-req-x1-2'], JSON.stringify(placement));
    for (const zone of curved) {
      const pairs = zone.station_pairs_m;
      assert.deepEqual([zone.source_s_m[0], zone.target_s_m[0]], pairs[0], `${zone.id} ${JSON.stringify(placement)}`);
      assert.deepEqual([zone.source_s_m[1], zone.target_s_m[1]], pairs.at(-1), `${zone.id} ${JSON.stringify(placement)}`);
    }
    assert.doesNotThrow(() => new CorridorWorld().reset(interchangeScenario(result, { demand, seed: 1, duration_ticks: 100, closed_loop })), JSON.stringify(placement));
  }
});
