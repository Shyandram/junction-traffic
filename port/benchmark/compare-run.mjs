// v0.5 Task 9: compare two planners' runs of suite-v2 from their output directories (what run.mjs wrote), with compareReports.
//   node port/benchmark/compare-run.mjs --a B-RULE --b B-CAP --roots <dir>[,<dir>] --out <compare.json> [--doctor-suite-version <value>]
// `--roots` are run.mjs `--out` directories (`<root>/<planner>/report.json` and `<root>/<planner>/episodes/**/result.json`); several are merged per planner. `--doctor-suite-version` rewrites
// benchmark.suite_version of side B's records in memory (a deliberate refusal demonstration; nothing is written back).
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { buildV1Report } from "../report.mjs";
import { compareReports } from "./compare.mjs";

function* resultFiles(dir) {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* resultFiles(path); else if (name === "result.json") yield path;
  }
}

export const loadSide = (roots, planner, { suiteVersion = null } = {}) => {
  const records = roots.flatMap(root => [...resultFiles(join(resolve(root), planner, "episodes"))].map(file => JSON.parse(readFileSync(file, "utf8"))))
    .map(record => (suiteVersion ? { ...record, benchmark: { ...record.benchmark, suite_version: suiteVersion } } : record));
  return { records, report: buildV1Report(records, { perTemplateSuite: true }) };
};

function main(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) options[argv[i].replace(/^--/, "")] = argv[i + 1];
  if (!options.a || !options.b || !options.roots || !options.out) { process.stderr.write("usage: node port/benchmark/compare-run.mjs --a P --b P --roots dir[,dir] --out file [--doctor-suite-version v]\n"); return 2; }
  const roots = options.roots.split(",");
  const out = compareReports(loadSide(roots, options.a), loadSide(roots, options.b, { suiteVersion: options["doctor-suite-version"] ?? null }), { baseline: "A" });
  writeFileSync(resolve(options.out), `${JSON.stringify(out, null, 2)}\n`);
  process.stdout.write(`${options.a} vs ${options.b}: ${out.refused ? `refused on ${out.refused.axis}` : `${out.templates.length} templates, ${out.templates.filter(t => t.n_pairs > 0).length} with pairs`}\n`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
