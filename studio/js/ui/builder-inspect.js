// What the inspector shows and how a form field becomes an edit. Fields are plain descriptors (the shape forms.js buildForm takes);
// the functions here turn a field's value into the patch an edit function (builder-edit.js) accepts. No DOM.
import { DEFAULTS } from "../../builder/scenario.mjs";
import { VEHICLE_TYPES } from "../../builder/vehicles.mjs";
import { approachTurns, junctionAt, laneTurns, nodeArms, roadById } from "./builder-model.js";

export const FLOW_OPTIONS = [["two", "雙向"], ["forward", "單行（起點到終點）"], ["backward", "單行（終點到起點）"]];
export const TYPE_LABELS = { car: "汽車", motorcycle: "機車", bicycle: "自行車", bus: "公車", heavy_vehicle: "大型車", articulated_vehicle: "聯結車" };
export const TURN_LABELS = { left: "左", through: "直", right: "右" };
export const CONTROL_OPTIONS = [["none", "無管制"], ["priority", "優先道路"], ["yield", "讓"], ["stop", "停"], ["all_way_stop", "四向停"], ["signal", "號誌"]];
export const ROLE_LABELS = { priority: "幹道（優先）", yield: "要讓", stop: "要停" };
export const KMH = 3.6;

export const ROAD_FIELDS = [
  { key: "bld-flow", label: "通行方式", type: "select", options: FLOW_OPTIONS },
  { key: "bld-lanes", label: "每向車道數", type: "number", min: 1, max: 6, step: 1 },
  { key: "bld-width", label: "車道寬", type: "number", min: 2, max: 6, step: 0.25, unit: " m" },
  { key: "bld-speed", label: "速限（0＝不設）", type: "number", min: 0, max: 180, step: 5, unit: " km/h" },
];

export function roadFlow(road) {
  return road.lanes.forward && road.lanes.backward ? "two" : road.lanes.forward ? "forward" : "backward";
}

export function roadFormValues(road) {
  return {
    "bld-flow": roadFlow(road),
    "bld-lanes": Math.max(road.lanes.forward, road.lanes.backward),
    "bld-width": road.lane_width_m ?? DEFAULTS.lane_width_m.value,
    "bld-speed": road.speed_limit_mps === undefined ? 0 : Math.round(road.speed_limit_mps * KMH),
  };
}

// Fields whose value is the compiler's default rather than a number the user typed carry the label 假設.
export function roadAssumptions(road) {
  const out = [];
  if (road.lane_width_m === undefined) out.push({ field: "bld-width", status: "假設", note: DEFAULTS.lane_width_m.note });
  return out;
}

// Edit patch (for setRoad) caused by changing one field.
export function roadPatch(road, key, value) {
  const lanes = Math.max(road.lanes.forward, road.lanes.backward);
  if (key === "bld-flow") {
    if (value === "two") return { lanes: { forward: lanes, backward: lanes } };
    return { lanes: value === "forward" ? { forward: lanes, backward: 0 } : { forward: 0, backward: lanes } };
  }
  if (key === "bld-lanes") {
    const n = Math.round(value);
    return { lanes: { forward: road.lanes.forward ? n : 0, backward: road.lanes.backward ? n : 0 } };
  }
  if (key === "bld-width") return { lane_width_m: value };
  if (key === "bld-speed") return { speed_limit_mps: value > 0 ? Math.round(value / KMH * 1000) / 1000 : null };
  return null;
}

export function toggleType(road, type, on) {
  const types = new Set(road.allowed_types);
  if (on) types.add(type); else types.delete(type);
  return { allowed_types: VEHICLE_TYPES.filter(row => types.has(row)) };
}

