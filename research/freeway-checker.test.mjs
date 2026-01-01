// Task 6 (G12 F0): design-code checker. Expected limits are written out from the 規範 tables (Appendix A and the spec,
// section 4) as arithmetic in this file, never read from the module under test. Every fixture value below is a test
// fixture, not a model value.
import test from 'node:test';
import assert from 'node:assert/strict';
import { densifyAlignment, engineStations } from './freeway-geometry.mjs';
import { layoutFreewayElements } from './freeway-elements.mjs';
import { checkFreewayDesign } from './freeway-checker.mjs';

const ORIGIN = { x: 0, y: 0, z: 0, heading_rad: 0 };
const MAIN = { design_speed_kph: 100, lanes: 3, lane_width_m: 3.5, length_m: 5000, grade_pct: 0, setting: 'rural', emax: 0.06 };
const main = (over = {}) => ({ ...MAIN, ...over });
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;

function check(mainline, els, extra = {}) {
  const layout = layoutFreewayElements(mainline, els);
  return checkFreewayDesign({
    mainline,
    sections: layout.sections,
    elements: layout.elements,
    warnings: layout.warnings,
    alignment_profile: null,
    ramps: [],
    ...extra
  });
}
const pick = (rows, re, id) => rows.filter((r) => re.test(r.item) && (id === undefined || r.element_id === id));
const one = (rows, re, id) => {
  const f = pick(rows, re, id);
  assert.equal(f.length, 1, `${re} ${id ?? ''} matched ${f.length} rows: ${f.map((r) => r.item).join(' | ')}`);
  return f[0];
};

// A gentle alignment: line, clothoid, arc R = 2500, clothoid, line. Superelevation rises 0 -> 0.025 on the first clothoid.
function gentleAlignment() {
  const sup = (s) => 0.025 * Math.max(0, Math.min(1, (s - 1500) / 300)) * (s <= 2800 ? 1 : Math.max(0, 1 - (s - 2800) / 300));
  const dens = densifyAlignment(ORIGIN, [
    { kind: 'line', length_m: 1500 },
    { kind: 'clothoid', length_m: 300, curvature_start_per_m: 0, curvature_end_per_m: 1 / 2500 },
    { kind: 'arc', length_m: 1000, curvature_per_m: 1 / 2500 },
    { kind: 'clothoid', length_m: 300, curvature_start_per_m: 1 / 2500, curvature_end_per_m: 0 },
    { kind: 'line', length_m: 1900 }
  ], { grade_pct: () => 0, superelevation: sup });
  const st = engineStations(dens);
  return { profile: { ...dens.centerline_profile, engine_stations_m: st }, length_m: st.at(-1) };
}
const RAMP_OK = {
  id: 'r1', type: 'semi_direct', design_speed_kph: 60, max_grade_pct: 4, inner_radius_m: 250,
  layout: 'single', design_vehicle: 'passenger', carriageway_width_m: 4.0, shoulder_left_m: 0.5, shoulder_right_m: 2.0
};

test('a compliant 100 km/h entrance passes every row', () => {
  const g = gentleAlignment();
  const m = main({ length_m: g.length_m });
  const res = check(m, [
    { kind: 'shoulder', side: 'right' },
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 2000, ramp_lanes: 1, ramp_design_speed_kph: 60 }
  ], { alignment_profile: g.profile, ramps: [RAMP_OK] });
  const bad = res.rows.filter((r) => r.status !== 'pass');
  assert.deepEqual(bad.map((r) => `${r.item} ${r.status}`), []);
  assert.equal(res.summary.fail, 0);
  assert.equal(res.summary.not_tabulated, 0);
  assert.equal(res.summary.pass, res.rows.length);
  assert.equal(res.buildable, true);
  assert.deepEqual(res.unbuildable_reasons, []);
  // The table lengths of Vd 100 with V' 60 (table 4.3.8.4): AL 250, BL 70, AT 85, ML 130; the entrance meets them exactly.
  const al = one(res.rows, /^AL length/, 'e1');
  assert.equal(al.value, 250);
  assert.equal(al.limit, 250);
  assert.equal(al.comparison, '>=');
  assert.equal(al.table, '4.3.8.4');
  assert.equal(one(res.rows, /^BL length/, 'e1').limit, 70);
  assert.equal(one(res.rows, /^AT length/, 'e1').limit, 85);
  assert.equal(one(res.rows, /^ML length/, 'e1').limit, 130);
  // Alignment and ramp rows exist, so the pass is not an empty one.
  assert.ok(pick(res.rows, /spiral length, recommended/).length === 2);
  assert.ok(pick(res.rows, /^ramp /).length >= 8);
});

test('a weave below 2Lr is generated and reported as fail', () => {
  const res = check(main(), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 },
    { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1250, ramp_design_speed_kph: 40 },
    { kind: 'weave', id: 'w1', entrance_id: 'e1', exit_id: 'x1' }
  ]);
  const min = one(res.rows, /nose distance, minimum/, 'e1->x1');
  assert.equal(min.value, 250);
  assert.equal(min.limit, 2 * 150); // table 4.3.9, Lr 容許最小 at Vd 100, entrance then exit = 2Lr
  assert.equal(min.comparison, '>=');
  assert.equal(min.status, 'fail');
  assert.equal(min.table, '4.3.9');
  const rec = one(res.rows, /nose distance, recommended/, 'e1->x1');
  assert.equal(rec.limit, 2 * 280);
  assert.equal(rec.status, 'fail');
  assert.match(min.item, /2Lr/);
  // The weave record and the adjacent pair are one pair: no duplicate rows.
  assert.equal(pick(res.rows, /nose distance, minimum/).length, 1);
  assert.ok(res.summary.fail >= 2);
  assert.equal(res.buildable, true); // one exit only: no required-window conflict
});

