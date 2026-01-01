// Task 2 (G12 F0): design-code tables. Every expected cell is read from the signed sources
// (spec section 4 and research/g12-equivalence/design-code-appendix-a.md), never from DESIGN_CODE.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as dc from './freeway-design-code.mjs';

const { DESIGN_CODE } = dc;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SPEC_PATH = path.join(ROOT, 'docs/superpowers/specs/2026-11-27-g12-freeway-interchange-design.md');
const APPX_PATH = path.join(ROOT, 'research/g12-equivalence/design-code-appendix-a.md');
const specLines = fs.readFileSync(SPEC_PATH, 'utf8').split('\n');
const appxLines = fs.readFileSync(APPX_PATH, 'utf8').split('\n');

// Spec section 4 only: other sections cite the same table ids in passing.
const s4a = specLines.findIndex((l) => l.startsWith('## 4. '));
const s4b = specLines.findIndex((l) => l.startsWith('## 5. '));
assert.ok(s4a >= 0 && s4b > s4a, 'spec section 4 not found');
const sec4 = specLines.slice(s4a, s4b);

const MINUS = /[-−]/;
function conv(cell) {
  const t = cell.trim();
  if (t === '' || t === '—') return null;
  let m;
  if ((m = /^([+\-−])?(\d+(?:\.\d+)?)$/.exec(t))) return (m[1] && MINUS.test(m[1]) ? -1 : 1) * Number(m[2]);
  if ((m = /^(\d+)\/(\d+)$/.exec(t))) return Number(m[1]) / Number(m[2]);
  if ((m = /=\s*(\d+)$/.exec(t))) return Number(m[1]); // header such as "匝道 V′ = 90" or "加速 Vd=120"
  return t;
}
function tableIdRe(id) {
  return new RegExp(`表 ${id.replace(/\./g, '\\.')}(?!\\d|\\.\\d)`);
}
function pipeTableAfter(lines, lineRe, id) {
  const i = lines.findIndex((l) => lineRe.test(l));
  assert.ok(i >= 0, `source table ${id} not found (marker ${lineRe})`);
  let j = i;
  while (j < lines.length && !lines[j].startsWith('|')) j += 1;
  assert.ok(j < lines.length, `no pipe table after the line naming ${id}`);
  const raw = [];
  while (j < lines.length && lines[j].startsWith('|')) {
    raw.push(lines[j].replace(/^\|/, '').replace(/\|\s*$/, '').split('|'));
    j += 1;
  }
  const width = raw[0].length;
  for (const r of raw) assert.equal(r.length, width, `table ${id}: a row has ${r.length} cells, header has ${width}`);
  return { raw: raw.slice(2), columns: raw[0].map(conv) };
}
function specPipe(id, lineRe = tableIdRe(id)) {
  return pipeTableAfter(sec4, lineRe, id);
}
function appxPipe(id) {
  return pipeTableAfter(appxLines, new RegExp(`\\*\\*Table ${id.replace(/\./g, '\\.')}\\b`), id);
}
function plainRows(t) {
  return t.raw.map((r) => r.map(conv));
}
function pairRows(t) {
  return t.raw.map((r) => r.map((c, k) => {
    if (k < 3) return conv(c);
    const x = c.trim();
    if (x === '' || x === '—') return [null, null];
    const parts = x.split('／');
    assert.equal(parts.length, 2, `4.3.8.4 cell "${x}"`);
    return parts.map(conv);
  }));
}
function specInlineLine(id) {
  const re = tableIdRe(id);
  const line = sec4.find((l) => re.test(l));
  assert.ok(line, `inline list for table ${id} not found in spec section 4`);
  return line;
}
function inlineItems(id, itemRe) {
  const items = [...specInlineLine(id).matchAll(itemRe)];
  assert.ok(items.length > 0, `no items parsed for table ${id}`);
  return items;
}

function cv(label, c, table, expected, reading) {
  assert.equal(c.table, table, `${label}: table id`);
  assert.equal(typeof c.cell, 'string', `${label}: cell`);
  assert.ok(c.cell.length > 0, `${label}: cell`);
  if (expected === null) {
    assert.equal(c.status, 'not_tabulated', `${label}: expected not_tabulated, got ${JSON.stringify(c)}`);
    assert.equal(Object.hasOwn(c, 'value'), false, `${label}: a not_tabulated cell has no value`);
  } else {
    assert.equal(c.status, 'value', `${label}: expected ${expected}, got ${JSON.stringify(c)}`);
    assert.equal(c.value, expected, `${label}: value`);
    assert.equal(c.reading, reading, `${label}: reading`);
  }
}

const SPEC_READING = '全文';
const APPX_READING = 'text layer';
const IDS = ['1.4.1', '2.2.1', '3.2', '3.3.1.3', '3.4', '3.5.1', '3.5.4', '3.6.2', '3.10.2', '4.3.2.1', '4.3.2.2',
  '4.3.6.1', '4.3.6.2', '4.3.8.1', '4.3.8.2', '4.3.8.3', '4.3.8.4', '4.3.8.5', '4.3.9'];
