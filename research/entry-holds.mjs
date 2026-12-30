// Why vehicles that want to enter stay outside: for every entry lane, each second that somebody waits outside it, follows the
// queue from its last standing vehicle to the head and says what holds the head. Diagnosis only; reads the core's wait trace.
//   JUNCTION_CORE_CLI=... node research/entry-holds.mjs CASE [SEED] [--no-follow] [--no-yield-approach] [--level L] [--seconds N] [--lane PREFIX] [--snapshots DIR] [--work DIR]
// --level, --seconds: the demand level and the length (default normal, 1800). --lane: also the same chain for every lane whose id
// starts so, over all the seconds somebody stands on it, entry lane or not.
// --no-follow, --no-yield-approach: without that rule (closed_loop.behaviour.follow_in_junction, yield_approach), which the importer writes.
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { caseInput } from "./site-demand-case.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { blockerOf, holdCause, parseWaitLine, queueHead } from "./site-wait-graph.mjs";

const SATURATION = 1800; // ASSUMED vehicles per hour of green per lane, passenger cars; motorcycles abreast pass more
const { values, positionals: [id, seed = "1"] } = parseArgs({ allowPositionals: true, allowNegative: true,
  options: { follow: { type: "boolean", default: true }, "yield-approach": { type: "boolean", default: true }, level: { type: "string", default: "normal" }, seconds: { type: "string", default: "1800" }, lane: { type: "string" }, snapshots: { type: "string" }, work: { type: "string", default: tmpdir() } } });
const { bytes, area, place, settings } = await caseInput(id, values.level, values.snapshots);
const scenario = createApproximateSiteScenario(planSiteScenario(bytes, area, settings), { seed: Number(seed), durationSeconds: Number(values.seconds), mixPlace: place,
  followInJunction: values.follow, yieldApproach: values["yield-approach"] });
const { demand } = scenario.manifest.generation;
const map = scenario.map;
const movements = new Map(map.movements.map(row => [row.id, row]));
const lanes = new Map(map.lanes.map(row => [row.id, row]));
const startOf = new Map(scenario.arrivals.map(row => [row.id, row.start_lane_id]));

const directory = await mkdtemp(join(values.work, "holds-"));
await writeCorridorPackage(scenario, join(directory, "package"));
const child = spawn(process.env.JUNCTION_CORE_CLI, [join(directory, "package"), "--record-stride", "10"],
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, JUNCTION_WAIT_GRAPH: "1" } });
const trace = new Map(); // tick -> id -> row of the standing vehicles
createInterface({ input: child.stderr, crlfDelay: Infinity }).on("line", line => {
  const row = parseWaitLine(line);
  if (!row) return;
  if (!trace.has(row.tick)) trace.set(row.tick, new Map());
  trace.get(row.tick).set(row.id, row);
});
const closed = new Promise(resolve => child.on("close", resolve));
const frames = []; // { tick, agents: id -> { lane, movement, s, still, wreck }, waiting: lane -> n }
const waiting = new Map(), requested = new Map(), entered = new Map();
const bump = (counts, key, by = 1) => counts.set(key, (counts.get(key) ?? 0) + by);
for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
  const frame = JSON.parse(line);
  if (frame.type !== "frame") continue;
  for (const event of frame.events ?? []) {
    const lane = startOf.get(event.agent_id);
    if (event.type === "arrival_requested") { bump(waiting, lane); bump(requested, lane); }
    if (event.type === "spawn") { bump(waiting, lane, -1); bump(entered, lane); }
  }
  if (frame.observation.tick % 10) continue; // frames with events come between the seconds the trace is written at
  frames.push({ tick: frame.observation.tick, waiting: new Map(waiting), agents: new Map(frame.observation.agents.map(agent => [agent.id, {
    lane: agent.lane_id, movement: agent.movement_id, s: agent.s_m, still: Math.hypot(...agent.velocity_mps) < 0.5,
    wreck: Boolean(agent.damage?.disabled) || agent.wait_reason === "waiting_for_recovery" }])) });
}
const code = await closed;
await rm(directory, { recursive: true, force: true });

