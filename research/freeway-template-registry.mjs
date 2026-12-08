// v0.4 Task 13: the UI-7 data contract. The interface track's `pieces: [{ template, params, anchor }]` block calls compileTemplate.
//
//   listTemplates()                          -> [{ type, gated, status, status_note }]
//   paramSchema(type)                        -> { fields: [{ key, label_zh, kind, min, max, default, source }] }
//   compileTemplate(type, params, anchor)    -> { map_fragment, closed_loop_patch, check_report, terminals }
//
// Pure: no file system, no clock, no randomness, no import from studio/. The twelve F1 fixtures are imported statically at module load
// (the form of research/ankeng-es-alignment.mjs:1), so a call reads nothing. The fixtures are the only source of a default value: the schema
// is a walk of each fixture's `params`, nothing is typed here except labels and the status table.
//
// `params` is a map of overrides, `{ "<field key>": number }`, on top of the fixture defaults. A field key is the dotted path in the fixture's
// `params` (array positions are numbers: "elements.0.at_m"). An unknown key throws, so a typo cannot pass silently. `anchor` is
// `{ x, y, z, heading_rad }`: the fragment is rotated by heading_rad about the origin of its own frame and then translated.
// A parameter set that breaks the design code still compiles; `check_report` carries the failing rows (G12 decision J3).
import diamond from './g12-interchanges/diamond.json' with { type: 'json' };
import trumpet from './g12-interchanges/trumpet.json' with { type: 'json' };
import parclo_a2 from './g12-interchanges/parclo_a2.json' with { type: 'json' };
import cloverleaf from './g12-interchanges/cloverleaf.json' with { type: 'json' };
import cloverleaf_cd from './g12-interchanges/cloverleaf_cd.json' with { type: 'json' };
import directional_y from './g12-interchanges/directional_y.json' with { type: 'json' };
import basketweave from './g12-interchanges/basketweave.json' with { type: 'json' };
import stack from './g12-interchanges/stack.json' with { type: 'json' };
import turbine from './g12-interchanges/turbine.json' with { type: 'json' };
import spui from './g12-interchanges/spui.json' with { type: 'json' };
import ddi from './g12-interchanges/ddi.json' with { type: 'json' };
import double_c from './g12-interchanges/double_c.json' with { type: 'json' };

import { assembleInterchange, interchangeScenario } from './freeway-interchange.mjs';
import { checkInterchange } from './freeway-interchange-checker.mjs';
import { INTERCHANGE_TYPES, buildInterchangeSpec } from './freeway-interchange-templates.mjs';

const FIXTURES = new Map(Object.entries({ diamond, trumpet, parclo_a2, cloverleaf, cloverleaf_cd, directional_y, basketweave, stack, turbine,
  spui, ddi, double_c }));