const APPX_IDS = new Set(['3.3.1.3', '4.3.6.2', '3.10.2', '3.5.4']);

test('DESIGN_CODE is a frozen object keyed by the nineteen table ids, each with title, source, reading, rows', () => {
  assert.deepEqual(Object.keys(DESIGN_CODE).sort(), [...IDS].sort());
  const deepFrozen = (o) => {
    assert.ok(Object.isFrozen(o));
    if (o && typeof o === 'object') for (const v of Object.values(o)) if (v && typeof v === 'object') deepFrozen(v);
  };
  deepFrozen(DESIGN_CODE);
  for (const id of IDS) {
    const e = DESIGN_CODE[id];
    assert.equal(typeof e.title, 'string', id);
    assert.ok(Array.isArray(e.rows) && e.rows.length > 0, id);
    if (APPX_IDS.has(id)) {
      assert.equal(e.source, '規範 text layer', id);
      assert.equal(e.reading, APPX_READING, id);
    } else {
      assert.match(e.source, /^§4\.\d$/, id);
      assert.equal(e.reading, SPEC_READING, id);
    }
  }
});

test('every cell of every source table matches DESIGN_CODE', () => {
  const same = (id, expectedColumns, expectedRows) => {
    assert.deepStrictEqual([...DESIGN_CODE[id].columns], expectedColumns, `${id} columns`);
    assert.deepStrictEqual(DESIGN_CODE[id].rows.map((r) => [...r]), expectedRows, `${id} rows`);
  };
  // Pipe tables in spec section 4.
  for (const id of ['1.4.1', '3.4', '4.3.6.1', '4.3.8.1', '4.3.8.5']) {
    const t = specPipe(id);
    same(id, t.columns, plainRows(t));
  }
  const t4 = specPipe('4.3.8.4');
  same('4.3.8.4', t4.columns, pairRows(t4));
  const t23 = specPipe('4.3.8.2', /表 4\.3\.8\.2、4\.3\.8\.3/);
  const rows23 = plainRows(t23);
  assert.equal(rows23.length, 3, '4.3.8.2/4.3.8.3 table has three rows');
  same('4.3.8.2', t23.columns, rows23.slice(0, 2));
  same('4.3.8.3', t23.columns, rows23.slice(2));
  const t49 = specPipe('4.3.9', /規範 §4\.3\.9；表 4\.3\.9/);
  same('4.3.9', t49.columns, plainRows(t49));
  // Appendix A tables.
  for (const id of ['3.3.1.3', '4.3.6.2', '3.10.2', '3.5.4']) {
    const t = appxPipe(id);
    same(id, t.columns, plainRows(t));
  }
  // Inline lists in spec section 4.
  const fs32 = inlineItems('3.2', /(\d+)：(\d\.\d+)/g).map((m) => [Number(m[1]), Number(m[2])]);
  assert.deepStrictEqual(DESIGN_CODE['3.2'].rows.map((r) => [...r]), fs32, '3.2 rows');
  const s362 = inlineItems('3.6.2', /(\d+)：(\d+)／(\d+)/g).map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
  assert.deepStrictEqual(DESIGN_CODE['3.6.2'].rows.map((r) => [...r]), s362, '3.6.2 rows');
  const tabSpeeds = specPipe('3.4').raw.map((r) => Number(r[0])); // tabulated design speeds, from the signed table 3.4
  const g4321 = [];
  for (const m of inlineItems('4.3.2.1', /(\d+)(?:–(\d+))?：(\d+)%/g)) {
    const hi = Number(m[1]);
    const lo = m[2] === undefined ? hi : Number(m[2]);
    for (const v of tabSpeeds.filter((x) => x <= hi && x >= lo)) g4321.push([v, Number(m[3])]);
  }
  g4321.sort((a, b) => b[0] - a[0]);
  assert.deepStrictEqual(DESIGN_CODE['4.3.2.1'].rows.map((r) => [...r]), g4321, '4.3.2.1 rows');
  const r4322 = inlineItems('4.3.2.2', /(\d+)：(\d+)／(\d+)/g).map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
  assert.deepStrictEqual(DESIGN_CODE['4.3.2.2'].rows.map((r) => r.slice(0, 3)), r4322, '4.3.2.2 radii');
});

