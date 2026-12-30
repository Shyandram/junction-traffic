// What somebody sees who opens a place from the Studio's list and presses run, changing nothing: the options are those of the form
// (studio/js/ui/core-panel.js, studio/server.mjs siteImportOptions), not those of site-demand-measure.mjs, whose runs are 30 minutes
// long. One place, one seed, one JSON line. Descriptive only.
//   JUNCTION_CORE_CLI=... node research/site-default-view.mjs PLACE SEED [--no-switches] [--level quiet|normal|peak|none] [--start TIME --zone ZONE] [--detail] [--contacts none] [--mend-turns] [--work DIR]
// --no-switches: without follow_in_junction, yield_approach, yield_at_crossing and abreast_turn (rule sheet questions 1, 2, 12 and 3), which the importer writes.
// --level: a level other than the place's default, to see whether it would be a better one. --start/--zone: a clock the form does not
// send; a place with timed rules needs one to run without a demand level. --detail: every tick is read, and each contact says where the two
// were and how they were moving; crossings counts the vehicles that went onto a connector, by the node it is at.
// --contacts none: contacts recorded and changing nothing (as site-demand-measure.mjs), to say what the wrecks do.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { findEntry } from "../studio/catalog.mjs";
import { createAccidentLog } from "../studio/js/accident-accounting.js";
import { buildArgs, ROOT, withArgs } from "../studio/core-args.mjs";
import { demandDefault, placeById } from "../studio/js/places.js";
import { lineWatch } from "./site-line-watch.mjs";

const STOPPED_MPS = 0.5;
const LOCKED_S = 180; // ASSUMED, as in site-demand-measure.mjs: longer than a signal cycle

const { values, positionals: [id, seed] } = parseArgs({ allowPositionals: true, allowNegative: true,
  options: { switches: { type: "boolean", default: true }, level: { type: "string" }, detail: { type: "boolean" }, start: { type: "string" }, zone: { type: "string" }, contacts: { type: "string" }, buses: { type: "string" }, lines: { type: "string" }, "mend-turns": { type: "boolean" }, "turn-speed": { type: "boolean" }, work: { type: "string", default: tmpdir() } } });
const place = placeById(id), level = values.level ?? demandDefault(place), osm = place.snapshots[0].path;
const beside = name => join(dirname(osm), name), present = name => existsSync(join(ROOT, beside(name))) ? beside(name) : undefined;
const walkSource = place.surroundings ?? present("surroundings.json"), sourceRecord = present("sources.json");
const entry = findEntry("package-site");
const args = await buildArgs(entry, { site: `${place.lat},${place.lon}`, osm, vehicleMixPlace: place.id,
  ...(place.bounds ? { bounds: place.bounds } : { half: place.halfSizeM }), drivingSide: place.drivingSide, trafficProfile: "mixed",
  seed: Number(seed), ...(level !== "none" && { demand: level }), ...(walkSource && { walkSource }), ...(sourceRecord && { sourceRecord }),
  ...(values.start && { startTime: values.start, timeZone: values.zone }) });