test('two exits closer than Sd are buildable false with the R30 reason', () => {
  const res = check(main(), [
    { kind: 'exit_parallel', id: 'xa', side: 'right', at_m: 2000, ramp_design_speed_kph: 40 },
    { kind: 'exit_parallel', id: 'xb', side: 'right', at_m: 2300, ramp_design_speed_kph: 40 }
  ]);
  assert.equal(res.buildable, false);
  assert.ok(res.unbuildable_reasons.length >= 1);
  for (const r of res.unbuildable_reasons) {
    assert.match(r, /xa/);
    assert.match(r, /xb/);
    assert.match(r, /overlapping required windows/);
    assert.match(r, /F0 supports one exit per preparation window/);
  }
  assert.ok(res.unbuildable_reasons.some((r) => /2→1/.test(r)));
  assert.ok(res.unbuildable_reasons.some((r) => /1→0/.test(r)));
  // 300 m apart meets Lr (150 minimum, 280 recommended at Vd 100): the spacing rows pass although the layout cannot be built.
  assert.equal(one(res.rows, /nose distance, minimum/, 'xa->xb').status, 'pass');
  assert.equal(one(res.rows, /nose distance, minimum/, 'xa->xb').limit, 150);
  assert.equal(one(res.rows, /nose distance, recommended/, 'xa->xb').status, 'pass');
  assert.equal(one(res.rows, /nose distance, recommended/, 'xa->xb').limit, 280);
  assert.equal(res.summary.fail, 0);
});

test('buildable is "unknown" when the windows cannot be computed, never true', () => {
  // Vd 95 is between table rows: Sd (table 3.3.1.3) is not tabulated, so two exits' windows cannot be computed (F0-T4c).
  const m95 = main({ design_speed_kph: 95 });
  const exits = check(m95, [
    { kind: 'exit_direct', id: 'da', side: 'right', at_m: 2000, lengths: { ds_m: 160 } },
    { kind: 'exit_direct', id: 'db', side: 'right', at_m: 2100, lengths: { ds_m: 160 } }
  ]);
  assert.equal(exits.buildable, 'unknown');
  assert.ok(exits.unbuildable_reasons.length >= 1);
  assert.ok(exits.unbuildable_reasons.some((r) => /3\.3\.1\.3/.test(r)));
  // A two-lane entrance whose Sd is not tabulated keeps a null length and a warning (F0-T4h).
  const ent = check(m95, [
    { kind: 'entrance_parallel', id: 'e2', side: 'right', at_m: 1000, ramp_lanes: 2, ramp_design_speed_kph: 40, lengths: { at_m: 85, ml_m: 130, al_m: 330, bl_m: 150 } }
  ]);
  assert.equal(ent.buildable, 'unknown');
  assert.ok(ent.unbuildable_reasons.some((r) => /e2/.test(r) && /added_parallel_m/.test(r)));
  // The added-parallel row is not_tabulated, not a pass.
  assert.equal(one(ent.rows, /added parallel lane/, 'e2').status, 'not_tabulated');
  // The lane balance depends on that lane, so it is not judged either (never a fail from a missing cell).
  const bal = one(ent.rows, /lane balance at merge/, 'e2');
  assert.equal(bal.status, 'not_tabulated');
  assert.equal(bal.value, null);
  assert.equal(bal.limit, null);
});

test('lane balance at a two-lane exit', () => {
  const good = check(main(), [
    { kind: 'exit_parallel', id: 'x2', side: 'right', at_m: 2000, ramp_lanes: 2, ramp_design_speed_kph: 40 }
  ]);
  // Three through lanes plus the added parallel lane approach the diverge: N_C = 4 = N_F (3) + N_E (2) - 1.
  const ge = one(good.rows, /lane balance at diverge.*>=/, 'x2');
  const gl = one(good.rows, /lane balance at diverge.*<=/, 'x2');
  assert.equal(ge.value, 4);
  assert.equal(ge.limit, 3 + 2 - 1);
  assert.equal(ge.status, 'pass');
  assert.equal(gl.status, 'pass');
  assert.equal(one(good.rows, /added parallel lane/, 'x2').limit, 315); // Sd, table 3.3.1.3, Vd 100 rural 狀況三
  assert.equal(one(good.rows, /added parallel lane/, 'x2').status, 'pass');
  // Without the added parallel lane the same two-lane exit is out of balance: N_C = 3 < 4.
  const bad = check(main(), [
    { kind: 'exit_parallel', id: 'x2', side: 'right', at_m: 2000, ramp_lanes: 2, ramp_design_speed_kph: 40, lengths: { added_parallel_m: 0 } }
  ]);
  const be = one(bad.rows, /lane balance at diverge.*>=/, 'x2');
  assert.equal(be.value, 3);
  assert.equal(be.limit, 4);
  assert.equal(be.status, 'fail');
  assert.equal(one(bad.rows, /added parallel lane/, 'x2').status, 'fail');
  // A one-lane exit: N_C = 3 = N_F (3) + 1 - 1.
  const single = check(main(), [{ kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 2000, ramp_design_speed_kph: 40 }]);
  assert.equal(one(single.rows, /lane balance at diverge.*>=/, 'x1').limit, 3);
  assert.equal(one(single.rows, /lane balance at diverge.*<=/, 'x1').status, 'pass');
});