test('every cell of every source table is reachable through its lookup function', () => {
  // 3.4
  for (const r of plainRows(specPipe('3.4'))) {
    specPipe('3.4').columns.slice(1).forEach((emax, k) => cv(`3.4 ${r[0]}/${emax}`, dc.minimumRadius(r[0], emax), '3.4', r[k + 1], SPEC_READING));
  }
  // 3.2, 3.6.2
  for (const m of inlineItems('3.2', /(\d+)：(\d\.\d+)/g)) cv(`3.2 ${m[1]}`, dc.frictionCoefficient(Number(m[1])), '3.2', Number(m[2]), SPEC_READING);
  for (const m of inlineItems('3.6.2', /(\d+)：(\d+)／(\d+)/g)) {
    const o = dc.spiralOmissionRadius(Number(m[1]));
    cv(`3.6.2 ${m[1]} allowed`, o.allowed, '3.6.2', Number(m[2]), SPEC_READING);
    cv(`3.6.2 ${m[1]} recommended`, o.recommended, '3.6.2', Number(m[3]), SPEC_READING);
  }
  // 4.3.2.1, 4.3.2.2
  const tabSpeeds = specPipe('3.4').raw.map((r) => Number(r[0]));
  for (const m of inlineItems('4.3.2.1', /(\d+)(?:–(\d+))?：(\d+)%/g)) {
    const hi = Number(m[1]);
    const lo = m[2] === undefined ? hi : Number(m[2]);
    for (const v of tabSpeeds.filter((x) => x <= hi && x >= lo)) cv(`4.3.2.1 ${v}`, dc.divergeMergeGrade(v), '4.3.2.1', Number(m[3]), SPEC_READING);
  }
  for (const m of inlineItems('4.3.2.2', /(\d+)：(\d+)／(\d+)/g)) {
    const o = dc.divergeMergeRadius(Number(m[1]));
    cv(`4.3.2.2 ${m[1]} recommended`, o.recommended, '4.3.2.2', Number(m[2]), SPEC_READING);
    cv(`4.3.2.2 ${m[1]} minimum`, o.minimum, '4.3.2.2', Number(m[3]), SPEC_READING);
  }
  // 4.3.6.1
  const t61 = specPipe('4.3.6.1');
  for (const r of plainRows(t61)) {
    t61.columns.slice(1).forEach((v, k) => {
      const o = dc.rampGrade(v);
      cv(`4.3.6.1 ${r[0]}/${v}`, r[0] === '建議' ? o.recommended : o.maximum, '4.3.6.1', r[k + 1], SPEC_READING);
    });
  }
  // 4.3.8.1
  const t81 = specPipe('4.3.8.1');
  for (const r of plainRows(t81)) t81.columns.slice(1).forEach((vp, k) => cv(`4.3.8.1 ${r[0]}/${vp}`, dc.decelerationLength(r[0], vp), '4.3.8.1', r[k + 1], SPEC_READING));
  // 4.3.8.2 and 4.3.8.3
  const t23 = specPipe('4.3.8.2', /表 4\.3\.8\.2、4\.3\.8\.3/);
  const rows23 = plainRows(t23);
  t23.columns.slice(1).forEach((vd, k) => {
    const p = dc.parallelExit(vd);
    cv(`4.3.8.2 DT ${vd}`, p.dt, '4.3.8.2', rows23[0][k + 1], SPEC_READING);
    cv(`4.3.8.2 DP ${vd}`, p.dp, '4.3.8.2', rows23[1][k + 1], SPEC_READING);
    cv(`4.3.8.3 DS ${vd}`, dc.directExitLength(vd), '4.3.8.3', rows23[2][k + 1], SPEC_READING);
  });
  // 4.3.8.4
  const t84 = specPipe('4.3.8.4');
  for (const r of pairRows(t84)) {
    t84.columns.slice(3).forEach((vp, k) => {
      const a = dc.acceleration(r[0], vp);
      cv(`4.3.8.4 AT ${r[0]}/${vp}`, a.at, '4.3.8.4', r[1], SPEC_READING);
      cv(`4.3.8.4 ML ${r[0]}/${vp}`, a.ml, '4.3.8.4', r[2], SPEC_READING);
      cv(`4.3.8.4 AL ${r[0]}/${vp}`, a.al, '4.3.8.4', r[k + 3][0], SPEC_READING);
      cv(`4.3.8.4 BL ${r[0]}/${vp}`, a.bl, '4.3.8.4', r[k + 3][1], SPEC_READING);
    });
  }
  // 4.3.8.5: exact rows 3..6 and -3..-6 are looked up directly. The +-2 rows are the lower bracket for 2 < |G| < 3.
  const t85 = specPipe('4.3.8.5');
  const rows85 = plainRows(t85);
  for (const r of rows85) {
    if (Math.abs(r[0]) < 3) continue;
    cv(`4.3.8.5 decel ${r[0]}`, dc.gradeFactor('decel', r[0], 100), '4.3.8.5', r[1], SPEC_READING);
    t85.columns.slice(2).forEach((vd, k) => cv(`4.3.8.5 accel ${r[0]}/${vd}`, dc.gradeFactor('accel', r[0], vd), '4.3.8.5', r[k + 2], SPEC_READING));
  }
  // 4.3.9
  const t49 = specPipe('4.3.9', /規範 §4\.3\.9；表 4\.3\.9/);
  const rec = plainRows(t49)[0];
  const min = plainRows(t49)[1];
  t49.columns.slice(1).forEach((vd, k) => {
    const s = dc.rampSpacing(vd, 'same');
    cv(`4.3.9 ${vd} same min`, s.minimum, '4.3.9', min[k + 1], SPEC_READING);
    cv(`4.3.9 ${vd} same rec`, s.recommended, '4.3.9', rec[k + 1], SPEC_READING);
    const x = dc.rampSpacing(vd, 'exit_then_entrance');
    cv(`4.3.9 ${vd} xe min`, x.minimum, '4.3.9', min[k + 1] / 2, SPEC_READING);
    cv(`4.3.9 ${vd} xe rec`, x.recommended, '4.3.9', rec[k + 1] / 2, SPEC_READING);
    const w = dc.rampSpacing(vd, 'entrance_then_exit');
    cv(`4.3.9 ${vd} ex min`, w.minimum, '4.3.9', min[k + 1] * 2, SPEC_READING);
    cv(`4.3.9 ${vd} ex rec`, w.recommended, '4.3.9', rec[k + 1] * 2, SPEC_READING);
  });
  // Appendix A: 3.3.1.3
  const t3313 = appxPipe('3.3.1.3');
  for (const r of plainRows(t3313)) {
    cv(`3.3.1.3 ${r[0]} rural`, dc.decisionSightDistance(r[0], 'rural'), '3.3.1.3', r[3], APPX_READING);
    cv(`3.3.1.3 ${r[0]} urban`, dc.decisionSightDistance(r[0], 'urban'), '3.3.1.3', r[4], APPX_READING);
  }
  // 4.3.6.2
  const t462 = appxPipe('4.3.6.2');
  const L = { single: 's', single_shoulder: 'ss', double: 'd' };
  const V = { passenger: 'P', medium_truck: 'M', semi_trailer: 'S' };
  for (const r of plainRows(t462)) {
    const radii = r[0] === '≧200' ? [200, 250, 1000] : [r[0]];
    for (const [layout, lp] of Object.entries(L)) {
      for (const [vehicle, vp] of Object.entries(V)) {
        const k = t462.columns.indexOf(`${lp}-${vp}`);
        assert.ok(k > 0, `column ${lp}-${vp}`);
        for (const R of radii) cv(`4.3.6.2 ${R}/${layout}/${vehicle}`, dc.rampMinimumWidth(R, layout, vehicle), '4.3.6.2', r[k], APPX_READING);
      }
    }
  }
  // 3.10.2 and 3.5.4
  for (const r of plainRows(appxPipe('3.10.2'))) {
    const g = dc.maxGrade(r[0]);
    cv(`3.10.2 ${r[0]} maximum`, g.maximum, '3.10.2', r[1], APPX_READING);
    cv(`3.10.2 ${r[0]} recommended`, g.recommended, '3.10.2', r[2], APPX_READING);
  }
  for (const r of plainRows(appxPipe('3.5.4'))) {
    const g = dc.maxRunoffRate(r[0]);
    cv(`3.5.4 ${r[0]} maximum`, g.maximum, '3.5.4', r[1], APPX_READING);
    cv(`3.5.4 ${r[0]} recommended`, g.recommended, '3.5.4', r[2], APPX_READING);
  }
});

