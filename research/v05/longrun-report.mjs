// v0.5 Task 7: reads research/v05/longrun-results/*.json and prints the tables of docs/superpowers/research/2026-12-09-v05-longrun.md (markdown to stdout).
//   node research/v05/longrun-report.mjs [results-dir]       (default longrun-results, the T7 W-10-only run; longrun-results-w11 is the fix-1 run with W-11;
//   longrun-results-w12 is the fix-2 run with W-12, longrun-results-w12off the same cases with `--w12 false`, the W-11 stream with the forced entries split by edge)
// With a results directory other than the default, the validity table also gives the result of the same cases in the earlier runs (the "before" columns): W-10 only, and W-11 (fix 1).
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { evaluateLongGates } from "./longrun-gates.mjs";

const base = join(dirname(fileURLToPath(import.meta.url)), "longrun-results");
const dir = process.argv[2] ? resolve(process.argv[2]) : base;
const here = dirname(fileURLToPath(import.meta.url));
// The earlier runs of the same cases, in the order they were made; a run is not its own "before".
const befores = [["W-10 only", base], ["W-11", join(here, "longrun-results-w11")]].filter(([, folder]) => folder !== dir && existsSync(folder));
const beforeDir = befores.length ? befores : null;
const validIn = (folder, name) => {
  const file = join(folder, name);
  if (!existsSync(file)) return null;
  const out = JSON.parse(readFileSync(file, "utf8"));
  return evaluateLongGates({ benchmark: { end_reason: out.end_reason }, long: out.long }).L5.valid;
};
const load = name => (existsSync(join(dir, name)) ? JSON.parse(readFileSync(join(dir, name), "utf8")) : null);
const peakTctl = name => {
  const file = join(dir, name.replace(/\.json$/, "-thermal.temps"));
  if (!existsSync(file)) return null;
  const last = readFileSync(file, "utf8").trim().split("\n").pop();
  return /max Tctl (\d+) C/.exec(last)?.[1] ?? null;
};
const f = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : "n/a");
const names = readdirSync(dir).filter(n => /^(10km|100km|500km)-(light|heavy|congested)-s\d+\.json$/.test(n)).sort();

const cases = names.map(name => {
  const out = load(name), repeat = load(name.replace(/\.json$/, "-repeat.json"));
  const gates = evaluateLongGates({ benchmark: { end_reason: out.end_reason }, long: out.long }, repeat ? { repeat: { stream_sha256: repeat.long.stream_sha256 } } : {});
  return { name, out, repeat, gates, tctl: peakTctl(name) };
});

console.log("## Per-run values");
const forcedSplit = l => (l.forced_by_edge ? `${l.forced_by_edge.rear}/${l.forced_by_edge.front}` : "n/a");
console.log("| run | end | RTF | wall s | L1 | L2 | L3 | L5 valid | cars materialised | edge entries rear/front | front_congested | front_empty | rear_blocked | forced | forced rear/front | deferred (core) | peak Tctl |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const { name, out, gates, tctl } of cases) {
  const l = out.long;
  console.log(`| ${name.replace(".json", "")} | ${out.end_reason} | ${f(l.realtime_factor, 0)} | ${f(l.wall_s, 1)} | ${gates.L1.status} | ${gates.L2.status} | ${gates.L3.status} | ${gates.L5.valid} | ${l.materialized} | ${l.edge_entries.rear}/${l.edge_entries.front} | ${l.front_congested_ticks} | ${l.front_empty_ticks} | ${l.rear_blocked_ticks} | ${l.entry_unsafe_gap.forced} | ${forcedSplit(l)} | ${l.deferred_admissions} | ${tctl ?? "n/a"} |`);
}