test('lane balance at a merge, and one lane dropped at a time', () => {
  const two = check(main(), [
    { kind: 'entrance_parallel', id: 'e2', side: 'right', at_m: 1000, ramp_lanes: 2, ramp_design_speed_kph: 40 }
  ]);
  const m = one(two.rows, /lane balance at merge/, 'e2');
  assert.equal(m.value, 4); // three through lanes and the added parallel lane
  assert.equal(m.limit, 3 + 2 - 1);
  assert.equal(m.comparison, '>=');
  assert.equal(m.status, 'pass');
  const noAdded = check(main(), [
    { kind: 'entrance_parallel', id: 'e2', side: 'right', at_m: 1000, ramp_lanes: 2, ramp_design_speed_kph: 40, lengths: { added_parallel_m: 0 } }
  ]);
  assert.equal(one(noAdded.rows, /lane balance at merge/, 'e2').status, 'fail');
  // Lane drops: taper = Vd/2 * lane width = 50 * 3.5 = 175 m. Starting the second 100 m after the first overlaps it.
  const overlap = check(main(), [
    { kind: 'lane_drop', id: 'd1', at_m: 1000, lane_index: 2 },
    { kind: 'lane_drop', id: 'd2', at_m: 1100, lane_index: 1 }
  ]);
  const o = one(overlap.rows, /one lane dropped at a time/, 'd1->d2');
  assert.equal(o.value, 1100 - (1000 + 175));
  assert.equal(o.limit, 0);
  assert.equal(o.status, 'fail');
  const apart = check(main(), [
    { kind: 'lane_drop', id: 'd1', at_m: 1000, lane_index: 2 },
    { kind: 'lane_drop', id: 'd2', at_m: 1500, lane_index: 1 }
  ]);
  assert.equal(one(apart.rows, /one lane dropped at a time/, 'd1->d2').status, 'pass');
});

function spiralCase({ clothoid_m = 80, superelevation = null, over = {} } = {}) {
  const dens = densifyAlignment(ORIGIN, [
    { kind: 'line', length_m: 500 },
    { kind: 'clothoid', length_m: clothoid_m, curvature_start_per_m: 0, curvature_end_per_m: 1 / 500 },
    { kind: 'arc', length_m: 400, curvature_per_m: 1 / 500 },
    { kind: 'clothoid', length_m: clothoid_m, curvature_start_per_m: 1 / 500, curvature_end_per_m: 0 },
    { kind: 'line', length_m: 500 }
  ], { grade_pct: () => 0, superelevation });
  const st = engineStations(dens);
  return check(main({ length_m: st.at(-1), ...over }), [], { alignment_profile: { ...dens.centerline_profile, engine_stations_m: st } });
}

test('spiral length gives a recommended row and a minimum row', () => {
  const res = spiralCase({ clothoid_m: 80 });
  const rec = pick(res.rows, /spiral length, recommended/);
  const min = pick(res.rows, /spiral length, minimum/);
  assert.equal(rec.length, 2); // two clothoids
  assert.equal(min.length, 2);
  // Ls = Vd^3 / (47 J R) with R = 500: J = 0.7 - 100/400 = 0.45 recommended, J = 1.1 - 100/200 = 0.6 minimum (section 3.6.1).
  for (const r of rec) {
    assert.ok(near(r.limit, 1e6 / (47 * 0.45 * 500), 1e-6), String(r.limit));
    assert.ok(near(r.value, 80, 1e-6));
    assert.equal(r.status, 'fail'); // 80 < 94.6
    assert.equal(r.comparison, '>=');
    assert.equal(r.table, '3.6.1');
  }
  for (const r of min) {
    assert.ok(near(r.limit, 1e6 / (47 * 0.6 * 500), 1e-6), String(r.limit));
    assert.equal(r.status, 'pass'); // 80 >= 70.9
  }
  // The arc: R = 500 >= table 3.4 at emax 0.06, Vd 100 (440).
  const arc = one(res.rows, /arc minimum radius/);
  assert.ok(near(arc.value, 500, 1e-6));
  assert.equal(arc.limit, 440);
  assert.equal(arc.status, 'pass');
  assert.equal(arc.table, '3.4');
  // Both arcs ends carry a spiral, so no omission rows.
  assert.equal(pick(res.rows, /spiral omission/).length, 0);
});

test('a spiral is also checked against the §3.5.5 runoff, minimum with s = 2 and recommended with s = 3', () => {
  const sup = (s) => 0.04 * Math.max(0, Math.min(1, (s - 500) / 80)) * (s <= 980 ? 1 : Math.max(0, 1 - (s - 980) / 80));
  const res = spiralCase({ clothoid_m: 80, superelevation: sup });
  // B + W = 3 * 3.5 + 3.5 = 14 m, de = 0.04, Gr maximum 1/210 and recommended 1/260 (table 3.5.4, Vd 100).
  const f1min = (14 * 0.04) / (2 / 210); // 58.8
  const f2min = (100 * 2) / 3.6; // 55.6
  const f1rec = (14 * 0.04) / (2 / 260); // 72.8
  const f2rec = (100 * 3) / 3.6; // 83.3
  const min = pick(res.rows, /runoff, minimum/);
  const rec = pick(res.rows, /runoff, recommended/);
  assert.equal(min.length, 2);
  assert.equal(rec.length, 2);
  assert.ok(near(min[0].limit, Math.max(f1min, f2min), 1e-6));
  assert.ok(near(rec[0].limit, Math.max(f1rec, f2rec), 1e-6));
  assert.equal(min[0].status, 'pass'); // 80 >= 58.8
  assert.equal(rec[0].status, 'fail'); // 80 < 83.3
  assert.equal(min[0].table, '3.5.5');
});

test('an arc without a spiral needs a radius above table 3.6.2', () => {
  const run = (R) => {
    const dens = densifyAlignment(ORIGIN, [
      { kind: 'line', length_m: 500 },
      { kind: 'arc', length_m: 600, curvature_per_m: 1 / R },
      { kind: 'line', length_m: 500 }
    ], {});
    const st = engineStations(dens);
    return check(main({ length_m: st.at(-1) }), [], { alignment_profile: { ...dens.centerline_profile, engine_stations_m: st } });
  };
  const tight = run(1000);
  const a = one(tight.rows, /spiral omission radius, minimum/);
  assert.equal(a.limit, 1450); // Vd 100: 容許最小 1450, 建議 2900
  assert.equal(a.status, 'fail');
  assert.equal(one(tight.rows, /spiral omission radius, recommended/).limit, 2900);
  const wide = run(3000);
  assert.equal(one(wide.rows, /spiral omission radius, minimum/).status, 'pass');
  assert.equal(one(wide.rows, /spiral omission radius, recommended/).status, 'pass');
  assert.equal(a.table, '3.6.2');
});