test('a table id the parser cannot find fails with that id', () => {
  assert.throws(() => specPipe('9.9.9'), /9\.9\.9/);
  assert.throws(() => appxPipe('9.9.9'), /9\.9\.9/);
});

test('literal-only tables: 2.2.1, 3.5.1, the superelevation of 4.3.2.2, and section 3.11.2', () => {
  // Each literal is checked against the spec line first, then against the module.
  const lane = specLines.find((l) => l.includes('表 2.2.1'));
  assert.match(lane, /設計速率 80 km\/h 以上為 3\.50–3\.75 m/);
  assert.deepEqual({ min: dc.laneWidthRange(100).min, max: dc.laneWidthRange(100).max }, { min: 3.5, max: 3.75 });
  assert.deepEqual({ min: dc.laneWidthRange(80).min, max: dc.laneWidthRange(80).max }, { min: 3.5, max: 3.75 });
  assert.equal(dc.laneWidthRange(100).table, '2.2.1');
  assert.equal(dc.laneWidthRange(70).status, 'not_tabulated');
  assert.equal(dc.laneWidthRange(70).table, '2.2.1');
  assert.deepEqual(DESIGN_CODE['2.2.1'].rows.map((r) => [...r]), [['≧80', 3.5, 3.75]]);

  const emaxLine = specLines.find((l) => l.includes('表 3.5.1'));
  assert.match(emaxLine, /鄉區一般地區 0\.06–0\.10、冰雪地區 0\.06–0\.08，市區 0\.04–0\.08/);
  assert.deepEqual(DESIGN_CODE['3.5.1'].rows.map((r) => [...r]),
    [['鄉區一般地區', 0.06, 0.1], ['冰雪地區', 0.06, 0.08], ['市區', 0.04, 0.08]]);

  const se = specInlineLine('4.3.2.2');
  assert.match(se, /最大超高 120–70 km\/h 為 3%，60 為 4%，50 為 5%/);
  for (const v of [120, 110, 100, 90, 80, 70]) cv(`4.3.2.2 emax ${v}`, dc.divergeMergeMaxSuperelevation(v), '4.3.2.2', 0.03, SPEC_READING);
  cv('4.3.2.2 emax 60', dc.divergeMergeMaxSuperelevation(60), '4.3.2.2', 0.04, SPEC_READING);
  cv('4.3.2.2 emax 50', dc.divergeMergeMaxSuperelevation(50), '4.3.2.2', 0.05, SPEC_READING);
  cv('4.3.2.2 emax 40', dc.divergeMergeMaxSuperelevation(40), '4.3.2.2', null);

  const cl = specLines.join('\n');
  assert.ok(cl.includes('在速度差小於 15 km/h 處起訖，最大 25 km/h'));
  assert.ok(cl.includes('進入漸變 Vd/5 : 1，離開漸變 Vd/2 : 1'));
  assert.ok(cl.includes('不得小於 200 m（§3.11.2 第 4 點）'));
  const c = dc.climbingLane(100);
  assert.equal(c.entry_taper_ratio, 20);
  assert.equal(c.exit_taper_ratio, 50);
  assert.equal(c.min_length_m, 200);
  assert.equal(c.max_speed_difference_kph, 25);
  assert.equal(c.start_speed_difference_kph, 15);
  assert.equal(c.table, '3.11.2');
  assert.equal(dc.climbingLane(80).entry_taper_ratio, 16);
});

