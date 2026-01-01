// Task 9 (G12 F0): the symmetric trajectory measures. Every number in this file is a test fixture, not a model value, unless a
// comment cites a source: the layouts use Vd 100 (rural), where table 3.3.1.3 gives Sd = 315 m.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { delimiter, join } from 'node:path';
import { CorridorWorld, corridorVehicleFootprint } from './corridor-world.mjs';
import { createCorridorFootprintAudit } from './corridor-footprint-audit.mjs';
import { buildFreewayTemplate, freewayScenario } from './freeway-template.mjs';
import { buildSumoNet, exportSumoPlain, laneChangeWindowEndM, sumoArgs, sumoTrips, sumoVehicleTypes } from './freeway-sumo-export.mjs';
import {
  STALLED_AT_LANE_END_NOTE, endLaneIds, failures, forcedChangeFailures, junctionEventCrossCheck, junctionSamples, laneLabelCrossCheck, laneLineCrossings,
  mergeFractions, missedExits, stationCounts, sumoSamples
} from './freeway-measures.mjs';

const execFileAsync = promisify(execFile);
const MAIN = { design_speed_kph: 100, lanes: 2, length_m: 2000, road_kind: 'freeway', setting: 'rural', speed_limit_mps: 100 / 3.6 };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const entrance = (over = {}) => ({ kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 300, ramp_lanes: 1, ...RAMP, ...over });
const exit = (over = {}) => ({ kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1500, ...RAMP, ...over });
const params = (main = {}, elements = [entrance(), exit()], extra = {}) => ({ mainline: { ...MAIN, ...main }, elements, vehicle_types: ['car'], ...extra });
const DEAD = { acceleration_lane: 'dead-end' };
const UNIFORM = 100 / 3.6; // test fixture, not a model value
const STEP = 0.1; // CorridorWorld and SUMO step (sumoArgs --step-length 0.1)
const build = (extra = {}, elements = [entrance(), exit()]) => buildFreewayTemplate(params({}, elements, extra), DEAD, { equivalence: true });
const T = build({ markings: { dashed: [[0, 2000]] } });
const CAR_LENGTH = corridorVehicleFootprint('car').length_m;