test('merge and diverge areas use the strict 4.3.2.1 grade and say the +1% relaxation is not modelled', () => {
  const res = check(main({ grade_pct: 3 }), [
    { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 2000, ramp_design_speed_kph: 40 }
  ]);
  const g = one(res.rows, /diverge area grade/, 'x1');
  assert.equal(g.limit, 2); // Vd 100: 2% (table 4.3.2.1)
  assert.equal(g.value, 3);
  assert.equal(g.status, 'fail');
  assert.equal(g.table, '4.3.2.1');
  assert.match(g.item, /not modelled/);
  // The mainline grade itself is within table 3.10.2 (5 maximum, 4 recommended at Vd 100).
  assert.equal(one(res.rows, /mainline grade, maximum/).limit, 5);
  assert.equal(one(res.rows, /mainline grade, maximum/).status, 'pass');
  assert.equal(one(res.rows, /mainline grade, recommended/).limit, 4);
  assert.equal(one(res.rows, /mainline grade, recommended/).status, 'pass');
  // DL is scaled by the decel factor for +3% (0.88); the exit's own length is the scaled table value, so it passes.
  const dl = one(res.rows, /^DL length/, 'x1');
  assert.equal(dl.limit, 145 * 0.88);
  assert.equal(dl.status, 'pass');
});

test('AL and BL limits are the table value times the grade factor, and a user length below it fails', () => {
  // Vd 100, V' 40: AL 330, BL 150 (table 4.3.8.4); +3% accel factor 1.5 at Vd 100 (table 4.3.8.5). AT and ML are not scaled.
  const scaled = check(main({ grade_pct: 3 }), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 }
  ]);
  assert.equal(one(scaled.rows, /^AL length/, 'e1').limit, 330 * 1.5);
  assert.equal(one(scaled.rows, /^AL length/, 'e1').status, 'pass');
  assert.equal(one(scaled.rows, /^BL length/, 'e1').limit, 150 * 1.5);
  assert.equal(one(scaled.rows, /^AT length/, 'e1').limit, 85);
  assert.equal(one(scaled.rows, /^ML length/, 'e1').limit, 130);
  assert.match(one(scaled.rows, /^AL length/, 'e1').cell, /4\.3\.8\.5/);
  const short = check(main({ grade_pct: 3 }), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40, lengths: { al_m: 330, bl_m: 150 } }
  ]);
  assert.equal(one(short.rows, /^AL length/, 'e1').status, 'fail'); // the unscaled table length is short on a grade
  assert.equal(one(short.rows, /^BL length/, 'e1').status, 'fail');
  // A grade beyond +-6% has no factor: not_tabulated, never pass.
  const steep = check(main({ grade_pct: 7 }), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 }
  ]);
  assert.equal(one(steep.rows, /^AL length/, 'e1').status, 'not_tabulated');
});

function gradedCase(grade, els, over = {}) {
  const dens = densifyAlignment(ORIGIN, [{ kind: 'line', length_m: 5000 }], { grade_pct: typeof grade === 'function' ? grade : () => grade });
  const st = engineStations(dens);
  return check(main({ length_m: st.at(-1), ...over }), els, { alignment_profile: { ...dens.centerline_profile, engine_stations_m: st } });
}

test('the AL, BL and DL grade factor takes the most adverse profile grade over the span (F0-T6c)', () => {
  // The layout is sized on mainline grade 0 (330 and 150 at Vd 100, V' 40); the profile climbs +4%: accel factor 1.7 (table 4.3.8.5).
  const up = gradedCase(4, [{ kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 }]);
  const al = one(up.rows, /^AL length/, 'e1');
  assert.equal(al.limit, 330 * 1.7); // 561
  assert.equal(al.value, 330);
  assert.equal(al.status, 'fail');
  assert.match(al.cell, /alignment_profile/);
  assert.equal(one(up.rows, /^BL length/, 'e1').limit, 150 * 1.7);
  assert.equal(one(up.rows, /^AT length/, 'e1').limit, 85); // AT and ML are not scaled
  // Descent -4%: the decel factor is 1.21 (DL 145 -> 175.45), the accel factor 0.75.
  const down = gradedCase(-4, [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 },
    { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 3000, ramp_design_speed_kph: 40 }
  ]);
  const dl = one(down.rows, /^DL length/, 'x1');
  assert.equal(dl.limit, 145 * 1.21);
  assert.equal(dl.value, 145);
  assert.equal(dl.status, 'fail');
  assert.equal(one(down.rows, /^AL length/, 'e1').limit, 330 * 0.75);
  // Accel takes the maximum and decel the minimum of a profile that climbs on the entrance and falls on the exit.
  const mixed = gradedCase((x) => (x < 2000 ? 4 : -4), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 },
    { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 3000, ramp_design_speed_kph: 40 }
  ]);
  assert.equal(one(mixed.rows, /^AL length/, 'e1').limit, 330 * 1.7);
  assert.equal(one(mixed.rows, /^DL length/, 'x1').limit, 145 * 1.21);
  // Without a profile grade, the element's own grade is used (and the cell says so).
  const own = check(main({ grade_pct: 3 }), [{ kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 }]);
  assert.match(one(own.rows, /^AL length/, 'e1').cell, /元件 grade_pct/);
});