test('spot checks with literals', () => {
  // Inputs below are probes, not model values: test fixture, not a model value.
  assert.equal(dc.decelerationLength(120, 0).value, 200);
  assert.equal(dc.acceleration(100, 40).al.value, 330);
  assert.equal(dc.acceleration(100, 40).bl.value, 150);
  assert.equal(dc.minimumRadius(100, 0.06).value, 440);
  assert.equal(dc.rampMinimumWidth(50, 'double', 'semi_trailer').value, 9.1);
  const s = dc.rampSpacing(100, 'entrance_then_exit'); // the spec section 4.6 example
  assert.deepEqual({ minimum: s.minimum.value, recommended: s.recommended.value }, { minimum: 300, recommended: 560 });
  assert.equal(dc.acceleration(100, 40).at.value, 85);
  assert.equal(dc.acceleration(100, 40).ml.value, 130);
  assert.equal(dc.decisionSightDistance(100, 'rural').value, 315);
  assert.equal(dc.decisionSightDistance(100, 'urban').value, 400);
  assert.equal(dc.noseTaperLength(3, 60), 0.3 * 3 * 60);
});

test('a dash cell is not_tabulated, never pass or fail', () => {
  assert.equal(dc.acceleration(110, 90).al.status, 'not_tabulated');
  assert.equal(dc.decelerationLength(90, 80).status, 'not_tabulated');
  assert.equal(dc.acceleration(120, 90).bl.status, 'not_tabulated');
  // An empty cell below the diagonal is not a zero-length requirement either.
  assert.equal(dc.decelerationLength(80, 80).status, 'not_tabulated');
  assert.equal(dc.minimumRadius(120, 0.04).status, 'not_tabulated');
  assert.equal(dc.acceleration(100, 90).al.status, 'not_tabulated');
});

test('untabulated Vd, radius and grade never pass and name the table', () => {
  const d = dc.decelerationLength(95, 40);
  assert.equal(d.status, 'not_tabulated');
  assert.equal(d.table, '4.3.8.1');
  assert.equal(dc.decelerationLength(100, 45).status, 'not_tabulated');
  const w = dc.rampMinimumWidth(47, 'single', 'passenger');
  assert.equal(w.status, 'not_tabulated');
  assert.equal(w.table, '4.3.6.2');
  assert.equal(dc.rampMinimumWidth(199, 'single', 'passenger').status, 'not_tabulated');
  assert.equal(dc.rampMinimumWidth(14, 'single', 'passenger').status, 'not_tabulated');
  const g = dc.gradeFactor('decel', 7, 100);
  assert.equal(g.status, 'not_tabulated');
  assert.equal(g.table, '4.3.8.5');
  assert.equal(dc.gradeFactor('decel', -7, 100).status, 'not_tabulated');
  for (const [name, c] of [
    ['minimumRadius', dc.minimumRadius(95, 0.06)],
    ['minimumRadius emax', dc.minimumRadius(100, 0.07)],
    ['frictionCoefficient', dc.frictionCoefficient(95)],
    ['frictionCoefficient 30', dc.frictionCoefficient(30)],
    ['decisionSightDistance', dc.decisionSightDistance(95, 'rural')],
    ['divergeMergeGrade', dc.divergeMergeGrade(95)],
    ['divergeMergeMaxSuperelevation', dc.divergeMergeMaxSuperelevation(95)],
    ['directExitLength', dc.directExitLength(95)],
    ['parallelExit dt', dc.parallelExit(95).dt],
    ['acceleration al', dc.acceleration(95, 40).al],
    ['acceleration at', dc.acceleration(95, 40).at],
    ['maxGrade', dc.maxGrade(95).maximum],
    ['maxRunoffRate', dc.maxRunoffRate(95).maximum],
    ['rampGrade', dc.rampGrade(45).maximum],
    ['rampSpacing', dc.rampSpacing(95, 'same').minimum],
    ['spiralOmissionRadius', dc.spiralOmissionRadius(30).allowed],
  ]) {
    assert.equal(c.status, 'not_tabulated', name);
    assert.equal(typeof c.table, 'string', name);
  }
  assert.equal(dc.acceleration(100, 45).al.status, 'not_tabulated');
  assert.equal(dc.acceleration(100, 45).at.status, 'value'); // AT depends on Vd only
});