// Turn matrix for the road's lanes in one direction: rows are lanes (index 0 next to the centre line).
export function turnMatrix(road, direction) {
  return laneTurns(road, direction).map((turns, lane) => ({ lane, left: turns.includes("left"), through: turns.includes("through"), right: turns.includes("right") }));
}
export function toggleTurn(road, direction, lane, turn, on) {
  const current = new Set(laneTurns(road, direction)[lane]);
  if (on) current.add(turn); else current.delete(turn);
  return ["left", "through", "right"].filter(row => current.has(row));
}

// ---- junction ------------------------------------------------------------------------------------------------------

export const SIGNAL_FIELDS = [
  { key: "bld-green", label: "每相綠燈", type: "number", min: 1, max: 300, step: 1, unit: " s" },
  { key: "bld-yellow", label: "黃燈", type: "number", min: 1, max: 30, step: 0.5, unit: " s" },
  { key: "bld-allred", label: "全紅", type: "number", min: 0, max: 30, step: 0.5, unit: " s" },
  { key: "bld-offset", label: "偏移", type: "number", min: 0, max: 3600, step: 1, unit: " s" },
];
const SIGNAL_KEYS = { "bld-green": "green_s", "bld-yellow": "yellow_s", "bld-allred": "all_red_s", "bld-offset": "offset_s" };
export const signalPatch = (key, value) => (SIGNAL_KEYS[key] ? { [SIGNAL_KEYS[key]]: value } : null);

export function signalValues(junction) {
  const signal = junction?.signal ?? {};
  const pick = (key, name) => ({ value: signal[key] ?? DEFAULTS[name].value, assumed: signal[key] === undefined });
  const green = pick("green_s", "signal_green_s"), yellow = pick("yellow_s", "signal_yellow_s"), allRed = pick("all_red_s", "signal_all_red_s");
  return { "bld-green": green, "bld-yellow": yellow, "bld-allred": allRed, "bld-offset": { value: signal.offset_s ?? 0, assumed: false } };
}

// Cycle length for manual phases, the same sum the compiler makes: each phase's green plus yellow plus all-red.
export function manualCycle(junction) {
  const phases = junction?.signal?.phases;
  if (!phases) return null;
  const { value: yellow } = signalValues(junction)["bld-yellow"], { value: allRed } = signalValues(junction)["bld-allred"];
  return phases.reduce((sum, phase) => sum + phase.green_s + yellow + allRed, 0);
}

// Rows and columns of the phase table: one column per approach road and turn that exists, one row per manual phase.
export function phaseGrid(doc, nodeId) {
  const junction = junctionAt(doc, nodeId);
  const columns = [];
  for (const road of [...new Set(nodeArms(doc, nodeId).map(arm => arm.road))]) {
    for (const turn of approachTurns(doc, nodeId, road)) columns.push({ road, turn });
  }
  const phases = junction?.signal?.phases ?? [];
  const rows = phases.map((phase, index) => ({ index, green_s: phase.green_s, cells: columns.map(column => phase.movements.some(selector =>
    selector.road === column.road && (!selector.turns || selector.turns.includes(column.turn)))) }));
  const uncovered = columns.filter((column, c) => !rows.some(row => row.cells[c]));
  return { columns, rows, uncovered };
}

// Manual phases to start from: what the compiler chose for the automatic case (report.signals[].phases[].selectors).
export function phasesFromReport(report, nodeId) {
  const signal = report?.signals?.find(row => row.node === nodeId);
  if (!signal) return null;
  return signal.phases.map(phase => ({ movements: phase.selectors.map(selector => ({ road: selector.road, turns: [...selector.turns] })), green_s: phase.green_s }));
}

export function roadLabel(doc, id) {
  const road = roadById(doc, id);
  return road ? `道路 ${id}` : id;
}

// Compiler and validator rows that belong to one node, for the junction inspector.
export function issuesForNode(report, nodeId) {
  return (report?.issues ?? []).filter(issue => issue.node === nodeId || issue.path === `junctions.${nodeId}` || issue.path?.startsWith(`junctions.${nodeId}.`));
}
