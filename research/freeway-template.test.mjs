// Task 7 (G12 F0): the freeway template skeleton. Every number in this file is a test fixture, not a model value, unless a
// comment cites a table: the layouts use Vd 100 (rural), where table 3.3.1.3 gives Sd = 315 m.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createLaneNetwork, validateMap } from './road-map.mjs';
import { engineStations } from './freeway-geometry.mjs';
import { CorridorWorld } from './corridor-world.mjs';
import { createCorridorFootprintAudit } from './corridor-footprint-audit.mjs';
import { buildFreewayTemplate, freewayScenario } from './freeway-template.mjs';

const MAIN = { design_speed_kph: 100, lanes: 2, length_m: 2000, road_kind: 'freeway', setting: 'rural', speed_limit_mps: 100 / 3.6 };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const entrance = (over = {}) => ({ kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 300, ramp_lanes: 1, ...RAMP, ...over });
const exit = (over = {}) => ({ kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1500, ...RAMP, ...over });
const params = (main = {}, elements = [entrance(), exit()], extra = {}) => ({
  mainline: { ...MAIN, ...main }, elements, vehicle_types: ['car'], ...extra
});
const CRUISE = 25; // test fixture, not a model value
const car = (id, start_lane_id, end_lane_id, tick = 1, over = {}) => ({ id, tick, type: 'car', start_lane_id, end_lane_id, desired_mps: CRUISE, entry_speed_mps: 15, ...over });
const scenario = (t, arrivals, duration_ticks = 1500) => freewayScenario(t, { arrivals, duration_ticks, seed: 1, closed_loop: { following: 'leader-braking-v1' } });

function run(sc) {
  const world = new CorridorWorld();
  world.reset(sc);
  const frames = [];
  do frames.push(world.step()); while (!frames.at(-1).done);
  return { frames, events: frames.flatMap((f) => f.events) };
}
const lanesEntered = (events, id) => events.filter((e) => e.agent_id === id && e.type === 'lane_enter').map((e) => e.lane_id);
const completed = (events, id) => events.some((e) => e.agent_id === id && e.type === 'despawn' && e.reason === 'route_completed');
const lane = (t, id) => t.map.lanes.find((l) => l.id === id);
const zonesOn = (t, id) => t.map.lane_change_zones.filter((z) => z.source_lane_id === id || z.target_lane_id === id);
const required = (t) => t.map.lane_change_zones.filter((z) => z.trigger === undefined);
const dashed = (t) => t.map.lane_change_zones.filter((z) => z.trigger === 'slower-leader');
const ALL = { dashed: [[0, 2000]] };

test('a two-lane mainline with one entrance and one exit validates as a road map', () => {
  const t = buildFreewayTemplate(params());
  assert.doesNotThrow(() => validateMap(t.map));
  assert.equal(t.map.topology_version, 'connected-3d-v1');
  for (const l of t.map.lanes) {
    assert.ok(l.centerline_profile && Array.isArray(l.centerline_profile.s_m), l.id);
    assert.ok(['freeway', 'ramp'].includes(l.road_class), l.id);
    assert.ok(l.width_m > 0 && Array.isArray(l.allowed_types) && Array.isArray(l.successors) && typeof l.element_role === 'string', l.id);
  }
  for (const s of t.map.sections) {
    assert.equal(s.section_fd, null);
    assert.equal(s.section_fd_reason, 'reserved for F4; no fitted value');
  }
  const net = createLaneNetwork(t.map);
  assert.ok(net.findRoute('ramp-e1', 'through-0.1', 'car'), 'end-merge: entrance ramp reaches the mainline end');
  assert.ok(net.findRoute('decel-x1', 'ramp-x1', 'car'), 'deceleration lane reaches the exit ramp end');
  // Dead-end: the entrance-to-exit trip uses two required transfers (ramp -> lane 0 -> deceleration lane).
  const d = buildFreewayTemplate(params(), { acceleration_lane: 'dead-end' }, { equivalence: true });
  const sc = scenario(d, [car('c1', 'ramp-e1', 'ramp-x1')]);
  assert.equal(sc.arrivals[0].missed_exit_end_lane_id, undefined);
  const { events } = run(sc);
  assert.equal(lanesEntered(events, 'c1').at(-1), 'ramp-x1');
  assert.ok(completed(events, 'c1'));
  assert.ok(!events.some((e) => e.type === 'missed_exit'));
});

test('an innermost-lane car bound for the exit is accepted', () => {
  const t = buildFreewayTemplate(params({ lanes: 3 }, [exit()]), undefined, { equivalence: true });
  const { events } = run(scenario(t, [car('c2', 'through-2', 'ramp-x1', 1, { entry_speed_mps: CRUISE })]));
  assert.deepEqual(events.filter((e) => e.type === 'lane_change_end').map((e) => e.target_lane_id), ['through-1', 'through-0', 'decel-x1']);
  assert.equal(lanesEntered(events, 'c2').at(-1), 'ramp-x1');
  assert.ok(!events.some((e) => e.type === 'missed_exit'));
});

