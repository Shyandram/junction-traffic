// v0.9 Task 14 (K-522): the micro platoon check of how SUMO 1.28.0 (black box: the installed binaries and public documentation
// only) maps `tau`, vehicle length and `minGap` onto the steady head-to-head time gap of a car-following platoon.
//
// The design, the three hypotheses and the verdict rule are registered BEFORE any run in
// docs/superpowers/research/2026-12-09-v09-rules-register.md ("T14 registration"); this file only implements them.
//   H0  total gap = tau + L / v                  (the public reading of "tau counts from the leader's rear")
//   H1  total gap = tau + (L + minGap) / v
//   H2  total gap = tau + 7.5 m / v              (the meso `--meso-ltm` constant, carried over to the micro model)
// Total gap (head to head) = (front position of the leader - front position of the follower) / follower speed.
//
// Setup: a straight single-lane edge, 20 identical cars; sigma = 0; the leader's vType has maxSpeed = v, every follower's vType the
// same car-following attributes with maxSpeed 40 m/s, so the followers are limited by the car-following model and the leader sets
// the speed. Vehicles enter at the road start with departSpeed = v, 3.0 s apart (wider than any equilibrium, so each follower closes in
// from outside; the steady state is unique because the followers want to go faster than the leader).
//
// Usage (repository root, Node 24, SUMO on PATH or SUMO_HOME):
//   node research/v09/sumo-platoon-check.mjs --out FILE [--design half|complement|all] [--work DIR]
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export const LEVELS = { tau: [1.0, 1.5], speed: [15, 25], length: [4.5, 7.5], minGap: [1.0, 2.5] };
export const H2_CONSTANT_M = 7.5;
export const CRITERION = 0.01; // K-522: the largest relative difference between prediction and the 8 measurements
export const PLATOON = 20; // K-522
export const STEP_S = 0.1; // [assumption] registered in the T14 registration (the step of the AMIT SUMO runs, research/amit-sumo.mjs)
export const ENTRY_GAP_S = 3.0; // [assumption] registered
export const FOLLOWER_MAX_SPEED = 40; // [assumption] registered
export const RUN_S = 160; // [assumption] registered
export const WINDOW_S = 30; // [assumption] registered: the steady window is the last 30 s
export const SETTLED_RANGE_MPS = 0.05; // [assumption] registered: a follower is settled when its speed varies by less than this in the window

const code = (value, levels) => (value === levels[0] ? -1 : 1);

/** All 16 combinations of the K-522 levels, in tau, speed, length, minGap order. */
export function fullFactorial() {
  const rows = [];
  for (const tau of LEVELS.tau) for (const speed of LEVELS.speed) for (const length of LEVELS.length) for (const minGap of LEVELS.minGap) rows.push({ tau, speed, length, minGap });
  return rows;
}

/** The product of the four coded levels (-1 for the first level, +1 for the second). */
export const codeProduct = point => Object.keys(LEVELS).reduce((product, key) => product * code(point[key === "speed" ? "speed" : key], LEVELS[key]), 1);

/** The registered design: the half fraction with defining relation I = tau*speed*length*minGap, i.e. coded product +1 (8 points). */
export const halfFraction = () => fullFactorial().filter(point => codeProduct(point) === 1);
/** The complement (coded product -1): reported as an out-of-design check, never part of the verdict. */
export const complement = () => fullFactorial().filter(point => codeProduct(point) === -1);

/** The three registered predictions of the total head-to-head time gap (s). */
export function predictions({ tau, speed, length, minGap }) {
  return { H0: tau + length / speed, H1: tau + (length + minGap) / speed, H2: tau + H2_CONSTANT_M / speed };
}

