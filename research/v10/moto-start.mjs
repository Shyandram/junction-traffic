// v10 fix: start timing at a green onset (user 2026-12-10: 「並排時起步時機」). For every green onset of every signal group the vehicles standing on the approach lane
// of the group's stop lines are put in rows (a row = vehicles whose bodies overlap lengthwise with the front-most one of the row), and the tick each one starts moving
// (along-heading speed above kStandingSpeed, 0.05 m/s) is taken relative to the onset. Synthetic scenes only; nothing is written outside a temp directory.
//
//   node research/v10/moto-start.mjs --scene signal-mixed|red|junction-s1|junction-s2|junction-s3 [--modes default,off] [--detail]
//
// Exports `analyse(dir, run)` for the regression test. Needs JUNCTION_CORE_CLI (and writes the package into a temp directory).
import { spawnSync } from "node:child_process";
import { closeSync, createReadStream, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

export const STANDING_SPEED = 0.05;  // kStandingSpeed (native/core/world/moto_lateral.h)
const WINDOW_TICKS = 150;  // 15 s after the onset
const ROWS = 2;

const laneLength = lane => lane.centerline_m.slice(1).reduce((sum, point, index) => sum + Math.hypot(point[0] - lane.centerline_m[index][0], point[1] - lane.centerline_m[index][1]), 0);
const alongSpeed = agent => (agent.velocity_mps?.[0] ?? 0) * Math.cos(agent.yaw_rad ?? 0) + (agent.velocity_mps?.[1] ?? 0) * Math.sin(agent.yaw_rad ?? 0);

/** Green onsets { group, lane, tick, until } of a package directory (signals.json rows with state green that follow a non-green row of the group). */
export function greenOnsets(dir) {
  const map = JSON.parse(readFileSync(join(dir, "map.json"), "utf8"));
  const rows = JSON.parse(readFileSync(join(dir, "signals.json"), "utf8"));
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const stopLane = new Map(map.stop_lines.map(line => [line.id, line.lane_id]));
  const onsets = [];
  const byGroup = new Map();
  for (const row of rows) (byGroup.get(row.signal_group_id) ?? byGroup.set(row.signal_group_id, []).get(row.signal_group_id)).push(row);
  for (const group of map.signal_groups ?? []) {
    const list = (byGroup.get(group.id) ?? []).sort((a, b) => a.tick - b.tick);
    const laneIds = [...new Set(group.stop_line_ids.map(id => stopLane.get(id)).filter(Boolean))];
    list.forEach((row, index) => {
      if (row.state !== "green" || (index > 0 && list[index - 1].state === "green" && list[index - 1].until_tick >= row.tick)) return;
      for (const lane of laneIds) onsets.push({ group: group.id, lane, tick: row.tick, until: row.until_tick, length: laneLength(lanes.get(lane)) });
    });
  }
  return onsets.sort((a, b) => a.tick - b.tick || (a.lane < b.lane ? -1 : 1));
}

/** Rows of the standing vehicles: sorted by front, a row is the vehicles overlapping lengthwise with its first (front-most) member. */
export function rowsOf(standing) {
  const sorted = [...standing].sort((a, b) => b.front - a.front || (a.id < b.id ? -1 : 1));
  const rows = [];
  for (const vehicle of sorted) {
    const row = rows.at(-1);
    if (row && vehicle.front > row[0].rear) row.push(vehicle); else rows.push([vehicle]);
  }
  return rows;
}

/** Plays `dir` on the core and returns the per-onset start data. `cli` defaults to JUNCTION_CORE_CLI. */
export async function analyse(dir, { cli = process.env.JUNCTION_CORE_CLI, rowsKept = ROWS, standingWithin = 40 } = {}) {
  if (!cli) throw new Error("JUNCTION_CORE_CLI is not set");
  const onsets = greenOnsets(dir);
  const out = join(dir, "start-out.jsonl");
  const fd = openSync(out, "w");
  const run = spawnSync(cli, [dir], { stdio: ["ignore", fd, "pipe"], encoding: "utf8" });
  closeSync(fd);
  if (run.status !== 0) throw new Error(`core exit ${run.status}: ${String(run.stderr).slice(0, 300)}`);
  const open = onsets.map(onset => ({ ...onset, frames: [] }));
  const waits = { filter_return: 0, motorcycle_seam_clearance: 0 };
  const greenWaits = [];
  const events = {};
  const contacts = [];
  for await (const line of createInterface({ input: createReadStream(out), crlfDelay: Infinity })) {
    if (!line) continue;
    const row = JSON.parse(line);
    if (row.type !== "frame") continue;
    const tick = row.observation.tick;
    for (const slot of open) {
      if (tick < slot.tick - 1 || tick > slot.tick + WINDOW_TICKS) continue;
      slot.frames.push({ tick, agents: row.observation.agents.filter(agent => agent.lane_id === slot.lane && agent.type !== "pedestrian")
        .map(agent => ({ id: agent.id, type: agent.type, s: agent.s_m, len: agent.length_m, width: agent.width_m, off: agent.lateral_offset_m ?? 0, v: alongSpeed(agent), wait: agent.wait_reason ?? null })) });
    }
    for (const event of row.events ?? []) if (event.type === "contact") contacts.push({ tick, kind: event.kind, ids: event.agent_ids, closing: event.closing_speed_mps });
    for (const event of row.events ?? []) if (/contact|touch|overrun|filter|seam|disabled/.test(event.type)) events[event.type] = (events[event.type] ?? 0) + 1;
    for (const agent of row.observation.agents) {
      if (agent.type === "motorcycle" && agent.wait_reason && agent.wait_reason in waits) {
        waits[agent.wait_reason] += 1;
        if (agent.wait_reason === "filter_return" && onsets.some(onset => tick >= onset.tick && tick < onset.until && agent.lane_id === onset.lane)) greenWaits.push({ id: agent.id, tick });
      }
    }
  }
  rmSync(out, { force: true });
  const results = [];
  for (const slot of open) {
    const at = slot.frames.find(frame => frame.tick >= slot.tick - 1);
    if (!at) continue;
    const standing = at.agents.filter(agent => agent.v < STANDING_SPEED * 2 && agent.s + agent.len / 2 > slot.length - standingWithin)
      .map(agent => ({ ...agent, front: agent.s + agent.len / 2, rear: agent.s - agent.len / 2 }));
    const rows = rowsOf(standing).slice(0, rowsKept);
    const startOf = id => {
      for (const frame of slot.frames) {
        if (frame.tick < slot.tick) continue;
        const agent = frame.agents.find(item => item.id === id);
        if (agent && agent.v > STANDING_SPEED) return frame.tick - slot.tick;
      }
      return null;  // did not start within the window
    };
    // the wait reasons a vehicle showed between the onset and its start (or the end of the window): own gates (signal, pedestrian_crossing, conflict, ...) and
    // the lateral ones this fix removes (filter_return, motorcycle_seam_clearance, downstream_queue asked for room in the wrong band)
    const waitsOf = (id, start) => [...new Set(slot.frames.filter(frame => frame.tick >= slot.tick && (start === null || frame.tick < slot.tick + start))
      .map(frame => frame.agents.find(item => item.id === id)?.wait).filter(Boolean))].sort();
    const rowsOut = rows.map((row, index) => ({ row: index + 1, vehicles: row.map(vehicle => { const start = startOf(vehicle.id);
      return { id: vehicle.id, type: vehicle.type, off: +vehicle.off.toFixed(2), width: vehicle.width, front: +vehicle.front.toFixed(2), start_ticks: start, waits: waitsOf(vehicle.id, start) }; }) }));
    const waitingAfter = slot.frames.filter(frame => frame.tick >= slot.tick && frame.tick < Math.min(slot.until, slot.tick + WINDOW_TICKS));
    results.push({ group: slot.group, lane: slot.lane, tick: slot.tick, until: slot.until, rows: rowsOut,
      // a front-row vehicle that waits for the whole window with a lateral wait reason
      lateral_wait: rowsOut.flatMap(row => row.vehicles).filter(vehicle => vehicle.type === "motorcycle" &&
        waitingAfter.length > 0 && waitingAfter.every(frame => /filter_return|motorcycle_seam_clearance/.test(frame.agents.find(item => item.id === vehicle.id)?.wait ?? ""))).map(vehicle => vehicle.id) });
  }
  return { onsets: results, waits, events, contacts, green_filter_return_ticks: greenWaits.length };
}

/** Waits that mean "held by the lateral logic or by the vehicle beside": none of them may keep a front-row rider standing at a green (v10 fix). */
export const LATERAL_WAITS = ["filter_return", "motorcycle_seam_clearance", "downstream_queue"];

/**
 * Riders of a front row that start more than `tolerance` ticks after the earliest vehicle beside them (laterally separated by at least 0.15 m, overlapping
 * lengthwise: the same row) and show a lateral wait on the way. A rider that never starts counts as infinitely late. Own gates (signal, pedestrian_crossing,
 * conflict, yield) and car-following behind a vehicle in its own band do not count: the vehicle beside it is not what holds it.
 */
export function gatedByNeighbour(result, tolerance = 1, rowLimit = 1) {
  const found = [];
  for (const onset of result.onsets) {
    for (const row of onset.rows.filter(item => item.row <= rowLimit)) {
      for (const rider of row.vehicles.filter(vehicle => vehicle.type === "motorcycle")) {
        const beside = row.vehicles.filter(other => other !== rider && other.start_ticks !== null &&
          Math.abs(other.off - rider.off) - (other.width + rider.width) / 2 >= 0.15);
        if (!beside.length) continue;
        const late = rider.start_ticks === null || rider.start_ticks > Math.min(...beside.map(other => other.start_ticks)) + tolerance;
        if (late && rider.waits.some(reason => LATERAL_WAITS.includes(reason))) found.push({ tick: onset.tick, lane: onset.lane, rider: rider.id, start: rider.start_ticks, waits: rider.waits });
      }
    }
  }
  return found;
}

/** Summary numbers of an `analyse` result (all times in ticks of 0.1 s; null-safe). */
export function summarise(result) {
  const lead = [];     // rider start minus the earliest car start of its row
  const spreads = [];  // spread of the rider starts of a row of two or more riders
  const rowSpreads = [];  // spread of every start in a row of two or more vehicles that all started
  const firsts = {};
  let riders = 0, notStarted = 0, onsetsWithQueue = 0, riderRows = 0, releasedRiders = 0, releasedNotStarted = 0, released = 0;
  for (const onset of result.onsets) {
    if (!onset.rows.length) continue;
    onsetsWithQueue += 1;
    const started = onset.rows.flatMap(row => row.vehicles).filter(vehicle => vehicle.start_ticks !== null).sort((a, b) => a.start_ticks - b.start_ticks);
    // a released onset: at least one vehicle of the two front rows moved (otherwise the whole queue is held by something other than the lateral logic: a turn, a pedestrian phase)
    if (started.length) {
      released += 1;
      const front = onset.rows.flatMap(row => row.vehicles).filter(vehicle => vehicle.type === "motorcycle");
      releasedRiders += front.length;
      releasedNotStarted += front.filter(vehicle => vehicle.start_ticks === null).length;
    }
    if (started.length) firsts[started[0].type] = (firsts[started[0].type] ?? 0) + 1;
    for (const row of onset.rows) {
      const cars = row.vehicles.filter(vehicle => vehicle.type !== "motorcycle" && vehicle.start_ticks !== null);
      const motos = row.vehicles.filter(vehicle => vehicle.type === "motorcycle");
      riders += motos.length;
      notStarted += motos.filter(vehicle => vehicle.start_ticks === null).length;
      if (motos.length) riderRows += 1;
      if (cars.length) for (const moto of motos) if (moto.start_ticks !== null) lead.push(moto.start_ticks - Math.min(...cars.map(car => car.start_ticks)));
      const times = motos.map(vehicle => vehicle.start_ticks).filter(value => value !== null);
      if (times.length >= 2) spreads.push(Math.max(...times) - Math.min(...times));
      const all = row.vehicles.map(vehicle => vehicle.start_ticks);
      if (all.length >= 2 && all.every(value => value !== null)) rowSpreads.push(Math.max(...all) - Math.min(...all));
    }
  }
  const stats = list => list.length ? { n: list.length, min: Math.min(...list), max: Math.max(...list), mean: +(list.reduce((a, b) => a + b, 0) / list.length).toFixed(2) } : { n: 0 };
  return { onsets: result.onsets.length, onsets_with_queue: onsetsWithQueue, riders_in_front_rows: riders, riders_not_started_in_15s: notStarted, released_onsets: released, riders_in_released_onsets: releasedRiders, riders_not_started_in_released_onsets: releasedNotStarted, rows_with_riders: riderRows,
    rider_start_minus_car_start_ticks: stats(lead), rider_row_spread_ticks: stats(spreads), mixed_row_spread_ticks: stats(rowSpreads), first_to_start_by_type: firsts,
    gated_by_neighbour: gatedByNeighbour(result).length, lateral_wait_riders: result.onsets.reduce((sum, onset) => sum + onset.lateral_wait.length, 0), green_filter_return_ticks: result.green_filter_return_ticks };
}

// --- command line ---------------------------------------------------------------------------------------------------------------------------

export async function sceneDir(name, root) {
  if (name === "red") {
    const { redQueue, writeScene } = await import("./moto-scenes.mjs");
    const dir = join(root, "red");
    mkdirSync(dir, { recursive: true });
    writeScene(redQueue(), dir, {});
    return dir;
  }
  if (name === "signal-mixed") {
    const { sandboxPackage } = await import("../../studio/builder/sandbox-package.mjs");
    const { STUDIO_DEFAULTS } = await import("../../studio/builder/sandbox-open.mjs");
    const { writePackage } = await import("../../studio/builder/compile.mjs");
    const config = JSON.parse(readFileSync(new URL("../../scripts/pages-replays.json", import.meta.url), "utf8"));
    const item = config.replays.find(row => row.id === "signal-junction-mixed");
    const built = sandboxPackage({ scenarioId: item.source.scenario, settings: item.source.settings ?? {}, durationS: item.source.durationS, ...STUDIO_DEFAULTS });
    return writePackage(join(root, "signal-mixed"), built.files);
  }
  const { baselinePackages } = await import("../v07/baseline-packages.mjs");
  return (await baselinePackages({ root: join(root, "pkg"), only: [name] }))[0].dir;
}

export function withOff(dir) {
  const file = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  manifest.closed_loop = { ...manifest.closed_loop, motorcycle_lateral: "off" };
  writeFileSync(file, `${JSON.stringify(manifest)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { parseArgs } = await import("node:util");
  const { values } = parseArgs({ options: { scene: { type: "string" }, modes: { type: "string" }, detail: { type: "boolean" } } });
  const root = mkdtempSync(join(tmpdir(), "v10-start-"));
  try {
    for (const mode of (values.modes ?? "default,off").split(",")) {
      const dir = await sceneDir(values.scene, join(root, mode));
      if (mode === "off") withOff(dir);
      const result = await analyse(dir);
      console.log(JSON.stringify({ scene: values.scene, mode, ...summarise(result), waits: result.waits, events: result.events }));
      if (values.detail) for (const contact of result.contacts) console.log("   CONTACT", JSON.stringify(contact));
      for (const row of gatedByNeighbour(result)) console.log("   GATED", JSON.stringify(row));
      if (values.detail) for (const onset of result.onsets) console.log("  ", `t${onset.tick} ${onset.lane}`, onset.rows.map(row => `r${row.row}[${row.vehicles.map(v => `${v.id}:${v.type[0]}${v.off ? ` o${v.off}` : ""}@${v.start_ticks}`).join(" ")}]`).join(" "), onset.lateral_wait.length ? `LATERAL-WAIT ${onset.lateral_wait}` : "",
        `| order: ${onset.rows.flatMap(row => row.vehicles).filter(v => v.start_ticks !== null).sort((a, b) => a.start_ticks - b.start_ticks).map(v => v.id.replace(/^.*-0*/, "") + v.type[0]).join(" ")}`);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}
