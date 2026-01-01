// Junction controls: stop lines, conflict lists, signal groups and timing, yield / stop / all-way stop / priority rules.
//
// What the C++ core insists on (found by the capability probe, docs/superpowers/research/2026-12-07-ui2-capability-probe.md):
//   - a movement that lists conflicts, and every movement it conflicts with, must carry some control, otherwise the whole
//     package is refused ("conflict must join controlled movements"). So a junction with control "none" gets NO conflict
//     lists; crossing vehicles then simply collide, and the report warns about it.
//   - a stop line nothing binds is refused, so only controlled approaches get stop lines.
//   - a stop sign only stops; giving way needs the unsignalized-junction rule (or yield rules) as well.
//   - a movement belongs to at most one signal group.
//
// Unsignalized control (priority, yield, stop) is encoded with the core's `unsignalized_junctions` rule `tw_article_102`
// (major and minor approaches), plus `stop_controls` on stop approaches. Signals use explicit red/yellow/green intervals so
// the yellow is visible; the cyclic red-green format cannot express it.
import { MAX_VEHICLE_WIDTH_M } from "./vehicles.mjs";
import { heading, polylineDistance } from "./geometry.mjs";

export const TICKS_PER_S = 10; // step_ns = 100 ms, the same step as every package the studio writes
export const YIELD = Object.freeze({ min_gap_s: 3, priority_lookahead_m: 30, note: "沿用匯入器 research/site-sign-controls.mjs 的數值，沒有出處" });
export const STOP = Object.freeze({ min_stop_s: 0.6, note: "沿用匯入器的最短停等秒數，沒有出處" });
export const UNSIGNALIZED = Object.freeze({ priority_lookahead_m: 35, min_gap_s: 3, note: "核心對 tw_article_102 的預設值，沒有出處" });
const ticks = seconds => Math.round(seconds * TICKS_PER_S);

export function movementConflicts(movements) {
  const byNode = Map.groupBy(movements, m => m.source_node_id);
  const conflicts = new Map(movements.map(m => [m.id, new Set()]));
  for (const group of byNode.values()) {
    for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) {
      const [a, b] = [group[i], group[j]];
      if (a.incoming_lane_id === b.incoming_lane_id) continue;
      const same = a.outgoing_lane_id === b.outgoing_lane_id;
      if (same || polylineDistance(a.path_m, b.path_m) < MAX_VEHICLE_WIDTH_M) {
        conflicts.get(a.id).add(b.id);
        conflicts.get(b.id).add(a.id);
      }
    }
  }
  return conflicts;
}