/** Pure. FCD text -> Map vehicle id -> [{ t, pos, speed }] (vehicle rows only). */
export function parseFcd(text) {
  const rows = new Map();
  for (const [, time, body] of text.matchAll(/<timestep time="([^"]+)"(?:\s*\/>|>([^]*?)<\/timestep>)/g)) {
    for (const [, fields] of (body ?? "").matchAll(/<vehicle\b([^>]*)\/>/g)) {
      const id = /\bid="([^"]+)"/.exec(fields)[1];
      const pos = Number(/\bpos="([^"]+)"/.exec(fields)[1]);
      const speed = Number(/\bspeed="([^"]+)"/.exec(fields)[1]);
      if (!rows.has(id)) rows.set(id, []);
      rows.get(id).push({ t: Number(time), pos, speed });
    }
  }
  return rows;
}

const median = values => {
  const v = [...values].sort((a, b) => a - b);
  return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
};

/**
 * Pure. The steady total gap of a platoon from per-vehicle rows (ordered leader first): for each follower the head-to-head distance
 * over its own speed in the last `windowS` seconds of the run; a follower is settled if its speed varies by less than
 * `settledRange` in the window. Returns the median over the settled followers, the dispersion between them and the per-follower values.
 */
export function steadyGap(order, rows, { windowS = WINDOW_S, settledRange = SETTLED_RANGE_MPS } = {}) {
  const end = Math.max(...order.map(id => rows.get(id)?.at(-1)?.t ?? -Infinity));
  const followers = [];
  for (let k = 1; k < order.length; k++) {
    const own = rows.get(order[k]);
    const lead = new Map(rows.get(order[k - 1]).map(row => [row.t, row]));
    const window = own.filter(row => row.t > end - windowS - 1e-9 && lead.has(row.t));
    if (!window.length) continue;
    const speeds = window.map(row => row.speed);
    const gaps = window.map(row => (lead.get(row.t).pos - row.pos) / row.speed);
    followers.push({ id: order[k], gap_s: median(gaps), speed_mps: median(speeds), speed_range_mps: Math.max(...speeds) - Math.min(...speeds),
      settled: Math.max(...speeds) - Math.min(...speeds) < settledRange });
  }
  const settled = followers.filter(row => row.settled);
  const values = settled.map(row => row.gap_s);
  return { followers, settled: settled.length, gap_s: values.length ? median(values) : null,
    spread_s: values.length ? Math.max(...values) - Math.min(...values) : null, speed_mps: settled.length ? median(settled.map(row => row.speed_mps)) : null };
}

