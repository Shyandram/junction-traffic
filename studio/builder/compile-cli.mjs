// node studio/builder/compile-cli.mjs scenario.json --out DIR [--run REPLAY.jsonl]
// Compiles a user scenario file into a C++ core package under DIR and prints the validation report as JSON. Exit code 1 when the
// scenario is blocked (nothing is written) or the core refuses the package (--run), never a silent fallback to another engine.
// --run uses $JUNCTION_CORE_CLI, through $JUNCTION_LAB_WRAPPER (e.g. a temperature guard) when that is set.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { compileScenario, writePackage } from "./compile.mjs";
import { runCore } from "./run-core.mjs";

export async function main(argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { out: { type: "string" }, run: { type: "string" } } });
  if (positionals.length !== 1 || !values.out) throw new Error("usage: compile-cli.mjs scenario.json --out DIR [--run REPLAY.jsonl]");
  const result = compileScenario(JSON.parse(readFileSync(positionals[0], "utf8")));
  const summary = { ok: result.ok, report: result.report, package_sha256: result.package_sha256, scenario_sha256: result.scenario_sha256, hashes: result.hashes };
  if (!result.ok) { console.log(JSON.stringify(summary, null, 2)); return 1; }
  const directory = writePackage(values.out, result.files);
  summary.package_dir = directory;
  if (values.run) {
    const run = await runCore({ packageDir: directory, replayPath: values.run });
    summary.run = run;
    if (!run.ok) { console.log(JSON.stringify(summary, null, 2)); return 1; }
  }
  console.log(JSON.stringify(summary, null, 2));
  return 0;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => { console.error(error.message); process.exitCode = 2; });
}