test('grade factor envelope', () => {
  const v = (kind, g, vd) => {
    const c = dc.gradeFactor(kind, g, vd);
    assert.equal(c.status, 'value', `${kind} ${g} ${vd}: ${JSON.stringify(c)}`);
    assert.equal(c.table, '4.3.8.5');
    return c.value;
  };
  assert.equal(v('accel', 2, 100), 1); // exactly 2% is not 大於 2%
  assert.equal(v('decel', -2, 100), 1);
  assert.equal(v('accel', 0, 100), 1);
  assert.equal(v('accel', 2.01, 100), 1.5); // rows +2 -> 1.30 and +3 -> 1.50; take 1.50
  assert.equal(v('accel', 2.5, 100), 1.5);
  assert.equal(v('accel', -2.5, 100), 0.85); // rows -2 -> 0.85 and -3 -> 0.80; take 0.85
  assert.equal(v('decel', 2.5, 100), 0.92); // rows +2 -> 0.92 and +3 -> 0.88; take 0.92
  assert.equal(v('accel', 2.5, 110), 1.5); // four cells 1.30, 1.50, 1.30, 1.50
  assert.equal(v('accel', 4, 110), 1.8); // bracket 120 -> 1.80 and 100 -> 1.70
  assert.equal(v('accel', -3, 110), 0.8); // bracket 0.75 and 0.80; 0.80 gives the longer length
  assert.equal(v('decel', 1.9, 100), 1);
  assert.equal(v('decel', -2.5, 100), 1.15); // rows -2 -> 1.10 and -3 -> 1.15; take 1.15
  assert.equal(v('decel', 6, 100), 0.79); // the last tabulated row
  assert.equal(v('accel', 6, 120), 3);
  // Below 60 or above 120 the accel column is not bracketed.
  assert.equal(dc.gradeFactor('accel', 4, 55).status, 'not_tabulated');
  assert.equal(dc.gradeFactor('accel', 4, 125).status, 'not_tabulated');
  assert.equal(v('accel', 1, 55), 1); // |G| <= 2% needs no column
  assert.equal(dc.gradeFactor('accel', 6.01, 100).status, 'not_tabulated');
  assert.throws(() => dc.gradeFactor('sideways', 3, 100), /kind/);
  assert.throws(() => dc.gradeFactor('accel', Number.NaN, 100), /grade/);
});

test('grade factor envelope equals the largest bracketing cell of the signed table (oracle on a grid)', () => {
  // The grade and Vd grids are probes: test fixture, not a model value.
  const t = specPipe('4.3.8.5');
  const rows = new Map(plainRows(t).map((r) => [r[0], r]));
  const accelCols = t.columns.slice(2); // 120, 100, 80, 60
  const colIdx = (vd) => {
    const exact = accelCols.indexOf(vd);
    if (exact >= 0) return [exact + 2];
    const hi = accelCols.filter((c) => c > vd).at(-1);
    const lo = accelCols.find((c) => c < vd);
    return hi === undefined || lo === undefined ? null : [accelCols.indexOf(hi) + 2, accelCols.indexOf(lo) + 2];
  };
  for (const sign of [1, -1]) {
    for (let a = 2.05; a <= 6.3; a += 0.25) {
      const g = sign * Math.round(a * 100) / 100;
      const rr = [...new Set([Math.floor(Math.abs(g)), Math.ceil(Math.abs(g))])].map((k) => rows.get(sign * k));
      if (Math.abs(g) > 6) {
        assert.equal(dc.gradeFactor('decel', g, 100).status, 'not_tabulated', `${g}`);
        continue;
      }
      assert.equal(dc.gradeFactor('decel', g, 100).value, Math.max(...rr.map((r) => r[1])), `decel ${g}`);
      for (let vd = 50; vd <= 130; vd += 5) {
        const cols = colIdx(vd);
        const c = dc.gradeFactor('accel', g, vd);
        if (cols === null) { assert.equal(c.status, 'not_tabulated', `accel ${g} ${vd}`); continue; }
        assert.equal(c.value, Math.max(...rr.flatMap((r) => cols.map((k) => r[k]))), `accel ${g} ${vd}`);
      }
    }
  }
});