test('a lane-0 arrival upstream of an end-merge seam bound for a downstream exit is rejected with the seam message', () => {
  const t = buildFreewayTemplate(params());
  // The seam is at the acceleration taper end, 300 + ML 130 + AT 85 = 515 (table 4.3.8.4, Vd 100, ramp 60).
  assert.throws(() => scenario(t, [car('c3', 'through-0', 'ramp-x1')]),
    /exit x1 is unreachable from through-0 across the end-merge seam at 515; use acceleration_lane dead-end/);
  assert.throws(() => scenario(t, [car('c4', 'ramp-e1', 'ramp-x1')]), /exit x1 is unreachable from ramp-e1 across the end-merge seam at 515/);
  assert.doesNotThrow(() => scenario(t, [car('c5', 'through-1', 'ramp-x1')]));
});

test('a dashed span covering an exit window compiles', () => {
  const t = buildFreewayTemplate(params({}, [exit()], { markings: ALL }));
  const req = required(t).find((z) => z.source_lane_id === 'through-1');
  // The exit taper starts at 1500 - DP 100 - DT 70 = 1330, so the 1 -> 0 window is [1330 - 315, 1330).
  assert.ok(Math.abs(req.source_s_m[0] - 1015) < 1e-6 && Math.abs(req.source_s_m[1] - 1330) < 1e-6, JSON.stringify(req));
  const same = dashed(t).filter((z) => z.source_lane_id === 'through-1' && z.target_lane_id === 'through-0' && z.allowed_types[0] === 'car');
  assert.ok(same.length >= 2, 'the same-direction discretionary span is split around the required window');
  for (const z of same) assert.ok(z.source_s_m[1] <= req.source_s_m[0] + 1e-9 || z.source_s_m[0] >= req.source_s_m[1] - 1e-9);
  const reverse = dashed(t).filter((z) => z.source_lane_id === 'through-0' && z.target_lane_id === 'through-1');
  assert.ok(reverse.some((z) => z.source_s_m[0] < req.source_s_m[0] && z.source_s_m[1] >= req.source_s_m[1] - 1e-9), 'the reverse keeps its span');
  assert.doesNotThrow(() => new CorridorWorld().reset(scenario(t, [])));
});

test('an end-merge with dashed lane 0 compiles', () => {
  const t = buildFreewayTemplate(params({}, [entrance(), exit()], { markings: ALL }));
  const [merge] = t.map.merge_zones;
  assert.equal(merge.hold_distance_m, 35);
  for (const id of merge.approach_lane_ids) {
    const len = engineStations(lane(t, id).centerline_m).at(-1);
    for (const z of zonesOn(t, id)) {
      const part = z.source_lane_id === id ? z.source_s_m : z.target_s_m;
      assert.ok(part[1] <= len - 35 + 1e-9, `${z.id} ends inside the hold on ${id}`);
    }
  }
  for (const z of zonesOn(t, merge.target_lane_id)) {
    const part = z.source_lane_id === merge.target_lane_id ? z.source_s_m : z.target_s_m;
    assert.ok(part[0] >= 4 - 1e-9, `${z.id} starts inside the outlet clearance`);
  }
  assert.ok(zonesOn(t, 'through-0').length > 0 && zonesOn(t, 'accel-e1').length > 0);
  assert.doesNotThrow(() => new CorridorWorld().reset(scenario(t, [])));
});

const ARC = [{ kind: 'line', length_m: 500 }, { kind: 'arc', length_m: 300, curvature_per_m: 1 / 400 }, { kind: 'line', length_m: 1200 }];

test('a required window on an arc throws the straight-only message; a dashed span on an arc is clipped', () => {
  const curved = { alignment: ARC, emax: 0.06 };
  // Taper start 1100 - 170 = 930, so the 1 -> 0 window [615, 930) touches the arc that ends near 800.
  assert.throws(() => buildFreewayTemplate(params(curved, [exit({ at_m: 1100 })])),
    /required zone req-x1-1 falls on a curved element at 615; F0 lane-change zones are straight-only/);
  const t = buildFreewayTemplate(params(curved, [], { markings: { dashed: [[0, 1990]] } }));
  const z = dashed(t).filter((r) => r.source_lane_id === 'through-0');
  assert.ok(z.some((r) => r.source_s_m[1] <= 500 + 1e-6) && z.some((r) => r.source_s_m[0] >= 799), JSON.stringify(z.map((r) => r.source_s_m)));
  assert.ok(z.every((r) => r.source_s_m[1] <= 500 + 1e-6 || r.source_s_m[0] >= 799));
  assert.doesNotThrow(() => new CorridorWorld().reset(scenario(t, [])));
});

