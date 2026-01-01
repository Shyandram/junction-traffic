// --result-json <path>: a core script writes its measurements as one junction-result-v1 record, each metric with a unit.
// Studio's experiment runner passes the flag and reads the file before scraping stdout or replays; it then overwrites the
// run-level fields (run id, parameters, provenance) with its own. The record stays valid on its own so a run from the
// command line can be checked too. Research code never imports studio/; research/result-json.test.mjs checks this writer
// against Studio's validator (studio/lab/result.mjs).
//
// Units (rulings in docs/realism-goals.md G2 and studio/README.md):
// - A unit string per metric: SI where the code works in SI, otherwise the unit the code already uses ("tick", "km/h").
// - "1" is the dimensionless marker (ratios, shares, 0/1 flags); "count" marks a number of things or events.
// - null means the unit could not be established from the code. Every null a catalog case writes is listed in
//   research/result-json-null-units.json, which studio/lab/result-coverage.test.mjs checks.
// - Resolution, nearest key first (identity "key=value" and "[i]" segments are labels, not keys): a unit the script
//   declares for that key name, then the shared declarations below, then the unit suffix of the key name.
import { mkdir, rename, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { dirname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const RESULT_SCHEMA = "junction-result-v1";
export const DIMENSIONLESS = "1";
export const resultJsonOption = Object.freeze({ "result-json": Object.freeze({ type: "string" }) });

// Key names whose meaning is fixed across the core: an event or frame `tick` is a simulation step index; `counts` is
// the bin counts of a histogram (its siblings `upper_bounds`, `min`, `max` take the unit of the histogram's key).
const SHARED_KEY_UNITS = {
  tick: "tick", count: "count", counts: "count", ticks: "tick", seconds: "s", minutes: "min",
  // A summary's sample size (`{ n: sorted.length, mean, median, p90 }` in research/engine-field-merge-stages.mjs).
  n: "count",
  // An `exits` map gives each agent's exit tick (`exits[id] = row.tick` from boundary.exited in every corridor demo).
  exits: "tick",
  // A contact normal is a unit vector.
  normal_xy: DIMENSIONLESS,
  // research/corridor-footprint-audit.mjs: frame, interval and pair tallies.
  frames_checked: "count", overlapping_frames: "count", unique_vehicle_pairs: "count", overlapping_intervals: "count",
  inconclusive_intervals: "count", unique_overlapping_pairs: "count", intervals_with_selected_actor: "count",
  intervals_with_transfer: "count", frames_with_active_or_finishing_transfer: "count", lane_pairs: "count", pairs_by_type: "count",
  // Tally maps, each `+ 1` per item: stopped_ticks_by_agent_and_reason (one per stopped tick, corridor-stop-demo.mjs,
  // corridor-flashing-demo.mjs), crossings_by_approach (vd-merge-metrics.mjs), scoring_crossings_by_approach
  // (engine-field-merge-stages.mjs, filter().length), requests_by_destination_lane and requests_by_detector
  // (vd-conditional-trial.mjs).
  stopped_ticks_by_agent_and_reason: "tick", crossings_by_approach: "count", scoring_crossings_by_approach: "count",
  requests_by_destination_lane: "count", requests_by_detector: "count",
  // research/green-discharge-comparison.mjs: a discharge curve point holds stop-line `crossings` and their `cumulative`
  // sum, each a { total, car, motorcycle, other } tally.
  crossings: "count", cumulative: "count",
  // A friction multiplier is a ratio of two friction coefficients.
  grip_scale: DIMENSIONLESS,
};
// Name-based tallies (a heuristic, not a citation): a number whose key ends in an agent lifecycle participle
// (`completed`, `pedestrians_requested`) or contains the plural of something the core tallies (`overlap_frames`,
// `lidar_samples`, `junction_stops`) is a count. Only for a single number: a map or list under such a name may hold
// ticks (`completed[id] = tick` in corridor-narrow-road-demo.mjs, `attempts.push(tick)` in corridor-recovery-worker.mjs),
// so those fall to null unless the script declares them. Every match on the catalog defaults was checked against the
// code that fills it (++, += 1, .length, .size or a sum of such tallies). Cost if wrong: an integer shown as a count.
const PARTICIPLES = new Set(["completed", "requested", "removed", "exited", "departed", "admitted", "entered", "rerouted",
  "detoured", "passed", "parked", "released", "unfinished"]);
const COUNT_WORDS = new Set(["frames", "samples", "passes", "pairs", "events", "returns", "detections", "deliveries", "trips",
  "vehicles", "pedestrians", "agents", "requests", "observations", "intervals", "rows", "captures", "scans", "pulses",
  "conflicts", "stops", "waits", "attempts", "opportunities", "transitions", "passages", "contacts", "brakes", "leaders", "cars",
  "motorcycles", "gates", "arrivals", "nonpasses", "misses", "mismatches", "proxies", "crossings", "lanes"]);

// Compound names checked before the suffixes. The core writes impulses as `*_impulse_ns` (newton-seconds, computed from
// kg and m/s in research/impact-impulse.mjs), not nanoseconds.
// `seconds_to_*` (seconds_to_clear, seconds_to_recover) is a duration in seconds.
// `end_tick_exclusive` (research/ramp-queue-observer.mjs episodes) is the first tick after an episode.
const NAME_RULES = [[/impulse.*_ns$/, "N*s"], [/^seconds_to_/, "s"], [/(^|_)tick_exclusive$/, "tick"]];

// The core names quantities with a unit suffix (`exit_s`, `min_gap_m`). Longest first, so `_mps2` wins over `_s` and
// `_kg_mps` over `_mps`. A compound suffix (with an inner "_") may be the whole key (`vehicle_ticks`); a bare unit name
// is tried last (bareUnit below). A count of simulation steps (`paced_steps`) is in ticks. Deliberately
// absent: `_min` and `_max` (statistics, not minutes) and `_h` (the only hour-like keys are `_mm_h` rates). `_n` is
// newtons: every such key the catalog cases print is a force (`max_tension_n`, `required_force_n`).
const SUFFIX_UNITS = [
  ["_kg_m2_s", "kg*m^2/s"], ["_kg_mps", "kg*m/s"], ["_rad_s", "rad/s"], ["_mm_h", "mm/h"], ["_per_m", "1/m"],
  ["_vehicle_seconds", "veh*s"], ["_vehicle_s", "veh*s"], ["_agent_s", "agent*s"],
  ["_vehicle_ticks", "veh*tick"], ["_agent_ticks", "agent*tick"], ["_share_of_usable_ticks", DIMENSIONLESS],
  ["_mps2", "m/s^2"], ["_mps", "m/s"], ["_kmh", "km/h"], ["_kph", "km/h"],
  ["_ns", "ns"], ["_ms", "ms"], ["_s", "s"], ["_seconds", "s"], ["_minutes", "min"],
  ["_ticks", "tick"], ["_tick", "tick"], ["_steps", "tick"],
  ["_km", "km"], ["_mm", "mm"], ["_m2", "m^2"], ["_m3", "m^3"], ["_m", "m"],
  ["_rad", "rad"], ["_deg", "deg"],
  ["_kg", "kg"], ["_kn", "kN"], ["_n", "N"], ["_kj", "kJ"], ["_j", "J"], ["_mj", "MJ"],
  ["_kw", "kW"], ["_mw", "MW"], ["_w", "W"], ["_kpa", "kPa"], ["_pa", "Pa"], ["_ghz", "GHz"], ["_hz", "Hz"], ["_db", "dB"],
  ["_percent", "%"], ["_pct", "%"], ["_ratio", DIMENSIONLESS], ["_fraction", DIMENSIONLESS], ["_share", DIMENSIONLESS],
  ["_count", "count"], ["_counts", "count"], ["_cc", "cm^3"],
].sort((a, b) => b[0].length - a[0].length);

// Every unit a result file may carry: the units the tables here produce. Scripts declare units from this list too;
// studio/lab/result-coverage.test.mjs rejects any other string, and studio/README.md documents the list.
export const KNOWN_UNITS = new Set([DIMENSIONLESS, "count", "tick", ...SUFFIX_UNITS.map(([, unit]) => unit),
  ...NAME_RULES.map(([, unit]) => unit), "s", "min"]);

// Same identity keys as Studio's stdout adapter (studio/lab/metrics.mjs), so a metric keeps its name across sources.
const IDENTITY_KEYS = ["condition", "variant", "capacity", "mode", "case", "id", "name"];
const isPlainObject = v => v !== null && typeof v === "object" && !Array.isArray(v);
const isLabel = v => typeof v === "string" || (typeof v === "number" && Number.isFinite(v));

function identityKey(items) {
  if (items.length === 0 || !items.every(isPlainObject)) return null;
  return IDENTITY_KEYS.find(key => {
    const seen = new Set();
    for (const item of items) {
      if (!Object.hasOwn(item, key) || !isLabel(item[key])) return false;
      seen.add(String(item[key]));
    }
    return seen.size === items.length;
  }) ?? null;
}

const suffixUnit = (key, single) => {
  const lower = key.toLowerCase();
  for (const [pattern, unit] of NAME_RULES) if (pattern.test(lower)) return unit;
  const padded = `_${lower}`;
  for (const [suffix, unit] of SUFFIX_UNITS) {
    if (padded.endsWith(suffix) && (padded.length > suffix.length || suffix.indexOf("_", 1) > 0)) return unit;
  }
  // A tally may also name its noun first (`frames_with_vehicle`, `pedestrians_completed`); a rate (`_per_`) is not one.
  if (single && !lower.includes("_per_")) {
    const words = lower.split("_");
    if (words.some(word => COUNT_WORDS.has(word)) || PARTICIPLES.has(words.at(-1))) return "count";
  }
  if (lower.endsWith("_exits")) return "tick";
  return undefined;
};

// `keys` lists the path from the root; identity ("key=value") and index ("name[3]") segments are labels.
export function unitFor(keys, declared = {}) {
  for (let i = keys.length - 1; i >= 0; i--) {
    const key = keys[i].replace(/(\[\d+\])+$/, "");
    if (key === "" || keys[i].includes("=")) continue;
    // A list of records (`downstream_minutes[3].field.volume`, `runs.capacity=1.delay_s`): the list's name says what
    // the list is, not the unit of its members' fields.
    const leaf = i === keys.length - 1;
    if (!leaf && (key !== keys[i] || keys[i + 1].includes("="))) continue;
    if (Object.hasOwn(declared, key)) return declared[key];
    if (Object.hasOwn(SHARED_KEY_UNITS, key)) return SHARED_KEY_UNITS[key];
    const unit = suffixUnit(key, leaf && key === keys[i]);
    if (unit !== undefined) return unit;
  }
  return bareUnit(keys.at(-1));
}

// Last resort, after every key on the path: a leaf that is a bare unit name of two or more letters
// (`acceleration: { mps2 }`). Not before the parents, and never a letter-and-digits name: those are agent ids
// (`exits.m3` is agent m3's exit tick, not cubic metres). A single letter stays ambiguous (a lane coordinate `s` is
// metres along the lane, not seconds).
function bareUnit(segment) {
  const key = segment.replace(/(\[\d+\])+$/, "").toLowerCase();
  if (segment.includes("=") || /^[a-z]\d+$/.test(key) || key.length < 2) return null;
  return SUFFIX_UNITS.find(([suffix]) => suffix === `_${key}`)?.[1] ?? null;
}

// Numeric and boolean leaves of a report as { name, value, unit, source } rows. Booleans become 0/1 with the
// dimensionless unit. `exclude` drops keys (anywhere in the path) that echo inputs such as a seed: a result must not
// repeat its parameters, or a seed sweep would look seed-sensitive.
export function reportMetrics(report, { units = {}, exclude = [], prefix = "" } = {}) {
  const skip = new Set(exclude);
  const out = [];
  const walk = (node, keys, skipKey) => {
    if (typeof node === "boolean") return void (keys.length && out.push([keys, node ? 1 : 0, DIMENSIONLESS]));
    if (typeof node === "number") return void (keys.length && Number.isFinite(node) && out.push([keys, node, undefined]));
    if (Array.isArray(node)) {
      const key = identityKey(node);
      const last = keys.at(-1) ?? "";
      node.forEach((item, i) => {
        if (key === null) walk(item, [...keys.slice(0, -1), `${last}[${i}]`]);
        else walk(item, [...keys, `${key}=${item[key]}`], key);
      });
      return;
    }
    if (isPlainObject(node)) {
      for (const [k, v] of Object.entries(node)) if (k !== skipKey && !skip.has(k)) walk(v, [...keys, k]);
    }
  };
  walk(report, prefix ? [prefix] : []);
  const seen = new Set();
  return out.map(([keys, value, unit]) => {
    const name = keys.join(".");
    if (seen.has(name)) throw new Error(`result-json: duplicate metric name ${name}`);
    seen.add(name);
    return { name, value, unit: unit ?? unitFor(keys, units), source: "result-json" };
  });
}

// For scripts that read process.argv by hand: removes `--result-json <path>` and returns the rest and the path.
export function takeResultJsonArg(args) {
  const at = args.indexOf("--result-json");
  if (at < 0) return { args, path: undefined };
  const path = args[at + 1];
  if (path === undefined || path.startsWith("--") || args.indexOf("--result-json", at + 1) >= 0) throw new Error("Use --result-json <path> once");
  return { args: [...args.slice(0, at), ...args.slice(at + 2)], path };
}

// The part of a comparison that belongs to one case: `pick(report, "cases", "double")`. An exported package is one
// case, so its result must not carry the other cases (spec 5.3), and its names must not carry the case either, or the
// same metric would have a different name at every design point. A missing key throws: a wrong selection fails the
// run instead of writing an empty record.
export function pick(report, ...keys) {
  let node = report;
  for (const key of keys) {
    if (!isPlainObject(node) || !Object.hasOwn(node, key)) throw new Error(`result-json: the report has no ${keys.join(".")}`);
    node = node[key];
  }
  return node;
}

// `key` from whichever of the `groups` holds it (a comparison that splits its cases into several groups).
export function pickIn(report, groups, key) {
  const group = groups.find(name => isPlainObject(report?.[name]) && Object.hasOwn(report[name], key));
  if (!group) throw new Error(`result-json: the report has no ${key} in ${groups.join(", ")}`);
  return report[group][key];
}

// The element of a list of case results whose `field` equals `value`, without that field.
export function pickRow(rows, field, value) {
  const row = Array.isArray(rows) ? rows.find(item => isPlainObject(item) && String(item[field]) === String(value)) : undefined;
  if (!row) throw new Error(`result-json: no row with ${field} ${value}`);
  const { [field]: _, ...rest } = row;
  return rest;
}

// Path options (the export directory, this file) are where results go, not what was run.
const OUTPUT_KEYS = /^(result-json|output|export(-.*)?)$/;

export function resultRecord({ script, parameters = {}, metrics, startedAt, endedAt = Date.now(), warnings = [] }) {
  const kept = Object.fromEntries(Object.entries(parameters ?? {}).filter(([key, value]) => !OUTPUT_KEYS.test(key) && value !== undefined));
  return {
    schema: RESULT_SCHEMA,
    experiment_id: null,
    // The runner assigns the real run id; a standalone run is just that.
    run_id: "standalone",
    design_point: null,
    replicate: null,
    rerun: 0,
    target: { kind: "core", entry: script },
    parameters: kept,
    requested_parameters: null,
    seed: null,
    status: "done",
    error: null,
    warnings,
    started_at: new Date(startedAt).toISOString(),
    ended_at: new Date(endedAt).toISOString(),
    wall_s: (endedAt - startedAt) / 1000,
    provenance: {
      git_commit: null, git_dirty: null, source_sha256: null, native_core_sha256: null,
      command: ["node", ...process.argv.slice(1)], replay_command: null,
      node: process.version, platform: `${process.platform}-${process.arch}`, cpu: cpus()[0]?.model ?? null,
      parameter_sha256: null,
    },
    metrics,
    outputs: [],
    validity: { level: "unvalidated", basis: null },
  };
}

const started = Date.now();
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// A script names itself by import.meta.url; the record carries its project-relative path.
const scriptName = script => (script.startsWith("file:") ? relative(ROOT, fileURLToPath(script)).split(sep).join("/") : script);

// Measures a streamed run frame by frame (pass `onFrame` to streamWorld), so a stream case reports the run it streamed
// without simulating it twice. Units: frame `time_ns` is nanoseconds of simulated time, reported in seconds; travel
// time runs from an agent's first frame to its route_completed despawn.
export function streamCollector() {
  let frames = 0;
  let firstNs = null;
  let lastNs = null;
  let finalTick = null;
  let finalAgents = 0;
  const firstSeen = new Map();
  const types = new Map();
  const events = new Map();
  // Per despawn reason: exit times (s since the first frame) and travel times. Synchronous-boundary packages despawn
  // with "boundary_transfer", closed scenes with "route_completed"; every reason is an exit.
  const exits = new Map();
  return {
    onFrame(frame) {
      const observation = frame?.observation;
      if (!observation) return;
      frames++;
      const ns = observation.time_ns;
      if (Number.isFinite(ns)) { firstNs ??= ns; lastNs = ns; }
      if (Number.isFinite(observation.tick)) finalTick = observation.tick;
      const agents = Array.isArray(observation.agents) ? observation.agents.filter(agent => agent?.id != null) : [];
      finalAgents = agents.length;
      for (const agent of agents) {
        if (!firstSeen.has(agent.id)) {
          firstSeen.set(agent.id, ns);
          const type = typeof agent.type === "string" ? agent.type : "unknown";
          types.set(type, (types.get(type) ?? 0) + 1);
        }
      }
      for (const event of Array.isArray(frame.events) ? frame.events : []) {
        const type = typeof event?.type === "string" ? event.type : "unknown";
        events.set(type, (events.get(type) ?? 0) + 1);
        if (type === "despawn" && Number.isFinite(ns)) {
          const reason = typeof event.reason === "string" ? event.reason : "unknown";
          const row = exits.get(reason) ?? { times: [], travel: [] };
          exits.set(reason, row);
          row.times.push((ns - firstNs) / 1e9);
          if (Number.isFinite(firstSeen.get(event.agent_id))) row.travel.push((ns - firstSeen.get(event.agent_id)) / 1e9);
        }
      }
    },
    report() {
      const sorted = map => Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
      const mean = values => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
      return {
        frames_count: frames,
        final_tick: finalTick,
        simulated_s: firstNs === null ? null : (lastNs - firstNs) / 1e9,
        agents_seen_count: firstSeen.size,
        agents_seen_by_type_count: sorted(types),
        agents_at_end_count: finalAgents,
        despawns_by_reason: sorted(new Map([...exits].map(([reason, { times, travel }]) => [reason, {
          count: times.length, first_exit_s: times[0], last_exit_s: times.at(-1), mean_exit_s: mean(times),
          travel_time_mean_s: mean(travel), travel_time_max_s: travel.length ? travel.reduce((a, b) => Math.max(a, b)) : null,
        }]))),
        events_count: sorted(events),
      };
    },
  };
}

// No-op unless `path` is given. `report` (one object) or `reports` (an object of named reports, each a prefix) is a
// function so the measurement runs only when a result file was asked for. Written next to the target and renamed,
// so a reader never sees half a file; nothing goes to stdout, which may be a replay stream.
export async function writeResultJson(path, { script, parameters = {}, report, reports, units = {}, exclude = [] }) {
  if (path === undefined || path === null || path === "") return;
  let metrics;
  if (reports) {
    metrics = Object.entries(await reports()).flatMap(([prefix, part]) => reportMetrics(part, { units, exclude, prefix }));
  } else metrics = reportMetrics(await report(), { units, exclude });
  // An empty file would replace the scraped numbers with nothing: a script whose report has no numbers is a bug.
  if (metrics.length === 0) throw new Error("result-json: the report has no metrics");
  const names = new Set();
  for (const { name } of metrics) {
    if (names.has(name)) throw new Error(`result-json: duplicate metric name ${name}`);
    names.add(name);
  }
  const record = resultRecord({ script: scriptName(script), parameters, metrics, startedAt: started });
  await mkdir(dirname(path), { recursive: true });
  const draft = `${path}.tmp`;
  await writeFile(draft, `${JSON.stringify(record)}\n`);
  await rename(draft, path);
}