test('Lr/2 applies to an exit followed by an entrance, and per-side pairs are rows even across a left exit', () => {
  const lr2 = check(main(), [
    { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1500, ramp_design_speed_kph: 40 },
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1600, ramp_lanes: 1, ramp_design_speed_kph: 40 }
  ]);
  const min = one(lr2.rows, /nose distance, minimum \(Lr\/2\)/, 'x1->e1');
  assert.equal(min.limit, 150 / 2);
  assert.equal(min.status, 'pass'); // 100 >= 75
  const rec = one(lr2.rows, /nose distance, recommended \(Lr\/2\)/, 'x1->e1');
  assert.equal(rec.limit, 280 / 2);
  assert.equal(rec.status, 'fail'); // 100 < 140
  // A left exit between a right entrance and a right exit: the same-side pair still gets its own 2Lr row.
  const cross = check(main(), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 },
    { kind: 'exit_parallel', id: 'xL', side: 'left', at_m: 1100, ramp_design_speed_kph: 40 },
    { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1250, ramp_design_speed_kph: 40 }
  ]);
  assert.equal(one(cross.rows, /nose distance, minimum/, 'e1->x1').limit, 300);
  assert.equal(one(cross.rows, /nose distance, minimum/, 'e1->x1').status, 'fail');
});

test('the diverge N_C <= row fails when a through lane is dropped at the nose, and a weave inside a tunnel fails (宜)', () => {
  // Lane drop taper 175 m ends at the exit nose 2000: three through lanes before, two after, one-lane exit: limit 2 + 1 - 1 = 2.
  const drop = check(main(), [
    { kind: 'lane_drop', id: 'd1', at_m: 1825, lane_index: 2 },
    { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 2000, ramp_design_speed_kph: 40 }
  ]);
  const le = one(drop.rows, /lane balance at diverge.*<=/, 'x1');
  assert.equal(le.value, 3);
  assert.equal(le.limit, 2);
  assert.equal(le.status, 'fail');
  assert.equal(one(drop.rows, /lane balance at diverge.*>=/, 'x1').status, 'pass');
  const w = check(main({ tunnels: [{ id: 't1', start_m: 1100, end_m: 1200 }] }), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 },
    { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1400, ramp_design_speed_kph: 40 },
    { kind: 'weave', id: 'w1', entrance_id: 'e1', exit_id: 'x1' }
  ]);
  const wr = one(w.rows, /inside a tunnel \(宜\)$/, 'w1');
  assert.equal(wr.value, 100); // the nose-to-nose span [1000, 1400] contains the whole 100 m tunnel
  assert.equal(wr.status, 'fail');
});

test('mainline lane width and shoulder rows pin their limits and fail cases', () => {
  const res = check(main({ lane_width_m: 3.25 }), [
    { kind: 'shoulder', side: 'right', width_m: 0.4 },
    { kind: 'shoulder', side: 'left', width_m: 1.0 }
  ]);
  const lw = one(res.rows, /mainline lane width, minimum/);
  assert.equal(lw.limit, 3.5);
  assert.equal(lw.status, 'fail');
  assert.equal(one(res.rows, /mainline lane width, maximum/).limit, 3.75);
  assert.equal(one(res.rows, /mainline lane width, maximum/).status, 'pass');
  const r = one(res.rows, /shoulder width, minimum/, 'shoulder_right');
  assert.equal(r.limit, 0.5);
  assert.equal(r.status, 'fail');
  assert.equal(one(res.rows, /shoulder width, recommended \(宜\)/, 'shoulder_right').status, 'fail');
  assert.equal(one(res.rows, /shoulder width, minimum/, 'shoulder_left').status, 'pass');
  const rl = one(res.rows, /shoulder width, recommended \(宜\)/, 'shoulder_left');
  assert.equal(rl.limit, 1.8);
  assert.equal(rl.status, 'fail');
});

test('a ramp linked to an element must carry the same design speed, and a broken element record is named', () => {
  const layout = layoutFreewayElements(main(), [{ kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 60 }]);
  const base = { mainline: main(), sections: layout.sections, elements: layout.elements, alignment_profile: null };
  assert.doesNotThrow(() => checkFreewayDesign({ ...base, ramps: [{ id: 'r1', type: 'semi_direct', design_speed_kph: 60, element_id: 'e1' }] }));
  assert.throws(() => checkFreewayDesign({ ...base, ramps: [{ id: 'r1', type: 'semi_direct', design_speed_kph: 50, element_id: 'e1' }] }), /ramp r1.*differs/);
  assert.throws(() => checkFreewayDesign({ ...base, ramps: [{ id: 'r1', type: 'semi_direct', design_speed_kph: 60, element_id: 'nope' }] }), /ramp r1.*element_id/);
  assert.throws(() => checkFreewayDesign({ ...base, elements: [{ kind: 'entrance_parallel', id: 'z' }] }), /z: stations\.nose_m/);
});

test('merge and diverge areas check the mainline radius and superelevation (4.3.2.2)', () => {
  const dens = densifyAlignment(ORIGIN, [
    { kind: 'line', length_m: 500 },
    { kind: 'clothoid', length_m: 200, curvature_start_per_m: 0, curvature_end_per_m: 1 / 800 },
    { kind: 'arc', length_m: 3000, curvature_per_m: 1 / 800 },
    { kind: 'line', length_m: 800 }
  ], { grade_pct: () => 0, superelevation: (s) => (s > 700 && s < 3700 ? 0.04 : 0) });
  const st = engineStations(dens);
  const m = main({ length_m: st.at(-1) });
  const res = check(m, [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 2000, ramp_lanes: 1, ramp_design_speed_kph: 60 }
  ], { alignment_profile: { ...dens.centerline_profile, engine_stations_m: st } });
  const rmin = one(res.rows, /merge area radius, minimum/, 'e1');
  assert.equal(rmin.limit, 1000); // Vd 100: 容許最小 1000, 建議 1700
  assert.ok(near(rmin.value, 800, 1e-6));
  assert.equal(rmin.status, 'fail');
  assert.equal(one(res.rows, /merge area radius, recommended/, 'e1').limit, 1700);
  const e = one(res.rows, /merge area superelevation/, 'e1');
  assert.equal(e.limit, 0.03);
  assert.equal(e.value, 0.04);
  assert.equal(e.status, 'fail');
  assert.equal(e.table, '4.3.2.2');
});