test('spiral length and jerk', () => {
  assert.ok(Math.abs(dc.jerk(100).recommended - 0.45) < 1e-12);
  assert.ok(Math.abs(dc.jerk(100).maximum - 0.6) < 1e-12);
  assert.equal(dc.jerk(100).table, '3.6.1');
  // Section 3.6.1: J = 0.7 - Vd/400 (recommended), 1.1 - Vd/200 (maximum).
  assert.ok(Math.abs(dc.jerk(60).recommended - (0.7 - 60 / 400)) < 1e-12);
  assert.ok(Math.abs(dc.jerk(60).maximum - (1.1 - 60 / 200)) < 1e-12);
  const ls = dc.spiralMinimumLength({ vd_kph: 100, radius_m: 440, jerk: 0.45 });
  assert.ok(Math.abs(ls - 100 ** 3 / (47 * 0.45 * 440)) < 1e-9);
  assert.throws(() => dc.spiralMinimumLength({ vd_kph: 100, radius_m: 0, jerk: 0.45 }), /radius/);
  assert.throws(() => dc.spiralMinimumLength({ vd_kph: 100, radius_m: 440, jerk: 0 }), /jerk/);
});

test('superelevation runoff takes the larger formula', () => {
  // test fixture, not a model value
  const r = dc.superelevationRunoffLength({ vd_kph: 100, b_m: 3.5, w_m: 3.5, delta_e: 0.06, gr: 1 / 260, s_s: 3 });
  assert.ok(Math.abs(r.formula_2 - 100 * 3 / 3.6) < 1e-9);
  assert.ok(Math.abs(r.value - 100 * 3 / 3.6) < 1e-9);
  // Step 0 checked formula 1 against the page image (PDF p. 39, printed 3-12): Le >= (B+W) * de / (2 Gr).
  assert.ok(Math.abs(r.formula_1 - 54.6) < 1e-9);
  assert.ok(r.formula_1 < r.formula_2);
  // When formula 1 is the larger, it wins; |de| is used.
  const r2 = dc.superelevationRunoffLength({ vd_kph: 40, b_m: 7, w_m: 3.5, delta_e: -0.08, gr: 1 / 250, s_s: 2 }); // test fixture, not a model value
  assert.ok(Math.abs(r2.formula_1 - (10.5 * 0.08) / (2 / 250)) < 1e-9);
  assert.ok(Math.abs(r2.formula_2 - (40 * 2) / 3.6) < 1e-9);
  assert.equal(r2.value, Math.max(r2.formula_1, r2.formula_2));
  assert.ok(r2.value === r2.formula_1);
  assert.equal(r.table, '3.5.5');
  assert.throws(() => dc.superelevationRunoffLength({ vd_kph: 100, b_m: 3.5, w_m: 3.5, delta_e: 0.06, gr: 0, s_s: 3 }), /gr/);
});

test('ramp design-speed band, the 不宜 floor and floor_exceeds_band', () => {
  // Main-line speeds below are probes: test fixture, not a model value.
  const o = (type, v) => dc.rampDesignSpeedRange(type, v);
  const band = (type, v) => [o(type, v).min_kph, o(type, v).max_kph];
  assert.deepEqual(band('loop', 120), [60, 96]); // the band only, 50%-80%, uncapped (the 規範 text states no ceiling)
  assert.deepEqual(band('loop', 100), [50, 80]);
  assert.deepEqual(band('loop', 60), [30, 48]);
  assert.equal(o('loop', 100).type_floor_kph, 40);
  assert.equal(o('semi_direct', 100).type_floor_kph, 50);
  assert.equal(o('direct', 100).type_floor_kph, 60);
  for (const type of ['loop', 'semi_direct', 'direct']) assert.equal(o(type, 100).floor_strength, '不宜');
  // Vd 50, 60 and 70: the floor can sit above the top of the band. That is an advisory flag, not an inverted range.
  const flags = (type) => [50, 60, 70].map((v) => o(type, v).floor_exceeds_band);
  assert.deepEqual(flags('direct'), [true, true, true]); // floor 60 > 40, 48, 56
  assert.deepEqual(flags('semi_direct'), [true, true, false]); // floor 50 > 40, 48; 50 <= 56
  assert.deepEqual(flags('loop'), [false, false, false]); // floor 40 <= 40, 48, 56
  assert.deepEqual(band('direct', 50), [25, 40]);
  assert.deepEqual(band('direct', 60), [30, 48]);
  assert.deepEqual(band('direct', 70), [35, 56]);
  assert.deepEqual(band('semi_direct', 70), [35, 56]);
  for (const v of [50, 60, 70]) for (const type of ['direct', 'semi_direct']) assert.ok(o(type, v).min_kph <= o(type, v).max_kph, `${type} ${v}`);
  assert.equal(o('direct', 75).floor_exceeds_band, false); // floor 60 equals the top of the band (60): not above it
  // Collector-distributor road, section 4.3.7: 60 to 80, independent of the main line.
  const cd = o('cd_road', 100);
  assert.deepEqual([cd.min_kph, cd.max_kph, cd.floor_exceeds_band], [60, 80, false]);
  assert.throws(() => dc.rampDesignSpeedRange('spiral', 100), /type/);
  assert.equal(dc.noseTaperLength(3.5, 70), 0.3 * 3.5 * 70);
});