// The one place the controller edits. `gated` = validated on the C++ core in v0.4 (plan T10). `status` is data, never derived from a run:
//   'pass'           every hard gate A1 to A6 passed on seeds 1 to 3 with the recommended v0.4 configuration (docs/superpowers/research/2026-12-08-v04-final-gate.md)
//   'a4-fail'        a hard gate fails; the report names it
//   'not-run'        gated but not yet run
//   'structure-only' not gated: builds, validates and is checked against the 規範, not simulated. Since v0.5 no type is structure-only: all twelve are gated
// Recommended configuration (final-gate section 5): closed_loop.freeway { version, required_room "relative-braking-v1", missed_exit_scope "exit-zones" } plus the template
// rules missed_exit_scope "exit-zones" and exit_gap_policy "relative-braking-v1"; the cloverleaf also needs weave_priority. The 600 s drain is report-only (user, 2026-12-08).
const RECOMMENDED = 'with the recommended configuration (exit-zones, room + gap)';
const GATED_STATUS = {
  diamond: { status: 'pass', status_note: `A1 to A6 pass on seeds 1 to 3 ${RECOMMENDED}; drain by 600 s (report only) fails, off-ramp queue` },
  trumpet: { status: 'pass', status_note: `A1 to A6 pass on seeds 1 to 3 ${RECOMMENDED}; drain passes; the exclusive connector merge caps near 600 veh/h` },
  parclo_a2: { status: 'pass', status_note: `A1 to A6 pass on seeds 1 to 3 ${RECOMMENDED}; drain by 600 s (report only) fails by 2 to 7 cars` },
  cloverleaf: { status: 'pass', status_note: `A1 to A6 pass on seeds 1 to 3 ${RECOMMENDED} and weave_priority (needed to avoid the weave deadlock); drain passes` },
  // v0.5 (docs/superpowers/research/2026-12-09-v05-interchanges.md, final gate 2026-12-09-v05-final-gate.md). The v0.5 recommended configuration is the
  // v0.4 one plus the template rule entrance_gap_policy "relative-braking-v1" (register row W-09, unsigned, controller decision, vetoable).
  ddi: { status: 'pass', status_note: `A1 to A6 pass on seeds 1 to 3 ${RECOMMENDED}; drain by 600 s (report only) fails by 6 and 10 cars on seeds 1 and 3; signalised, 24 to 25 per cent of exit-bound cars take the exit` },
  spui: { status: 'pass', status_note: `A1 to A6 pass on seeds 1 to 3 ${RECOMMENDED}; drain by 600 s (report only) fails by 56 to 71 cars (signal queue); 33 to 35 per cent of exit-bound cars take the exit` },
  double_c: { status: 'pass', status_note: `A1 to A6 pass on seeds 1 to 3 with the v0.5 recommended configuration (the v0.4 one plus entrance_gap_policy, register row W-09); without W-09 seed 3 fails A4 (one 148.7 s wait at the entrance WB-ramp-e1, fixed 1.0 s room); drain (report only) fails by 2 to 7 cars; W-09 raises lane_change_target_overrun events (0 to 5 to 14 per run)` },
  basketweave: { status: 'pass', status_note: `A1 to A6 pass on seeds 1 to 3 ${RECOMMENDED}; drain passes; 37 to 50 per cent of exit-bound cars take the exit` },
  cloverleaf_cd: { status: 'pass', status_note: `A1 to A6 pass on seeds 1 to 3 ${RECOMMENDED}; drain passes; 71 to 81 per cent of exit-bound cars take the exit; no weave_priority was set in the gate run (no weave deadlock occurred)` },
  stack: { status: 'pass', status_note: `A1 to A6 pass on seeds 1 to 3 ${RECOMMENDED}; drain passes. Limitation: the two ramp lanes are built as two separate lanes and a car never changes lane between them; a lane change between two-lane ramps is not implemented (register row W-06, unbuilt, unsigned C-185)` },
  turbine: { status: 'pass', status_note: `A1 to A6 pass on seeds 1 to 3 ${RECOMMENDED}; drain passes; same counts as the stack (only the left-turn connector shape differs). Limitation: no lane change between two-lane ramps (register row W-06, unbuilt, unsigned C-185)` },
  directional_y: { status: 'pass', status_note: `A1 to A6 pass on seeds 1 to 3 ${RECOMMENDED}; drain passes. Limitation: the left-side exit and entrance are lane-index zone data that the core treats like the right side; there is no left-side rule (register row W-07, unbuilt, unsigned C-182)` }
};
const UNGATED = { status: 'structure-only', status_note: 'builds and is checked against the 規範; not simulated' };

export function listTemplates() {
  return INTERCHANGE_TYPES.map((type) => ({ type, gated: Object.hasOwn(GATED_STATUS, type), ...(GATED_STATUS[type] ?? UNGATED) }));
}

// ---- parameter schema ----------------------------------------------------------------------------------------------------------------------

// UI text only. A segment that is not here is shown as its own key.
const SEGMENT_ZH = { mainline: '主線', elements: '匝道單元', connectors: '連接道', crossroad: '橫向道路', terminal_plan: '號誌時制',
  terminal_plans: '號誌時制', phases: '時相', frontage: '側向道路', cd: '集散道路', branch: '支線', spur: '匯入段', loop: '環道',
  left_via: '左轉經由' };