test('an untabulated cell is reported not_tabulated and counted separately', () => {
  // Vd 120 with V' 90: AL 240 is tabulated, BL is a "—" cell (table 4.3.8.4).
  const res = check(main({ design_speed_kph: 120 }), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 90 }
  ]);
  const bl = one(res.rows, /^BL length/, 'e1');
  assert.equal(bl.status, 'not_tabulated');
  assert.equal(bl.value, null);
  assert.equal(bl.limit, null);
  assert.equal(bl.table, '4.3.8.4');
  assert.equal(one(res.rows, /^AL length/, 'e1').status, 'pass');
  assert.equal(res.summary.not_tabulated, res.rows.filter((r) => r.status === 'not_tabulated').length);
  assert.ok(res.summary.not_tabulated >= 1);
  assert.equal(res.summary.pass + res.summary.fail + res.summary.not_tabulated, res.rows.length);
  // Vd 95 is between rows: nothing keyed on it may pass.
  const m95 = check(main({ design_speed_kph: 95 }), [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 },
    { kind: 'shoulder', side: 'right' }
  ]);
  for (const re of [/^AT length/, /^ML length/, /^AL length/, /^BL length/, /mainline grade, maximum/, /mainline grade, recommended/]) {
    assert.equal(one(m95.rows, re).status, 'not_tabulated', String(re));
  }
});

test('every row names its table and cell', () => {
  const g = gentleAlignment();
  const m = main({ length_m: g.length_m, tunnels: [{ id: 't1', start_m: 800, end_m: 1200 }] });
  const res = check(m, [
    { kind: 'shoulder', side: 'right' },
    { kind: 'shoulder', side: 'left', width_m: 0.4 },
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 2, ramp_design_speed_kph: 60 },
    { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1250, ramp_lanes: 2, ramp_design_speed_kph: 60 },
    { kind: 'exit_direct', id: 'd1', side: 'left', at_m: 3000 },
    { kind: 'weave', id: 'w1', entrance_id: 'e1', exit_id: 'x1' },
    { kind: 'lane_drop', id: 'ld1', at_m: 3500, lane_index: 2 }
  ], {
    alignment_profile: g.profile,
    ramps: [RAMP_OK, { ...RAMP_OK, id: 'r2', type: 'cd_road', design_speed_kph: 90, inner_radius_m: 47 }]
  });
  assert.ok(res.rows.length > 40);
  for (const r of res.rows) {
    assert.equal(typeof r.item, 'string');
    assert.ok(r.item.length > 0);
    assert.ok(r.element_id === null || typeof r.element_id === 'string');
    assert.ok(r.value === null || Number.isFinite(r.value), `${r.item} value`);
    assert.ok(r.limit === null || Number.isFinite(r.limit), `${r.item} limit`);
    assert.ok(r.comparison === '>=' || r.comparison === '<=', `${r.item} comparison`);
    assert.ok(typeof r.table === 'string' && r.table.length > 0, `${r.item} table`);
    assert.ok(typeof r.cell === 'string' && r.cell.length > 0, `${r.item} cell`);
    assert.ok(['pass', 'fail', 'not_tabulated'].includes(r.status), `${r.item} status`);
    if (r.status === 'not_tabulated') assert.equal(r.limit, null, `${r.item} not_tabulated carries no limit`);
  }
  assert.equal(res.summary.pass + res.summary.fail + res.summary.not_tabulated, res.rows.length);
});

test('ramp design speed: the 50-80% band is a normal row and the type floor is an advisory (不宜) row (F0-T2c)', () => {
  const res = check(main(), [], { ramps: [{ id: 'rd', type: 'direct', design_speed_kph: 55 }] });
  assert.equal(one(res.rows, /ramp design speed, minimum$/, 'rd').limit, 50);
  assert.equal(one(res.rows, /ramp design speed, minimum$/, 'rd').status, 'pass');
  assert.equal(one(res.rows, /ramp design speed, maximum$/, 'rd').limit, 80);
  assert.equal(one(res.rows, /ramp design speed, maximum$/, 'rd').status, 'pass');
  const floor = one(res.rows, /\(不宜\)$/, 'rd');
  assert.match(floor.item, /type floor/);
  assert.equal(floor.limit, 60); // direct ramps 不宜低於 60
  assert.equal(floor.comparison, '>=');
  assert.equal(floor.status, 'fail');
  assert.equal(floor.table, '4.3.6');
  // No 80 km/h cap: 85 km/h at Vd 120 is inside the band (max 96).
  const fast = check(main({ design_speed_kph: 120 }), [], { ramps: [{ id: 'rf', type: 'direct', design_speed_kph: 85 }] });
  assert.equal(one(fast.rows, /ramp design speed, maximum$/, 'rf').limit, 96);
  assert.equal(one(fast.rows, /ramp design speed, maximum$/, 'rf').status, 'pass');
  // Table 4.3.6.1 stops at 80: grade at 85 is not tabulated.
  const g = check(main({ design_speed_kph: 120 }), [], { ramps: [{ id: 'rf', type: 'direct', design_speed_kph: 85, max_grade_pct: 4 }] });
  assert.equal(one(g.rows, /ramp grade, maximum/, 'rf').status, 'not_tabulated');
  // A type floor above the band's top is not a violation: the 規範 points to a collector-distributor road (point (2)).
  const low = check(main({ design_speed_kph: 60 }), [], { ramps: [{ id: 'rl', type: 'direct', design_speed_kph: 40 }] });
  const lf = one(low.rows, /\(不宜\)$/, 'rl');
  // F0-T6d: not judged, so not a pass and not a fail; counted as not_tabulated, with the §4.3.6 point 1 (2) consequence in the cell.
  assert.equal(lf.status, 'not_tabulated');
  assert.equal(lf.limit, null);
  assert.match(lf.cell, /高於/);
  assert.match(lf.cell, /集散道路/);
  assert.equal(low.summary.not_tabulated >= 1, true);
  assert.equal(one(low.rows, /ramp design speed, maximum$/, 'rl').limit, 48);
});

