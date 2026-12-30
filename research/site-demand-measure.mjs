// Runs one place at one demand level in the native core and prints one JSON line of what happened (docs/superpowers/specs/
// 2026-12-24-place-demand-design.md). Descriptive only: nothing here is a gate.
//   JUNCTION_CORE_CLI=... node research/site-demand-measure.mjs CASE LEVEL SEED [--seconds 1800] [--contacts none] [--graph] [--without CAUSE] [--no-follow] [--no-yield-approach] [--no-turns] [--lane-changes] [--no-ring-drop] [--mend-turns] [--abreast | --[no-]abreast-swept] [--centre-wait] [--no-yield-at-crossing] [--lines ID,ID] [--snapshots DIR] [--work DIR]
// --graph: also who waits for whom (site-wait-graph.mjs): the first ring that lasts and what the standing vehicles end on.
// --no-follow, --no-yield-approach, --no-turns: without that rule of 2026-12-26 (follow_in_junction, yield_approach, laneDropTurns), which
// the importer writes; the same vehicles arrive.
// --contacts none: the same package with contacts recorded and changing nothing, the flow without accidents.
// --no-ring-drop: planned without ringDropOuterYields. --mend-turns: planned with mendShortTurns (site-turn-mend.mjs; off). --abreast: with
// closed_loop.abreast_turn at 0.5 m (rule sheet question 3, not approved). --abreast-swept, --no-abreast-swept: the approved form
// (behind-yields-swept-v1 at 0.15 m) put on or off; without either, as the place has it (abreastTurn, studio/js/places.js). --lines: the waits
// at those movements (site-line-watch.mjs).
// --centre-wait: rule sheet question 12's option not taken. --no-yield-at-crossing: without the one the user approved 2026-12-26.
// --lane-changes: planned with laneChangeZones "drawn-lines".
// completed, standing (on the road and still for STUCK_S to the end) and not_entered (asked for and still outside at the end), the
// last also per entry. CASE: see site-demand-case.mjs.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { caseInput } from "./site-demand-case.mjs";
import { createAccidentLog } from "../studio/js/accident-accounting.js";
import { CAUSES } from "./site-demand-cause.mjs";
import { lineWatch } from "./site-line-watch.mjs";
import { blockerOf, createRingLog, parseWaitLine, rememberHolds, rootOf } from "./site-wait-graph.mjs";

const STOPPED_MPS = 0.5;
const STUCK_S = 180; // ASSUMED: longer than a signal cycle. A vehicle that stands this long to the end of the run is locked in.

const { values, positionals: [id, level, seed] } = parseArgs({ allowPositionals: true, allowNegative: true,
  options: { seconds: { type: "string", default: "1800" }, contacts: { type: "string" }, graph: { type: "boolean" }, follow: { type: "boolean", default: true }, "yield-approach": { type: "boolean", default: true }, turns: { type: "boolean", default: true }, "lane-changes": { type: "boolean" }, "ring-drop": { type: "boolean", default: true }, "mend-turns": { type: "boolean" }, "turn-speed": { type: "boolean" }, "centre-wait": { type: "boolean" }, "yield-at-crossing": { type: "boolean", default: true }, abreast: { type: "boolean" }, "abreast-swept": { type: "boolean" } /* default: the place's own */, buses: { type: "string" }, lines: { type: "string" }, without: { type: "string" }, snapshots: { type: "string" }, work: { type: "string", default: tmpdir() } } });
const { bytes, area, place, settings } = await caseInput(id, level, values.snapshots);
const asked = { ...settings, ...(values["lane-changes"] && { laneChangeZones: "drawn-lines" }), ...(values.buses && { buses: values.buses }) };
const plan = planSiteScenario(bytes, area, { ...asked, laneDropTurns: values.turns, ringDropOuterYields: values["ring-drop"],
  mendShortTurns: values["mend-turns"] });
const scenario = createApproximateSiteScenario(plan, { seed: Number(seed), durationSeconds: Number(values.seconds), mixPlace: place,
  followInJunction: values.follow, yieldApproach: values["yield-approach"], turnSpeed: values["turn-speed"],
  centreWait: values["centre-wait"], yieldAtCrossing: values["yield-at-crossing"], abreastTurn: values["abreast-swept"] });