const LEAF_ZH = { design_speed_kph: '設計速率 (km/h)', lanes: '車道數', length_m: '長度 (m)', speed_limit_mps: '速限 (m/s)', emax: '最大超高率 e_max',
  crossing_station_m: '交叉站位 (m)', median_width_m: '中央分隔帶寬度 (m)', level_separation_m: '立體分隔高差 (m)', stub_length_m: '端部延伸長度 (m)',
  at_m: '位置 (m)', ramp_lanes: '匝道車道數', ramp_design_speed_kph: '匝道設計速率 (km/h)', radius_m: '半徑 (m)', spiral_length_m: '螺旋段長度 (m)',
  offset_m: '偏移 (m)', half_length_m: '半長 (m)', terminal_offset_m: '端點偏移 (m)', leg_inner_m: '引道內端 (m)', leg_outer_m: '引道外端 (m)',
  cycle_s: '週期 (s)', offset_s: '時差 (s)', green_s: '綠燈 (s)', yellow_s: '黃燈 (s)', all_red_s: '全紅 (s)', ramp_length_m: '匝道長度 (m)',
  y_m: '位置 y (m)', start_x_m: '起點 x (m)', end_x_m: '終點 x (m)', diverge_x_m: '分流點 x (m)', merge_x_m: '合流點 x (m)',
  diverge_y_m: '分流點 y (m)', merge_y_m: '合流點 y (m)', in_start_y_m: '進入起點 y (m)', out_end_y_m: '離開終點 y (m)', start_y_m: '起點 y (m)',
  end_y_m: '終點 y (m)', x: '位置 x (m)', y: '位置 y (m)', heading_rad: '方位角 (rad)' };
const KIND_BY_KEY = { lanes: 'count', ramp_lanes: 'count', emax: 'ratio', heading_rad: 'angle_rad', x: 'length_m', y: 'length_m' };

// Source of a speed default, 高速公路照法規 (user ruling 2026-12-08): the speed on a freeway is the posted sign; without a sign the default is 50 km/h.
const SPEED_BASIS = '速度依標誌：高速公路及快速公路交通管制規則第5條；無標誌時預設 50 km/h：道路交通安全規則第93條';

function kindOf(leaf) {
  if (KIND_BY_KEY[leaf]) return KIND_BY_KEY[leaf];
  if (leaf.endsWith('_kph')) return 'speed_kph';
  if (leaf.endsWith('_mps')) return 'speed_mps';
  if (leaf.endsWith('_m')) return 'length_m';
  if (leaf.endsWith('_s')) return 'time_s';
  return 'number';
}

function labelOf(node, segments) {
  const parts = [];
  let cursor = node;
  for (const [index, segment] of segments.entries()) {
    cursor = cursor[segment];
    const last = index === segments.length - 1;
    if (last) break;
    parts.push(/^\d+$/.test(segment) ? (typeof cursor?.id === 'string' ? cursor.id : segments[index - 1] === 'phases' ? `第${Number(segment) + 1}時相` : `#${segment}`)
      : SEGMENT_ZH[segment] ?? segment);
  }
  const leaf = segments.at(-1);
  parts.push(LEAF_ZH[leaf] ?? leaf);
  return parts.join(' / ');
}

// Every finite number in `params`, except an array of bare numbers (a height-control list is a fitted construction value, not a knob).
function numericLeaves(node, path, out) {
  if (typeof node === 'number') {
    if (Number.isFinite(node)) out.push({ path, value: node });
  } else if (Array.isArray(node)) {
    if (node.every((item) => typeof item === 'number')) return out;
    node.forEach((item, index) => numericLeaves(item, [...path, String(index)], out));
  } else if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) numericLeaves(value, [...path, key], out);
  }
  return out;
}

const SCHEMAS = new Map([...FIXTURES].map(([type, fixture]) => [type, Object.freeze(numericLeaves(fixture.params, [], []).map(({ path, value }) => {
  const key = path.join('.'), leaf = path.at(-1), kind = kindOf(leaf);
  const speed = kind === 'speed_kph' || kind === 'speed_mps';
  return Object.freeze({ key, label_zh: labelOf(fixture.params, path), kind, min: null, max: null, default: value,
    source: `research/g12-interchanges/${type}.json params.${key} (test fixture, not a model value)${speed ? `；${SPEED_BASIS}` : ''}` });
}))]));

function knownType(type) {
  if (!FIXTURES.has(type)) throw new Error(`interchange type ${type} is not built yet`);
}

export function paramSchema(type) {
  knownType(type);
  return { fields: structuredClone([...SCHEMAS.get(type)]) };
}