test('runoff rejects s below the section 3.5.5 minimum of 2 s', () => {
  const args = { vd_kph: 100, b_m: 3.5, w_m: 3.5, delta_e: 0.06, gr: 1 / 260 }; // test fixture, not a model value
  assert.throws(() => dc.superelevationRunoffLength({ ...args, s_s: 1 }), RangeError);
  assert.throws(() => dc.superelevationRunoffLength({ ...args, s_s: 1.99 }), /s_s/);
  assert.equal(dc.superelevationRunoffLength({ ...args, s_s: 2 }).status, undefined);
  assert.ok(Math.abs(dc.superelevationRunoffLength({ ...args, s_s: dc.RUNOFF_S_MIN_S }).value - (100 * 2) / 3.6) < 1e-9);
});

test('hand-typed literals, one or more per table (independent of any parser)', () => {
  const vals = (c) => [c.status, c.value ?? null];
  // 4.3.8.4 irregular cells: lone dash, dash pair, half dash, empty cell below the diagonal.
  assert.deepEqual([dc.acceleration(110, 90).al.status, dc.acceleration(110, 90).bl.status], ['not_tabulated', 'not_tabulated']);
  assert.deepEqual([dc.acceleration(70, 50).al.status, dc.acceleration(70, 50).bl.status], ['not_tabulated', 'not_tabulated']);
  assert.deepEqual([...vals(dc.acceleration(60, 40).al), dc.acceleration(60, 40).bl.status], ['value', 75, 'not_tabulated']);
  assert.deepEqual([dc.acceleration(100, 70).al.value, dc.acceleration(100, 70).bl.value], [190, 10]);
  assert.equal(dc.acceleration(100, 90).al.status, 'not_tabulated');
  // 4.3.8.1
  assert.equal(dc.decelerationLength(80, 80).status, 'not_tabulated');
  assert.equal(dc.decelerationLength(50, 30).value, 55);
  // 3.4
  assert.equal(dc.minimumRadius(120, 0.04).status, 'not_tabulated');
  assert.equal(dc.minimumRadius(30, 0.08).value, 30);
  // 3.5.4 at 25 (1/60 and 1/110)
  assert.equal(dc.maxRunoffRate(25).maximum.value, 1 / 60);
  assert.equal(dc.maxRunoffRate(25).recommended.value, 1 / 110);
  // 3.2, 3.6.2, 3.10.2
  assert.equal(dc.frictionCoefficient(70).value, 0.146);
  assert.deepEqual([dc.spiralOmissionRadius(70).allowed.value, dc.spiralOmissionRadius(70).recommended.value], [700, 1400]);
  assert.deepEqual([dc.maxGrade(110).maximum.value, dc.maxGrade(110).recommended.value], [4.5, 3.5]);
  // 4.3.2.1 (range expansion), 4.3.2.2
  assert.equal(dc.divergeMergeGrade(110).value, 2);
  assert.equal(dc.divergeMergeGrade(90).value, 3);
  assert.deepEqual([dc.divergeMergeRadius(50).recommended.value, dc.divergeMergeRadius(50).minimum.value, dc.divergeMergeMaxSuperelevation(50).value], [250, 180, 0.05]);
  // 4.3.6.1, 4.3.6.2
  assert.deepEqual([dc.rampGrade(25).recommended.value, dc.rampGrade(25).maximum.value], [7.5, 10]);
  assert.equal(dc.rampMinimumWidth(135, 'double', 'semi_trailer').value, 8.2);
  assert.equal(dc.rampMinimumWidth(35, 'double', 'medium_truck').value, 8.9);
  assert.equal(dc.rampMinimumWidth(15, 'single', 'medium_truck').value, 5.5);
  // 4.3.8.2, 4.3.8.3, 4.3.8.5, 4.3.9, 3.3.1.3, 1.4.1
  assert.equal(dc.parallelExit(80).dt.value, 55);
  assert.equal(dc.directExitLength(90).value, 145);
  assert.equal(dc.gradeFactor('decel', 6, 100).value, 0.79);
  assert.equal(dc.gradeFactor('accel', -3, 120).value, 0.75);
  assert.deepEqual([dc.rampSpacing(110, 'same').recommended.value, dc.rampSpacing(110, 'same').minimum.value], [310, 165]);
  assert.deepEqual([dc.decisionSightDistance(90, 'rural').value, dc.decisionSightDistance(90, 'urban').value], [270, 360]);
  assert.equal(DESIGN_CODE['1.4.1'].rows[2][5], 60); // 三級路, 市區
  // laneWidthRange success carries status "value" for the consumer pattern.
  assert.equal(dc.laneWidthRange(100).status, 'value');
});