test('a zone on a straight downstream of an arc passes reset', () => {
  const t = buildFreewayTemplate(params({ lanes: 3, length_m: 2300, alignment: [ARC[0], ARC[1], { kind: 'line', length_m: 1500 }], emax: 0.06 }, [exit({ at_m: 1800 })]),
    undefined, { equivalence: true });
  // A left arc of 300 m at R = 400 turns 0.75 rad, so lane k (k * 3.5 m to the left) is k * 3.5 * 0.75 m shorter by there.
  for (const z of required(t).filter((r) => r.source_lane_id.startsWith('through-') && r.target_lane_id.startsWith('through-'))) {
    const k = Number(z.source_lane_id.split('-')[1]);
    assert.ok(Math.abs((z.target_s_m[0] - z.source_s_m[0]) - 3.5 * 0.75) < 1e-3, `${z.id}: ${z.source_s_m} vs ${z.target_s_m}`);
    assert.ok(k >= 1);
  }
  const { events } = run(scenario(t, [car('c6', 'through-2', 'ramp-x1', 1, { entry_speed_mps: CRUISE })], 1800));
  assert.equal(lanesEntered(events, 'c6').at(-1), 'ramp-x1');
  assert.ok(!events.some((e) => e.type === 'missed_exit'));
});

test('two exits with overlapping required windows throw the one-exit-per-window message', () => {
  assert.throws(() => buildFreewayTemplate(params({}, [exit({ at_m: 1200, ramp_length_m: 100 }), exit({ id: 'x2', at_m: 1500, ramp_length_m: 100 })])),
    /exits x1 and x2 need overlapping required windows on 1→0; F0 supports one exit per preparation window/);
});

test('under dead-end, a ramp arrival reaches the mainline with no route error', () => {
  const t = buildFreewayTemplate(params({}, [entrance()]), { acceleration_lane: 'dead-end' });
  const sc = scenario(t, [car('c7', 'ramp-e1', 'through-0')]);
  assert.equal(sc.arrivals[0].missed_exit_end_lane_id, undefined);
  const { events } = run(sc);
  assert.deepEqual(events.filter((e) => e.type === 'lane_change_end').map((e) => e.target_lane_id), ['through-0']);
  assert.ok(completed(events, 'c7'));
});

test('five through lanes before an exit are rejected with the transfer-limit message', () => {
  assert.throws(() => buildFreewayTemplate(params({ lanes: 5 }, [exit()])), /exit x1 needs 5 required transfers; the corridor allows 4/);
  assert.throws(() => buildFreewayTemplate(params({ lanes: 3 }, [exit({ at_m: 700 })])), /exit x1 needs 630 m of mainline upstream/);
});

test('a ramp without a speed limit is rejected', () => {
  const bare = exit();
  delete bare.ramp_speed_limit_mps;
  assert.throws(() => buildFreewayTemplate(params({}, [bare])), /ramp speed limit is required: x1/);
  const t = buildFreewayTemplate(params({}, [bare]), undefined, { equivalence: true });
  assert.ok(t.map.lanes.every((l) => l.speed_limit_mps === undefined));
});

test('equivalence arrivals never carry missed_exit_end_lane_id; default arrivals do where a continuation exists', () => {
  // Exit upstream of an end-merge entrance: lane 0 is cut at the seam, so a lane-0 trip has a successor continuation.
  const els = [exit({ at_m: 600 }), entrance({ at_m: 1000 })];
  const arrivals = [car('a0', 'through-0', 'ramp-x1'), car('a1', 'through-1', 'ramp-x1', 30)];
  const def = scenario(buildFreewayTemplate(params({}, els)), arrivals);
  assert.equal(def.arrivals[0].missed_exit_end_lane_id, 'through-0.1');
  assert.equal(def.arrivals[1].missed_exit_end_lane_id, undefined, 'lane 0 cannot reach lane 1\'s continuation by successors');
  const eq = scenario(buildFreewayTemplate(params({}, els), undefined, { equivalence: true }), arrivals);
  assert.ok(eq.arrivals.every((a) => a.missed_exit_end_lane_id === undefined));
  for (const sc of [def, eq]) assert.doesNotThrow(() => new CorridorWorld().reset(sc));
  // The continuation does not turn the trip into missed-at-entry: a0 still takes the exit.
  const { events } = run(def);
  assert.equal(lanesEntered(events, 'a0').at(-1), 'ramp-x1');
  assert.ok(!events.some((e) => e.type === 'missed_exit' && e.agent_id === 'a0'));
  assert.throws(() => scenario(buildFreewayTemplate(params({}, els)), [{ ...arrivals[0], missed_exit_end_lane_id: 'through-0.1' }]), /missed_exit_end_lane_id/);
});

