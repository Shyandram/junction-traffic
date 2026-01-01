import { requireValid, validateMap } from "./road-map.mjs";
import { indexSignals } from "./signal-timeline.mjs";

const SOURCE = "AMIT-SI:signal_csv";
const MARKINGS = new Map([["stopline", "stop_lines"], ["exitline", "exit_lines"]]);
const TURN = new Map([["L", "left"], ["T", "through"], ["R", "right"]]);
const STATE = new Map([["r", "red"], ["y", "yellow"], ["g", "green"], ["-", "unknown"]]);
const MARKING_HEADER = "direction,x1,y1,x2,y2";
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function readRows(text, label) {
  requireValid(typeof text === "string", `Expected AMIT-SI ${label} CSV text`);
  return text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/).flatMap((line, index) => {
    const number = index + 1;
    const cells = line.split(",").map(value => {
      const trimmed = value.trim();
      if (!trimmed.includes('"')) return trimmed;
      requireValid(/^"[^"\r\n]*"$/.test(trimmed), `Invalid quoted field in AMIT-SI ${label} CSV line ${number}`);
      return trimmed.slice(1, -1).trim();
    });
    return cells.some(Boolean) ? [{ number, cells }] : [];
  });
}

function coordinates(values, label) {
  return values.map(value => {
    requireValid(DECIMAL.test(value) && Number.isFinite(Number(value)), `Invalid AMIT-SI coordinate in ${label}`);
    return Number(value);
  });
}

function readMarkings(text, diagnostics) {
  const map = { stop_lines: [], exit_lines: [] };
  const ids = new Set();
  const blocks = new Set();
  let block;
  for (const { number, cells } of readRows(text, "line marking")) {
    const [name, ...values] = cells;
    const nextBlock = /^[a-z][a-z0-9_-]+$/i.test(name) && !values.some(Boolean);
    if (nextBlock) {
      requireValid(!block?.expectHeader, `Missing AMIT-SI ${block?.name} header before line ${number}`);
      const kind = name.toLowerCase();
      const property = MARKINGS.get(kind);
      requireValid(!blocks.has(kind), `Duplicate AMIT-SI marking block ${kind}`);
      blocks.add(kind);
      block = { name: kind, property, expectHeader: Boolean(property) };
      if (!property) diagnostics.push({ severity: "warning", code: "amit_unsupported_marking_block", line: number,
        message: `Ignored unsupported AMIT-SI marking block ${kind}` });
      continue;
    }
    requireValid(block, `Missing AMIT-SI marking block at line ${number}`);
    if (!block.property) continue;
    if (block.expectHeader) {
      requireValid(cells.join(",").toLowerCase() === MARKING_HEADER, `Invalid AMIT-SI ${block.name} header at line ${number}`);
      block.expectHeader = false;
      continue;
    }
    requireValid(/^[A-Z]$/.test(name) && cells.length === 5, `Invalid AMIT-SI ${block.name} row at line ${number}`);
    const id = `${block.name}:${name}`;
    requireValid(!ids.has(id), `Duplicate AMIT-SI ${id} at line ${number}`);
    const [x1, y1, x2, y2] = coordinates(values, `${id} on line ${number}`);
    const length = Math.hypot(x2 - x1, y2 - y1);
    requireValid(Number.isFinite(length) && length > 0, `Invalid or zero-length AMIT-SI ${id}`);
    ids.add(id);
    map[block.property].push({ id, line_m: [[x1, -y1 || 0, 0], [x2, -y2 || 0, 0]], source: { approach_id: name } });
  }
  requireValid(!block?.expectHeader, `Missing AMIT-SI ${block?.name} header`);
  return map;
}

function secondsAsNanoseconds(value, label) {
  const text = String(value);
  const match = /^([+-]?)(\d*)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text);
  requireValid(match && text.length <= 80 && (match[2] || match[3]), `Invalid AMIT-SI ${label} seconds: ${text}`);
  const [, sign, whole, fraction = "", power = "0"] = match;
  const exponent = Number(power);
  requireValid(Number.isInteger(exponent) && Math.abs(exponent) <= 20, `AMIT-SI ${label} seconds out of range`);
  const scale = exponent + 9 - fraction.length;
  const amount = BigInt(whole + fraction);
  const precision = 10n ** BigInt(Math.abs(scale));
  requireValid(scale >= 0 || amount % precision === 0n, `AMIT-SI ${label} seconds must resolve to whole nanoseconds`);
  return (sign === "-" ? -1n : 1n) * (scale >= 0 ? amount * precision : amount / precision);
}