const reasonOf = row => row.wait ?? row.gateReason ?? "none";
const approachOf = agent => agent.movement ? movements.get(agent.movement)?.incoming_lane_id : agent.lane;
const short = text => text?.replaceAll("osm:", "").replaceAll(":0:forward", "f").replaceAll(":0:backward", "b");
const where = agent => agent.movement ? short(`${approachOf(agent)}>${movements.get(agent.movement)?.outgoing_lane_id}`) : short(agent.lane);
// Who holds whom from `start` to the end: a ring, or one that stands on nobody the trace knows. Followers count as one "queue".
function chain(rows, agents, start) {
  const hops = [], seen = new Set();
  let id = start;
  while (id && rows.has(id) && !seen.has(id) && seen.size < 60) {
    seen.add(id);
    const row = rows.get(id), agent = agents.get(id), hop = `${agent ? where(agent) : "?"} ${agent?.wreck ? "WRECK" : reasonOf(row)}`;
    if (reasonOf(row) !== "queue" && hops.at(-1) !== hop) hops.push(hop);
    id = blockerOf(row) ?? (reasonOf(row) === "queue" ? row.leader : null);
  }
  if (id && seen.has(id)) hops.push("RING");
  else if (id) hops.push(agents.has(id) ? `${where(agents.get(id))} ${agents.get(id).wreck ? "WRECK" : agents.get(id).still ? "standing" : "moving"}` : "gone");
  return hops.join(" <- ");
}
// What stands at the far end of the holds that start at `start`.
function rootCause(rows, agents, start) {
  const seen = new Set();
  let id = start, row;
  while (id && rows.has(id) && !seen.has(id)) {
    seen.add(id);
    row = rows.get(id);
    id = blockerOf(row) ?? (reasonOf(row) === "queue" ? row.leader : null);
  }
  if (id && seen.has(id)) return "ring of waits";
  const last = agents.get(row.id), ahead = id && agents.get(id);
  if (last?.wreck || ahead?.wreck) return "accident";
  if (reasonOf(row) === "signal") return "red or yellow light";
  if (reasonOf(row) === "yield") return "giving way to moving traffic";
  if (ahead && !ahead.still) return `${reasonOf(row)} behind a moving vehicle`;
  return reasonOf(row);
}
// how often a vehicle left each lane for what lies ahead
const left = new Map();
for (let i = 1; i < frames.length; i++) for (const [key, was] of frames[i - 1].agents) {
  const now = frames[i].agents.get(key);
  if (was.lane && now && now.lane !== was.lane) bump(left, was.lane);
}

// is any movement off `lane` green at `tick`; null where no signal holds it
const phases = Map.groupBy(scenario.signalIntervals ?? [], row => row.signal_group_id);
const groupsOf = lane => { const own = new Set(map.movements.filter(row => row.incoming_lane_id === lane).map(row => row.id));
  return (map.signal_groups ?? []).filter(group => group.movement_ids.some(one => own.has(one))).map(group => group.id); };
const greenAt = (groups, tick) => groups.some(id => (phases.get(id) ?? []).some(row => row.state === "green" && row.tick <= tick && tick < row.until_tick));
// Discharge of each signalled lane: seconds of green, vehicles that left it, and what stood at its head while green
const discharge = new Map();
function dischargeOf(lane) {
  if (discharge.has(lane)) return discharge.get(lane);
  const groups = groupsOf(lane);
  if (!groups.length) return discharge.set(lane, null).get(lane);
  let green = 0, standing = 0;
  const causes = new Map();
  for (const frame of frames) {
    if (!greenAt(groups, frame.tick)) continue;
    green++;
    const rows = trace.get(frame.tick) ?? new Map();
    const front = [...frame.agents].filter(([, agent]) => agent.lane === lane).sort((a, b) => b[1].s - a[1].s)[0];
    if (!front) { bump(causes, "nobody on the lane"); continue; }
    if (!rows.has(front[0])) { bump(causes, "front vehicle moving"); continue; }
    standing++;
    const { row, ring } = queueHead(rows, front[0]);
    bump(causes, holdCause(rows, frame.agents, row, ring, approachOf));
  }
  return discharge.set(lane, { green_s: green, left: left.get(lane) ?? 0, s_of_green_per_vehicle: Math.round(green / (left.get(lane) || 1) * 10) / 10,
    front_while_green: Object.fromEntries([...causes].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([key, n]) => [key, Math.round(n / green * 100)])) }).get(lane);
}

const ticks = frames.length;
const results = new Map(); // start lane -> { seconds, causes, heads }
for (const frame of frames) {
  const rows = trace.get(frame.tick) ?? new Map();
  for (const [lane, count] of frame.waiting) {
    if (count <= 0) continue;
    if (!results.has(lane)) results.set(lane, { seconds: 0, causes: new Map(), heads: new Map(), chains: new Map(), roots: new Map() });
    const result = results.get(lane);
    result.seconds++;
    const on = [...frame.agents].filter(([, agent]) => agent.lane === lane);
    const last = on.filter(([key]) => rows.has(key)).sort((a, b) => a[1].s - b[1].s)[0];
    if (!last) { bump(result.causes, on.length ? "moving on the entry lane" : "entry lane empty: the entry itself"); continue; }
    const { row, ring } = queueHead(rows, last[0]);
    bump(result.causes, holdCause(rows, frame.agents, row, ring, approachOf));
    bump(result.chains, chain(rows, frame.agents, last[0]));
    bump(result.roots, rootCause(rows, frame.agents, last[0]));
    const head = frame.agents.get(row.id);
    if (head) bump(result.heads, head.movement ? `movement from ${approachOf(head)}` : head.lane);
  }
}

