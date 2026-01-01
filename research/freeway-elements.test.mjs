// Task 4 (G12 F0): station-layout elements. Expected values come from the 規範 tables (Appendix A) and from
// arithmetic written out in the test, never from the module under test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutFreewayElements, requiredWindowConflicts } from './freeway-elements.mjs';

const MAIN = { design_speed_kph: 100, lanes: 3, lane_width_m: 3.5, length_m: 5000, grade_pct: 0, setting: 'rural' }; // test fixture, not a model value
const main = (over = {}) => ({ ...MAIN, ...over });
const byKind = (layout, kind) => layout.elements.filter((e) => e.kind === kind);

test('a parallel entrance takes table lengths times the grade factor', () => {
  const layout = layoutFreewayElements(main({ grade_pct: 3 }), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  const [e] = byKind(layout, 'entrance_parallel');
  assert.equal(e.lengths.al_m, 330 * 1.5);
  assert.equal(e.lengths.bl_m, 150 * 1.5);
  assert.equal(e.lengths.at_m, 85); // AT and ML are not scaled (R11)
  assert.equal(e.lengths.ml_m, 130);
  assert.equal(e.grade_pct, 3);
  assert.equal(e.defaults.length, 5); // AT, ML, grade factor, AL, BL
  for (const d of e.defaults) {
    assert.ok(d.table === '4.3.8.4' || d.table === '4.3.8.5', `${d.param} names ${d.table}`);
    assert.ok(['recommended', 'minimum', 'user'].includes(d.source));
    assert.equal(typeof d.cell, 'string');
  }
  assert.equal(e.defaults.find((d) => d.param === 'al_m').value, 330 * 1.5);
  assert.equal(e.defaults.find((d) => d.param === 'grade_factor').table, '4.3.8.5');
  // Stations: the nose, the merge operation length, then the taper (AT) to the end of the acceleration lane.
  assert.deepEqual(e.stations, { nose_m: 1000, ml_start_m: 1000, ml_end_m: 1130, taper_end_m: 1215 });
  assert.deepEqual(layout.warnings, []);
});

test('a parallel exit uses DT and DP, and DL scaled by the decel factor', () => {
  const layout = layoutFreewayElements(main({ grade_pct: -4 }), [
    { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 2000, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  const [x] = byKind(layout, 'exit_parallel');
  assert.equal(x.lengths.dt_m, 70);
  assert.equal(x.lengths.dp_m, 100);
  assert.equal(x.lengths.dl_m, 145 * 1.21);
  assert.deepEqual(x.stations, { taper_start_m: 1830, parallel_start_m: 1900, nose_m: 2000 });
  for (const d of x.defaults) assert.ok(['4.3.8.1', '4.3.8.2', '4.3.8.5', '4.3.5', '4.3.8'].includes(d.table), d.table);
  assert.equal(x.defaults.find((d) => d.param === 'dl_m').table, '4.3.8.1');
  assert.equal(x.defaults.find((d) => d.param === 'dt_m').table, '4.3.8.2');
});

test('a direct exit takes DS from its taper start to the nose', () => {
  const layout = layoutFreewayElements(main(), [{ kind: 'exit_direct', id: 'd1', side: 'right', at_m: 2000 }]); // test fixture, not a model value
  const [x] = byKind(layout, 'exit_direct');
  assert.equal(x.lengths.ds_m, 160);
  assert.deepEqual(x.stations, { taper_start_m: 1840, nose_m: 2000 });
  assert.equal(x.defaults[0].table, '4.3.8.3');
});

test('a weave between an entrance and an exit records the nose distance', () => {
  const layout = layoutFreewayElements(main(), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1250, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'weave', id: 'w1', entrance_id: 'e1', exit_id: 'x1' } // test fixture, not a model value
  ]);
  const [w] = byKind(layout, 'weave');
  assert.equal(w.nose_distance_m, 250);
  assert.equal(w.entrance_id, 'e1');
  assert.deepEqual(layout.warnings, []); // checking the distance against 2Lr is Task 6's job
});

test('a weave naming an unknown element, or an exit upstream of the entrance, is rejected', () => {
  const ent = { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 }; // test fixture, not a model value
  const ext = { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 600, ramp_design_speed_kph: 40 }; // test fixture, not a model value
  assert.throws(() => layoutFreewayElements(main(), [ent, { kind: 'weave', id: 'w', entrance_id: 'e1', exit_id: 'nope' }]), /nope/); // test fixture, not a model value
  assert.throws(() => layoutFreewayElements(main(), [ent, ext, { kind: 'weave', id: 'w', entrance_id: 'e1', exit_id: 'x1' }]), /downstream/); // test fixture, not a model value
});

test('lane drop taper is Vd/2 : 1 times the lane width', () => {
  const layout = layoutFreewayElements(main(), [{ kind: 'lane_drop', id: 'ld', at_m: 3000, lane_index: 0 }]); // test fixture, not a model value
  const [d] = byKind(layout, 'lane_drop');
  assert.equal(d.taper_ratio, 50);
  assert.equal(d.taper_length_m, 175);
  // The dropped through lane ends at the end of its taper.
  const last = layout.sections.at(-1);
  assert.equal(last.lane_count, 2);
  const before = layout.sections.find((s) => s.start_m <= 3000 && 3000 < s.end_m);
  assert.equal(before.lane_count, 3);
  const dropped = before.lanes.find((l) => l.through_index === 0);
  assert.equal(dropped.to_m, 3175);
  assert.deepEqual(dropped.taper, { start_m: 3000, end_m: 3175 });
});

test('climbing lane tapers are Vd/5 and Vd/2', () => {
  const layout = layoutFreewayElements(main(), [{ kind: 'climbing_lane', id: 'c1', start_m: 1000, end_m: 2000 }]); // test fixture, not a model value
  const [c] = byKind(layout, 'climbing_lane');
  assert.equal(c.entry_taper_ratio, 20);
  assert.equal(c.exit_taper_ratio, 50);
  const sec = layout.sections.find((s) => s.start_m <= 1500 && 1500 < s.end_m);
  assert.equal(sec.lane_count, 4);
  const lane = sec.lanes.find((l) => l.role === 'climbing');
  assert.equal(lane.index, 0);
  assert.equal(lane.from_m, 1000);
  assert.equal(lane.to_m, 2000);
  assert.deepEqual(lane.taper, { start_m: 1000, end_m: 1070 }); // 20 * 3.5
  assert.deepEqual(lane.exit_taper, { start_m: 1825, end_m: 2000 }); // 50 * 3.5
});

test("a two-lane entrance's parallel lane uses the decision sight distance", () => {
  const rural = layoutFreewayElements(main({ setting: 'rural' }), [
    { kind: 'entrance_parallel', id: 'e2', side: 'right', at_m: 1000, ramp_lanes: 2, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  const [e] = byKind(rural, 'entrance_parallel');
  assert.equal(e.lengths.added_parallel_m, 315); // table 3.3.1.3 狀況三
  assert.equal(e.defaults.find((d) => d.param === 'added_parallel_m').table, '3.3.1.3');
  assert.equal(e.stations.taper_end_m, 1000 + 130 + 315 + 85);
  const urban = layoutFreewayElements(main({ setting: 'urban' }), [
    { kind: 'entrance_parallel', id: 'e2', side: 'right', at_m: 1000, ramp_lanes: 2, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  assert.equal(byKind(urban, 'entrance_parallel')[0].lengths.added_parallel_m, 400); // 狀況四, Vd 100 (table 3.3.1.3)
  const one = layoutFreewayElements(main(), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  assert.equal(byKind(one, 'entrance_parallel')[0].lengths.added_parallel_m, 0);
});

test('an untabulated V′ leaves the length absent and warns', () => {
  const layout = layoutFreewayElements(main(), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 45 } // test fixture, not a model value
  ]);
  const [e] = byKind(layout, 'entrance_parallel');
  assert.equal(e.lengths.al_m, null);
  assert.equal(e.lengths.bl_m, null);
  assert.equal(e.lengths.at_m, 85); // AT and ML depend on Vd only
  assert.ok(layout.warnings.some((w) => w.includes('4.3.8.4')), layout.warnings.join('|'));
  assert.ok(e.defaults.every((d) => d.value !== null));
  // The acceleration lane still has a defined extent, because it depends on ML and AT only.
  assert.equal(e.stations.taper_end_m, 1215);
});

test('an untabulated grade factor leaves the scaled lengths absent and warns with 4.3.8.5', () => {
  const layout = layoutFreewayElements(main({ grade_pct: 7 }), [
    { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 2000, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  const [x] = byKind(layout, 'exit_parallel');
  assert.equal(x.lengths.dl_m, null);
  assert.equal(x.lengths.dt_m, 70);
  assert.ok(layout.warnings.some((w) => w.includes('4.3.8.5')));
});

test('an override is tagged user and replaces the table value without the grade factor', () => {
  const layout = layoutFreewayElements(main({ grade_pct: 3 }), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40, lengths: { al_m: 400, at_m: 90 } } // test fixture, not a model value
  ]);
  const [e] = byKind(layout, 'entrance_parallel');
  assert.equal(e.lengths.al_m, 400);
  assert.equal(e.lengths.at_m, 90);
  assert.equal(e.lengths.bl_m, 150 * 1.5);
  assert.equal(e.defaults.find((d) => d.param === 'al_m').source, 'user');
  assert.equal(e.defaults.find((d) => d.param === 'at_m').source, 'user');
  assert.notEqual(e.defaults.find((d) => d.param === 'bl_m').source, 'user');
  assert.equal(e.stations.taper_end_m, 1000 + 130 + 90);
  assert.throws(() => layoutFreewayElements(main(), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40, lengths: { al_m: -1 } } // test fixture, not a model value
  ]), /al_m/);
  assert.throws(() => layoutFreewayElements(main(), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40, lengths: { zz_m: 1 } } // test fixture, not a model value
  ]), /zz_m/);
});

test('the nose setback defaults to the shoulder width, and Vr stays null until given', () => {
  const layout = layoutFreewayElements(main(), [
    { kind: 'shoulder', side: 'right', width_m: 2.5 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 2000, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'x2', side: 'right', at_m: 3000, ramp_design_speed_kph: 40, nose: { speed_vr_kph: 60 } } // test fixture, not a model value
  ]);
  const [x1, x2] = byKind(layout, 'exit_parallel');
  assert.equal(x1.nose.setback_c_m, 2.5);
  assert.equal(x1.nose.speed_vr_kph, null);
  assert.equal(x1.nose.dz_m, null);
  assert.equal(x2.nose.dz_m, 0.3 * 2.5 * 60);
  assert.equal(x2.defaults.find((d) => d.param === 'speed_vr_kph').source, 'user');
  const shoulder = byKind(layout, 'shoulder')[0];
  assert.equal(shoulder.width_m, 2.5);
  assert.equal(shoulder.defaults[0].source, 'user');
  const dflt = layoutFreewayElements(main(), [{ kind: 'shoulder', side: 'left' }]); // test fixture, not a model value
  assert.equal(byKind(dflt, 'shoulder')[0].width_m, 1.8);
  assert.equal(byKind(dflt, 'shoulder')[0].defaults[0].source, 'recommended');
});

test('sections list lanes by station with index 0 outermost on the right', () => {
  const layout = layoutFreewayElements(main(), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'x1', side: 'left', at_m: 3000, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  const at = (s) => layout.sections.find((x) => x.start_m <= s && s < x.end_m);
  assert.equal(layout.sections[0].start_m, 0);
  assert.equal(layout.sections.at(-1).end_m, 5000);
  for (let i = 1; i < layout.sections.length; i += 1) assert.equal(layout.sections[i].start_m, layout.sections[i - 1].end_m);
  const acc = at(1100);
  assert.equal(acc.lane_count, 4);
  assert.deepEqual(acc.lanes.map((l) => [l.index, l.role]), [[0, 'acceleration'], [1, 'through'], [2, 'through'], [3, 'through']]);
  const dec = at(2950);
  assert.equal(dec.lane_count, 4);
  assert.deepEqual(dec.lanes.map((l) => [l.index, l.role]), [[0, 'through'], [1, 'through'], [2, 'through'], [3, 'deceleration']]);
  assert.deepEqual(dec.lanes[3].taper, { start_m: 2830, end_m: 2900 });
  assert.equal(at(4000).lane_count, 3);
});

test('an element that reaches outside the mainline is rejected', () => {
  assert.throws(() => layoutFreewayElements(main(), [{ kind: 'exit_parallel', id: 'x', side: 'right', at_m: 100, ramp_design_speed_kph: 40 }]), /taper_start_m/); // test fixture, not a model value
  assert.throws(() => layoutFreewayElements(main(), [{ kind: 'entrance_parallel', id: 'e', side: 'right', at_m: 4900, ramp_lanes: 1, ramp_design_speed_kph: 40 }]), /taper_end_m/); // test fixture, not a model value
  assert.throws(() => layoutFreewayElements(main(), [{ kind: 'bogus', id: 'b' }]), /kind/); // test fixture, not a model value
  assert.throws(() => layoutFreewayElements(main({ setting: 'suburb' }), []), /setting/);
  assert.throws(() => layoutFreewayElements(main(), [
    { kind: 'lane_drop', id: 'a', at_m: 3000, lane_index: 0 }, { kind: 'lane_drop', id: 'a', at_m: 3500, lane_index: 1 }]), /duplicate/i); // test fixture, not a model value
});

test('two exits 200 m apart (taper start to taper start) at 100 km/h rural on three lanes conflict on 1→0 and 2→1', () => {
  const layout = layoutFreewayElements(main(), [
    { kind: 'exit_parallel', id: 'xa', side: 'right', at_m: 2000, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'xb', side: 'right', at_m: 2200, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  const a = layout.elements.find((e) => e.id === 'xa');
  const b = layout.elements.find((e) => e.id === 'xb');
  assert.equal(b.stations.taper_start_m - a.stations.taper_start_m, 200);
  const conflicts = requiredWindowConflicts(layout, main());
  assert.equal(conflicts.length, 2);
  const c10 = conflicts.find((c) => c.pair[0] === 1 && c.pair[1] === 0);
  const c21 = conflicts.find((c) => c.pair[0] === 2 && c.pair[1] === 1);
  assert.equal(c10.overlap_m, 115); // Sd 315 - 200
  assert.equal(c21.overlap_m, 115);
  assert.equal(c10.exit_a, 'xa');
  assert.equal(c10.exit_b, 'xb');
});

test('exits at least Sd apart, or on opposite sides, do not conflict; direct exits count', () => {
  const far = layoutFreewayElements(main(), [
    { kind: 'exit_parallel', id: 'xa', side: 'right', at_m: 2000, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'xb', side: 'right', at_m: 2475, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  // Same Vd, so the taper starts are 1830 and 2305, a gap of 475 >= 315.
  assert.deepEqual(requiredWindowConflicts(far, main()), []);
  const opposite = layoutFreewayElements(main(), [
    { kind: 'exit_parallel', id: 'xa', side: 'right', at_m: 2000, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'xb', side: 'left', at_m: 2100, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  assert.deepEqual(requiredWindowConflicts(opposite, main()), []);
  const direct = layoutFreewayElements(main({ lanes: 2 }), [
    { kind: 'exit_direct', id: 'da', side: 'right', at_m: 2000 }, // test fixture, not a model value
    { kind: 'exit_direct', id: 'db', side: 'right', at_m: 2100 } // test fixture, not a model value
  ]);
  const c = requiredWindowConflicts(direct, main({ lanes: 2 }));
  assert.deepEqual(c.map((x) => [x.exit_a, x.exit_b, x.pair, x.overlap_m]), [['da', 'db', [1, 0], 215]]);
});

test('a decision sight distance that is not tabulated makes the conflict check throw, not pass', () => {
  const m95 = main({ design_speed_kph: 95 }); // test fixture, not a model value
  const layout = layoutFreewayElements(m95, [
    { kind: 'exit_direct', id: 'da', side: 'right', at_m: 2000, lengths: { ds_m: 160 } }, // test fixture, not a model value
    { kind: 'exit_direct', id: 'db', side: 'right', at_m: 2100, lengths: { ds_m: 160 } } // test fixture, not a model value
  ]);
  assert.throws(() => requiredWindowConflicts(layout, m95), (e) => e.code === 'not_tabulated' && /3\.3\.1\.3/.test(e.message));
});

test('two exits whose taper start is unknown throw, never return an empty list', () => {
  const m95 = main({ design_speed_kph: 95 }); // test fixture, not a model value
  const layout = layoutFreewayElements(m95, [
    { kind: 'exit_direct', id: 'da', side: 'right', at_m: 2000 }, // test fixture, not a model value
    { kind: 'exit_direct', id: 'db', side: 'right', at_m: 2100 } // test fixture, not a model value
  ]);
  assert.equal(byKind(layout, 'exit_direct')[0].stations.taper_start_m, null);
  assert.throws(() => requiredWindowConflicts(layout, m95), (e) => e.code === 'not_tabulated');
});

test('two left exits conflict on the lane pairs their chain uses, in through-lane indices', () => {
  const layout = layoutFreewayElements(main(), [
    { kind: 'exit_parallel', id: 'la', side: 'left', at_m: 2000, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'lb', side: 'left', at_m: 2200, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  const c = requiredWindowConflicts(layout, main());
  assert.deepEqual(c.map((x) => [x.pair, x.overlap_m]), [[[1, 2], 115], [[0, 1], 115]]);
  assert.deepEqual(Object.keys(c[0]).sort(), ['exit_a', 'exit_b', 'overlap_m', 'pair']);
});

test('overrides may be flat, except at_m (the station), and unknown keys are rejected', () => {
  const x = (extra) => layoutFreewayElements(main(), [{ kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 2000, ramp_design_speed_kph: 40, ...extra }]); // test fixture, not a model value
  const flat = x({ dl_m: 200 }).elements[0];
  assert.equal(flat.lengths.dl_m, 200);
  assert.equal(flat.defaults.find((d) => d.param === 'dl_m').source, 'user');
  assert.throws(() => x({ dll_m: 200 }), /dll_m/);
  assert.throws(() => x({ dl_m: 200, lengths: { dl_m: 210 } }), /both/);
  const ent = layoutFreewayElements(main(), [{ kind: 'entrance_parallel', id: 'e', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40, al_m: 400 }]); // test fixture, not a model value
  assert.equal(ent.elements[0].lengths.al_m, 400);
  assert.equal(ent.elements[0].stations.nose_m, 1000); // at_m stays the station
});

test('an entrance whose acceleration lane touches the next exit gives one auxiliary lane (F0-T4b)', () => {
  const ent = { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 }; // test fixture, not a model value
  const ext = { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1250, ramp_design_speed_kph: 40 }; // test fixture, not a model value
  const layout = layoutFreewayElements(main(), [ent, ext, { kind: 'weave', id: 'w1', entrance_id: 'e1', exit_id: 'x1' }]);
  const at = (s) => layout.sections.find((x) => x.start_m <= s && s < x.end_m);
  for (const s of [1000, 1100, 1200, 1249]) {
    assert.equal(at(s).lane_count, 4, `N+1 at ${s}`);
    const aux = at(s).lanes.filter((l) => l.role === 'auxiliary');
    assert.equal(aux.length, 1);
    assert.equal(aux[0].index, 0);
    assert.equal(aux[0].from_m, 1000);
    assert.equal(aux[0].to_m, 1250);
  }
  assert.ok(layout.sections.every((x) => x.lanes.every((l) => l.role !== 'acceleration' && l.role !== 'deceleration')));
  assert.equal(at(999).lane_count, 3);
  assert.equal(at(1250).lane_count, 3);
  // Far apart: no touch, the two lanes stay separate.
  const far = layoutFreewayElements(main(), [ent, { ...ext, at_m: 2000 }]);
  const farAt = (x) => far.sections.find((q) => q.start_m <= x && x < q.end_m);
  assert.deepEqual(farAt(1100).lanes.map((l) => [l.index, l.role]), [[0, 'acceleration'], [1, 'through'], [2, 'through'], [3, 'through']]);
  assert.deepEqual(farAt(1900).lanes.map((l) => [l.index, l.role]), [[0, 'deceleration'], [1, 'through'], [2, 'through'], [3, 'through']]);
  assert.equal(far.elements.find((e) => e.id === 'e1').joined_auxiliary, false);
  // Touching exactly: the acceleration lane ends at 1215 and the deceleration lane starts at 1215 (nose 1385).
  const touch = layoutFreewayElements(main(), [ent, { ...ext, at_m: 1385 }]);
  const aux = touch.sections.flatMap((x) => x.lanes).filter((l) => l.role === 'auxiliary');
  assert.ok(aux.length > 0 && aux.every((l) => l.from_m === 1000 && l.to_m === 1385));
  assert.ok(touch.sections.every((x) => x.lane_count === (x.start_m >= 1000 && x.end_m <= 1385 ? 4 : 3)));
  // One metre short of touching (nose 1386, taper start 1216): separate lanes.
  const near = layoutFreewayElements(main(), [ent, { ...ext, at_m: 1386 }]);
  assert.ok(near.sections.every((x) => x.lanes.every((l) => l.role !== 'auxiliary')));
  // Opposite sides never join.
  const opp = layoutFreewayElements(main(), [ent, { ...ext, side: 'left' }]);
  assert.ok(opp.sections.every((x) => x.lanes.every((l) => l.role !== 'auxiliary')));
  // The records say they are joined, and the auxiliary lane names both elements.
  const joined = layout.elements.filter((e) => e.id === 'e1' || e.id === 'x1');
  assert.ok(joined.every((e) => e.joined_auxiliary === true));
  assert.deepEqual(at(1100).lanes.find((l) => l.role === 'auxiliary').element_ids, ['e1', 'x1']);
});

test('a 100 m weave (exit nose 1100, entrance nose 1000) never stacks lanes (F0-T4e)', () => {
  const layout = layoutFreewayElements(main(), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1100, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'weave', id: 'w1', entrance_id: 'e1', exit_id: 'x1' } // test fixture, not a model value
  ]);
  assert.equal(byKind(layout, 'weave')[0].nose_distance_m, 100);
  const rows = layout.sections.map((x) => [x.start_m, x.end_m, x.lane_count, x.lanes.map((l) => l.role).join(',')]);
  assert.deepEqual(rows, [
    [0, 930, 3, 'through,through,through'],
    [930, 1000, 4, 'deceleration,through,through,through'],
    [1000, 1100, 4, 'auxiliary,through,through,through'],
    [1100, 1215, 4, 'acceleration,through,through,through'],
    [1215, 5000, 3, 'through,through,through']
  ]);
});

test('every candidate exit is tried, and a leftover acceleration lane joins the next exit (F0-T4e)', () => {
  const layout = layoutFreewayElements(main(), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1100, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'x2', side: 'right', at_m: 1300, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  // x1: taper start 930; x2: taper start 1130 (inside the leftover acceleration lane [1100, 1215)).
  assert.ok(layout.sections.every((x) => x.lanes.filter((l) => l.role !== 'through').length <= 1), 'no stacked extra lanes');
  assert.ok(layout.elements.filter((e) => e.kind !== 'shoulder').every((e) => e.joined_auxiliary === true));
});

test('a left-side weave puts the auxiliary lane at the highest index', () => {
  const layout = layoutFreewayElements(main(), [
    { kind: 'entrance_parallel', id: 'e1', side: 'left', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'x1', side: 'left', at_m: 1250, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  const sec = layout.sections.find((x) => x.start_m <= 1100 && 1100 < x.end_m);
  assert.deepEqual(sec.lanes.map((l) => [l.index, l.role]), [[0, 'through'], [1, 'through'], [2, 'through'], [3, 'auxiliary']]);
});

test('a two-lane exit adds a parallel lane of Sd, ordered DT -> Sd -> DP -> nose (F0-T4f, F0-T4i)', () => {
  const x2 = (m, extra = {}) => layoutFreewayElements(m, [{ kind: 'exit_parallel', id: 'x2', side: 'right', at_m: 2000, ramp_lanes: 2, ramp_design_speed_kph: 40, ...extra }]); // test fixture, not a model value
  const rural = x2(main());
  const [x] = byKind(rural, 'exit_parallel');
  assert.equal(x.ramp_lanes, 2);
  assert.equal(x.lengths.added_parallel_m, 315); // table 3.3.1.3 狀況三
  assert.equal(x.defaults.find((d) => d.param === 'added_parallel_m').table, '3.3.1.3');
  assert.equal(x.defaults.find((d) => d.param === 'added_parallel_m').source, 'minimum');
  // Downstream order DT -> Sd -> DP -> nose (F0-T4i): DT 70, Sd 315, DP 100, nose 2000.
  assert.deepEqual(x.stations, { taper_start_m: 1515, parallel_start_m: 1585, dp_start_m: 1900, nose_m: 2000 });
  assert.equal(x.stations.parallel_start_m - x.stations.taper_start_m, x.lengths.dt_m);
  assert.equal(x.stations.dp_start_m - x.stations.parallel_start_m, x.lengths.added_parallel_m);
  assert.equal(x.stations.nose_m - x.stations.dp_start_m, x.lengths.dp_m);
  const lane = rural.sections.find((s) => s.start_m <= 1600 && 1600 < s.end_m).lanes.find((l) => l.role === 'deceleration');
  assert.equal(lane.from_m, 1515);
  assert.equal(lane.to_m, 2000);
  assert.deepEqual(lane.taper, { start_m: 1515, end_m: 1585 }); // the taper is at the lane's start, never mid-lane
  assert.equal(byKind(x2(main({ setting: 'urban' })), 'exit_parallel')[0].lengths.added_parallel_m, 400);
  assert.equal(byKind(x2(main(), { lengths: { added_parallel_m: 250 } }), 'exit_parallel')[0].defaults.find((d) => d.param === 'added_parallel_m').source, 'user');
  // One lane: no added parallel length, and the key is rejected as an override.
  const one = byKind(layoutFreewayElements(main(), [{ kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 2000, ramp_design_speed_kph: 40 }]), 'exit_parallel')[0]; // test fixture, not a model value
  assert.equal(one.ramp_lanes, 1);
  assert.equal(one.lengths.added_parallel_m, undefined);
  assert.throws(() => layoutFreewayElements(main(), [{ kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 2000, ramp_design_speed_kph: 40, added_parallel_m: 100 }]), /two-lane/); // test fixture, not a model value
  assert.throws(() => x2(main(), { ramp_lanes: 3 }), /ramp_lanes/);
  // An untabulated Sd throws (Vd 95), unless the length is overridden.
  assert.throws(() => x2(main({ design_speed_kph: 95 }), { lengths: { dt_m: 70, dp_m: 100, dl_m: 150 } }), (e) => e.code === 'not_tabulated' && /3\.3\.1\.3/.test(e.message)); // test fixture, not a model value
  x2(main({ design_speed_kph: 95 }), { lengths: { added_parallel_m: 300 } }); // test fixture, not a model value
  // Task 6 lane balance: the exit's lane count is on the record, and the extra lane shows in the sections.
  assert.equal(rural.sections.find((s) => s.start_m <= 1600 && 1600 < s.end_m).lane_count, 4);
  // R30's s_x is the moved taper start, so a one-lane exit at 2000 and a two-lane exit at 2000 differ by Sd.
  assert.equal(rural.elements[0].stations.taper_start_m, 1830 - 315);
});

test('conflict pairs follow the through lanes live at each exit (I3)', () => {
  // Drop lane 0 at 500 (gone by 675); right exits 100 m apart: only 2 lanes are live, so the chain is 2 -> 1.
  const dropRight = layoutFreewayElements(main(), [
    { kind: 'lane_drop', id: 'ld', at_m: 500, lane_index: 0 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'xa', side: 'right', at_m: 1170, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'xb', side: 'right', at_m: 1270, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  assert.deepEqual(requiredWindowConflicts(dropRight, main()).map((c) => [c.pair, c.overlap_m]), [[[2, 1], 215]]);
  // Drop lane 2, left exits: live lanes are 0 and 1, the left chain is 0 -> 1.
  const dropLeft = layoutFreewayElements(main(), [
    { kind: 'lane_drop', id: 'ld', at_m: 500, lane_index: 2 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'xa', side: 'left', at_m: 1170, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'xb', side: 'left', at_m: 1270, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  assert.deepEqual(requiredWindowConflicts(dropLeft, main()).map((c) => [c.pair, c.overlap_m]), [[[0, 1], 215]]);
  // Two lanes with one dropped: one lane is left, no lane change is needed, so no conflict.
  const m2 = main({ lanes: 2 }); // test fixture, not a model value
  const one = layoutFreewayElements(m2, [
    { kind: 'lane_drop', id: 'ld', at_m: 500, lane_index: 0 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'xa', side: 'right', at_m: 1170, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'xb', side: 'right', at_m: 1270, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  assert.deepEqual(requiredWindowConflicts(one, m2), []);
  // A drop between the exits (lane 0 is gone by 1175): xa sees 3 lanes (pairs 1->0 and 2->1), xb sees 2 (pair 2->1 only).
  // xa's 2->1 window is [370, 685) and xb's is [885, 1200), so nothing conflicts, where mainline.lanes = 3 would report 1->0.
  const between = layoutFreewayElements(main(), [
    { kind: 'exit_parallel', id: 'xa', side: 'right', at_m: 1170, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'lane_drop', id: 'ld', at_m: 1000, lane_index: 0 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'xb', side: 'right', at_m: 1370, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  assert.deepEqual(requiredWindowConflicts(between, main()), []);
});

test('required windows are clipped to the mainline', () => {
  // Taper starts 140 and 240: the k = 2 windows lie wholly before station 0.
  const layout = layoutFreewayElements(main(), [
    { kind: 'exit_parallel', id: 'xa', side: 'right', at_m: 310, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'xb', side: 'right', at_m: 410, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  assert.deepEqual(requiredWindowConflicts(layout, main()).map((c) => [c.pair, c.overlap_m]), [[[1, 0], 140]]);
});

test('bad grade_pct and misspelled keys on any element are rejected', () => {
  const ent = { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 }; // test fixture, not a model value
  assert.throws(() => layoutFreewayElements(main(), [{ ...ent, grade_pct: '3' }]), /grade_pct/);
  assert.throws(() => layoutFreewayElements(main(), [{ kind: 'lane_drop', id: 'd', at_m: 3000, lane_index: 0, taper_ratoi: 40 }]), /taper_ratoi/); // test fixture, not a model value
  assert.throws(() => layoutFreewayElements(main(), [{ kind: 'climbing_lane', id: 'c', start_m: 1000, end_m: 2000, entry_taper_rato: 20 }]), /entry_taper_rato/); // test fixture, not a model value
  assert.throws(() => layoutFreewayElements(main(), [{ kind: 'shoulder', side: 'right', widht_m: 2 }]), /widht_m/); // test fixture, not a model value
  assert.throws(() => layoutFreewayElements(main(), [{ ...ent, kind: 'weave', entrance_id: 'e1', exit_id: 'x1' }]), /unknown key/);
});

test('the head and tail pieces of a joined lane carry tapers clipped to the piece (N2)', () => {
  // Exit nose 1150: taper start 980, so the head is [980, 1000) of a taper {980, 1050}; the tail [1150, 1215) of {1130, 1215}.
  const layout = layoutFreewayElements(main(), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 }, // test fixture, not a model value
    { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1150, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  const lane = (x, role) => layout.sections.find((q) => q.start_m <= x && x < q.end_m).lanes.find((l) => l.role === role);
  const head = lane(990, 'deceleration');
  assert.deepEqual([head.from_m, head.to_m, head.taper], [980, 1000, { start_m: 980, end_m: 1000 }]);
  const tail = lane(1180, 'acceleration');
  assert.deepEqual([tail.from_m, tail.to_m, tail.taper], [1150, 1215, { start_m: 1150, end_m: 1215 }]);
  for (const sec of layout.sections) {
    for (const l of sec.lanes) if (l.taper) assert.ok(l.taper.start_m >= l.from_m && l.taper.end_m <= l.to_m, `${l.role} taper inside the lane`);
  }
});

test('a zero-length taper is null on an unsplit lane, and the override is still accepted (N4)', () => {
  const lane = (layout, role) => layout.sections.flatMap((s) => s.lanes).find((l) => l.role === role);
  const ent = layoutFreewayElements(main(), [
    { kind: 'entrance_parallel', id: 'e0', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40, lengths: { at_m: 0 } } // test fixture, not a model value
  ]);
  assert.equal(lane(ent, 'acceleration').taper, null);
  assert.equal(byKind(ent, 'entrance_parallel')[0].lengths.at_m, 0);
  const par = layoutFreewayElements(main(), [
    { kind: 'exit_parallel', id: 'p0', side: 'right', at_m: 2000, ramp_design_speed_kph: 40, lengths: { dt_m: 0 } } // test fixture, not a model value
  ]);
  assert.equal(lane(par, 'deceleration').taper, null);
  // A non-zero taper keeps its extent.
  const ok = layoutFreewayElements(main(), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 } // test fixture, not a model value
  ]);
  assert.deepEqual(lane(ok, 'acceleration').taper, { start_m: 1130, end_m: 1215 });
});