const { demand } = scenario.manifest.generation;
const directory = await mkdtemp(join(values.work, "demand-"));
const manifestPath = await writeCorridorPackage(scenario, join(directory, "package"));
const built = JSON.parse(await readFile(manifestPath, "utf8"));
let without;
if (values.without) {
  const path = join(directory, "package", "map.json"), map = JSON.parse(await readFile(path, "utf8"));
  without = { cause: values.without, ...CAUSES[values.without](map, built) };
  await writeFile(path, JSON.stringify(map));
  await writeFile(manifestPath, JSON.stringify(built));
}
if (values.abreast) {
  built.closed_loop.abreast_turn = { clearance_m: 0.5 };
  await writeFile(manifestPath, JSON.stringify(built));
}
if (values.contacts === "none") {
  const { minor_contact_clearance, crash_physics, wreck_clearance, ...plain } = built.closed_loop;
  await writeFile(manifestPath, JSON.stringify({ ...built, closed_loop: { ...plain, contact_consequences: "record_only" } }));
}
// Lane drops (the give-ways the importer marks unless --no-turns, said for a run with or without it): each side's lane and the lanes
// that lead only to it, and the longest time from a vehicle's first stop there to being past, over those still there at the end too.
const dropMap = planSiteScenario(bytes, area, { ...asked, laneDropTurns: true }).map;
const drops = (dropMap.yield_rules ?? []).filter(rule => rule.lane_drop_turns).flatMap(rule =>
  [["yields", rule.movement_id], ["goes_on", rule.priority_movement_ids[0]]].map(([side, id]) => {
    const move = dropMap.movements.find(row => row.id === id), chain = new Set([move.incoming_lane_id]);
    for (const lane of chain) for (const before of dropMap.lanes) {
      if (before.successors.length === 1 && before.successors[0] === lane) chain.add(before.id);
    }
    return { node: move.source_node_id, side, chain, waiting: new Map(), longest: 0, passed: 0, lane: move.incoming_lane_id };
  }));
const lines = values.lines ? lineWatch(dropMap, values.lines.split(",")) : null;
const accidents = createAccidentLog({ stepS: built.step_ns / 1e9 });
const busesIn = new Map(), busesThrough = []; // id -> tick it entered; seconds each one that got through took

const entryOf = new Map(demand.entries.flatMap(entry => entry.lane_ids.map(lane => [lane, entry])));
const startOf = new Map(scenario.arrivals.map(arrival => [arrival.id, arrival.start_lane_id]));
const entries = new Map(demand.entries.map(entry => [entry, { road: entry.road, vph: entry.vehicles_per_hour, basis: entry.basis,
  lane: entry.lane_ids[0], requested: 0, entered: 0, completed: 0 }]));
const agents = new Map(); // id -> { since, lane, wait, moved }
const contacts = new Map(); // pair -> first contact
const disabled = new Map();
const events = {};
// Lane changes: who started one and has not ended it, who started any, and why the others were put off.
const changing = new Map(), changers = new Set(), putOff = {}, contactsChanging = new Set();
const zoneCount = JSON.parse(await readFile(join(directory, "package", "map.json"), "utf8")).lane_change_zones?.length ?? 0;
const seenEvents = new Map(); // id -> its last events
// pending: vehicles asked for and not yet in, waiting outside the area.
let longestStop = 0; // ticks: the longest any vehicle stood without moving
let tick = 0, stoppedS = 0, presentS = 0, maxPresent = 0, pending = 0, maxPending = 0, completed = 0, completedBeforeDisable = null;

const started = performance.now();
const child = spawn(process.env.JUNCTION_CORE_CLI, [join(directory, "package"), "--record-stride", "10"],
  { stdio: ["ignore", "pipe", "pipe"], ...(values.graph && { env: { ...process.env, JUNCTION_WAIT_GRAPH: "1" } }) });