test('defaults name their source', () => {
  const t = buildFreewayTemplate(params());
  assert.ok(t.defaults.length > 0);
  for (const d of t.defaults) {
    assert.ok(['recommended', 'minimum', 'user'].includes(d.source), JSON.stringify(d));
    assert.ok(typeof d.table === 'string' && d.table.length > 0, JSON.stringify(d));
  }
  assert.ok(t.defaults.some((d) => d.param === 'lane_width_m' && d.value === 3.5 && d.table === '2.2.1'));
  const user = buildFreewayTemplate(params({ lane_width_m: 3.75 }));
  assert.ok(user.defaults.some((d) => d.param === 'lane_width_m' && d.source === 'user'));
});

test('switches off lower nothing new', () => {
  // Three lanes with heavy vehicles: the static layer would drop heavy_vehicle from through-2 (管制規則 §8), so this fails if a
  // default flips. The class limit is given but its switch is off, so no desired_mps cap applies.
  const p = params({ lanes: 3 }, [entrance(), exit()], { vehicle_types: ['car', 'heavy_vehicle'], class_speed_limits: [{ vehicle_class: 'heavy_vehicle', speed_mps: 20 }] });
  const t = buildFreewayTemplate(p);
  assert.deepEqual(t.rules, { lane_permissions: 'off', lane_change_prohibitions: 'off', acceleration_lane: 'end-merge',
    weave_connection: 'single', class_speed_limits: 'off', overtake_right: 'allowed' });
  const both = ['car', 'heavy_vehicle'];
  assert.deepEqual(Object.fromEntries(t.map.lanes.map((l) => [l.id, l.allowed_types])), {
    'through-1': both, 'through-2': both, 'through-0': both, 'through-0.1': both, 'ramp-e1': both, 'accel-e1': both, 'decel-x1': both, 'ramp-x1': both
  });
  assert.notDeepEqual(lane(buildFreewayTemplate(p, { lane_permissions: 'static' }), 'through-2').allowed_types, both);
  const heavy = { ...car('h0', 'through-0', 'through-0.1'), type: 'heavy_vehicle', desired_mps: 25 };
  assert.equal(scenario(t, [heavy]).arrivals[0].desired_mps, 25);
  assert.deepEqual(buildFreewayTemplate(p, { weave_connection: 'sumo-two-lane' }).map, t.map); // R6: SUMO export only
  const [merge] = t.map.merge_zones;
  const target = lane(t, merge.target_lane_id);
  for (const id of merge.approach_lane_ids) assert.deepEqual(lane(t, id).centerline_m.at(-1), target.centerline_m[0]);
  assert.deepEqual([...merge.approach_lane_ids].sort(), ['accel-e1', 'through-0']);
  assert.deepEqual(t, buildFreewayTemplate(p, {}));
  assert.deepEqual(t.layers.class_speed_limits, []);
});

test('with every switch off the map has no shoulder lane and the shoulder still reaches the checker (F0-T7a)', () => {
  const t = buildFreewayTemplate(params({ shoulder_width_m: 1.8 }));
  assert.ok(t.map.lanes.every((l) => l.road_class !== 'shoulder' && !l.id.includes('shoulder')));
  assert.ok(t.check.rows.some((r) => r.element_id === 'shoulder_right' && /shoulder width/.test(r.item)));
  assert.ok(t.layout.notes.some((n) => /F0-T7a/.test(n) && /2\.75/.test(n)));
});

test('lane_permissions static drops heavy vehicles from lane 2', () => {
  const p = params({ lanes: 3 }, [exit()], { vehicle_types: ['car', 'heavy_vehicle'] });
  const t = buildFreewayTemplate(p, { lane_permissions: 'static' });
  assert.deepEqual(lane(t, 'through-2').allowed_types, ['car']);
  assert.deepEqual(lane(t, 'through-1').allowed_types, ['car', 'heavy_vehicle']); // overtake_only lowers to allowed (R3)
  assert.deepEqual(lane(t, 'through-0').allowed_types, ['car', 'heavy_vehicle']);
  assert.ok(t.layers.permissions.some((e) => e.lane_id === 'through-2' && e.vehicle_class === 'heavy_vehicle' && e.value === 'prohibited'));
  assert.deepEqual(lane(buildFreewayTemplate(p), 'through-2').allowed_types, ['car', 'heavy_vehicle']);
});

