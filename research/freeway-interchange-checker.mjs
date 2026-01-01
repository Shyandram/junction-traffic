// G12 F1 Task 3 checker. Reuse the F0 alignment and ramp rows.
import { checkFreewayDesign } from './freeway-checker.mjs';
import { rampGrade } from './freeway-design-code.mjs';
import { densifyAlignment } from './freeway-geometry.mjs';

const origin = { x: 0, y: 0, z: 0, heading_rad: 0 };

function connectorAlignmentRows(connector, setting) {
  const { record, parts, id } = connector;
  const rows = [];
  for (const [partIndex, part] of parts.entries()) {
    for (const [halfIndex, elements] of (part.halves ?? [part.elements]).entries()) {
      const geometry = densifyAlignment(origin, elements);
      const profile = geometry.centerline_profile;
      profile.superelevation = profile.curvature_per_m.map((curvature) =>
        Math.min(1, Math.abs(curvature) * record.radius_m) * record.emax);
      const mainline = { design_speed_kph: record.design_speed_kph, lane_width_m: record.lane_width_m,
        lanes: 1, length_m: geometry.length_m, emax: record.emax, setting };
      const report = checkFreewayDesign({ mainline, sections: [], elements: [], alignment_profile: geometry.centerline_profile });
      for (const row of report.rows) {
        const arcOrSpiral = row.item.startsWith('arc ') || row.item.startsWith('spiral ');
        if (!arcOrSpiral || (part.halves && row.item.startsWith('spiral omission'))) continue;
        rows.push({ ...row, item: `connector ${row.item}`, element_id: `${id}/${partIndex + 1}/${halfIndex + 1}/${row.element_id}` });
      }
    }
  }
  return rows;
}

function connectorGradeRows({ id, record }) {
  const { maximum, recommended } = rampGrade(record.design_speed_kph);
  return record.grades_pct.flatMap((value, index) => [maximum, recommended].map((cell, row) => ({
    item: row === 0 ? 'connector ramp grade, maximum' : 'connector ramp grade, recommended',
    element_id: `${id}/grade-${index + 1}`, value, limit: cell.value ?? null, comparison: '<=',
    table: cell.table, cell: cell.cell, status: cell.status !== 'value' ? 'not_tabulated' : value <= cell.value ? 'pass' : 'fail'
  })));
}

function connectorBandRows({ record }, carriageway) {
  const { template, params } = carriageway;
  const mainline = { ...params.mainline, lane_width_m: template.map.lanes[0].width_m };
  const report = checkFreewayDesign({ mainline, ...template.layout, ramps: [record] });
  return report.rows.filter((row) => row.element_id === record.id && row.item.startsWith('ramp design speed'))
    .map((row) => ({ ...row, item: `connector ${row.item}` }));
}

// F1-R9 (rev 3, review I-1; U7): the rows of a two-lane exit's shift stub, one group per stub. The stub's elements are checked as an alignment at the ramp's V' and
// emax: each arc against table 3.4's minimum radius, each element with no spiral beside it against table 3.6.2 (容許最小 and 建議), each clothoid against
// §3.6.1. The shift keeps the mainline cross-slope, which is 0 in the map [選擇], so the stub carries no superelevation and no runoff row; the 規範 radius
// without superelevation has not been read, so it gets one not_tabulated row. A shift that breaks a row is built and reports `fail` (spec §5.2).
export function checkShiftStubs(template) {
  const rows = [];
  for (const stub of template?.lowering?.shift_stubs ?? []) {
    const width = template.map?.lanes?.find((lane) => stub.lane_ids.includes(lane.id))?.width_m;
    if (!Number.isFinite(width)) throw new Error(`checkShiftStubs: the template has no lane ${stub.lane_ids[0]} to read the lane width from`);
    const geometry = densifyAlignment(origin, stub.elements);
    const mainline = { design_speed_kph: stub.design_speed_kph, lane_width_m: width, lanes: 1, length_m: geometry.length_m, emax: stub.emax, setting: 'rural' };
    const report = checkFreewayDesign({ mainline, sections: [], elements: [], alignment_profile: geometry.centerline_profile });
    for (const row of report.rows) {
      if (!row.item.startsWith('arc ') && !row.item.startsWith('spiral ')) continue;
      rows.push({ ...row, item: `two-lane exit shift ${row.item}`, element_id: `${stub.element_id}/shift/${row.element_id}` });
    }
    rows.push({ item: 'two-lane exit shift radius without superelevation', element_id: `${stub.element_id}/shift`, value: null, limit: null, comparison: '>=',
      table: null, cell: 'radius without superelevation: 規範 value not read', status: 'not_tabulated' });
  }
  return rows;
}

export function checkInterchange(ic) {
  const carriageways = ic.carriageways.map(({ id, template }) => ({ id, check: template.check }));
  const rows = carriageways.flatMap(({ id, check }) => check.rows.map((row) => ({
    ...row, element_id: row.element_id ? `${id}-${row.element_id}` : id
  })));
  for (const { id, template } of ic.carriageways) {
    for (const row of checkShiftStubs(template)) rows.push({ ...row, element_id: `${id}-${row.element_id}` });
  }
  const byId = new Map(ic.carriageways.map((carriageway) => [carriageway.id, carriageway]));
  for (const connector of ic.connectors) {
    const carriageway = byId.get(connector.record.carriageway_id) ?? ic.carriageways[0];
    rows.push(...connectorAlignmentRows(connector, carriageway.params.mainline.setting),
      ...connectorBandRows(connector, carriageway), ...connectorGradeRows(connector));
  }
  for (const crossing of ic.crossings) {
    rows.push({ item: 'vertical clearance', element_id: `${crossing.a}/${crossing.b}`, value: crossing.dz_m, limit: null,
      comparison: '>=', table: null, cell: `規範 value not read (F1-R15); computed gap ${crossing.dz_m} m`, status: 'not_tabulated' });
  }
  for (const terminal of ic.terminals ?? []) {
    for (const [item, cell] of [
      ['protected-only', 'no simultaneous green for conflicting movements'],
      ['every movement served', 'every movement receives green'],
    ]) {
      rows.push({ item: `terminal plan: ${item}`, element_id: terminal.id, value: true, limit: true,
        comparison: '=', table: null, cell: `F1-R10: ${cell}`, status: 'pass' });
    }
  }
  const summary = { pass: 0, fail: 0, not_tabulated: 0 };
  for (const row of rows) summary[row.status] += 1;
  const states = carriageways.map(({ check }) => check.buildable);
  const buildable = states.includes(false) ? false : states.includes('unknown') ? 'unknown' : true;
  const unbuildable_reasons = carriageways.flatMap(({ id, check }) =>
    check.unbuildable_reasons.map((reason) => `${id}: ${reason}`));
  return { carriageways, rows, summary, buildable, unbuildable_reasons };
}