console.log("\n## Validity ratio per scenario and demand");
console.log(`| scenario | demand | runs | valid | ${beforeDir ? beforeDir.map(([label]) => `valid before (${label}) | `).join("") : ""}front_congested (runs with >= 100 ticks) | rear_blocked >= 100 | forced >= 1 | forced entries rear/front (sum) | mean edge entries rear+front |`);
console.log(`| --- | --- | --- | --- | ${beforeDir ? beforeDir.map(() => "--- | ").join("") : ""}--- | --- | --- | --- | --- |`);
const groups = new Map();
for (const c of cases) { const key = c.name.replace(/-s\d+\.json$/, ""); groups.set(key, [...(groups.get(key) ?? []), c]); }
for (const [key, list] of groups) {
  const n = list.length, valid = list.filter(c => c.gates.L5.valid).length;
  const count = test => list.filter(c => test(c.out.long)).length;
  const edge = list.reduce((s, c) => s + c.out.long.edge_entries.rear + c.out.long.edge_entries.front, 0) / n;
  const [scenario, demand] = key.split("-");
  const beforeCells = beforeDir ? beforeDir.map(([, folder]) => { const row = list.map(c => validIn(folder, c.name)).filter(v => v !== null); return `${row.filter(Boolean).length}/${row.length} | `; }).join("") : "";
  const split = list.every(c => c.out.long.forced_by_edge) ? `${list.reduce((sum, c) => sum + c.out.long.forced_by_edge.rear, 0)}/${list.reduce((sum, c) => sum + c.out.long.forced_by_edge.front, 0)}` : "n/a";
  console.log(`| ${scenario} | ${demand} | ${n} | ${valid}/${n} | ${beforeCells}${count(l => l.front_congested_ticks >= 100)} | ${count(l => l.rear_blocked_ticks >= 100)} | ${count(l => l.entry_unsafe_gap.forced >= 1)} | ${split} | ${f(edge, 1)} |`);
}

const long500 = cases.find(c => c.name.startsWith("500km"));
if (long500) {
  const g = long500.gates.L4;
  console.log("\n## L4 (500 km)");
  console.log(JSON.stringify(g, null, 1));
  console.log("\n| km | live heap MiB | heapTotal MiB | Node RSS MiB | core VmHWM MiB | core VmRSS MiB |\n| --- | --- | --- | --- | --- | --- |");
  for (const row of long500.out.long.checkpoints) console.log(`| ${row.at_m / 1000} | ${f(row.heap_used_mib, 2)} | ${f(row.heap_total_mib, 1)} | ${f(row.node_rss_mib, 1)} | ${f(row.core_hwm_mib, 2)} | ${f(row.core_rss_mib, 2)} |`);
}
const l100 = cases.filter(c => c.name.startsWith("100km"));
if (l100.length) {
  console.log("\n## 100 km checkpoints (live heap / core VmHWM at 10, 50, 100 km)");
  for (const c of l100) {
    const at = m => c.out.long.checkpoints.find(row => row.at_m === m);
    console.log(`${c.name}: ${[10_000, 50_000, 100_000].map(m => `${m / 1000} km ${f(at(m)?.heap_used_mib, 2)} / ${f(at(m)?.core_hwm_mib, 2)}`).join("; ")}; Node maxRSS ${f(c.out.node_maxrss_mib, 0)} MiB`);
  }
}

const sens = ["500", "1000", "2000"];
console.log("\n## front_m sensitivity (10 km; 1,000 m is the matrix run)");
console.log("| demand | front_m | runs | valid | mean edge entries | mean front_empty_ticks | mean travel time s | mean cars materialised |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- |");
for (const demand of ["light", "heavy"]) for (const front of sens) {
  const list = [1, 2, 3].map(s => load(front === "1000" ? `10km-${demand}-s${s}.json` : `10km-${demand}-s${s}-front${front}.json`)).filter(Boolean);
  if (!list.length) continue;
  const mean = fn => list.reduce((s, o) => s + fn(o), 0) / list.length;
  const valid = list.filter(o => evaluateLongGates({ benchmark: { end_reason: o.end_reason }, long: o.long }).L5.valid).length;
  console.log(`| ${demand} | ${front} | ${list.length} | ${valid}/${list.length} | ${f(mean(o => o.long.edge_entries.rear + o.long.edge_entries.front), 1)} | ${f(mean(o => o.long.front_empty_ticks), 0)} | ${f(mean(o => o.travel_time_s), 1)} | ${f(mean(o => o.long.materialized), 1)} |`);
}

console.log("\n## Before W-10 (cars only, every ghost at the lane limit): edge entries and validity");
console.log("| scenario | demand | runs | valid | edge entries per run (rear/front) | end |");
console.log("| --- | --- | --- | --- | --- | --- |");
for (const scenario of ["10km", "100km"]) for (const demand of ["light", "heavy", "congested"]) {
  const list = [1, 2, 3].map(s => load(`${scenario}-${demand}-s${s}-w10off.json`)).filter(Boolean);
  if (!list.length) continue;
  const valid = list.filter(o => evaluateLongGates({ benchmark: { end_reason: o.end_reason }, long: o.long }).L5.valid).length;
  console.log(`| ${scenario} | ${demand} | ${list.length} | ${valid}/${list.length} | ${list.map(o => `${o.long.edge_entries.rear}/${o.long.edge_entries.front}`).join(", ")} | ${[...new Set(list.map(o => o.end_reason))].join(",")} |`);
}
