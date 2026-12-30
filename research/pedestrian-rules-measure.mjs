// Measures the pedestrian rules on an imported place (docs/superpowers/specs/2026-12-23-place-pedestrians-design.md).
//   JUNCTION_CORE_CLI=... node research/pedestrian-rules-measure.mjs PLACE ARM SEED SECONDS   -> one "RESULT {json}" line
//   node research/pedestrian-rules-measure.mjs --summary FILE     -> tables of the RESULT lines of a batch
// ARM: off (no walkers) | today (walkers, no rules) | give_way | parallel_walk | avoid | all. PLACE: an id of studio/js/places.js
// or hsinchu. A run with a disabled vehicle or a vehicle contact counts as one with an accident (docs/RULES.md §7).
import { cpSync, readFileSync, rmSync, mkdtempSync, createReadStream, openSync, closeSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join } from "node:path";
const W = join(import.meta.dirname, "..");
const { planSiteScenario, createApproximateSiteScenario } = await import(`${W}/research/site-scenario.mjs`);
const { writeCorridorPackage } = await import(`${W}/research/corridor-package.mjs`);
const { selectSite } = await import(`${W}/research/site-selection.mjs`);
const { PLACES } = await import(`${W}/studio/js/places.js`);
const [id, arm = "today", seed = "1", seconds = "600"] = process.argv.slice(2);
// of a sorted list; the mean of the two middle values when their number is even
const middle = list => list.length ? (list[(list.length - 1) >> 1] + list[list.length >> 1]) / 2 : undefined;
if (id === "--summary") summary(arm);
// A sustained run (1800 s or more) spreads 64 vehicles over the whole run; DEMAND='{...}' gives other settings.
const demand = process.env.DEMAND ? JSON.parse(process.env.DEMAND) : Number(seconds) >= 1800 ? { trips: 64, vehiclesPerHour: 130 } : {};
const place = id === "hsinchu" ? { id, lat: null, halfSizeM: 200, drivingSide: "right", snapshots: [{ path: "studio/fixtures/hsinchu-station-800x600.json" }] } : PLACES.find(p => p.id === id);
const bytes = readFileSync(place.snapshots[0].path);
if (place.lat === null) { const b = JSON.parse(bytes).bounds; place.lat = (b.minlat + b.maxlat) / 2; place.lon = (b.minlon + b.maxlon) / 2; }
const rules = { off: [], today: [], give_way: ["give_way"], parallel_walk: ["parallel_walk"], avoid: ["avoid"], all: ["give_way", "parallel_walk", "avoid"] }[arm];
const plan = planSiteScenario(bytes, selectSite(`${place.lat},${place.lon}`, place.halfSizeM ?? 150).area, { drivingSide: place.drivingSide, trafficProfile: "mixed",
  pedestrians: arm === "off" ? "none" : "some", pedestrianRules: rules, walkSource: place.surroundings && readFileSync(place.surroundings) });
const scene = createApproximateSiteScenario(plan, { seed: Number(seed), durationSeconds: Number(seconds), ...demand });
const root = mkdtempSync(join(tmpdir(), "pw-"));
await writeCorridorPackage(scene, join(root, "s"));
const out = join(root, "run.jsonl"), fd = openSync(out, "w");
const run = spawnSync(process.env.JUNCTION_CORE_CLI, [join(root, "s")], { stdio: ["ignore", fd, "pipe"], encoding: "utf8" });
closeSync(fd);
if (run.status !== 0) { console.log("FAILED", run.stderr.slice(0, 500)); rmSync(root, { recursive: true, force: true }); process.exit(1); }
const box = a => ({ x: a.position_m[0], y: a.position_m[1], c: Math.cos(a.yaw_rad ?? 0), s: Math.sin(a.yaw_rad ?? 0), l: a.length_m / 2, w: a.width_m / 2 });
const overlap = (a, b) => [a, b].every(f => [[f.c, f.s], [-f.s, f.c]].every(([x, y]) => Math.abs((b.x - a.x) * x + (b.y - a.y) * y) <
  [a, b].reduce((r, o) => r + o.l * Math.abs(o.c * x + o.s * y) + o.w * Math.abs(-o.s * x + o.c * y), 0)));