test('dead-end acceleration lane has no successor and one required zone', () => {
  const t = buildFreewayTemplate(params(), { acceleration_lane: 'dead-end' });
  const acc = lane(t, 'ramp-e1');
  assert.deepEqual(acc.successors, []);
  const zones = t.map.lane_change_zones.filter((z) => z.source_lane_id === 'ramp-e1');
  assert.equal(zones.length, 1);
  assert.equal(zones[0].trigger, undefined);
  assert.equal(zones[0].target_lane_id, 'through-0');
  assert.deepEqual(zones[0].allowed_types, ['car']);
  // The parallel part [nose, nose + ML) = [300, 430), in the ramp lane's own s (the ramp starts 150 m upstream).
  assert.ok(Math.abs(zones[0].source_s_m[0] - 150) < 1e-6 && Math.abs(zones[0].source_s_m[1] - 280) < 1e-6, JSON.stringify(zones[0]));
  assert.equal(t.map.merge_zones, undefined);
  assert.ok(!t.map.lanes.some((l) => l.id.startsWith('through-0.')), 'lane 0 is not cut under dead-end');
});

test('dead-end with heavy_vehicle is rejected with the F-01 message', () => {
  assert.throws(() => buildFreewayTemplate(params({}, [entrance()], { vehicle_types: ['car', 'heavy_vehicle'] }), { acceleration_lane: 'dead-end' }),
    /dead-end acceleration lanes are car-only until F-01 \(D42, phase 4\)/);
});

test('a heavy_vehicle arrival routed to an exit is rejected with the F-01 message; one on the through lanes is accepted', () => {
  const t = buildFreewayTemplate(params({}, [exit()], { vehicle_types: ['car', 'heavy_vehicle'] }));
  const heavy = (id, start, end) => ({ ...car(id, start, end), type: 'heavy_vehicle', desired_mps: 22, entry_speed_mps: 15 });
  assert.throws(() => scenario(t, [heavy('h1', 'through-0', 'ramp-x1')]), /required lane changes are car-only until F-01 \(D42, phase 4\): h1/);
  const sc = scenario(t, [heavy('h2', 'through-0', 'through-0')]);
  assert.doesNotThrow(() => new CorridorWorld().reset(sc));
});

test('no discretionary zone on an acceleration lane under lane_change_prohibitions static', () => {
  const p = params({}, [entrance(), exit()], { markings: ALL });
  const added = (t) => t.map.lanes.filter((l) => ['acceleration', 'deceleration'].includes(l.element_role)).map((l) => l.id);
  const off = buildFreewayTemplate(p);
  assert.ok(dashed(off).some((z) => added(off).includes(z.source_lane_id) || added(off).includes(z.target_lane_id)));
  const on = buildFreewayTemplate(p, { lane_change_prohibitions: 'static' });
  assert.ok(!dashed(on).some((z) => added(on).includes(z.source_lane_id) || added(on).includes(z.target_lane_id)));
  assert.ok(dashed(on).length > 0);
  assert.deepEqual(required(on), required(off));
  assert.doesNotThrow(() => new CorridorWorld().reset(scenario(on, [])));
});

test('class_speed_limits map fills the layer and caps desired speed; lanes keep their posted limits', () => {
  const p = params({}, [entrance(), exit()], { vehicle_types: ['car', 'heavy_vehicle'], class_speed_limits: [{ vehicle_class: 'heavy_vehicle', speed_mps: 90 / 3.6 }] });
  const t = buildFreewayTemplate(p, { class_speed_limits: 'map' });
  assert.equal(t.layers.class_speed_limits.length, 1);
  assert.equal(t.layers.class_speed_limits[0].lane_ids.length, t.map.lanes.length);
  assert.equal(lane(t, 'through-1').speed_limit_mps, 100 / 3.6);
  assert.equal(lane(t, 'ramp-x1').speed_limit_mps, 60 / 3.6);
  const sc = scenario(t, [{ ...car('h3', 'through-0', 'through-0.1'), type: 'heavy_vehicle', desired_mps: 30 }]);
  assert.equal(sc.arrivals[0].desired_mps, 90 / 3.6);
  assert.throws(() => buildFreewayTemplate(params(), { class_speed_limits: 'map' }), /class_speed_limits/);
});

test('freewayScenario sets the corridor model and passes closed_loop through', () => {
  const t = buildFreewayTemplate(params());
  const sc = freewayScenario(t, { arrivals: [], duration_ticks: 10, seed: 3, closed_loop: { following: 'leader-braking-v1', leader_headway_s: 1.2, boundary_x: 'kept' } });
  assert.deepEqual(sc.manifest.closed_loop, { following: 'leader-braking-v1', leader_headway_s: 1.2, boundary_x: 'kept', model: 'lane-following-v1' });
  assert.equal(sc.manifest.step_ns, 100_000_000);
  assert.throws(() => freewayScenario(t, { arrivals: [], duration_ticks: 10, closed_loop: { model: 'other' } }), /lane-following-v1/);
  // F0-T7c: following and leader_headway_s come only from the caller, so an empty closed_loop gives the model alone.
  assert.deepEqual(freewayScenario(t, { arrivals: [], duration_ticks: 10 }).manifest.closed_loop, { model: 'lane-following-v1' });
});