// Fewest groups of mutually compatible movements, found by trying several greedy orders (not guaranteed minimal).
export function autoPhases(movements, conflicts) {
  const ids = movements.map(m => m.id);
  const orders = [
    [...ids].sort((a, b) => conflicts.get(b).size - conflicts.get(a).size || (a < b ? -1 : 1)),
    [...ids].sort((a, b) => conflicts.get(a).size - conflicts.get(b).size || (a < b ? -1 : 1)),
    [...ids].sort(),
    [...ids].sort().reverse(),
  ];
  let best = null;
  for (const order of orders) {
    const color = new Map();
    for (const id of order) {
      const used = new Set([...conflicts.get(id)].filter(other => color.has(other)).map(other => color.get(other)));
      let c = 0;
      while (used.has(c)) c++;
      color.set(id, c);
    }
    const count = Math.max(...color.values()) + 1;
    if (!best || count < best.count) best = { count, color };
  }
  const phases = Array.from({ length: best.count }, () => []);
  for (const id of ids) phases[best.color.get(id)].push(id);
  return phases.filter(list => list.length).sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

function stopLineFor(lane) {
  const [x, y, z] = lane.centerline_m.at(-1);
  const angle = heading(...lane.centerline_m.slice(-2));
  const dx = -Math.sin(angle) * lane.width_m / 2, dy = Math.cos(angle) * lane.width_m / 2;
  return { id: `stop:${lane.id}`, lane_id: lane.id, line_m: [[x - dx, y - dy, z], [x + dx, y + dy, z]] };
}

// Explicit signal intervals for each group over [0, duration + 1). `plan.groups` are ordered green windows within one cycle.
export function signalIntervals(plan, durationTicks) {
  const rows = [];
  const cycle = plan.cycle_ticks;
  const shift = ticks(plan.offset_s) % cycle;
  for (const group of plan.groups) {
    const states = [];
    const pieces = [["red", group.green_from], ["green", group.green_until - group.green_from], ["yellow", group.yellow_ticks], ["red", cycle - group.green_until - group.yellow_ticks]];
    let at = 0;
    const cyc = [];
    for (const [state, length] of pieces) { if (length > 0) cyc.push({ state, from: at, until: at + length }); at += length; }
    for (let base = -cycle; base <= durationTicks + 1; base += cycle) {
      for (const piece of cyc) {
        const from = Math.max(0, base + shift + piece.from), until = Math.min(durationTicks + 1, base + shift + piece.until);
        if (until > from) states.push({ state: piece.state, from, until });
      }
    }
    states.sort((a, b) => a.from - b.from);
    for (const piece of states) {
      const last = rows.at(-1);
      if (last && last.signal_group_id === group.id && last.state === piece.state && last.until_tick === piece.from) last.until_tick = piece.until;
      else rows.push({ signal_group_id: group.id, tick: piece.from, until_tick: piece.until, state: piece.state, source: "user-scenario" });
    }
  }
  return rows;
}

export function compileControls(scenario, network, durationTicks) {
  const issues = [];
  const block = (code, path, message, extra = {}) => issues.push({ level: "block", code, path, message, ...extra });
  const warn = (code, path, message, extra = {}) => issues.push({ level: "warn", code, path, message, ...extra });
  const laneById = new Map(network.lanes.map(lane => [lane.id, lane]));
  const conflicts = movementConflicts(network.movements);
  const out = { stop_lines: new Map(), signal_groups: [], stop_controls: [], yield_rules: [], all_way_stops: [], unsignalized_junctions: [],
    right_turn_on_red: [], signal_plans: [], controlled: new Set(), conflicts: new Map(), phases: new Map(), issues };
  const line = laneId => {
    if (!out.stop_lines.has(laneId)) out.stop_lines.set(laneId, stopLineFor(laneById.get(laneId)));
    return out.stop_lines.get(laneId).id;
  };
  const junctions = new Map(scenario.junctions.map(j => [j.node, j]));
  const nodes = [...new Set(network.movements.map(m => m.source_node_id))].sort();
  const setConflicts = group => { for (const m of group) out.conflicts.set(m.id, [...conflicts.get(m.id)].sort()); };

  for (const node of nodes) {
    const group = network.movements.filter(m => m.source_node_id === node);
    const junction = junctions.get(node) ?? { node, control: { type: "none" } };
    const control = junction.control;
    const hasConflict = group.some(m => conflicts.get(m.id).size);
    const arms = [...new Set(group.map(m => m._meta.from_road))];

    if (control.type === "none") {
      if (hasConflict) warn("uncontrolled_conflict", `junctions.${node}`,
        `路口 ${node} 沒有任何管制，但有交叉動線：C++ 核心不會替車輛讓行，交叉的車會互撞。請改選優先道路、讓、停、四向停或號誌`, { node, flag: "red" });
      continue; // no conflict lists, no stop lines: the core refuses conflicts between uncontrolled movements
    }
    if (!hasConflict && control.type !== "signal") {
      warn("control_without_conflict", `junctions.${node}`, `路口 ${node} 的動線互不交叉，${control.type} 管制不會有作用`, { node });
    }
    setConflicts(group);
    for (const m of group) out.controlled.add(m.id);

    if (control.type === "signal") {
      const plan = compileSignal(node, junction, group, conflicts, out, line, issues, durationTicks);
      if (plan) out.signal_plans.push(plan);
      continue;
    }

    for (const id of new Set(group.map(m => m.incoming_lane_id))) line(id);
    if (control.type === "all_way_stop") {
      for (const m of group) out.stop_controls.push({ id: `stop:${m.id}`, movement_id: m.id, stop_line_id: line(m.incoming_lane_id), min_stop_s: STOP.min_stop_s });
      out.all_way_stops.push({ id: `awsc:${node}`, movement_ids: group.map(m => m.id) });
      continue;
    }
    const minor = new Set(control.type === "priority" ? arms.filter(r => !control.major_roads.includes(r))
      : control.type === "yield" ? control.yield_roads : control.stop_roads);
    if (control.type === "priority" && !minor.size) warn("no_minor_road", `junctions.${node}`, `路口 ${node}：所有道路都標為幹道，核心改用右方車先行`, { node });
    if (control.type !== "priority" && minor.size >= arms.length) warn("no_major_road", `junctions.${node}`, `路口 ${node}：所有進口都要${control.type === "stop" ? "停" : "讓"}，沒有幹道`, { node });
    if (control.type === "stop") {
      for (const m of group) if (minor.has(m._meta.from_road)) {
        out.stop_controls.push({ id: `stop:${m.id}`, movement_id: m.id, stop_line_id: line(m.incoming_lane_id), min_stop_s: STOP.min_stop_s });
      }
    }
    out.unsignalized_junctions.push({ id: `junction:${node}`, rule: "tw_article_102", priority_lookahead_m: UNSIGNALIZED.priority_lookahead_m, min_gap_s: UNSIGNALIZED.min_gap_s,
      approaches: arms.map(road => ({ lane_ids: [...new Set(group.filter(m => m._meta.from_road === road).map(m => m.incoming_lane_id))].sort(),
        road_priority: minor.has(road) ? "minor" : "major" })),
      movements: group.map(m => ({ movement_id: m.id, turn: m._meta.turn })) });
  }
  return out;
}

function compileSignal(node, junction, group, conflicts, out, line, issues, durationTicks) {
  const block = (code, path, message, extra = {}) => issues.push({ level: "block", code, path, message, ...extra });
  const warn = (code, path, message, extra = {}) => issues.push({ level: "warn", code, path, message, ...extra });
  const signal = junction.signal ?? { green_s: 30, yellow_s: 3, all_red_s: 2, offset_s: 0 };
  const byId = new Map(group.map(m => [m.id, m]));
  let phases; // [{ movement_ids, green_s, permissive }]
  if (signal.phases) {
    const assigned = new Map();
    phases = signal.phases.map((phase, index) => {
      const ids = [];
      for (const selector of phase.movements) for (const m of group) {
        if (m._meta.from_road === selector.road && (!selector.turns || selector.turns.includes(m._meta.turn)) && !ids.includes(m.id)) ids.push(m.id);
      }
      for (const id of ids) {
        if (assigned.has(id)) block("movement_in_two_phases", `junctions.${node}.signal.phases[${index}]`, `動線 ${id} 同時在第 ${assigned.get(id) + 1} 與第 ${index + 1} 相放行；核心一條動線只能屬於一個號誌群組`, { node, movement: id });
        else assigned.set(id, index);
      }
      return { movement_ids: ids, green_s: phase.green_s, permissive: phase.permissive === true };
    });
    for (const m of group) if (!assigned.has(m.id)) block("movement_without_phase", `junctions.${node}.signal`, `號誌路口 ${node}：動線 ${m.id} 沒有在任何一相放行`, { node, movement: m.id });
    phases.forEach((phase, index) => {
      for (const id of phase.movement_ids) for (const other of conflicts.get(id)) {
        if (id < other && phase.movement_ids.includes(other)) {
          (phase.permissive ? warn : block)(phase.permissive ? "permissive_conflict" : "phase_conflict", `junctions.${node}.signal.phases[${index}]`,
            `號誌路口 ${node} 第 ${index + 1} 相同時放行互相衝突的動線 ${id} 與 ${other}${phase.permissive ? "（允許轉向）" : ""}`, { node, movements: [id, other] });
        }
      }
    });
  } else {
    phases = autoPhases(group, conflicts).map(ids => ({ movement_ids: ids, green_s: signal.green_s, permissive: false }));
  }
  phases = phases.filter(phase => phase.movement_ids.length);
  if (!phases.length) return null;
  const yellow = ticks(signal.yellow_s), allRed = ticks(signal.all_red_s);
  let at = 0;
  const groups = phases.map((phase, index) => {
    const green = ticks(phase.green_s);
    const row = { id: `sg:${node}:${index + 1}`, movement_ids: phase.movement_ids, green_from: at, green_until: at + green, yellow_ticks: yellow };
    at += green + yellow + allRed;
    return row;
  });
  const plan = { node, cycle_ticks: at, offset_s: signal.offset_s ?? 0, groups, phases, yellow_s: signal.yellow_s, all_red_s: signal.all_red_s };
  for (const g of groups) {
    const stopIds = [...new Set(g.movement_ids.map(id => byId.get(id).incoming_lane_id))].sort().map(line);
    const rtor = junction.right_on_red === true ? g.movement_ids.filter(id => byId.get(id)._meta.turn === "right") : [];
    out.signal_groups.push({ id: g.id, source_node_id: node, stop_line_ids: stopIds, movement_ids: g.movement_ids, ...(rtor.length && { red_display: "circular" }) });
    for (const id of rtor) out.right_turn_on_red.push({ id: `rtor:${id}`, movement_id: id, min_gap_s: YIELD.min_gap_s, priority_lookahead_m: YIELD.priority_lookahead_m,
      priority_movement_ids: [...conflicts.get(id)].sort() });
  }
  plan.cycle_s = plan.cycle_ticks / TICKS_PER_S;
  out.phases.set(node, groups);
  return plan;
}