const directory = await mkdtemp(join(values.work, "view-"));
const pkg = join(directory, "package");
const run = (command, argv) => spawn(command, argv, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
// --mend-turns: planned with mendShortTurns (site-turn-mend.mjs; off).
const exporter = run(process.execPath, [entry.script, ...withArgs(args, [entry.exportFlag, pkg]), ...(values.buses ? ["--buses", values.buses] : []), ...(values["mend-turns"] ? ["--mend-turns"] : []), ...(values["turn-speed"] ? ["--turn-speed"] : [])]);
let exported = "", complaint = "";
exporter.stdout.on("data", chunk => { exported += chunk; });
exporter.stderr.on("data", chunk => { complaint = `${complaint}${chunk}`.slice(-500); });
const exportCode = await new Promise(resolve => exporter.on("close", resolve));
const head = { place: id, seed: Number(seed), level, ...(values.start && { start: values.start }), switches: Boolean(values.switches), ...(values["turn-speed"] && { turn_speed: true }), ...(values.contacts && { contacts_change: false }) };
if (exportCode) {
  console.log(JSON.stringify({ ...head, export_exit: exportCode, error: complaint }));
  process.exit(1);
}
const manifestPath = join(pkg, "manifest.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
if (!values.switches) {
  delete manifest.closed_loop.behaviour.follow_in_junction;
  delete manifest.closed_loop.behaviour.yield_approach;
  delete manifest.closed_loop.behaviour.yield_at_crossing;
  delete manifest.closed_loop.abreast_turn;
  await writeFile(manifestPath, JSON.stringify(manifest));
}
if (values.contacts === "none") {
  const { minor_contact_clearance, crash_physics, wreck_clearance, ...plain } = manifest.closed_loop;
  manifest.closed_loop = { ...plain, contact_consequences: "record_only" };
  await writeFile(manifestPath, JSON.stringify(manifest));
}
// --lines: the waits at those movements (site-line-watch.mjs).
const lines = values.lines ? lineWatch(JSON.parse(await readFile(join(pkg, "map.json"), "utf8")), values.lines.split(",")) : null;
const demand = manifest.generation.demand;
const warmup = demand?.warmup_s ?? 0; // the replay opens here (studio/js/sources/replay.js)
const stepS = manifest.step_ns / 1e9;

// --detail: what a contact row needs of each of the two.
const map = values.detail ? JSON.parse(await readFile(join(pkg, "map.json"), "utf8")) : null;
const lanes = new Map(map?.lanes.map(row => [row.id, row])), movements = new Map(map?.movements.map(row => [row.id, row]));
const bearing = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
const turned = (from, to) => Math.round(((to - from + 540) % 360) - 180); // degrees, left positive
const laneName = id => { const lane = lanes.get(id); return lane && `${lane.source_way_id}:${lane.source_direction[0]}${lane.source_lane_index}`; };
const placeOf = agent => {
  const movement = movements.get(agent.movement_id);
  if (!movement) return { lane: agent.lane_id, name: laneName(agent.lane_id) };
  const path = movement.path_m;
  return { movement: movement.id, in: movement.incoming_lane_id, out: movement.outgoing_lane_id, name: `${laneName(movement.incoming_lane_id)}>${laneName(movement.outgoing_lane_id)}`,
    node: String(lanes.get(movement.incoming_lane_id)?.source_end_node), turn_deg: turned(bearing(path[0], path[1]), bearing(path.at(-2), path.at(-1))) };
};
const crossings = {};
let connectorS = 0;
const snapshot = (id, now) => {
  const past = vehicles.get(id)?.past;
  if (!past) return { id };
  const at = seconds => past.findLast(row => row.t <= now - seconds) ?? past[0];
  const last = past.at(-1), before = at(3);
  return { id, type: vehicles.get(id).type, ...last.on, p: last.p, heading: last.heading, mps: last.mps, mps_3s_before: before.mps,
    turned_3s: turned(before.heading, last.heading), from_name: before.on.name, wreck_before: last.wreck, wait: last.wait };
};

const accidents = createAccidentLog({ stepS });

const child = run(process.env.JUNCTION_CORE_CLI, [pkg, "--vehicle-lights", "--record-stride", values.detail ? "1" : "10"]);
let stderr = "";
child.stderr.on("data", chunk => { stderr = `${stderr}${chunk}`.slice(-500); });
const closed = new Promise(resolve => child.on("close", resolve));
const vehicles = new Map(); // id -> { type, since, lane, wait, at }
const counts = []; // [seconds, vehicles on the road, standing]
const contacts = new Map();
const disabled = new Set();
const busesIn = new Map(), busesThrough = []; // id -> second it entered; seconds each one that got through took
let time = 0, wanted = 0, entered = 0, completed = 0, completedShown = 0, longest = { s: 0 };
for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
  const frame = JSON.parse(line);
  if (frame.type !== "frame") continue;
  accidents.observe(frame);
  time = frame.observation.tick * stepS;
  for (const event of frame.events ?? []) {
    if (event.type === "arrival_requested") wanted++;
    if (event.type === "spawn") entered++;
    if (event.type === "spawn" && event.agent_id.startsWith("site-bus-")) busesIn.set(event.agent_id, time);
    if (event.type === "despawn" && event.reason === "route_completed" && busesIn.has(event.agent_id)) busesThrough.push(time - busesIn.get(event.agent_id));
    if (event.type === "despawn" && event.reason === "route_completed") {
      completed++;
      if (time > warmup) completedShown++;
    }
    if (event.type !== "contact") continue;
    const pair = [...event.agent_ids].sort().join("+");
    if (contacts.has(pair)) continue;
    contacts.set(pair, { s: Math.round(event.tick * stepS), ids: event.agent_ids, types: event.agent_ids.map(agent => vehicles.get(agent)?.type),
      lanes: event.agent_ids.map(agent => vehicles.get(agent)?.lane), mps: event.agent_ids.map(agent => vehicles.get(agent)?.mps),
      ...(values.detail && { who: event.agent_ids.map(agent => snapshot(agent, event.tick * stepS)) }) });
  }
  let standing = 0;
  const seen = new Set();
  for (const agent of frame.observation.agents) {
    seen.add(agent.id);
    const vehicle = vehicles.get(agent.id) ?? {}, mps = Math.hypot(...agent.velocity_mps);
    vehicle.since = mps < STOPPED_MPS ? vehicle.since ?? time : null;
    Object.assign(vehicle, { type: agent.type, lane: agent.lane_id, wait: agent.wait_reason, mps: Math.round(mps * 10) / 10 });
    vehicles.set(agent.id, vehicle);
    lines?.see(agent, mps < STOPPED_MPS, time);
    if (values.detail) {
      const on = placeOf(agent), previous = vehicle.past?.at(-1);
      if (on.movement) connectorS += stepS;
      if (on.movement && previous?.on.movement !== on.movement) crossings[on.node] = (crossings[on.node] ?? 0) + 1;
      (vehicle.past ??= []).push({ t: time, on, p: agent.position_m.slice(0, 2).map(value => Math.round(value * 100) / 100),
        heading: mps > 0.1 ? Math.round(Math.atan2(agent.velocity_mps[1], agent.velocity_mps[0]) * 180 / Math.PI) : previous?.heading ?? 0,
        mps: Math.round(mps * 10) / 10, wreck: Boolean(previous?.wreck_now), wreck_now: Boolean(agent.damage?.disabled), wait: agent.wait_reason });
      if (vehicle.past.length > 40) vehicle.past.shift();
    }
    if (agent.damage?.disabled) disabled.add(agent.id);
    if (vehicle.since === null) continue;
    standing++;
    // what the viewer sees of it: the part from the moment the replay opens
    const shown = time - Math.max(vehicle.since, warmup);
    if (shown > longest.s) longest = { s: shown, from_s: Math.round(vehicle.since), until_s: Math.round(time), id: agent.id, type: agent.type,
      lane: agent.lane_id, wait: agent.wait_reason, disabled: disabled.has(agent.id) };
  }
  for (const [known, vehicle] of vehicles) if (!seen.has(known)) vehicle.since = null, vehicle.gone = true;
  counts.push([time, frame.observation.agents.length, standing, seen]);
}
const code = await closed;
await rm(directory, { recursive: true, force: true });
const at = seconds => counts.find(row => row[0] >= seconds) ?? counts.at(-1);
const [, onOpen, standingOpen] = at(warmup), [, onMid, standingMid] = at((warmup + time) / 2), [, onEnd, standingEnd, last] = counts.at(-1);
const held = [...last].map(known => [known, vehicles.get(known)]).filter(([, vehicle]) => vehicle.since != null);
const forAtLeast = seconds => held.filter(([, vehicle]) => time - vehicle.since >= seconds);
const tally = (rows, key) => rows.reduce((sum, row) => ({ ...sum, [key(row)]: (sum[key(row)] ?? 0) + 1 }), {});
const shown = counts.filter(row => row[0] >= warmup);
console.log(JSON.stringify({ ...head, exit: code, ...(code && { error: stderr }), seconds: Math.round(time), planned_s: Math.round(manifest.duration_ticks * stepS), warmup_s: warmup,
  ...(demand && { hour: demand.hour, vph: demand.vehicles_per_hour }), wanted, not_entered: wanted - entered, completed, completed_shown: completedShown,
  on_open: onOpen, standing_open: standingOpen, on_mid: onMid, standing_mid: standingMid, on_end: onEnd, standing_end: standingEnd,
  mean_shown: Math.round(shown.reduce((sum, row) => sum + row[1], 0) / shown.length), empty_share: Math.round(shown.filter(row => !row[1]).length / shown.length * 100) / 100,
  longest: { ...longest, s: Math.round(longest.s) }, locked_end: forAtLeast(LOCKED_S).length, held_60_end: forAtLeast(60).length,
  incidents: accidents.result().with_accidents.incidents,
  ...(values.buses && { buses: { entered: busesIn.size, through: busesThrough.length,
    mean_s: Math.round(10 * busesThrough.reduce((sum, s) => sum + s, 0) / (busesThrough.length || 1)) / 10 } }),
  ...(values.detail && { crossings, connector_vehicle_s: Math.round(connectorS) }), held_60_waits: tally(forAtLeast(60), ([, vehicle]) => `${vehicle.wait} ${vehicle.lane}`), disabled: disabled.size,
  ...(lines && { lines: lines.rows() }),
  contacts: [...contacts.values()].map(row => ({ ...row, disabled: row.ids.filter(agent => disabled.has(agent)).length })) }));
