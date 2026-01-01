// G12 F1 Task 13 (F1-R7, C-183): station pairs for lane-change zones on curves. Radii, offsets and spacings are test
// fixtures, not model values, unless a comment cites a source.
import test from 'node:test';
import assert from 'node:assert/strict';
import { zoneStationPairs } from './freeway-zone-pairs.mjs';

// Cumulative chord length of a polyline sampled on a circle: the engine's station rule (research/route-geometry.mjs:3-16).
function arcStations(radius, points, step_rad) {
  const out = [0];
  for (let i = 1; i < points; i += 1) {
    const a = (i - 1) * step_rad;
    const b = i * step_rad;
    out.push(out.at(-1) + Math.hypot(radius * (Math.cos(b) - Math.cos(a)), radius * (Math.sin(b) - Math.sin(a))));
  }
  return out;
}

test('pairs on a straight are equal shifts', () => {
  const source = [0, 10, 20, 30, 40, 50];
  const target = source.map((s) => s + 7.5); // test fixture: a shifted lane, as downstream of an arc
  const pairs = zoneStationPairs({ id: 'z', source_s_m: source, target_s_m: target, from_index: 1, to_index: 4 });
  assert.deepEqual(pairs, [[10, 17.5], [20, 27.5], [30, 37.5], [40, 47.5]]);
  assert.ok(pairs.every(([s, t]) => Math.abs(t - s - 7.5) < 1e-12));
});

test('pairs on an arc of radius 400 m scale by (R ± w)/R', () => {
  const R = 400; // test fixture
  const w = 3.5; // table 2.2.1 minimum at Vd 100, the F0 default width
  const step = 5 / R; // 5 m chords
  const reference = arcStations(R, 41, step);
  for (const sign of [-1, 1]) { // -1: the lane on the inside of a left arc; +1: the outside
    const target = arcStations(R + sign * w, 41, step);
    const pairs = zoneStationPairs({ id: `arc${sign}`, source_s_m: reference, target_s_m: target, from_index: 4, to_index: 36 });
    assert.equal(pairs.length, 33);
    assert.deepEqual(pairs[0], [reference[4], target[4]]);
    assert.deepEqual(pairs.at(-1), [reference[36], target[36]]);
    for (let i = 1; i < pairs.length; i += 1) {
      const scale = (pairs[i][1] - pairs[i - 1][1]) / (pairs[i][0] - pairs[i - 1][0]);
      assert.ok(Math.abs(scale - (R + sign * w) / R) < 1e-9, `${scale} vs ${(R + sign * w) / R}`);
    }
  }
});

test('a scale outside 0.85-1.15 throws before reset', () => {
  const step = 0.05; // test fixture
  const source = arcStations(15, 20, step); // a 15 m radius with a 3.5 m offset: (15 + 3.5)/15 = 1.2333 > 1.15
  const wide = arcStations(18.5, 20, step);
  assert.throws(() => zoneStationPairs({ id: 'z15', source_s_m: source, target_s_m: wide, from_index: 0, to_index: 19 }),
    /^Error: zone z15 station-pair scale 1\.2333 is outside 0\.85 to 1\.15 \(corridor-lane-change-geometry\.mjs:156\)$/);
  const narrow = arcStations(11.5, 20, step); // (15 - 3.5)/15 = 0.7667 < 0.85
  assert.throws(() => zoneStationPairs({ id: 'zn', source_s_m: source, target_s_m: narrow, from_index: 2, to_index: 10 }),
    /zone zn station-pair scale 0\.7667 is outside 0\.85 to 1\.15 \(corridor-lane-change-geometry\.mjs:156\)/);
  // the bounds themselves are inside
  assert.doesNotThrow(() => zoneStationPairs({ id: 'lo', source_s_m: [0, 10], target_s_m: [0, 8.5], from_index: 0, to_index: 1 }));
  assert.doesNotThrow(() => zoneStationPairs({ id: 'hi', source_s_m: [0, 10], target_s_m: [0, 11.5], from_index: 0, to_index: 1 }));
});

test('inputs that cannot form engine pairs throw', () => {
  const ok = { id: 'z', source_s_m: [0, 10, 20], target_s_m: [0, 10, 20], from_index: 0, to_index: 2 };
  assert.throws(() => zoneStationPairs({ ...ok, to_index: 3 }), /zone z index range 0 to 3 is outside the 3 shared points/);
  assert.throws(() => zoneStationPairs({ ...ok, from_index: 1, to_index: 1 }), /zone z needs at least two shared points/);
  assert.throws(() => zoneStationPairs({ ...ok, target_s_m: [0, 10] }), /zone z source and target station lists differ in length/);
  assert.throws(() => zoneStationPairs({ ...ok, source_s_m: [0, 10, 10] }), /zone z stations must increase strictly/);
  assert.throws(() => zoneStationPairs({ ...ok, from_index: 0.5 }), /zone z from_index and to_index must be integers/);
});
