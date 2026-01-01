// Mechanics bench runner (catalog entry "report-mech-bench"): runs physics/bench, prints the report as JSON and, with
// --result-json <path>, writes the pass/fail counts and the field-case values as a junction-result-v1 record.
// Exit code 1 only when a result differs from its lock (a known failure that still fails is not a difference).
//   JUNCTION_NATIVE_CORE=…/junction_core.node node physics/bench/run.mjs [--result-json PATH] [--reference PATH] [--key-cases]
// --reference writes the full report (every row with its status and detail) for the C++ port to compare against. It WRITES the file (it does
// not read it): never pass the committed reference-2026-12-05.json as the path; write to a scratch path and diff.
// --key-cases (v0.7 T8) adds a key_cases block (G9 key cases, physics/bench/key-cases.mjs) to the printed JSON and one summary line to stderr;
// without it nothing changes. The key cases never enter the --reference report. With --key-cases the exit code is also 1 when a key-case row is
// fail (v0.7 T9, K-269): fail and unavailable are counted apart, so an unavailable row never fails the run.
import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { resultJsonOption, writeResultJson } from "../../research/result-json.mjs";
import { runBench, summarize } from "./bench.mjs";

let keyExit; // set only with --key-cases
const { values } = parseArgs({ options: { ...resultJsonOption, reference: { type: "string" }, "key-cases": { type: "boolean" } } });
const report = runBench();
const summary = summarize(report);
const slug = label => label.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();
const field = Object.fromEntries(report.field.results.filter(row => row.value)
  .map(row => [slug(row.label), row.value]));
const failures = [...report.scripts.flatMap(script => script.results), ...report.field.results]
  .filter(row => row.status === "fail").map(row => ({ label: row.label, layer: row.layer, expect: row.expect, reason: row.reason }));
const out = { native_core: report.native_core, summary, failures,
  scripts: report.scripts.map(({ script, sha256_matches, exit_code, extra }) => ({ script, sha256_matches, exit_code, extra })), field };
if (values["key-cases"]) {
  const { keyCaseExitCode, runKeyCases, summarizeKeyCases } = await import("./key-cases.mjs");
  const rows = await runKeyCases();
  const counts = summarizeKeyCases(rows);
  keyExit = keyCaseExitCode(counts, summary.unexpected);
  out.key_cases = { counts, rows };
  console.error(`key cases: ${counts.pass} pass, ${counts.fail} fail, ${counts.skipped} skipped, ${counts.unavailable} unavailable`);
}
console.log(JSON.stringify(out, null, 1));
if (values.reference) await writeFile(values.reference, `${JSON.stringify(report, null, 1)}\n`);
const LOG_RMS = { loo_log_rms: "1", legacy_log_rms: "1", shipped_log_rms: "1" };
await writeResultJson(values["result-json"], { script: import.meta.url, parameters: {},
  report: () => ({ native_core: report.native_core, summary, field }),
  units: { checks: "count", passed: "count", failed: "count", no_data: "count", js_only: "count", native: "count",
    known_failures: "count", unexpected: "count", ...LOG_RMS } });
process.exitCode = keyExit ?? (summary.unexpected ? 1 : 0);