function readSchedule(text, stopLines, diagnostics, clock) {
  const [header, ...rows] = readRows(text, "signal");
  requireValid(header?.cells[0].toLowerCase() === "timestep" && header.cells[1]?.toLowerCase() === "duration",
    "Expected AMIT-SI Timestep,Duration signal header");
  const { cells: columns } = header;
  requireValid(new Set(columns.map(column => column.toUpperCase())).size === columns.length, "Duplicate AMIT-SI signal column");
  const approaches = new Map(stopLines.map(line => [line.source.approach_id, line.id]));
  const groups = columns.slice(2).flatMap((column, index) => {
    if (!/^[A-Z][LTR]$/.test(column)) {
      diagnostics.push({ severity: "warning", code: "amit_unsupported_signal_column", message: `Ignored unsupported AMIT-SI signal column ${column}` });
      return [];
    }
    const [approach, turn] = column;
    const stop = approaches.get(approach);
    if (!stop) diagnostics.push({ severity: "warning", code: "amit_unmatched_signal_approach",
      message: `AMIT-SI signal group ${column} has no recorded stop line for approach ${approach}` });
    return [{ columnIndex: index + 2, group: { id: column, movement_ids: [], stop_line_ids: stop ? [stop] : [],
      source: { approach_id: approach, turn: TURN.get(turn) } } }];
  });
  requireValid(groups.length > 0, "No per-turn AMIT-SI signal groups in CSV");

  const timing = rows.map(({ number, cells }) => {
    requireValid(cells.length === columns.length, `Invalid AMIT-SI signal column count at line ${number}`);
    const start = secondsAsNanoseconds(cells[0], `timestep on line ${number}`);
    const length = secondsAsNanoseconds(cells[1], `duration on line ${number}`);
    requireValid(length >= 0n, `Expected positive AMIT-SI signal duration on line ${number}`);
    const states = groups.map(({ columnIndex }) => {
      const value = cells[columnIndex].toLowerCase();
      requireValid(STATE.has(value), `Unknown AMIT-SI signal code for ${columns[columnIndex]} on line ${number}: ${value}`);
      return STATE.get(value);
    });
    return { number, start, end: start + length, startSeconds: cells[0], durationSeconds: cells[1], states };
  }).sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 :
    Number(b.start === b.end) - Number(a.start === a.end));

  const { step, origin, limit } = clock;
  const asTick = (sourceNs) => {
    const elapsed = sourceNs - origin;
    if (elapsed <= 0n) return 0;
    const ceiling = (elapsed + step - 1n) / step;
    return Number(ceiling < limit ? ceiling : limit);
  };
  const signalIntervals = [];
  let coveredTicks = 0;
  let previous;
  const ignoredMarkers = [];
  for (const row of timing) {
    if (row.start === row.end) {
      requireValid(previous?.end === row.start && row.states.every((state, i) => state === previous.states[i]),
        `Expected positive AMIT-SI signal duration on line ${row.number}`);
      ignoredMarkers.push(row.number);
      continue;
    }
    requireValid(!previous || previous.end <= row.start, `AMIT-SI signal times overlap at line ${row.number}`);
    previous = row;
    // [start, end) includes only observation times at or after the recorded transition.
    const tick = asTick(row.start);
    const until_tick = asTick(row.end);
    if (until_tick === tick) continue;
    coveredTicks += until_tick - tick;
    for (const [index, { group }] of groups.entries()) {
      signalIntervals.push({ signal_group_id: group.id, tick, until_tick, state: row.states[index], source: SOURCE,
        source_row: row.number, source_timestep_s: row.startSeconds, source_duration_s: row.durationSeconds });
    }
  }
  if (ignoredMarkers.length) diagnostics.push({ severity: "warning", code: "amit_zero_duration_signal_markers",
    source_rows: ignoredMarkers, message: "Ignored repeated AMIT-SI signal states with no duration at phase boundaries" });
  const uncoveredTicks = Number(limit) - coveredTicks;
  if (uncoveredTicks) diagnostics.push({ severity: "warning", code: "amit_uncovered_signal_ticks", uncovered_ticks: uncoveredTicks,
    message: `AMIT-SI signal schedule leaves ${uncoveredTicks} observation ticks outside reported intervals` });
  return { signalGroups: groups.map(({ group }) => group), signalIntervals };
}

/** Convert the named approach geometry and observations to the ReplayWorld map and signal contract. */
export function importAmitControls(linemarkingText, signalText, { step_ns, duration_ticks, source_time_offset_s = 0 } = {}) {
  requireValid(Number.isSafeInteger(step_ns) && step_ns > 0 && Number.isSafeInteger(duration_ticks) && duration_ticks > 0 &&
    Number.isSafeInteger(duration_ticks + 1) && Number.isSafeInteger(step_ns * duration_ticks), "Invalid AMIT-SI replay clock");
  requireValid(typeof source_time_offset_s === "number" || typeof source_time_offset_s === "string", "Invalid AMIT-SI source time offset");
  const clock = { step: BigInt(step_ns), origin: secondsAsNanoseconds(source_time_offset_s, "source time offset"), limit: BigInt(duration_ticks + 1) };
  const diagnostics = [];
  const markings = readMarkings(linemarkingText, diagnostics);
  const { signalGroups, signalIntervals } = readSchedule(signalText, markings.stop_lines, diagnostics, clock);
  const map = { lanes: [], movements: [], ...markings, signal_groups: signalGroups,
    coordinate_frame: { axes: "ENU", origin: null, registration: "unregistered_local", source_axis_mapping: ["x", "-y", "0"] },
    import_metadata: { format: "amit-si", version: "controls-v1", controls_resolved: false,
      source_time_offset_s, time_rounding: "ceiling_to_observation_tick" } };
  const { signalIds } = validateMap(map);
  indexSignals(signalIntervals, signalIds);
  return { map, signalIntervals, diagnostics };
}
