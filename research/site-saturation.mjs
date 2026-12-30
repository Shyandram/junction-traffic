// What the core can serve: small signalled and give-way junctions built by the site importer, with a queue that never runs out,
// read the way the handbooks measure it. Saturation headway: mean headway from the 5th queued vehicle of a green on; start-up
// lost time: what the first four take beyond that (HCM). Give way: minor vehicles served per hour against a given major flow.
//   JUNCTION_CORE_CLI=... node research/site-saturation.mjs SEED [NAME...]
// SAT_KEEP=DIR: the package of the last case is left there. SAT_SECONDS: a shorter run.
// SAT_DROP=a,b: without these closed_loop.behaviour blocks, to see what each costs.
// SAT_CAUSE=a,b: with these causes taken out (site-demand-cause.mjs).
// SAT_DEBUG=1: the headways of one green, the queue at each green, entry headways and who the standing vehicles wait for at the end.
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { CAUSES } from "./site-demand-cause.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { selectSite } from "./site-selection.mjs";
import { expandSignalCycles } from "./signal-timeline.mjs";

const HZ = 10, SECONDS = Number(process.env.SAT_SECONDS) || 1980, WARMUP_S = 180, GREEN_S = Number(process.env.SAT_GREEN ?? 40), CYCLE_S = Number(process.env.SAT_CYCLE ?? 90);
const area = selectSite("24,121", 250).area;
const [seed = "1", ...only] = process.argv.slice(2);

const node = (id, dLat, dLon, tags) => ({ type: "node", id, lat: 24 + dLat, lon: 121 + dLon, ...(tags && { tags }) });
const way = (id, nodes, tags) => ({ type: "way", id, nodes, tags: { highway: "primary", ...tags } });
// A cross at node 1: west 2, east 3, south 4, north 5. Node 6 is the sign on the south arm.
function cross({ signal, lanes = 1, sign }) {
  const tags = { lanes: String(2 * lanes), maxspeed: "50" };
  return { version: 0.6, elements: [
    node(1, 0, 0, signal ? { highway: "traffic_signals" } : undefined), node(2, 0, -0.002), node(3, 0, 0.002),
    node(4, -0.002, 0), node(5, 0.002, 0), node(6, -0.00012, 0, sign ? { highway: "give_way", direction: "forward" } : undefined),
    way(1, [2, 1], tags), way(2, [1, 3], tags), way(3, [4, 6, 1], { lanes: "2", highway: "residential" }),
    way(4, [1, 5], { lanes: "2", highway: "residential" })] };
}

const lanesOf = (map, way, direction) => map.lanes.filter(row => row.source_way_id === way && row.source_direction === direction)
  .sort((a, b) => a.source_lane_index - b.source_lane_index).map(row => row.id);
// Arms as [way, direction into node 1] and [way, direction out of it].
const IN = { west: [1, "forward"], east: [2, "backward"], south: [3, "forward"] };
const OUT = { west: [1, "backward"], east: [2, "forward"], south: [3, "backward"], north: [4, "forward"] };