test('an untabulated design speed is rejected (F0-T2e)', () => {
  assert.throws(() => buildFreewayTemplate(params({ design_speed_kph: 95 })), /design speed 95/);
});

// Known failure, kept visible as a todo (controller 2026-12-08): this asserts a run result of the frozen JS engine. It has
// failed on every main-line commit since F0 was merged (the JS engine had changed under G27 1b by then: fewer than 15 of 20
// cars complete). Under C++ first the freeway runs are covered on the C++ core instead: the v04 neutrality pin runs four F0
// template packages (research/v04/neutrality-pin.mjs) and v04 Task 3 probes them for completion.
test('the template runs in CorridorWorld to completion without collision', { todo: 'frozen JS engine result; C++ coverage in v04 T0/T3' }, () => {
  const t = buildFreewayTemplate(params({}, [entrance(), exit()], { markings: ALL }));
  const arrivals = [];
  for (let i = 0; i < 20; i += 1) {
    const tick = 1 + i * 15; // test fixture, not a model value
    const kind = i % 4;
    if (kind === 0) arrivals.push(car(`m${i}`, 'through-1', 'through-1', tick, { entry_speed_mps: CRUISE }));
    else if (kind === 1) arrivals.push(car(`r${i}`, 'ramp-e1', 'through-0.1', tick));
    else if (kind === 2) arrivals.push(car(`x${i}`, 'through-1', 'ramp-x1', tick, { entry_speed_mps: CRUISE }));
    else arrivals.push(car(`l${i}`, 'through-0', 'through-0.1', tick, { entry_speed_mps: CRUISE }));
  }
  const once = () => {
    const { frames, events } = run(scenario(t, arrivals, 1200)); // 120 s at 0.1 s
    const audit = createCorridorFootprintAudit();
    for (const f of frames) audit.step(f.observation.agents);
    return { done: frames.at(-1).done, audit: audit.result(), events };
  };
  const a = once();
  assert.equal(a.done, true);
  assert.equal(a.audit.overlapping_frames, 0);
  assert.ok(a.events.filter((e) => e.type === 'despawn' && e.reason === 'route_completed').length >= 15);
  assert.deepEqual(once(), a);
});

test('a required window that straddles the end-merge seam is clipped to seam plus the outlet clearance', () => {
  // Seam at 515; exit nose 900, taper start 730, so the 1 -> 0 window [415, 730) starts upstream of the seam.
  const t = buildFreewayTemplate(params({}, [entrance(), exit({ at_m: 900 })]), undefined, { equivalence: true });
  const z = t.map.lane_change_zones.find((r) => r.id === 'req-x1-1');
  assert.equal(z.target_lane_id, 'through-0.1');
  assert.ok(Math.abs(z.target_s_m[0] - 4) < 1e-6 && Math.abs(z.source_s_m[0] - 519) < 1e-6, JSON.stringify(z)); // outlet clearance 4 m (corridor-merge-guard.mjs:4)
  const { events } = run(scenario(t, [car('c8', 'through-1', 'ramp-x1', 1, { entry_speed_mps: CRUISE })]));
  assert.equal(lanesEntered(events, 'c8').at(-1), 'ramp-x1');
  assert.ok(!events.some((e) => e.type === 'missed_exit'));
});

test('four through lanes before an exit are accepted: the innermost car makes four transfers', () => {
  const t = buildFreewayTemplate(params({ lanes: 4 }, [exit()]), undefined, { equivalence: true });
  const { events } = run(scenario(t, [car('c9', 'through-3', 'ramp-x1', 1, { entry_speed_mps: CRUISE })]));
  assert.deepEqual(events.filter((e) => e.type === 'lane_change_end').map((e) => e.target_lane_id), ['through-2', 'through-1', 'through-0', 'decel-x1']);
  assert.equal(lanesEntered(events, 'c9').at(-1), 'ramp-x1');
});