/** Pure. The verdict of the three hypotheses over the registered points: each hypothesis' largest relative difference and whether it is <= CRITERION. */
export function judge(results) {
  const out = {};
  for (const name of ["H0", "H1", "H2"]) {
    const diffs = results.map(row => Math.abs(row.predicted[name] - row.measured_gap_s) / row.measured_gap_s);
    out[name] = { max_relative_difference: Math.max(...diffs), holds: Math.max(...diffs) <= CRITERION };
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// SUMO runs (black box)

export function routeFile({ tau, speed, length, minGap }) {
  const common = `vClass="passenger" length="${length}" width="1.8" minGap="${minGap}" tau="${tau}" sigma="0" speedFactor="1" speedDev="0" carFollowModel="Krauss"`;
  const vehicles = Array.from({ length: PLATOON }, (_, i) =>
    `  <vehicle id="p${String(i).padStart(2, "0")}" type="${i === 0 ? "lead" : "follow"}" route="r" depart="${i * ENTRY_GAP_S}" departLane="0" departPos="10" departSpeed="${speed}"/>`);
  return `<routes>\n  <vType id="lead" ${common} maxSpeed="${speed}"/>\n  <vType id="follow" ${common} maxSpeed="${FOLLOWER_MAX_SPEED}"/>\n  <route id="r" edges="e"/>\n${vehicles.join("\n")}\n</routes>\n`;
}

const nodes = length => `<nodes>\n  <node id="a" x="0" y="0"/>\n  <node id="b" x="${length}" y="0"/>\n</nodes>\n`;
const edges = '<edges>\n  <edge id="e" from="a" to="b" numLanes="1" speed="50"/>\n</edges>\n';

export const roadLength = ({ speed }) => Math.ceil(speed * RUN_S * 1.2 + 500);

/** One SUMO run of one design point in `folder`; returns the point's measurement. `sumo` and `netconvert` are the binaries. */
export async function runPoint(point, folder, { sumo = "sumo", netconvert = "netconvert" } = {}) {
  mkdirSync(folder, { recursive: true });
  const net = join(folder, "road.net.xml");
  writeFileSync(join(folder, "road.nod.xml"), nodes(roadLength(point)));
  writeFileSync(join(folder, "road.edg.xml"), edges);
  await exec(netconvert, ["-n", "road.nod.xml", "-e", "road.edg.xml", "--no-turnarounds", "--xml-validation", "never", "-o", "road.net.xml"], { cwd: folder });
  writeFileSync(join(folder, "platoon.rou.xml"), routeFile(point));
  await exec(sumo, ["-n", net, "-r", "platoon.rou.xml", "--step-length", String(STEP_S), "--end", String(RUN_S), "--seed", "42",
    "--no-step-log", "--no-warnings", "--xml-validation", "always", "--time-to-teleport", "-1", "--precision", "6",
    "--collision.action", "warn", "--fcd-output", "platoon.fcd.xml", "--statistic-output", "platoon.stat.xml"], { cwd: folder });
  const rows = parseFcd(readFileSync(join(folder, "platoon.fcd.xml"), "utf8"));
  const order = Array.from({ length: PLATOON }, (_, i) => `p${String(i).padStart(2, "0")}`);
  const stat = readFileSync(join(folder, "platoon.stat.xml"), "utf8");
  const collisions = Number(/<safety\b[^>]*\bcollisions="([^"]+)"/.exec(stat)?.[1]);
  const inserted = Number(/<vehicles\b[^>]*\binserted="([^"]+)"/.exec(stat)?.[1]);
  const steady = steadyGap(order, rows);
  return { point, predicted: predictions(point), measured_gap_s: steady.gap_s, settled_followers: steady.settled, spread_s: steady.spread_s,
    speed_mps: steady.speed_mps, collisions, inserted, followers: steady.followers };
}

async function main(argv) {
  const flag = (name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };
  const out = flag("--out");
  const design = flag("--design", "half");
  const work = resolve(flag("--work", "sumo-platoon-work"));
  const bin = process.env.SUMO_HOME ? join(process.env.SUMO_HOME, "bin") : null;
  const tools = { sumo: bin ? join(bin, "sumo") : "sumo", netconvert: bin ? join(bin, "netconvert") : "netconvert" };
  const version = (await exec(tools.sumo, ["--version"])).stdout.split("\n")[0];
  if (!version.includes("1.28.0")) throw new Error(`the registration is for SUMO 1.28.0, found ${version}`);
  const points = design === "half" ? halfFraction() : design === "complement" ? complement() : fullFactorial();
  const results = [];
  for (const [i, point] of points.entries()) results.push(await runPoint(point, join(work, `${design}-${i}`), tools));
  const registered = results.filter(row => codeProduct(row.point) === 1);
  const report = { schema: "v09-sumo-platoon-check-v1", sumo_version: version, step_s: STEP_S, entry_gap_s: ENTRY_GAP_S, run_s: RUN_S, window_s: WINDOW_S,
    criterion: CRITERION, design, results: results.map(({ followers, ...row }) => row), followers: Object.fromEntries(results.map((row, i) => [i, row.followers])),
    verdict_over_registered_points: registered.length === 8 ? judge(registered) : null };
  if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ verdict: report.verdict_over_registered_points, points: results.map(r => ({ ...r.point, measured: r.measured_gap_s, settled: r.settled_followers, spread: r.spread_s, collisions: r.collisions, ...r.predicted })) }, null, 1));
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) await main(process.argv.slice(2));