let stderr = "";
const rings = createRingLog();
const where = new Map(); // id -> { lane, movement, xy }, of the vehicles seen in the last frame
let second = [], lastSecond = [];
const describe = row => ({ id: row.id, wait: row.wait, on: blockerOf(row), gap: row.gateGap, ...where.get(row.id) });
// id -> what it has said in every second since it last moved: "wait gate-reason" -> seconds.
let history = new Map();
let holds = new Map();
const flush = () => {
  if (!second.length) return;
  const remembered = rememberHolds(holds, second);
  holds = remembered.held;
  rings.observe(remembered.rows, describe);
  history = new Map(second.map(row => {
    const said = history.get(row.id) ?? {}, key = `${row.wait} ${row.gateReason}`;
    return [row.id, { ...said, [key]: (said[key] ?? 0) + 1 }];
  }));
  lastSecond = remembered.rows;
  second = [];
};
createInterface({ input: child.stderr, crlfDelay: Infinity }).on("line", line => {
  const row = values.graph && parseWaitLine(line);
  if (!row) { stderr = `${stderr}${line}\n`.slice(-500); return; }
  if (second.length && row.tick !== second[0].tick) flush();
  second.push(row);
});
const closed = new Promise(resolve => child.on("close", resolve));
for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
  const row = JSON.parse(line);
  if (row.type !== "frame") continue;
  accidents.observe(row);
  const { observation } = row;
  const dt = (observation.tick - tick) / 10;
  tick = observation.tick;
  for (const event of row.events ?? []) {
    if (event.agent_id) seenEvents.set(event.agent_id, [...(seenEvents.get(event.agent_id) ?? []).slice(-5), `${event.type}@${observation.tick}`]);
    events[event.type] = (events[event.type] ?? 0) + 1;
    if (event.type === "lane_change_start") { changing.set(event.agent_id, event.tick); changers.add(event.agent_id); }
    if (event.type === "lane_change_end") changing.delete(event.agent_id);
    if (event.type === "lane_change_blocked") putOff[event.reason] = (putOff[event.reason] ?? 0) + 1;
    const entry = entries.get(entryOf.get(startOf.get(event.agent_id)));
    if (event.type === "arrival_requested") {
      pending++;
      if (entry) entry.requested++;
    }
    if (event.type === "spawn") {
      pending--;
      if (event.agent_id.startsWith("site-bus-")) busesIn.set(event.agent_id, event.tick);
      if (entry) entry.entered++;
    }
    if (event.type === "despawn" && event.reason === "route_completed") {
      completed++;
      if (busesIn.has(event.agent_id)) busesThrough.push((event.tick - busesIn.get(event.agent_id)) / 10);
      if (entry) entry.completed++;
    }
    if (event.type === "contact") {
      const pair = [...event.agent_ids].sort().join("+");
      if (!contacts.has(pair) && event.agent_ids.some(agent => changing.has(agent))) contactsChanging.add(pair);
      if (!contacts.has(pair)) contacts.set(pair, { tick: event.tick, ids: event.agent_ids,
        who: event.agent_ids.map(agent => where.get(agent)), lanes: event.agent_ids.map(agent => agents.get(agent)?.lane), waits: event.agent_ids.map(agent => agents.get(agent)?.wait) });
    }
  }
  presentS += observation.agents.length * dt;
  maxPresent = Math.max(maxPresent, observation.agents.length);
  maxPending = Math.max(maxPending, pending);
  const seen = new Set();
  for (const agent of observation.agents) {
    seen.add(agent.id);
    const still = Math.hypot(...agent.velocity_mps) < STOPPED_MPS;
    const state = agents.get(agent.id) ?? {};
    if (still) stoppedS += dt;
    state.since = still ? state.since ?? tick : null;
    if (still && tick - state.since > longestStop) longestStop = tick - state.since;
    [state.lane, state.wait, state.position] = [agent.lane_id, agent.wait_reason, agent.position_m?.map(value => Math.round(value))];
    agents.set(agent.id, state);
    lines?.see(agent, still, tick / 10);
    for (const drop of drops) {
      if (drop.chain.has(agent.lane_id)) {
        if (still && !drop.waiting.has(agent.id)) drop.waiting.set(agent.id, tick);
        if (drop.waiting.has(agent.id)) drop.longest = Math.max(drop.longest, (tick - drop.waiting.get(agent.id)) / 10);
      } else if (agent.lane_id && drop.waiting.delete(agent.id)) drop.passed++;
    }
    where.set(agent.id, { type: agent.type, tick, mps: Math.round(Math.hypot(...agent.velocity_mps) * 100) / 100, said: agent.wait_reason, damage: agent.damage?.severity, lane: agent.lane_id, movement: agent.movement_id, xy: state.position });
    if (agent.damage?.disabled && !disabled.has(agent.id)) {
      completedBeforeDisable ??= completed;
      disabled.set(agent.id, { tick, lane: agent.lane_id, severity: agent.damage.severity,
        contact: [...contacts.values()].find(contact => contact.ids.includes(agent.id)) });
    }
  }
  for (const known of agents.keys()) if (!seen.has(known)) agents.delete(known);
}
const code = await closed;
flush();
const { encounters, exposure, ...accounting } = accidents.result();
const wallS = (performance.now() - started) / 1000;
await rm(directory, { recursive: true, force: true });