const inside = new Set(), struck = new Set(), events = [], hits = new Set(), close = new Set(), waits = new Map(), still = new Map();
let stopped = 0, longest = 0, lockedAtEnd = 0, walkersAtEnd = 0, peak = 0, tick = 0;
const where = new Map();  // vehicle -> the movement or lane it was last on
for await (const line of createInterface({ input: createReadStream(out), crlfDelay: Infinity })) {
  const row = JSON.parse(line);
  for (const e of row.events ?? []) events.push(e);
  const agents = row.agents ?? row.observation?.agents;
  if (!agents) continue;
  tick++;
  const people = [], cars = [];
  for (const a of agents) (a.type === "pedestrian" ? people : cars).push(a);
  peak = Math.max(peak, people.length);
  walkersAtEnd = people.length;
  const now = new Set();
  for (const car of cars) {
    if (Math.hypot(...car.velocity_mps) < 0.1) { stopped++; const n = (still.get(car.id) ?? 0) + 1; still.set(car.id, n); longest = Math.max(longest, n); }
    else still.set(car.id, 0);
    now.add(car.id);
    where.set(car.id, car.movement_id || car.lane_id || car.position_m.slice(0, 2).map(Math.round).join(","));
  }
  // A vehicle standing inside the junction for walkers, and any other body that reaches into it meanwhile.
  for (const car of cars) {
    if (car.wait_reason !== "pedestrian_crossing" || !car.movement_id || Math.hypot(...car.velocity_mps) >= 0.1) continue;
    inside.add(car.id);
    for (const other of cars) if (other.id !== car.id && Math.hypot(other.position_m[0] - car.position_m[0], other.position_m[1] - car.position_m[1]) < 16 && overlap(box(car), box(other))) struck.add(`${car.id}|${other.id}`);
  }
  lockedAtEnd = cars.filter(car => still.get(car.id) > 3000).length;
  for (const p of people) {
    if (p.wait_reason) waits.set(p.id, (waits.get(p.id) ?? 0) + 1);
    for (const car of cars) if (Math.hypot(car.position_m[0] - p.position_m[0], car.position_m[1] - p.position_m[1]) < 12 && overlap(box(car), box(p))) hits.add(`${p.id}|${car.id}`);
  }
  // walkers against each other, the waiting too: centres under 0.3 m
  const cells = new Map();
  for (const p of people) {
    const x = Math.floor(p.position_m[0]), y = Math.floor(p.position_m[1]);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const q of cells.get(`${x + i},${y + j}`) ?? []) {
      if (Math.hypot(q.position_m[0] - p.position_m[0], q.position_m[1] - p.position_m[1]) < 0.3) close.add(q.wait_reason && p.wait_reason ? `w:${q.id}|${p.id}` : `m:${q.id}|${p.id}`);
    }
    (cells.get(`${x},${y}`) ?? cells.set(`${x},${y}`, []).get(`${x},${y}`)).push(p);
  }
}
if (process.env.KEEP) cpSync(root, process.env.KEEP, { recursive: true });  // the package and the run, to look into
rmSync(root, { recursive: true, force: true });
const n = f => events.filter(f).length, walker = e => String(e.agent_id).startsWith("walker-");
const list = [...waits.values()].map(t => t / 10).sort((a, b) => a - b);
console.log("RESULT", JSON.stringify({ place: id, arm, seed: +seed, seconds: +seconds, arrivals: scene.arrivals.length, walkers: scene.pedestrians?.length ?? 0,
  veh_done: n(e => e.type === "despawn" && !walker(e)), veh_stopped_s: Math.round(stopped / 10), longest_stop_s: longest / 10, stopped_over_300s_at_end: lockedAtEnd,
  walk_done: n(e => e.type === "despawn" && walker(e)), walkers_at_end: walkersAtEnd, waited: list.length, wait_med_s: middle(list) ?? 0, wait_max_s: list.at(-1) ?? 0,
  veh_walker_overlaps: hits.size, waited_inside_junction: inside.size, struck_while_waiting_inside: struck.size, cannot_stop_overrun: n(e => e.type === "pedestrian_crossing_overrun"), walker_waited_for_committed: n(e => e.type === "pedestrian_wait_vehicle"),
  walker_overlaps_moving: [...close].filter(k => k[0] === "m").length, walker_overlaps_waiting: [...close].filter(k => k[0] === "w").length,
  vehicle_contacts: n(e => e.type === "contact" && !e.agent_ids.some(a => String(a).startsWith("walker-"))),
  walker_contacts: n(e => e.type === "contact" && e.agent_ids.some(a => String(a).startsWith("walker-"))), peak_walkers: peak,
  vehicles_disabled: n(e => e.type === "vehicle_disabled"),
  disabled_on: events.filter(e => e.type === "vehicle_disabled").map(e => e.lane_id ?? where.get(e.agent_id)), gap_intrusions: n(e => e.type === "gap_intrusion"),
  walk_source: [...new Set(scene.signalCycles.groups.map(g => g.source.replace("synthetic-", "").replace("-v1", "")))].join("+"),
  cycle_s: [...new Set(scene.signalCycles.groups.map(g => g.cycle_ticks / 10))] }));

function summary(file) {
  const rows = readFileSync(file, "utf8").split("\n").filter(line => line.includes("RESULT ")).map(line => JSON.parse(line.slice(line.indexOf("RESULT ") + 7)));
  const median = list => middle(list.toSorted((a, b) => a - b)) ?? "-";
  const sum = (group, key) => group.reduce((total, row) => total + row[key], 0);
  for (const [key, group] of Map.groupBy(rows, row => `${row.place} ${row.seconds}s ${row.arm}`)) {
    const clean = group.filter(row => !row.vehicles_disabled && !row.vehicle_contacts);
    const spots = Map.groupBy(group.flatMap(row => row.disabled_on ?? []), lane => lane);
    const pair = name => `${median(clean.map(row => row[name]))} / ${median(group.map(row => row[name]))}`;
    console.log(`${key}: accident-free runs ${clean.length}/${group.length}; done ${pair("veh_done")}; stopped_s ${pair("veh_stopped_s")}; ` +
      `stuck>300s ${sum(clean, "stopped_over_300s_at_end")} / ${sum(group, "stopped_over_300s_at_end")}; contacts ${sum(group, "vehicle_contacts")}; stood inside ${sum(group, "waited_inside_junction")} struck ${sum(group, "struck_while_waiting_inside")}; disabled ${sum(group, "vehicles_disabled")}; ` +
      `walkers done ${median(group.map(row => row.walk_done))}/${median(group.map(row => row.walkers))}; wait med ${median(group.map(row => row.wait_med_s))} max ${Math.max(...group.map(row => row.wait_max_s))}; ` +
      `car-walker overlaps ${sum(group, "veh_walker_overlaps")}; cannot-stop ${sum(group, "cannot_stop_overrun")}; walker pairs moving ${median(group.map(row => row.walker_overlaps_moving))} waiting ${median(group.map(row => row.walker_overlaps_waiting))}` +
      [...spots].filter(([, hits]) => hits.length > 1).map(([lane, hits]) => `; hotspot ${lane} x${hits.length}`).join(""));
  }
  process.exit(0);
}