/** streams: [{ from, to, vph (null = never runs out), motorcycles (share), left (share that turns to the north instead) }] */
function build(options, streams) {
  const source = Buffer.from(JSON.stringify(cross(options)));
  const settings = { trafficProfile: "mixed", demand: "normal", drivingSide: "right", crashPhysics: false, wreckClearance: false };
  const plan = planSiteScenario(source, area, settings);
  const scenario = createApproximateSiteScenario(plan, { seed: Number(seed), durationSeconds: SECONDS });
  let state = Number(seed) * 2654435761 >>> 0;
  const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
  const arrivals = [];
  for (const { from, to, vph, motorcycles = 0, left = 0, id } of streams) {
    const into = lanesOf(scenario.map, ...IN[from]), ahead = lanesOf(scenario.map, ...OUT[to]), north = lanesOf(scenario.map, ...OUT.north);
    let at = 1, count = 0;
    const gap = lane => vph ? -Math.log(1 - random()) * 3600 / vph : 1.2 / into.length;
    while (at < SECONDS * HZ) {
      const lane = count % into.length;
      const type = random() < motorcycles ? "motorcycle" : "car";
      const out = left && random() < left ? north : ahead;
      arrivals.push({ id: `${id}-${count++}`, tick: Math.round(at), type, start_lane_id: into[lane],
        end_lane_id: out[Math.min(lane, out.length - 1)], route_lane_ids: [into[lane], out[Math.min(lane, out.length - 1)]], desired_mps: 13.9 });
      at += Math.max(1, gap(lane) * HZ);
    }
  }
  for (const key of (process.env.SAT_DROP ?? "").split(",").filter(Boolean)) delete scenario.manifest.closed_loop.behaviour[key];
  for (const cause of (process.env.SAT_CAUSE ?? "").split(",").filter(Boolean)) CAUSES[cause](scenario.map, scenario.manifest);
  scenario.arrivals = arrivals.sort((a, b) => a.tick - b.tick);
  scenario.manifest.duration_ticks = SECONDS * HZ;
  if (options.signal) {
    // One stage for the west and east approaches together, another for the south; fixed, long greens.
    const groups = scenario.signalCycles.groups.map(row => {
      const own = scenario.map.signal_groups.find(group => group.id === row.signal_group_id);
      const lane = scenario.map.lanes.find(lane => lane.id === scenario.map.movements.find(m => m.id === own.movement_ids[0]).incoming_lane_id);
      const start = lane.source_way_id === 3 ? GREEN_S + 5 : 0;
      return { ...row, cycle_ticks: CYCLE_S * HZ, green_from_tick: start * HZ, green_until_tick: (start + GREEN_S) * HZ };
    });
    scenario.signalCycles = { ...scenario.signalCycles, groups };
    scenario.signalIntervals = expandSignalCycles(scenario.signalCycles, SECONDS * HZ);
  } else delete scenario.signalIntervals, delete scenario.signalCycles;
  return scenario;
}

// Every stop-line (movement) entry of the run: { id, tick }.
async function run(scenario) {
  const directory = await mkdtemp(join(tmpdir(), "saturation-"));
  await writeCorridorPackage(scenario, join(directory, "package"));
  if (process.env.SAT_KEEP) await writeCorridorPackage(scenario, process.env.SAT_KEEP);
  const debug = Boolean(process.env.SAT_DEBUG);
  const child = spawn(process.env.JUNCTION_CORE_CLI, [join(directory, "package")],
    { stdio: ["ignore", "pipe", debug ? "pipe" : "inherit"], ...(debug && { env: { ...process.env, JUNCTION_WAIT_GRAPH: "1" } }) });
  let waits = [];
  if (debug) createInterface({ input: child.stderr, crlfDelay: Infinity }).on("line", line => {
    const tick = line.split(" ")[1];
    if (tick % (CYCLE_S * HZ) !== 250 || tick > 10000) return; // 25 s into the last green before 1000 s
    if (waits.length && waits[0].split(" ")[1] !== tick) waits = [];
    waits.push(line);
  });
  const spawned = [], queue = [];
  const closed = new Promise(resolve => child.on("close", resolve));
  const entered = [], greens = new Map();
  let contacts = 0;
  for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
    const row = JSON.parse(line);
    if (row.type !== "frame") continue;
    if (debug && row.observation.tick % (CYCLE_S * HZ) === 0) queue.push(`${row.observation.agents.length}/${row.observation.agents.filter(a => Math.hypot(...a.velocity_mps) < 0.5).length}`);
    for (const event of row.events ?? []) {
      if (event.type === "spawn") spawned.push(row.observation.tick / HZ);
      if (event.type === "movement_enter") entered.push({ id: event.agent_id, tick: row.observation.tick });
      if (event.type === "contact") contacts++;
    }
  }
  const code = await closed;
  await rm(directory, { recursive: true, force: true });
  if (code) throw new Error(`core ${code}`);
  return { entered, contacts, ...(debug && { debug: { queue: queue.slice(0, 12), spawn_s: spawned.slice(20, 50).map((t, i, l) => Math.round((t - (l[i - 1] ?? t)) * 10) / 10),
    entered_s: entered.slice(10, 40).map(row => row.tick / HZ), waits: waits.slice(0, 14) } }) };
}