// ---- compile -------------------------------------------------------------------------------------------------------------------------------

function applyOverrides(type, params, overrides) {
  const known = new Set(SCHEMAS.get(type).map((field) => field.key));
  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (!known.has(key)) throw new Error(`interchange type ${type} has no parameter ${key}`);
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`parameter ${key} must be a finite number`);
    const path = key.split('.');
    let cursor = params;
    for (const segment of path.slice(0, -1)) cursor = cursor[segment];
    cursor[path.at(-1)] = value;
  }
  return params;
}

function readAnchor(anchor = { x: 0, y: 0, z: 0, heading_rad: 0 }) {
  const { x, y, z, heading_rad: heading } = anchor ?? {};
  if (![x, y, z, heading].every((value) => typeof value === 'number' && Number.isFinite(value))) {
    throw new Error('anchor requires finite x, y, z and heading_rad');
  }
  return { x, y, z, heading_rad: heading };
}

function anchorMap(map, anchor) {
  const c = Math.cos(anchor.heading_rad), s = Math.sin(anchor.heading_rad);
  const place = ([px, py, pz]) => [anchor.x + px * c - py * s, anchor.y + px * s + py * c, anchor.z + pz];
  const moved = structuredClone(map);
  for (const lane of moved.lanes) {
    lane.centerline_m = lane.centerline_m.map(place);
    if (lane.centerline_profile?.heading_rad) {
      lane.centerline_profile.heading_rad = lane.centerline_profile.heading_rad.map((heading) => heading + anchor.heading_rad);
    }
  }
  for (const movement of moved.movements ?? []) if (movement.path_m) movement.path_m = movement.path_m.map(place);
  for (const stop of moved.stop_lines ?? []) if (stop.line_m) stop.line_m = stop.line_m.map(place);
  return moved;
}

// The cuts the C++ loader needs, read from the assembled scenario's manifest so this module does not copy engineCuts. An empty demand gives
// no arrivals; the caller supplies following and headway with the rest of its closed loop.
function closedLoopPatch(ic) {
  const { manifest } = interchangeScenario(ic, { demand: { duration_s: 0.1, flows: [] }, duration_ticks: 1, seed: 0,
    closed_loop: { following: 'leader-braking-v1', leader_headway_s: 1, required_successor_transfer_routes: true } });
  return { required_successor_transfer_routes: manifest.closed_loop.required_successor_transfer_routes };
}

// Terminals without the functions of the assembled object: ids, plan and the movement, signal group and stop line ids. Geometry is in map_fragment.
function describeTerminals(ic) {
  return structuredClone((ic.terminals ?? []).map((terminal) => ({ id: terminal.id, plan: terminal.plan,
    movement_ids: terminal.movements.map((row) => row.id), signal_groups: terminal.signal_groups,
    stop_line_ids: terminal.stop_lines.map((row) => row.id), conflicts: terminal.conflicts })));
}

// Assembles a template with `params` overrides and an anchor. `rules` (optional) are merged over the fixture's own rules: the opt-in
// freeway rules of the recommended configuration (v0.4 final gate section 5) are passed here by a caller that runs the template on the core.
// Returns the assembled interchange `ic` and its anchored map. compileTemplate is this plus the report.
export function assembleTemplate(type, params = {}, anchor = undefined, rules = undefined) {
  knownType(type);
  const placement = readAnchor(anchor);
  const fixture = structuredClone(FIXTURES.get(type));
  const resolved = applyOverrides(type, fixture.params, params);
  const ic = assembleInterchange(buildInterchangeSpec(type, { ...resolved, rules: { ...fixture.rules, ...rules } }));
  return { ic, map: anchorMap(ic.map, placement) };
}

// The fixture's own demand (veh/h per entry and exit lane), a test fixture and not a calibrated flow. A copy.
export function templateDemand(type) {
  knownType(type);
  return structuredClone(FIXTURES.get(type).demand);
}

export function compileTemplate(type, params = {}, anchor = undefined) {
  const { ic, map } = assembleTemplate(type, params, anchor);
  return { map_fragment: map, closed_loop_patch: closedLoopPatch(ic), check_report: checkInterchange(ic), terminals: describeTerminals(ic) };
}