// Green share of the run per lane: the largest over its signalled movements.
const green = new Map();
for (const row of scenario.signalIntervals ?? []) if (row.state === "green") bump(green, row.signal_group_id, row.until_tick - row.tick);
const end = Math.max(0, ...(scenario.signalIntervals ?? []).map(row => row.until_tick));
function greenShare(lane) {
  const own = map.movements.filter(row => row.incoming_lane_id === lane).map(row => row.id);
  const shares = (map.signal_groups ?? []).filter(group => group.movement_ids.some(one => own.includes(one))).map(group => (green.get(group.id) ?? 0) / end);
  return shares.length ? Math.round(Math.max(...shares) * 100) / 100 : null;
}
const entryOf = new Map(demand.entries.flatMap(entry => entry.lane_ids.map(lane => [lane, entry])));
const percent = (counts, of) => Object.fromEntries([...counts].sort((a, b) => b[1] - a[1]).map(([key, n]) => [key, Math.round(n / of * 100)]));
const out = [...requested].map(([lane, asked]) => {
  const result = results.get(lane) ?? { seconds: 0, causes: new Map(), heads: new Map(), chains: new Map(), roots: new Map() }, entry = entryOf.get(lane);
  const heads = [...result.heads].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([head, n]) => {
    const at = head.replace("movement from ", "");
    return { lane: head, seconds: n, green_share: greenShare(at), pass_at_best_vph: greenShare(at) == null ? null : Math.round(greenShare(at) * SATURATION),
      left_in_run: left.get(at) ?? 0, discharge: dischargeOf(at) };
  });
  return { lane, road: entry?.road, entry_vph: entry?.vehicles_per_hour, entry_lanes: entry?.lane_ids.length, requested: asked,
    entered: entered.get(lane) ?? 0, green_share: greenShare(lane), length_m: Math.round(lanes.get(lane).centerline_m.reduce((sum, p, i, all) => i ? sum + Math.hypot(p[0] - all[i - 1][0], p[1] - all[i - 1][1]) : 0, 0)),
    waiting_seconds: result.seconds, roots: percent(result.roots, result.seconds), causes: Object.fromEntries([...result.causes].sort((a, b) => b[1] - a[1]).map(([key, n]) => [key, Math.round(n / result.seconds * 100)])), heads,
    chains: [...result.chains].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([hops, n]) => `${Math.round(n / result.seconds * 100)}% ${hops}`) };
}).sort((a, b) => (b.requested - b.entered) - (a.requested - a.entered));
// The named lanes, standing or not at the entry: how long somebody stood on each, what holds the head, and what stands at the far end.
const named = map.lanes.filter(row => values.lane && row.id.startsWith(values.lane)).map(({ id: lane }) => {
  const causes = new Map(), chains = new Map(), roots = new Map();
  let seconds = 0, first = null;
  for (const frame of frames) {
    const rows = trace.get(frame.tick) ?? new Map();
    const last = [...frame.agents].filter(([key, agent]) => agent.lane === lane && rows.has(key)).sort((a, b) => a[1].s - b[1].s)[0];
    if (!last) continue;
    seconds++;
    first ??= frame.tick / 10;
    const { row, ring } = queueHead(rows, last[0]);
    bump(causes, holdCause(rows, frame.agents, row, ring, approachOf));
    bump(chains, chain(rows, frame.agents, last[0]));
    bump(roots, rootCause(rows, frame.agents, last[0]));
  }
  return { lane, standing_seconds: seconds, first_s: first, green_share: greenShare(lane), discharge: dischargeOf(lane), roots: percent(roots, seconds || 1),
    causes: percent(causes, seconds || 1), chains: [...chains].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([hops, n]) => `${Math.round(n / seconds * 100)}% ${hops}`) };
});
console.log(JSON.stringify({ case: id, seed: Number(seed), exit: code, frames: ticks, ...(values.lane && { named }),
  requested: out.reduce((n, row) => n + row.requested, 0), entered: out.reduce((n, row) => n + row.entered, 0), lanes: out,
  // every signalled lane, the worst discharge first: which of them the queues of full exits stand behind
  signalled: map.lanes.map(row => ({ lane: row.id, ...dischargeOf(row.id) })).filter(row => row.green_s && row.left)
    .sort((a, b) => b.s_of_green_per_vehicle - a.s_of_green_per_vehicle) }));