test('the kinds F0 defers throw their messages (F0-T7b)', () => {
  const lim = (els, re) => assert.throws(() => buildFreewayTemplate(params({ lanes: 3 }, els)), re);
  lim([{ kind: 'lane_drop', id: 'd1', at_m: 1000, lane_index: 2 }], /F0 template skeleton does not lower lane_drop yet: d1/);
  lim([{ kind: 'climbing_lane', id: 'c1', start_m: 500, end_m: 1500 }], /F0 template skeleton does not lower climbing_lane yet: c1/);
  lim([entrance(), exit({ at_m: 700 }), { kind: 'weave', id: 'w1', entrance_id: 'e1', exit_id: 'x1' }], /F0 template skeleton does not lower weave yet: w1/);
  // Taper end 515 >= the exit taper start 650 - 170 = 480: the acceleration lane and the next exit's deceleration lane join into an auxiliary lane (F0-T4b) without a weave record.
  assert.throws(() => buildFreewayTemplate(params({}, [entrance(), exit({ at_m: 650, ramp_length_m: 100 })])), /does not lower weaving auxiliary lanes yet/);
  lim([entrance({ ramp_lanes: 2 })], /F0 template skeleton lowers one-lane ramps only: e1/);
  lim([exit({ ramp_lanes: 2 })], /F0 template skeleton lowers one-lane ramps only: x1/);
  lim([{ kind: 'exit_direct', id: 'x3', side: 'right', at_m: 1500, ramp_lanes: 2, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 }], /F0 template skeleton lowers one-lane ramps only: x3/);
  lim([exit({ side: 'left' })], /F0 template skeleton lowers right-side elements only: x1/);
});

test('equivalence passes desired_mps through; the class cap applies only outside it (R10)', () => {
  const p = params({}, [exit()], { vehicle_types: ['car', 'heavy_vehicle'], class_speed_limits: [{ vehicle_class: 'heavy_vehicle', speed_mps: 25 }] });
  const heavy = { ...car('h4', 'through-0', 'through-0'), type: 'heavy_vehicle', desired_mps: 27.5 };
  const eq = buildFreewayTemplate(p, { class_speed_limits: 'map' }, { equivalence: true });
  assert.equal(scenario(eq, [heavy]).arrivals[0].desired_mps, 27.5);
  assert.equal(scenario(buildFreewayTemplate(p, { class_speed_limits: 'map' }), [heavy]).arrivals[0].desired_mps, 25);
});

test('a required window clipped by a seam is recorded and makes the template unbuildable (F0-T7f)', () => {
  // Seam at 515, exit taper start 710 - 170 = 540: R30's 1 -> 0 window [225, 540) keeps only [519, 540) = 21 m of Sd = 315 m.
  const t = buildFreewayTemplate(params({}, [entrance(), exit({ at_m: 710, ramp_length_m: 100 })]));
  const clip = t.lowering.window_clips.find((c) => c.zone_id === 'req-x1-1');
  assert.deepEqual(clip.lane_pair, ['through-1', 'through-0.1']);
  assert.equal(clip.required_m, 315);
  assert.ok(Math.abs(clip.kept_m - 21) < 1e-6, String(clip.kept_m));
  assert.equal(clip.clipped_by, 'the end-merge seam at 515');
  assert.equal(clip.element_id, 'x1'); // N-3: the key is element_id (a dead-end entrance window holds an entrance id)
  assert.equal(Object.hasOwn(clip, 'exit_id'), false);
  assert.equal(t.check.buildable, false);
  assert.ok(t.check.unbuildable_reasons.includes('required window for x1 clipped to 21 m by the end-merge seam at 515; R30 needs 315 m'), t.check.unbuildable_reasons.join(' | '));
  // An unclipped layout records nothing and stays buildable.
  const ok = buildFreewayTemplate(params());
  assert.deepEqual(ok.lowering.window_clips, []);
  assert.equal(ok.check.buildable, true);
  // Nothing left after the seam and the 4 m outlet clearance still throws (R30): taper start 687 - 170 = 517.
  assert.throws(() => buildFreewayTemplate(params({}, [entrance(), exit({ at_m: 687, ramp_length_m: 100 })])),
    /required zone req-x1-1 has no span left outside the merge guard at 515/);
});

test('clipped_by names only the guards whose span meets the window (N-2)', () => {
  // Two entrances on lane 0: seams at 515 and 1415. The window [225, 540) lies next to the first seam only; the second seam's
  // approach guard [1380, 1416] is nowhere near it, so it must not be named.
  const second = { ...entrance({ id: 'e2', at_m: 1200 }) };
  const t = buildFreewayTemplate(params({}, [entrance(), exit({ at_m: 710, ramp_length_m: 100 }), second]));
  assert.deepEqual(t.lowering.merge_seams.map((s) => s.station_m), [515, 1415]);
  const clip = t.lowering.window_clips.find((c) => c.zone_id === 'req-x1-1');
  assert.equal(clip.clipped_by, 'the end-merge seam at 515');
});