const mean = list => list.length ? Math.round(list.reduce((a, b) => a + b, 0) / list.length * 100) / 100 : null;

// Headways per lane and green of the stream `id`, whose green starts `offset` seconds into the cycle.
function headways(scenario, entered, id, offset = 0) {
  const laneOf = new Map(scenario.arrivals.map(row => [row.id, row.start_lane_id]));
  const greens = new Map();
  for (const { id: agent, tick } of entered) {
    const s = tick / HZ - offset;
    if (!agent.startsWith(`${id}-`) || s < WARMUP_S) continue;
    const key = `${laneOf.get(agent)} ${Math.floor(s / CYCLE_S)}`;
    greens.set(key, [...greens.get(key) ?? [], s % CYCLE_S]);
  }
  const later = [], lost = [], counts = [];
  for (const times of greens.values()) {
    times.sort((a, b) => a - b);
    counts.push(times.length);
    if (times.length < 6) continue;
    const steady = (times.at(-1) - times[3]) / (times.length - 4);
    later.push(steady);
    lost.push(times[3] - 4 * steady);
  }
  const h = mean(later);
  return { headway_s: h, saturation_per_lane_h: h && Math.round(3600 / h), startup_lost_s: mean(lost),
    per_green_per_lane: mean(counts), greens: greens.size };
}

const perHour = (entered, id) => Math.round(entered.filter(row => row.id.startsWith(`${id}-`) && row.tick / HZ >= WARMUP_S).length * 3600 / (SECONDS - WARMUP_S));
const queued = (from, to, extra) => ({ id: "q", from, to, vph: null, ...extra });
const CASES = {
  "cars-1": [{ signal: true }, [queued("west", "east")]],
  "taiwan-mix-1": [{ signal: true }, [queued("west", "east", { motorcycles: 0.55 })]],
  "motorcycles-1": [{ signal: true }, [queued("west", "east", { motorcycles: 1 })]],
  "cars-2": [{ signal: true, lanes: 2 }, [queued("west", "east")]],
  "taiwan-mix-2": [{ signal: true, lanes: 2 }, [queued("west", "east", { motorcycles: 0.55 })]],
  ...Object.fromEntries([0, 400, 800].map(vph => [`left-against-${vph}`, [{ signal: true },
    [queued("west", "north"), ...(vph ? [{ id: "against", from: "east", to: "west", vph }] : [])]]])),
  ...Object.fromEntries([0, 400, 800, 1200].flatMap(vph => ["east", "north"].map(to => [`give-way-${to}-${vph}`, [{ sign: true },
    [queued("south", to), ...(vph ? [{ id: "main-w", from: "west", to: "east", vph: vph / 2 }, { id: "main-e", from: "east", to: "west", vph: vph / 2 }] : [])]]]))),
  ...Object.fromEntries([10, 20].flatMap(percent => [0, 400, 800, 1200].map(vph => [`shared-left${percent}-against-${vph}`, [{ signal: true },
    [queued("west", "east", { left: percent / 100 }), ...(vph ? [{ id: "against", from: "east", to: "west", vph }] : [])]]]))),
  "uncontrolled-entry": [{}, [queued("west", "east")]],
};

for (const [name, [options, streams]] of Object.entries(CASES)) {
  if (only.length && !only.includes(name)) continue;
  const scenario = build(options, streams);
  const { entered, contacts, debug } = await run(scenario);
  console.log(JSON.stringify({ name, seed: Number(seed), drop: process.env.SAT_DROP, cause: process.env.SAT_CAUSE, behaviour: Object.keys(scenario.manifest.closed_loop.behaviour ?? {}), contacts, served_per_h: perHour(entered, "q"), debug,
    ...(options.signal && headways(scenario, entered, "q")),
    ...(streams.length > 1 && { opposing_per_h: ["against", "main-w", "main-e"].reduce((sum, id) => sum + perHour(entered, id), 0) }) }));
}