const stuck = [...agents].filter(([, state]) => state.since != null && (tick - state.since) / 10 >= STUCK_S)
  .sort((a, b) => a[1].since - b[1].since);
const count = (list, key) => list.reduce((sum, row) => ({ ...sum, [key(row)]: (sum[key(row)] ?? 0) + 1 }), {});
// What the vehicles that stand to the end are in the end waiting on, the largest group first.
const groups = new Map();
if (values.graph) for (const [id] of stuck) {
  const root = rootOf(lastSecond, id);
  const key = root.ring ? `ring ${root.ring.join(" ")}` : `end ${root.end}`;
  const group = groups.get(key) ?? { vehicles: 0, ...root, members: (root.ring ?? [root.end]).map(member => {
    const row = lastSecond.find(other => other.id === member);
    return row ? { ...describe(row), said: history.get(member) } : { id: member, ...where.get(member) };
  }) };
  // The one it is held by though that one does not stand: moving, gone, or not yet in.
  if (root.on) group.on_state = { present: agents.has(root.on), events: seenEvents.get(root.on), ...where.get(root.on) };
  group.vehicles++;
  groups.set(key, group);
}
console.log(JSON.stringify({...(without && { without }), ...(values.graph && { first_ring: rings.first(), stuck_roots: [...groups.values()].sort((a, b) => b.vehicles - a.vehicles).slice(0, 6) }), case: id, level, seed: Number(seed), contacts_change: values.contacts !== "none", follow: Boolean(values.follow), yield_approach: Boolean(values["yield-approach"]), lane_changes: { setting: Boolean(values["lane-changes"]), zones: zoneCount,
  started: events.lane_change_start ?? 0, ended: events.lane_change_end ?? 0, unfinished: changing.size, vehicles: changers.size,
  // of those unfinished at the end of the run: since when, in seconds
  // of the contacting pairs, those where one was mid-change at their first contact
  contacts_mid_change: contactsChanging.size,
  unfinished_at_end: [...changing].slice(0, 5).map(([agent, since]) => ({ agent, since_s: since / 10, present: agents.has(agent),
    wait: agents.get(agent)?.wait, disabled_at_s: disabled.has(agent) ? disabled.get(agent).tick / 10 : null, lane: agents.get(agent)?.lane })), put_off: putOff }, wanted: events.arrival_requested ?? 0,
  entered: (events.arrival_requested ?? 0) - pending, accounting, encounters: encounters.filter(row => !row.secondary).slice(0, 20), exit: code, ...(code && { error: stderr }),
  ...(values.buses && { buses: { entered: busesIn.size, through: busesThrough.length,
    mean_s: Math.round(10 * busesThrough.reduce((sum, s) => sum + s, 0) / (busesThrough.length || 1)) / 10 } }),
  contact_list: [...contacts.values()].map(row => ({ s: row.tick / 10, ids: row.ids, who: row.who })),
  seconds: tick / 10, wall_s: Math.round(wallS), real_time_factor: Math.round(tick / 10 / wallS * 10) / 10,
  requested_vph: demand.vehicles_per_hour, over_capacity: demand.entries.filter(row => row.over_capacity).map(row => row.road),
  // A vehicle that wanted to enter and did not is in none of the figures of those on the road: said per entry and in all.
  longest_stop_s: longestStop / 10, completed, standing: stuck.length, not_entered: pending,
  entries: [...entries.values()].map(entry => ({ ...entry, not_entered: entry.requested - entry.entered })),
  completed_before_first_disable: completedBeforeDisable,
  present_mean: Math.round(presentS / (tick / 10)), present_max: maxPresent, present_end: agents.size, pending_max: maxPending, pending_end: pending,
  stopped_share: Math.round(stoppedS / (presentS || 1) * 100) / 100,
  contacts: contacts.size, contacts_first: [...contacts.values()].slice(0, 5), disabled: disabled.size, disabled_first: [...disabled].slice(0, 5),
  stuck: stuck.length, gridlock_from_s: stuck.length ? stuck[0][1].since / 10 : null, stuck_waits: count(stuck, ([, state]) => state.wait),
  stuck_lanes: count(stuck, ([, state]) => state.lane), stuck_first: stuck.slice(0, 8).map(([agent, state]) => ({ id: agent, ...state })),
  events, ...(lines && { lines: lines.rows() }), ...(drops.length && { drops: drops.map(({ node, side, longest, passed, waiting }) => ({ node, side, longest_wait_s: longest, passed_after_stop: passed, waiting_at_end: waiting.size })) }) }));