test('a path-margin clip keeps every remaining piece of a required window', () => {
  // Dead-end taper end at 515 is 1.75 m from lane 0; exit taper start 870 - 170 = 700, so R30's window is [385, 700).
  const t = buildFreewayTemplate(params({}, [entrance(), exit({ at_m: 870, ramp_length_m: 100 })]), { acceleration_lane: 'dead-end' });
  const pieces = t.map.lane_change_zones.filter((z) => z.id.startsWith('req-x1-1'));
  assert.ok(pieces.length >= 2, JSON.stringify(pieces.map((z) => z.source_s_m)));
  assert.ok(pieces.some((z) => z.source_s_m[0] < 450) && pieces.some((z) => z.source_s_m[1] > 699));
  const clip = t.lowering.window_clips.find((c) => c.zone_id === 'req-x1-1');
  assert.match(clip.clipped_by, /lane ramp-e1 within the 2.75 m path margin/);
  assert.equal(t.check.buildable, false);
  assert.doesNotThrow(() => new CorridorWorld().reset(scenario(t, [])));
});

test('a direct exit is built and a lane-1 car takes it', () => {
  const direct = { kind: 'exit_direct', id: 'x1', side: 'right', at_m: 1500, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
  const t = buildFreewayTemplate(params({}, [direct]), undefined, { equivalence: true });
  const { events } = run(scenario(t, [car('c10', 'through-1', 'ramp-x1', 1, { entry_speed_mps: CRUISE })]));
  assert.deepEqual(events.filter((e) => e.type === 'lane_change_end').map((e) => e.target_lane_id), ['through-0', 'decel-x1']);
  assert.equal(lanesEntered(events, 'c10').at(-1), 'ramp-x1');
});

test('exits and dead-end entrances need car; arrivals cannot start on an added lane', () => {
  assert.throws(() => buildFreewayTemplate(params({}, [exit()], { vehicle_types: ['heavy_vehicle'] })), /exits need car in vehicle_types/);
  const t = buildFreewayTemplate(params());
  assert.throws(() => scenario(t, [car('c11', 'decel-x1', 'ramp-x1')]), /arrival c11 cannot start on deceleration lane decel-x1/);
  assert.throws(() => scenario(t, [car('c12', 'accel-e1', 'through-0.1')]), /arrival c12 cannot start on acceleration lane accel-e1/);
});

test('an end-merge with articulated vehicles on both approaches runs without footprint overlap (F0-T7d)', () => {
  const t = buildFreewayTemplate(params({}, [entrance()], { vehicle_types: ['car', 'articulated_vehicle'] }));
  const arrivals = [];
  for (let i = 0; i < 16; i += 1) {
    const type = i % 2 === 0 ? 'articulated_vehicle' : 'car';
    arrivals.push({ ...car(`a${i}`, i % 4 < 2 ? 'ramp-e1' : 'through-0', 'through-0.1', 1 + i * 20), type, desired_mps: 22 }); // test fixture
  }
  const { frames, events } = run(scenario(t, arrivals, 1500));
  const audit = createCorridorFootprintAudit();
  for (const f of frames) audit.step(f.observation.agents);
  assert.equal(audit.result().overlapping_frames, 0);
  assert.ok(events.some((e) => e.type === 'despawn' && e.reason === 'route_completed' && e.agent_id === 'a0'));
});

test('the template mirrors of unexported engine constants match the engine source (final-review m-4)', () => {
  // The template copies values the engine does not export; read the engine text so a change there fails here instead of drifting.
  const src = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
  const tpl = src('./freeway-template.mjs');
  const pairs = [
    [/^const CONFLUENCE_HOLD_M = (\S+);$/m, src('./ankeng-ramp-model.mjs'), /^const MERGE_HOLD_M = (\S+);$/m],
    [/^const PATH_MARGIN_M = (\S+);$/m, src('./corridor-lane-change-geometry.mjs'), /^const PATH_MARGIN_M = (\S+);/m],
    [/^const MAX_REQUIRED_TRANSFERS = (\S+);$/m, src('./corridor-lane-change.mjs'), /^const MAX_REQUIRED_TRANSFERS = (\S+);/m]
  ];
  for (const [engineRe, engineText, tplRe] of pairs) {
    const e = engineText.match(engineRe);
    const t = tpl.match(tplRe);
    assert.ok(e && t, `${engineRe} / ${tplRe}`);
    assert.equal(Number(t[1]), Number(e[1]), String(tplRe));
  }
  const width = src('./corridor-lane-change-geometry.mjs').match(/width >= (\S+) && width <= (\S+),/);
  assert.ok(width, 'the engine zone-width check');
  assert.equal(Number(tpl.match(/^const ZONE_WIDTH_MIN_M = (\S+);/m)[1]), Number(width[1]));
  assert.equal(Number(tpl.match(/^const ZONE_WIDTH_MAX_M = (\S+);/m)[1]), Number(width[2]));
});