test('the collector-distributor road band 60-80 is 宜, reported as rows ending (宜)', () => {
  const res = check(main(), [], { ramps: [{ id: 'cd', type: 'cd_road', design_speed_kph: 90 }] });
  const rows = pick(res.rows, /^ramp design speed/, 'cd');
  assert.equal(rows.length, 2);
  for (const r of rows) assert.match(r.item, /\(宜\)$/);
  const max = rows.find((r) => r.comparison === '<=');
  assert.equal(max.limit, 80);
  assert.equal(max.status, 'fail');
  const min = rows.find((r) => r.comparison === '>=');
  assert.equal(min.limit, 60);
  assert.equal(min.status, 'pass');
});

test('ramp grade, width and shoulders follow tables 4.3.6.1 and 4.3.6.2', () => {
  const ramp = {
    id: 'rw', type: 'semi_direct', design_speed_kph: 50, max_grade_pct: 9, inner_radius_m: 50,
    layout: 'single', design_vehicle: 'medium_truck', carriageway_width_m: 4.5, shoulder_left_m: 0.4, shoulder_right_m: 1.5
  };
  const res = check(main(), [], { ramps: [ramp] });
  assert.equal(one(res.rows, /ramp grade, maximum/, 'rw').limit, 8.5); // V = 50: 容許最大 8.5, 建議 5.5
  assert.equal(one(res.rows, /ramp grade, maximum/, 'rw').status, 'fail');
  assert.equal(one(res.rows, /ramp grade, recommended/, 'rw').limit, 5.5);
  const w = one(res.rows, /ramp carriageway width/, 'rw');
  assert.equal(w.limit, 4.6); // R = 50, 單車道, 中型貨車
  assert.equal(w.status, 'fail');
  assert.equal(w.table, '4.3.6.2');
  const left = one(res.rows, /ramp shoulder, minimum \(left\)/, 'rw');
  assert.equal(left.limit, 0.5);
  assert.equal(left.status, 'fail');
  assert.equal(one(res.rows, /ramp shoulder, minimum \(right\)/, 'rw').status, 'pass');
  const rec = one(res.rows, /ramp right shoulder, recommended \(宜\)/, 'rw');
  assert.equal(rec.limit, 1.8);
  assert.equal(rec.status, 'fail');
  // Note (3): carriageway plus both shoulders is 不宜 above the minimum width plus 3.0 m: 4.5 + 0.4 + 1.5 = 6.4 <= 4.6 + 3.0.
  const total = one(res.rows, /ramp carriageway plus shoulders.*\(不宜\)/, 'rw');
  assert.ok(near(total.value, 6.4));
  assert.ok(near(total.limit, 7.6));
  assert.equal(total.comparison, '<=');
  assert.equal(total.status, 'pass');
  // An inner radius between rows (47 m) has no row in table 4.3.6.2.
  const between = check(main(), [], { ramps: [{ ...ramp, id: 'rb', inner_radius_m: 47 }] });
  assert.equal(one(between.rows, /ramp carriageway width/, 'rb').status, 'not_tabulated');
  assert.equal(one(between.rows, /ramp carriageway plus shoulders/, 'rb').status, 'not_tabulated');
});

test('merges, diverges and weaves inside a tunnel, and an exit nose within 300 m of a tunnel exit, are (宜) fails', () => {
  const m = main({ tunnels: [{ id: 't1', start_m: 1500, end_m: 2500 }] });
  const res = check(m, [
    { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 2000, ramp_lanes: 1, ramp_design_speed_kph: 60 },
    { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 2700, ramp_design_speed_kph: 60 },
    { kind: 'exit_parallel', id: 'x2', side: 'right', at_m: 3500, ramp_design_speed_kph: 60 }
  ]);
  const inside = one(res.rows, /inside a tunnel \(宜\)$/, 'e1');
  assert.equal(inside.status, 'fail');
  assert.equal(inside.comparison, '<=');
  assert.equal(inside.limit, 0);
  assert.ok(inside.value > 0);
  assert.equal(inside.table, '2.15');
  assert.equal(one(res.rows, /inside a tunnel \(宜\)$/, 'x1').status, 'pass');
  const near1 = one(res.rows, /after tunnel exit \(宜\)$/, 'x1');
  assert.equal(near1.value, 200);
  assert.equal(near1.limit, 300);
  assert.equal(near1.status, 'fail');
  assert.equal(near1.table, '4.3.8');
  assert.equal(one(res.rows, /after tunnel exit \(宜\)$/, 'x2').status, 'pass');
  // The entrance is inside the tunnel, so no exit-distance row is made for it.
  assert.equal(pick(res.rows, /after tunnel exit/, 'e1').length, 0);
});