// A synthetic sample (the vehicle centre) and the two ways to present the same trajectory.
const S = (id, t_s, x, y, lane_id = null, over = {}) => ({ t_s, id, type: 'car', x, y, speed_mps: 20, lane_id, yaw_rad: 0, ...over });
const strip = (samples) => samples.map(({ yaw_rad, ...rest }) => rest);
function frames(samples) {
  const byTick = Map.groupBy(samples, (s) => Math.round(s.t_s / STEP));
  return [...byTick].sort(([a], [b]) => a - b).map(([tick, list]) => ({
    observation: { tick, time_ns: tick * 1e8, agents: list.map((s) => ({
      id: s.id, type: s.type, valid: true, length_m: CAR_LENGTH, lane_id: s.lane_id, position_m: [s.x, s.y, 0],
      velocity_mps: [s.speed_mps * Math.cos(s.yaw_rad), s.speed_mps * Math.sin(s.yaw_rad), 0], yaw_rad: s.yaw_rad })) }
  }));
}
// FCD from the doc's definition (FCDOutput.md:52-55): x,y is the centre of the front bumper, angle is navigational (0 = north,
// clockwise), so the front is the centre plus half a length along the heading.
function fcd(samples, laneOf = () => undefined) {
  const byTime = Map.groupBy(samples, (s) => s.t_s);
  const body = [...byTime].sort(([a], [b]) => a - b).map(([t, list]) => {
    const rows = list.map((s) => {
      const angle = (90 - (s.yaw_rad * 180) / Math.PI + 360) % 360;
      const fx = s.x + (CAR_LENGTH / 2) * Math.cos(s.yaw_rad);
      const fy = s.y + (CAR_LENGTH / 2) * Math.sin(s.yaw_rad);
      const lane = laneOf(s);
      return `    <vehicle id="${s.id}" x="${fx.toFixed(9)}" y="${fy.toFixed(9)}" angle="${angle.toFixed(9)}" type="${s.type}" speed="${s.speed_mps}"${lane ? ` lane="${lane}"` : ''}/>`;
    });
    return `  <timestep time="${t.toFixed(2)}">\n${rows.join('\n')}\n  </timestep>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<fcd-export>\n${body.join('\n')}\n</fcd-export>\n`;
}
const close = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);
const LENGTHS = { car: CAR_LENGTH };
const MID_Y = 1.75; // the line between through-0 (y 0) and through-1 (y 3.5)

test('a straight lateral move crossing the lane line yields one crossing at the interpolated time', () => {
  // Vertical move at x = 800 from y = 1.0 (t = 10.0) to y = 2.5 (t = 10.1): the line y = 1.75 is half-way, so t = 10.05.
  const samples = [S('a', 9.9, 800, 0.5, 'through-0'), S('a', 10.0, 800, 1.0, 'through-0'), S('a', 10.1, 800, 2.5, 'through-1'), S('a', 10.2, 800, 3.0, 'through-1')];
  const found = laneLineCrossings(samples, T);
  assert.equal(found.length, 1);
  const c = found[0];
  assert.equal(c.id, 'a');
  close(c.t_s, 10.05);
  close(c.s_m, 800);
  assert.equal(c.from_lane, 'through-0');
  assert.equal(c.to_lane, 'through-1');
  assert.equal(c.zone_interval_id, 'dash-through-0-through-1-car-1'); // [515, 1330] on through-0
  // An asymmetric move: from y = 1.5 (t = 20.0) to y = 2.5 (t = 20.4); the line is a quarter of the way, so t = 20.1 and s follows x.
  const slant = laneLineCrossings([S('q', 20.0, 800, 1.5, 'through-0'), S('q', 20.4, 804, 2.5, 'through-1')], T);
  close(slant[0].t_s, 20.1);
  close(slant[0].s_m, 801);
  // The same move with no zone there: x = 1366 lies past the dashed interval [515, 1330] and its window (1.5 s at 20 m/s plus a length, to 1364.6) and before the next one at 1370.
  const gap = laneLineCrossings([S('b', 0, 1366, 1.0), S('b', 0.1, 1366, 2.5)], T);
  assert.equal(gap.length, 1);
  assert.equal(gap[0].zone_interval_id, null);
  // The zone window is the same rule on both sides (R-2, M-2): a change that began in the zone crosses up to 1.5 s of travel plus one length past its end.
  const late = laneLineCrossings([S('l', 0, 1360, 1.0), S('l', 0.1, 1360, 2.5)], T);
  assert.equal(late[0].zone_interval_id, 'dash-through-0-through-1-car-1');
});

test('a sign change far from the lane line is not a crossing', () => {
  // Two samples 80 m apart across the line y = 1.75 (a teleport, not a manoeuvre): both lie far outside the two lanes' widths.
  assert.deepEqual(laneLineCrossings([S('f', 0, 800, -40), S('f', 0.1, 800, 40)], T), []);
});

test('a vehicle that wobbles across and back yields two crossings', () => {
  const samples = [S('w', 0, 800, 1.0), S('w', 0.1, 800, 2.0), S('w', 0.2, 800, 1.0), S('w', 0.3, 800, 1.2)];
  const found = laneLineCrossings(samples, T);
  assert.deepEqual(found.map((c) => `${c.from_lane}>${c.to_lane}`), ['through-0>through-1', 'through-1>through-0']);
  assert.ok(found[0].t_s < found[1].t_s);
});

test('a sample exactly on the line is one crossing, not two', () => {
  const found = laneLineCrossings([S('e', 0, 800, 1.0), S('e', 0.1, 800, MID_Y), S('e', 0.2, 800, 2.5)], T);
  assert.equal(found.length, 1);
});

test('the same trajectory as Junction samples and as synthetic FCD gives identical crossings', () => {
  // A slanted lane change with a yawed body, so the front-bumper-to-centre conversion matters.
  const samples = [];
  for (let k = 0; k <= 40; k += 1) {
    const f = k / 40;
    samples.push(S('v', k * STEP, 780 + 20 * f * 2, 0.3 + 3 * f, 'through-0', { yaw_rad: Math.atan2(3, 40), speed_mps: 20 }));
  }
  const fromJunction = junctionSamples(frames(samples), STEP);
  const fromFcd = sumoSamples(fcd(samples), LENGTHS);
  assert.equal(fromJunction.length, samples.length);
  assert.equal(fromFcd.length, samples.length);
  fromJunction.forEach((s, i) => { close(s.x, fromFcd[i].x); close(s.y, fromFcd[i].y); close(s.t_s, fromFcd[i].t_s); assert.equal(s.id, fromFcd[i].id); assert.equal(s.type, 'car'); });
  const a = laneLineCrossings(fromJunction, T);
  const b = laneLineCrossings(fromFcd, T);
  assert.equal(a.length, 1);
  assert.equal(b.length, 1);
  for (const key of ['t_s', 's_m']) close(a[0][key], b[0][key]);
  for (const key of ['id', 'from_lane', 'to_lane', 'zone_interval_id']) assert.equal(a[0][key], b[0][key]);
});

test('sumoSamples converts the front bumper to the centre along the angle, maps lanes, and carries a lane through a junction', () => {
  // Heading east (angle 90): the centre is half a length behind the front.
  const xml = `<fcd-export>
  <timestep time="1.00"><vehicle id="a" x="110" y="5" angle="90" type="car" speed="9" lane="E1_0"/></timestep>
  <timestep time="1.10"><vehicle id="a" x="111" y="5" angle="90" type="car" speed="9" lane=":N3_0_0"/></timestep>
  <timestep time="1.20"><vehicle id="a" x="112" y="5" angle="0" type="car" speed="9" lane="E2_0"/></timestep>
</fcd-export>`;
  const lane_table = [{ junction_lane_id: 'through-0', sumo_lane_id: 'E1_0', from_m: 0, to_m: 10 }, { junction_lane_id: 'through-0', sumo_lane_id: 'E2_0', from_m: 10, to_m: 20 }];
  const out = sumoSamples(xml, { car: 4 }, { lane_table });
  close(out[0].x, 108); close(out[0].y, 5); // angle 90: east
  close(out[2].x, 112); close(out[2].y, 3); // angle 0: north, so the centre is 2 m south of the front
  assert.deepEqual(out.map((s) => s.lane_id), ['through-0', 'through-0', 'through-0']);
  assert.equal(out[0].t_s, 1);
  assert.equal(out[0].speed_mps, 9);
  assert.throws(() => sumoSamples(xml.replace('type="car"', 'type="truck"'), { car: 4 }), /no length for vehicle type truck/);
  // Without a lane table, no lane is claimed.
  assert.ok(sumoSamples(xml, { car: 4 }).every((s) => s.lane_id === null));
});

test('junctionSamples reads centre and speed from a real CorridorWorld frame of the Task 7 template', () => {
  const sc = freewayScenario(T, { arrivals: [{ id: 'c1', tick: 1, type: 'car', start_lane_id: 'through-1', end_lane_id: 'through-1', desired_mps: 25, entry_speed_mps: 20 }],
    duration_ticks: 100, seed: 1, closed_loop: { following: 'leader-braking-v1' } });
  const world = new CorridorWorld();
  world.reset(sc);
  const list = [];
  for (let i = 0; i < 50; i += 1) list.push(world.step());
  const agent = list.at(-1).observation.agents[0];
  assert.ok(Array.isArray(agent.position_m) && Array.isArray(agent.velocity_mps));
  const out = junctionSamples(list, STEP);
  const last = out.at(-1);
  assert.equal(last.id, 'c1');
  assert.equal(last.type, 'car');
  assert.deepEqual([last.x, last.y], [agent.position_m[0], agent.position_m[1]]);
  close(last.speed_mps, Math.hypot(...agent.velocity_mps));
  assert.equal(last.lane_id, 'through-1');
  close(last.t_s, list.at(-1).observation.tick * STEP);
});

test('merge fraction is 0 at the AL start and 1 at the end', () => {
  // Dead-end acceleration lane ramp-e1: the AL runs from the nose (x = 300) to the lane end (x = 515). The line between ramp-e1 and
  // through-0 is at y = -1.75 at the nose and -0.875 at the end.
  const at = (id, x, y0, y1) => [S(id, 0, x, y0, 'ramp-e1'), S(id, 0.1, x, y1, 'through-0')];
  const start = laneLineCrossings(at('s', 300, -2.5, -1.0), T);
  const end = laneLineCrossings(at('e', 514.8, -1.5, -0.2), T); // 0.2 m before the lane end: the line ends at x = 515
  const mid = laneLineCrossings(at('m', 407.5, -2.0, -0.2), T);
  const fractions = mergeFractions([...start, ...end, ...mid], T);
  assert.equal(fractions.length, 3);
  close(fractions[0], 0, 1e-6);
  close(fractions[1], 1, 2e-3);
  assert.ok(fractions[2] > 0.3 && fractions[2] < 0.7);
  // Crossings that do not leave an acceleration lane are not merge fractions.
  assert.deepEqual(mergeFractions(laneLineCrossings(at('t', 800, 1.0, 2.5).map((s) => ({ ...s, lane_id: 'through-0' })), T), T), []);
});

test('merge fraction on an end-merge acceleration lane runs over the whole lane', () => {
  const t = buildFreewayTemplate(params({}, [entrance(), exit()], { markings: { dashed: [[0, 2000]] } }), undefined, {});
  // accel-e1 runs [300, 515] (reference) and ends on through-0.1; cross its line to through-0 at the lane start.
  const found = laneLineCrossings([S('a', 0, 300.5, -2.5, 'accel-e1'), S('a', 0.1, 300.5, -1.0, 'through-0')], t);
  assert.equal(found.length, 1);
  assert.equal(found[0].from_lane, 'accel-e1');
  const [f] = mergeFractions(found, t);
  assert.ok(f >= 0 && f < 0.02, String(f));
});

test('station counts per lane per 300 s', () => {
  const t = build({});
  // Station lines at section midpoints. Section [515, 1330] has midpoint 922.5 (through-0 and through-1 only).
  const samples = [];
  // Each vehicle's first step runs 922 to 923 and crosses x = 922.5; the sample's own speed field is used, not the step length.
  const run = (id, lane_y, lane, t0, speed_mps) => { for (let k = 0; k < 4; k += 1) samples.push(S(id, t0 + k * 0.1, 922 + k, lane_y, lane, { speed_mps })); };
  run('a', 0, 'through-0', 5, 10); // interval 0
  run('b', 0, 'through-0', 100, 20);
  run('c', 3.5, 'through-1', 310, 10); // interval 1
  run('d', 3.5, 'through-1', 650, 10); // interval 2
  const rows = stationCounts(samples, t, { period_s: 300 }).filter((r) => r.section === 2);
  const get = (lane, interval) => rows.find((r) => r.lane_id === lane && r.interval === interval);
  assert.equal(get('through-0', 0).count, 2);
  close(get('through-0', 0).mean_speed_mps, 15); // (10 + 20) / 2
  assert.equal(get('through-0', 1).count, 0);
  assert.equal(get('through-0', 1).mean_speed_mps, null);
  assert.equal(get('through-1', 1).count, 1);
  assert.equal(get('through-1', 2).count, 1);
  assert.equal(get('through-1', 0).count, 0);
  // A vehicle is counted once per line, and only in its direction of travel.
  const back = stationCounts([S('r', 0, 923, 0, 'through-0'), S('r', 0.1, 922, 0, 'through-0')], t, { period_s: 300 }).filter((r) => r.section === 2);
  assert.ok(back.every((r) => r.count === 0));
  // A vehicle that crosses, steps back and crosses again is counted once.
  const twice = [S('t', 0, 922, 0), S('t', 0.1, 923, 0), S('t', 0.2, 922, 0), S('t', 0.3, 923, 0)];
  assert.equal(stationCounts(twice, t, { period_s: 300 }).filter((r) => r.section === 2 && r.lane_id === 'through-0').reduce((n, r) => n + r.count, 0), 1);
  assert.throws(() => stationCounts(samples, t, { period_s: 0 }), /period_s/);
});

const trip = (id, start_lane_id, ...end_lane_ids) => ({ id, start_lane_id, end_lane_ids });

test('a vehicle passing its exit on the through lane is one missed exit', () => {
  const along = (id, y, lane) => [0, 1, 2, 3].map((k) => S(id, k * 0.1, 1497 + k * 2, y, lane));
  const samples = [...along('miss', 3.5, 'through-1'), ...along('miss0', 0, 'through-0'), ...along('through', 0, 'through-0')];
  // A vehicle that took the deceleration lane is at y = -3.5 at the nose.
  const taken = [0, 1, 2, 3].map((k) => S('took', k * 0.1, 1497 + k * 2, -3.5, k < 1 ? 'decel-x1' : 'ramp-x1'));
  const trips = [trip('miss', 'through-1', 'ramp-x1'), trip('miss0', 'through-0', 'ramp-x1'), trip('through', 'through-0', 'through-0'), trip('took', 'through-1', 'ramp-x1')];
  assert.equal(missedExits([...samples, ...taken], T, trips), 2);
  assert.equal(missedExits(samples.filter((s) => s.id === 'miss'), T, trips), 1);
  assert.equal(missedExits(taken, T, trips), 0);
  assert.equal(forcedChangeFailures([...samples, ...taken], T, trips).missed_exit, 2);
});

test('a vehicle stopped at a dead-end acceleration lane\'s end is one stalled_at_lane_end', () => {
  // ramp-e1 ends at x = 515; the vehicle is at 512, within one vehicle length (4.63 m) of the end, and bound for the mainline.
  const samples = [S('d', 0, 505, -1.8, 'ramp-e1', { speed_mps: 2 }), S('d', 0.1, 512, -1.8, 'ramp-e1', { speed_mps: 0 }),
    S('far', 0, 400, -3.0, 'ramp-e1'), S('far', 0.1, 401, -3.0, 'ramp-e1')];
  const trips = [trip('d', 'ramp-e1', 'through-0'), trip('far', 'ramp-e1', 'through-0')];
  const r = forcedChangeFailures(samples, T, trips);
  assert.equal(r.stalled_at_lane_end, 1);
  assert.equal(r.unfinished_required, 2); // both still need the ramp-e1 to through-0 transfer
  assert.equal(r.missed_exit, 0);
  assert.equal(r.note, STALLED_AT_LANE_END_NOTE);
  assert.match(STALLED_AT_LANE_END_NOTE, /report-only/);
  assert.match(STALLED_AT_LANE_END_NOTE, /asymmetric/);
});

test('an exit-bound vehicle stopped at the diverge on a through lane is one stalled_at_lane_end', () => {
  // Through-1 bound for ramp-x1, stopped at x = 1498 (nose 1500): within one length of the diverge, with its transfer undone.
  const samples = [S('x', 0, 1490, 3.5, 'through-1', { speed_mps: 1 }), S('x', 0.1, 1498, 3.5, 'through-1', { speed_mps: 0 }),
    S('up', 0, 1100, 3.5, 'through-1'), S('up', 0.1, 1101, 3.5, 'through-1'),
    S('ok', 0, 1498, 3.5, 'through-1'), S('past', 0, 1595, 3.5, 'through-1')]; // 'past' missed its exit and is beyond the nose
  const trips = [trip('x', 'through-1', 'ramp-x1'), trip('up', 'through-1', 'ramp-x1'), trip('ok', 'through-1', 'through-1'), trip('past', 'through-1', 'ramp-x1')];
  const r = forcedChangeFailures(samples, T, trips);
  assert.equal(r.stalled_at_lane_end, 1); // 'up' is far upstream, 'ok' needs no transfer, 'past' is beyond the nose
  assert.equal(r.unfinished_required, 2); // x and up: 'past' is beyond the nose, so it can no longer transfer (it is a missed exit)
  assert.equal(r.missed_exit, 0);
});

test('a vehicle that completed its route is not an unfinished transfer', () => {
  const done = [S('f', 0, 1640, -3.5, 'ramp-x1'), S('f', 0.1, 1642, -3.5, 'ramp-x1')];
  const r = forcedChangeFailures(done, T, [trip('f', 'through-1', 'ramp-x1')]);
  assert.deepEqual([r.unfinished_required, r.stalled_at_lane_end, r.missed_exit], [0, 0, 0]);
});

test('one mid-change trajectory as Junction frames and as FCD gives identical forcedChangeFailures (F0-T9b)', () => {
  // A car leaving ramp-e1 for through-0: the line there is y = -1.75 at x = 384 (ramp-e1 at y = -3.5, through-0 at 0). Junction relabels about 1.5 s after the centre crosses, SUMO at
  // the crossing, so the two labels differ on the last sample; the measures read x,y only, so the counts agree.
  const ends = (lastY, junctionLabel, sumoLabel) => {
    const samples = [S('m', 0, 380, -3.4, 'ramp-e1'), S('m', 0.1, 382, -3.0, 'ramp-e1'), S('m', 0.2, 384, lastY, junctionLabel)];
    const j = junctionSamples(frames(samples), STEP);
    const f = sumoSamples(fcd(samples, (x) => (x.t_s === 0.2 ? sumoLabel : 'E3_0')), LENGTHS, { lane_table: [{ junction_lane_id: sumoLabel, sumo_lane_id: sumoLabel, from_m: 0, to_m: 1 }, { junction_lane_id: 'ramp-e1', sumo_lane_id: 'E3_0', from_m: 0, to_m: 1 }] });
    assert.notEqual(j.at(-1).lane_id, f.at(-1).lane_id, 'the two simulators label the last sample differently');
    const trips = [trip('m', 'ramp-e1', 'through-0')];
    return [forcedChangeFailures(j, T, trips), forcedChangeFailures(f, T, trips)];
  };
  for (const lastY of [-1.5, -2.0]) { // just past the line, and just before it
    const [a, b] = ends(lastY, lastY > -1.75 ? 'ramp-e1' : 'through-0', lastY > -1.75 ? 'through-0' : 'ramp-e1');
    assert.deepEqual(a, b, `last y ${lastY}`);
    assert.equal(a.unfinished_required, lastY > -1.75 ? 0 : 1);
  }
});

test('sumoSamples without a lane table claims no lane, and no measure reads the label', () => {
  const samples = [S('d', 0, 505, -1.8, 'ramp-e1'), S('d', 0.1, 512, -1.8, 'ramp-e1')];
  const bare = sumoSamples(fcd(samples), LENGTHS);
  assert.ok(bare.every((x) => x.lane_id === null));
  assert.equal(forcedChangeFailures(bare, T, [trip('d', 'ramp-e1', 'through-0')]).stalled_at_lane_end, 1);
  assert.deepEqual(laneLabelCrossCheck(bare, T), { compared: 0, mismatched: 0 });
  assert.deepEqual(laneLabelCrossCheck([S('a', 0, 800, 0, 'through-0'), S('a', 0.1, 801, 0, 'through-1')], T), { compared: 2, mismatched: 1 });
});

test('a through vehicle that arrives on a sibling lane of its destination edge is not a failure (I-3)', () => {
  // Leaving through-1 at 36 m/s at the mainline end; the SUMO trip's destination is the edge, whose lanes are through-0 and through-1.
  const samples = [S('l', 0, 1990, 3.5, 'through-1', { speed_mps: 36 }), S('l', 0.1, 1993.6, 3.5, 'through-1', { speed_mps: 36 }), S('l', 0.2, 1995.98, 3.5, 'through-1', { speed_mps: 36 })];
  const plain = exportSumoPlain(build(), { uniform_speed_limit_mps: UNIFORM });
  const lastEdge = plain.lane_table.filter((r) => r.junction_lane_id === 'through-0').at(-1).sumo_lane_id.split('_')[0];
  const ends = endLaneIds(plain.lane_table, lastEdge);
  assert.deepEqual(ends, ['through-0', 'through-1']);
  const r = forcedChangeFailures(samples, T, [trip('l', 'through-0', ...ends)]);
  assert.deepEqual([r.missed_exit, r.unfinished_required, r.stalled_at_lane_end], [0, 0, 0]);
  // Position-aware: with the end set {through-0} alone, a car on through-1 past the end of the 1 -> 0 required window can no longer transfer.
  assert.equal(forcedChangeFailures(samples, T, [trip('l', 'through-0', 'through-0')]).unfinished_required, 0);
  // The true positive: the same trip, on through-1 at x = 1100 inside the window [1015, 1330], still needs the transfer.
  const early = [S('e', 0, 1099, 3.5, 'through-1'), S('e', 0.1, 1100, 3.5, 'through-1')];
  const e = forcedChangeFailures(early, T, [trip('e', 'through-1', 'through-0')]);
  assert.deepEqual([e.unfinished_required, e.stalled_at_lane_end], [1, 0]);
  assert.throws(() => forcedChangeFailures(early, T, [{ id: 'e', start_lane_id: 'through-1', end_lane_id: 'through-0' }]), /end_lane_ids/);
});

test('a vehicle that cannot reach its end lane even with transfers is not an unfinished transfer', () => {
  // Through-0 to ramp-e1 does not exist as a route: nothing makes it a required transfer.
  const r = forcedChangeFailures([S('u', 0, 800, 0, 'through-0'), S('u', 0.1, 801, 0, 'through-0')], T, [trip('u', 'through-0', 'ramp-e1')]);
  assert.equal(r.unfinished_required, 0);
});

test('junctionSamples takes the speed norm from a yawed velocity and ignores invalid agents', () => {
  const yawed = S('y', 1, 100, 50, 'through-0', { speed_mps: 20, yaw_rad: 0.6 });
  const fr = frames([yawed, S('z', 1, 110, 50, 'through-0')]);
  fr[0].observation.agents[1].valid = false;
  const out = junctionSamples(fr, STEP);
  assert.equal(out.length, 1);
  close(out[0].speed_mps, 20);
  assert.ok(Math.abs(Math.cos(0.6) * 20 - 20) > 1, 'the x component alone would differ');
});

test('station speed is interpolated at the crossing', () => {
  const t = build({});
  const samples = [S('i', 0, 922, 0, 'through-0', { speed_mps: 10 }), S('i', 0.1, 924, 0, 'through-0', { speed_mps: 20 })]; // crosses 922.5 a quarter of the way
  const row = stationCounts(samples, t, { period_s: 300 }).find((r) => r.section === 2 && r.lane_id === 'through-0' && r.interval === 0);
  close(row.mean_speed_mps, 12.5);
});

test('a crossing at exactly t = 300 lands in interval 1 and the last interval is kept', () => {
  const t = build({});
  const samples = [S('p', 299.9, 922, 0, 'through-0'), S('p', 300, 923, 0, 'through-0')]; // the crossing is half-way: 299.95, interval 0
  const edge = [S('q', 299.5, 921.5, 0, 'through-0'), S('q', 300.5, 923.5, 0, 'through-0')]; // the crossing is at exactly 300.0
  const rows = stationCounts([...samples, ...edge], t, { period_s: 300 }).filter((r) => r.section === 2 && r.lane_id === 'through-0');
  assert.deepEqual(rows.map((r) => [r.interval, r.count]), [[0, 1], [1, 1]]);
  const exact = stationCounts([S('r', 599.9, 922, 0, 'through-0'), S('r', 600, 923.0000001, 0, 'through-0')], t, { period_s: 300 }).filter((r) => r.section === 2 && r.lane_id === 'through-0');
  assert.equal(exact.length, 3); // intervals 0, 1, 2 for a last sample at exactly 600 s
});

test('failures: Junction from the footprint audit, SUMO from the collision XML and the teleport count', () => {
  assert.deepEqual(failures({ junctionEvents: [{ type: 'lane_enter' }], footprintAudit: { unique_vehicle_pairs: 2, overlapping_frames: 9 } }), { collisions: 2, teleports: 0 });
  const xml = '<collisions>\n<collision time="3.0" type="collision" lane="E1_0"/>\n<collision time="9.0" type="side" lane="E1_1"/>\n</collisions>';
  assert.deepEqual(failures({ sumoCollisionXml: xml, sumoTeleports: 1 }), { collisions: 2, teleports: 1 });
  assert.deepEqual(failures({ sumoCollisionXml: '<collisions/>', sumoTeleports: '<teleports total="3" jam="0" yield="0" wrongLane="3"/>' }), { collisions: 0, teleports: 3 });
  assert.throws(() => failures({ junctionEvents: [] }), /footprintAudit/);
  assert.throws(() => failures({}), /junctionEvents/);
  assert.deepEqual(junctionEventCrossCheck([{ type: 'missed_exit' }, { type: 'lane_change_blocked' }, { type: 'lane_change_blocked' }, { type: 'despawn' }]),
    { missed_exit: 1, lane_change_blocked: 2 });
});

// ---------------------------------------------------------------------------------------------------------------
// Real data: one short CorridorWorld run and one short SUMO run on the same Task 7 template.

function findTool(name) {
  const dirs = [...(process.env.SUMO_HOME ? [join(process.env.SUMO_HOME, 'bin')] : []), ...(process.env.PATH ?? '').split(delimiter)];
  return dirs.map((d) => join(d, name)).find((f) => existsSync(f)) ?? null;
}
const NETCONVERT = findTool('netconvert');
const SUMO = findTool('sumo');

const REAL = build(); // no dashed markings: the zones are the required ones, as in the Task 8 SUMO run
const FLEET = [
  { id: 'exit', start: 'through-1', end: 'ramp-x1', t: 40, factor: 1 },
  { id: 'enter', start: 'ramp-e1', end: 'through-0', t: 10, factor: 1 },
  { id: 'slow', start: 'through-0', end: 'through-0', t: 0, factor: 0.3, speed: 8 },
  { id: 'fast', start: 'through-0', end: 'through-0', t: 5, factor: 1.3, speed: 25 },
  { id: 'through', start: 'through-1', end: 'through-1', t: 20, factor: 1 }
];
const REAL_TRIPS = FLEET.map((v) => ({ id: v.id, start_lane_id: v.start, end_lane_ids: [v.end] }));

// A crossing outside every zone window has a null zone_interval_id (the same window on both sides, R-2).
const outsideZones = (list) => list.filter((c) => c.zone_interval_id === null);

test('real Junction frames: the exit vehicle changes through-1 > through-0 > decel-x1 inside required zones, and nothing is missed', () => {
  const arrivals = FLEET.map((v) => ({ id: v.id, tick: 1 + v.t * 10, type: 'car', start_lane_id: v.start, end_lane_id: v.end, desired_mps: v.factor * UNIFORM, entry_speed_mps: Math.min(15, v.factor * UNIFORM) }));
  const world = new CorridorWorld();
  world.reset(freewayScenario(REAL, { arrivals, duration_ticks: 2400, seed: 1, closed_loop: { following: 'leader-braking-v1' } }));
  const list = [];
  do list.push(world.step()); while (!list.at(-1).done);
  const events = list.flatMap((f) => f.events);
  const audit = createCorridorFootprintAudit();
  for (const f of list) audit.step(f.observation.agents);
  const samples = junctionSamples(list, STEP);
  const crossings = laneLineCrossings(samples, REAL);
  const of = (id) => crossings.filter((c) => c.id === id).map((c) => `${c.from_lane}>${c.to_lane}`);
  assert.deepEqual(of('exit'), ['through-1>through-0', 'through-0>decel-x1']);
  assert.deepEqual(of('enter'), ['ramp-e1>through-0']);
  assert.deepEqual(of('through'), []);
  assert.equal(crossings.filter((c) => c.zone_interval_id === null).length, 0, JSON.stringify(crossings.filter((c) => c.zone_interval_id === null)));
  const fractions = mergeFractions(crossings, REAL);
  assert.equal(fractions.length, 1);
  assert.ok(fractions[0] >= 0 && fractions[0] <= 1, String(fractions[0]));
  assert.equal(missedExits(samples, REAL, REAL_TRIPS), 0);
  const r = forcedChangeFailures(samples, REAL, REAL_TRIPS);
  assert.deepEqual([r.missed_exit, r.unfinished_required, r.stalled_at_lane_end], [0, 0, 0]);
  assert.deepEqual(failures({ junctionEvents: events, footprintAudit: audit.result() }), { collisions: 0, teleports: 0 });
  assert.equal(junctionEventCrossCheck(events).missed_exit, 0);
  const counts = stationCounts(samples, REAL, { period_s: 300 });
  const total = counts.filter((c) => c.section === 2).reduce((n, c) => n + c.count, 0);
  assert.ok(total >= 4, String(total)); // section [515, 1330]: every vehicle but the entering one, which joins after the nose, may pass its midline
});

test('real SUMO FCD: the same fleet gives crossings by the same rule, with lanes from the lane table', { skip: NETCONVERT && SUMO ? false : 'netconvert or sumo not found' }, async () => {
  const base = join(process.cwd(), '.verification', 'g12-f0');
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, 'measures-run-'));
  try {
    const plain = exportSumoPlain(REAL, { uniform_speed_limit_mps: UNIFORM });
    const net = await buildSumoNet({ netconvert: NETCONVERT, dir, plain });
    const rowsOf = (id) => plain.lane_table.filter((r) => r.junction_lane_id === id);
    const edgeOf = (laneId) => laneId.split('_')[0];
    const first = (id) => rowsOf(id)[0].sumo_lane_id;
    const last = edgeOf(rowsOf('through-0').at(-1).sumo_lane_id);
    const lastThrough1 = edgeOf(rowsOf('through-1').at(-1).sumo_lane_id);
    const sumoTrip = (v) => ({ id: v.id, type: 'car', depart_s: v.t, from_edge: edgeOf(first(v.start)), to_edge: v.end === 'ramp-x1' ? edgeOf(first('ramp-x1')) : (v.end === 'through-1' ? lastThrough1 : last),
      speedFactor: v.factor, depart_lane: Number(first(v.start).split('_')[1]), depart_speed_mps: v.speed ?? 15 });
    await writeFile(join(dir, 'types.rou.xml'), sumoVehicleTypes(['car'], { tau_s: 1, max_speed_mps: 2 * UNIFORM }));
    await writeFile(join(dir, 'trips.rou.xml'), sumoTrips(FLEET.map(sumoTrip)));
    const args = sumoArgs({ net, routes: `${join(dir, 'types.rou.xml')},${join(dir, 'trips.rou.xml')}`, seed: 1, end_s: 240,
      fcd: join(dir, 'fcd.xml'), collisions: join(dir, 'collisions.xml'), statistics: join(dir, 'stats.xml'), sumo_overtake_right: true });
    await execFileAsync(SUMO, args);
    const fcdXml = await readFile(join(dir, 'fcd.xml'), 'utf8');
    const stats = await readFile(join(dir, 'stats.xml'), 'utf8');
    const samples = sumoSamples(fcdXml, LENGTHS, { lane_table: plain.lane_table });
    assert.ok(samples.length > 1000);
    assert.ok(samples.some((s) => s.lane_id === 'through-0') && samples.some((s) => s.lane_id === 'ramp-e1'));
    const crossings = laneLineCrossings(samples, REAL);
    const of = (id) => crossings.filter((c) => c.id === id).map((c) => `${c.from_lane}>${c.to_lane}`);
    assert.deepEqual(of('exit'), ['through-1>through-0', 'through-0>decel-x1']);
    assert.deepEqual(of('enter'), ['ramp-e1>through-0']);
    assert.deepEqual(of('through'), []);
    assert.deepEqual(of('fast'), [], 'no through-0 to through-1 zone');
    // F0-T8f: lane changes out of the dead-end lane's last pieces happen in SUMO and are valid samples; only the window is checked.
    assert.deepEqual(outsideZones(crossings), []);
    const fractions = mergeFractions(crossings, REAL);
    assert.equal(fractions.length, 1);
    assert.ok(fractions[0] >= -0.01 && fractions[0] <= 1.01, String(fractions[0]));
    // A SUMO trip ends on an edge, so its end set is every Junction lane of that edge (a through car may arrive on either lane).
    const sumoEnd = (v) => endLaneIds(plain.lane_table, sumoTrip(v).to_edge);
    assert.deepEqual(sumoEnd(FLEET[2]), ['through-0', 'through-1']);
    assert.deepEqual(sumoEnd(FLEET[0]), ['ramp-x1']);
    const sumoTrips9 = FLEET.map((v) => ({ id: v.id, start_lane_id: v.start, end_lane_ids: sumoEnd(v) }));
    const r = forcedChangeFailures(samples, REAL, sumoTrips9);
    assert.deepEqual([r.missed_exit, r.unfinished_required], [0, 0]);
    const labels = laneLabelCrossCheck(samples, REAL);
    assert.ok(labels.compared > 1000 && labels.mismatched / labels.compared < 0.05, JSON.stringify(labels)); // labels are a cross-check only
    assert.deepEqual(failures({ sumoCollisionXml: await readFile(join(dir, 'collisions.xml'), 'utf8'), sumoTeleports: stats }), { collisions: 0, teleports: 0 });
    const counts = stationCounts(samples, REAL, { period_s: 300 });
    assert.ok(counts.filter((c) => c.section === 2).reduce((n, c) => n + c.count, 0) >= 4);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
