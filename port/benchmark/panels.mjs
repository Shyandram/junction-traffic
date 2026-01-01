// v0.5 Task 9 step 5: markdown panels of one or more suite-v2 runs (the baseline document's tables). Reads `<root>/<planner>/report.json` and the episode records beside it.
//   node port/benchmark/panels.mjs <root> [<root> ...]
// Several roots (for example the 38 non-long dev run and the long dev run) are merged per planner. There is no total score and no ranking: every cell is a panel of its own.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { PLANNERS } from "../bench-v1.mjs";

const FLAT = ["B-RULE", "B-CV", "B-CAP", "B-EVENT"].filter(name => Object.hasOwn(PLANNERS, name));
const SHORT = { goal_reached: "G", time_limit: "T", ego_blocked: "B", ego_collision: "C" };
const fmt = value => (Number.isFinite(value) ? String(Math.round(value * 100) / 100) : "-");

function* resultFiles(dir) {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* resultFiles(path); else if (name === "result.json") yield path;
  }
}

// planner -> { templates: Map(id -> row), longValid: Map(id -> { valid, n }), episodes, failed, endReasons, collisions, atFault, touches }
export function load(roots) {
  const out = new Map();
  for (const root of roots) for (const planner of FLAT) {
    const dir = join(resolve(root), planner);
    if (!existsSync(join(dir, "report.json"))) continue;
    const report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8"));
    const entry = out.get(planner) ?? { templates: new Map(), longValid: new Map(), episodes: 0, failed: 0, endReasons: {}, sums: { collisions: 0, at_fault_collisions: 0, tolerated_touches: 0 }, warnings: new Set(), reports: [] };
    entry.reports.push({ root: resolve(root), content_sha256: report.content_sha256, episodes: report.episodes });
    entry.episodes += report.episodes; entry.failed += report.failures.length;
    for (const warning of report.warnings) entry.warnings.add(warning);
    for (const row of report.templates) {
      entry.templates.set(row.scenario_id, row);
      for (const [reason, count] of Object.entries(row.end_reasons)) entry.endReasons[reason] = (entry.endReasons[reason] ?? 0) + count;
      for (const key of Object.keys(entry.sums)) entry.sums[key] += (row.metrics[key]?.mean ?? 0) * row.n_records;
    }
    if (existsSync(join(dir, "episodes"))) for (const file of resultFiles(join(dir, "episodes"))) {
      const record = JSON.parse(readFileSync(file, "utf8"));
      if (record.benchmark?.long) {
        const row = entry.longValid.get(record.benchmark.scenario_id) ?? { valid: 0, n: 0, forced: 0, conserved: 0 };
        row.n += 1; row.valid += record.benchmark.long.valid ? 1 : 0; row.conserved += record.benchmark.long.conserved ? 1 : 0; row.forced += record.benchmark.long.entry_unsafe_gap?.forced ?? 0;
        entry.longValid.set(record.benchmark.scenario_id, row);
      }
    }
    out.set(planner, entry);
  }
  return out;
}

const cell = (row, validity) => {
  if (!row) return "not run";
  const ends = Object.entries(row.end_reasons).map(([reason, count]) => `${count}${SHORT[reason] ?? reason}`).join(" ");
  const m = row.metrics;
  const base = `${ends}; coll ${fmt(m.collisions.mean)}, cr ${fmt(m.completion_ratio.mean)}, hb ${fmt(m.hard_brake_count.mean)}, thw ${fmt(m.min_thw_s.mean)}`;
  return validity ? `${base}; valid ${validity.valid}/${validity.n}` : base;
};

export function render(data) {
  const planners = FLAT.filter(name => data.has(name));
  const ids = [...new Set(planners.flatMap(name => [...data.get(name).templates.keys()]))];
  const group = id => (id.startsWith("long-freeway/") ? "long" : id.startsWith("v1/") ? "matrix" : /^freeway\/f\d/.test(id) ? "freeway" : "trip");
  const lines = ["### Per planner", "| planner | episodes | failed | end reasons | collisions (sum) | at-fault (sum) | tolerated touches (sum) |", "|---|---|---|---|---|---|---|"];
  for (const name of planners) {
    const d = data.get(name);
    lines.push(`| ${name} | ${d.episodes} | ${d.failed} | ${Object.entries(d.endReasons).sort(([a], [b]) => b.length - a.length || (a < b ? -1 : 1)).map(([reason, count]) => `${count}${SHORT[reason] ?? reason}`).join(" ")} | ${fmt(d.sums.collisions)} | ${fmt(d.sums.at_fault_collisions)} | ${fmt(d.sums.tolerated_touches)} |`);
  }
  for (const [title, key] of [["v0 trip templates", "trip"], ["freeway AV templates", "freeway"], ["matrix cells (one run each)", "matrix"], ["long-freeway templates (valid = the long record's `valid` flag, K-17 to K-19)", "long"]]) {
    const rows = ids.filter(id => group(id) === key);
    if (!rows.length) continue;
    lines.push("", `### ${title} (${rows.length})`, "per cell: end reasons (G goal, T time limit, B ego blocked, C ego collision); coll = mean collisions; cr = mean completion ratio; hb = mean hard brakes; thw = mean min time headway (s)", "",
      `| template | ${planners.join(" | ")} |`, `|---|${planners.map(() => "---").join("|")}|`);
    for (const id of rows) lines.push(`| ${id} | ${planners.map(name => cell(data.get(name).templates.get(id), key === "long" ? data.get(name).longValid.get(id) : null)).join(" | ")} |`);
  }
  lines.push("", "### Reports", ...planners.flatMap(name => data.get(name).reports.map(r => `- ${name}: ${r.episodes} episodes, content_sha256 ${r.content_sha256.slice(0, 8)} (${r.root})`)));
  const warnings = planners.flatMap(name => [...data.get(name).warnings].map(text => `- ${name}: ${text}`));
  lines.push("", "### Report warnings", warnings.length ? warnings.join("\n") : "none");
  return lines.join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const roots = process.argv.slice(2);
  if (!roots.length) { process.stderr.write("usage: node port/benchmark/panels.mjs <root> [<root> ...]\n"); process.exitCode = 2; } else console.log(render(load(roots)));
}