test('malformed input throws; non-compliance never does', () => {
  const layout = layoutFreewayElements(main(), []);
  const ok = { mainline: main(), sections: layout.sections, elements: layout.elements, alignment_profile: null, ramps: [] };
  assert.doesNotThrow(() => checkFreewayDesign(ok));
  assert.throws(() => checkFreewayDesign({ ...ok, mainline: null }), /mainline/);
  assert.throws(() => checkFreewayDesign({ ...ok, mainline: main({ lanes: 0 }) }), /lanes/);
  assert.throws(() => checkFreewayDesign({ ...ok, sections: null }), /sections/);
  assert.throws(() => checkFreewayDesign({ ...ok, elements: 'x' }), /elements/);
  assert.throws(() => checkFreewayDesign({ ...ok, mainline: main({ design_speed_kph: 0 }) }), /design_speed_kph/);
  assert.throws(() => checkFreewayDesign({ ...ok, ramps: [{ id: 'r', type: 'bogus', design_speed_kph: 50 }] }), /ramp r/);
  assert.throws(() => checkFreewayDesign({ ...ok, mainline: main({ tunnels: [{ id: 't', start_m: 5, end_m: 1 }] }) }), /tunnel/);
  const dens = densifyAlignment(ORIGIN, [{ kind: 'arc', length_m: 300, curvature_per_m: 1 / 500 }], {});
  const noEmax = main();
  delete noEmax.emax;
  assert.throws(() => checkFreewayDesign({ ...ok, mainline: noEmax, alignment_profile: dens.centerline_profile }), /emax/);
  assert.throws(() => checkFreewayDesign({ ...ok, alignment_profile: { ...dens.centerline_profile, s_m: [0, 1] } }), /alignment_profile/);
});

test('a design speed with no table row never throws and never passes a table item (F0-T6e)', () => {
  for (const vd of [20, 25, 95, 130]) {
    const m = main({ design_speed_kph: vd });
    const res = check(m, [
      { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40, lengths: { at_m: 85, ml_m: 130, al_m: 330, bl_m: 150 } },
      { kind: 'exit_direct', id: 'd1', side: 'right', at_m: 3000, lengths: { ds_m: 160 } }
    ], { ramps: [{ id: 'r1', type: 'direct', design_speed_kph: 15 }] });
    for (const re of [/^AT length/, /^ML length/, /^AL length/, /^BL length/]) assert.equal(one(res.rows, re, 'e1').status, 'not_tabulated', `${vd} ${re}`);
    assert.equal(one(res.rows, /^DS length/, 'd1').status, 'not_tabulated', `${vd} DS`);
    assert.equal(one(res.rows, /mainline lane width, minimum/).status, vd >= 80 ? 'pass' : 'not_tabulated', `${vd} lane width`);
    assert.equal(res.summary.pass + res.summary.fail + res.summary.not_tabulated, res.rows.length);
    assert.ok(res.summary.not_tabulated >= 5);
  }
});

test('every arc compares its superelevation with mainline.emax (spec §5.1, F0-T6f)', () => {
  // Arc R = 500 carries e = 0.05 (under emax 0.06: pass) in the first case and 0.07 (over: fail) in the second.
  const run = (e) => {
    const dens = densifyAlignment(ORIGIN, [
      { kind: 'line', length_m: 500 },
      { kind: 'arc', length_m: 400, curvature_per_m: 1 / 500 },
      { kind: 'line', length_m: 200 },
      { kind: 'arc', length_m: 300, curvature_per_m: -1 / 800 },
      { kind: 'line', length_m: 500 }
    ], { superelevation: (s) => (s > 500 && s < 900 ? e : s > 1100 && s < 1400 ? -0.03 : 0) });
    const st = engineStations(dens);
    return check(main({ length_m: st.at(-1) }), [], { alignment_profile: { ...dens.centerline_profile, engine_stations_m: st } });
  };
  const ok = run(0.05);
  const rows = pick(ok.rows, /arc superelevation/);
  assert.equal(rows.length, 2); // one row per arc
  for (const r of rows) {
    assert.equal(r.limit, 0.06);
    assert.equal(r.comparison, '<=');
    assert.equal(r.status, 'pass');
  }
  assert.ok(near(rows[0].value, 0.05, 1e-12));
  assert.ok(near(rows[1].value, 0.03, 1e-12)); // a left arc's e is compared by magnitude
  const over = one(run(0.07).rows, /arc superelevation/, rows[0].element_id);
  assert.ok(near(over.value, 0.07, 1e-12));
  assert.equal(over.status, 'fail');
  // No superelevation array: no row (a missing input hides its rows).
  assert.equal(pick(spiralCase().rows, /arc superelevation/).length, 0);
});

test('a required window clipped below its R30 length makes the layout unbuildable (F0-T7f)', () => {
  const els = [{ kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 2000, ramp_design_speed_kph: 60 }];
  const clip = { element_id: 'x1', lane_pair: ['through-1', 'through-0.1'], required_m: 315, kept_m: 21, clipped_by: 'the end-merge seam at 515' };
  const res = check(main(), els, { window_clips: [clip] });
  assert.equal(res.buildable, false);
  assert.deepEqual(res.unbuildable_reasons, ['required window for x1 clipped to 21 m by the end-merge seam at 515; R30 needs 315 m']);
  // A clip that keeps the full length is recorded but does not block.
  assert.equal(check(main(), els, { window_clips: [{ ...clip, kept_m: 315 }] }).buildable, true);
  assert.equal(check(main(), els, { window_clips: [] }).buildable, true);
  assert.throws(() => check(main(), els, { window_clips: [{ ...clip, kept_m: 'x' }] }), /window_clips/);
  // N-3: the key is element_id; the old exit_id key is no longer read, and a dead-end entrance id is a valid owner.
  assert.throws(() => check(main(), els, { window_clips: [{ ...clip, element_id: undefined, exit_id: 'x1' }] }), /window_clips/);
  const ent = check(main(), els, { window_clips: [{ ...clip, element_id: 'e1', required_m: 100, kept_m: 40 }] });
  assert.deepEqual(ent.unbuildable_reasons, ['required window for e1 clipped to 40 m by the end-merge seam at 515; R30 needs 100 m']);
});
