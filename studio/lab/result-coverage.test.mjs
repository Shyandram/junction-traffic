// Goal G2: every core case the experiment runner can launch writes a junction-result-v1 file with units.
// Each runnable catalog entry is run with its default options, and again once for every other enum value and every
// flag of each of its options (that option alone set), the way the runner launches it (packages export to a scratch
// directory; stream stdout is discarded). Every run must exit 0 and its --result-json file must pass validateResult.
// Every metric needs a unit from research/result-json.mjs KNOWN_UNITS ("1" marks dimensionless, "count" a number of
// things, "tick" a step index); a null is allowed only for the key names listed for that script in
// research/result-json-null-units.json, the checked-in list of units the code does not establish. A listed key that no
// longer comes out null in any run must be removed from the list.
//   RESULT_SWEEP=id,id node --test studio/lab/result-coverage.test.mjs   runs only those entries
//   (the entries that read held-out recordings run only this way)
//   RESULT_NULLS_OUT=path ...   also writes the null-unit keys seen, per script (to regenerate the list after review)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { KNOWN_UNITS } from "../../research/result-json.mjs";
import { CORE_CATALOG } from "../catalog.mjs";
import { ROOT, buildArgs, withArgs } from "../core-args.mjs";
import { RESULT_SCHEMA, validateResult } from "./result.mjs";
import { coreTarget } from "./targets.mjs";

const NULL_UNITS = JSON.parse(await readFile(join(ROOT, "research", "result-json-null-units.json"), "utf8"));
const only = process.env.RESULT_SWEEP?.split(",").filter(Boolean);
// These read detector recordings kept back for a final check. A sweep of everything must not open them: they run only when named.
const HELD_OUT = /research\/ankeng-vd-cli\.mjs$/;
const runnable = CORE_CATALOG.filter(entry => coreTarget(entry) && (only ? only.includes(entry.id) : !HELD_OUT.test(entry.script)));
const PER_RUN_MS = 300_000;

// Defaults first, then each option's other values one at a time: the cases a one-factor design can launch.
const variants = entry => [{}, ...entry.options.flatMap(option => {
  const values = option.type === "enum" ? option.values : option.type === "flag" ? [true] : [];
  // An option that only applies with another value set (`requires`, e.g. the marking demo's Lanelet2-only flag) is run
  // with that value.
  return values.filter(value => value !== option.default).map(value => ({ ...option.requires, [option.key]: value }));
})];
const jobs = runnable.flatMap(entry => variants(entry).map(params => ({ entry, params })));
const label = ({ entry, params }) => [entry.id, ...Object.entries(params).map(([key, value]) => `${key}=${value}`)].join(" ");

// The last key of a metric name: identity ("key=value") and index ("[i]") segments are labels, not keys.
const leafKey = name => name.split(".").filter(segment => !segment.includes("=")).at(-1)?.replace(/(\[\d+\])+$/, "") ?? name;

function run(argv) {
  return new Promise(resolveRun => {
    const child = spawn(process.execPath, argv, { cwd: ROOT, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-2000); });
    const timer = setTimeout(() => child.kill("SIGKILL"), PER_RUN_MS);
    child.on("close", code => { clearTimeout(timer); resolveRun({ code, stderr }); });
  });
}

test("every runnable core entry declares the result schema", () => {
  const missing = runnable.filter(entry => entry.resultSchema !== RESULT_SCHEMA).map(entry => entry.id);
  assert.deepEqual(missing, []);
});

test("every runnable core entry and option value writes a valid result file whose metrics carry units", { timeout: 3_600_000 }, async t => {
  const scratch = await mkdtemp(join(tmpdir(), "result-coverage-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const problems = [];
  const nullSeen = new Map();
  const queue = [...jobs];
  let index = 0;
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const { entry, params } = job;
      const id = label(job);
      const dir = join(scratch, String(index++));
      const resultPath = join(dir, "result.json");
      // As the runner does: the run directory exists, the export directory inside it is new.
      await mkdir(dir, { recursive: true });
      let args = await buildArgs(entry, params);
      if (entry.kind === "package") args = withArgs(args, [entry.exportFlag ?? "--export", join(dir, "export")]);
      args = withArgs(args, ["--result-json", resultPath]);
      const { code, stderr } = await run([entry.script, ...args]);
      if (code !== 0) { problems.push(`${id}: exit ${code}: ${stderr.trim().split("\n").at(-1)}`); continue; }
      let record;
      try { record = JSON.parse(await readFile(resultPath, "utf8")); } catch (error) {
        problems.push(`${id}: no result file (${error.message})`);
        continue;
      }
      const errors = validateResult(record);
      if (errors.length) problems.push(`${id}: ${errors.join("; ")}`);
      if (!Array.isArray(record.metrics) || record.metrics.length === 0) problems.push(`${id}: no metrics`);
      const allowed = new Set(NULL_UNITS[entry.script] ?? []);
      const seen = nullSeen.get(entry.script) ?? new Set();
      nullSeen.set(entry.script, seen);
      const unlisted = new Set();
      for (const metric of record.metrics ?? []) {
        if (metric.source !== "result-json") problems.push(`${id}: ${metric.name} source ${metric.source}`);
        if (typeof metric.unit === "string" && KNOWN_UNITS.has(metric.unit)) continue;
        if (metric.unit !== null) { problems.push(`${id}: ${metric.name} has unit ${JSON.stringify(metric.unit)}`); continue; }
        const key = leafKey(metric.name);
        seen.add(key);
        if (!allowed.has(key)) unlisted.add(key);
      }
      if (unlisted.size) problems.push(`${id}: null units not listed for ${entry.script}: ${[...unlisted].sort().join(" ")}`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(8, Math.floor(cpus().length / 2))) }, worker));
  assert.ok(jobs.length > runnable.length, "no option variants to run");
  if (process.env.RESULT_NULLS_OUT) {
    const seen = [...nullSeen].filter(([, keys]) => keys.size).sort(([a], [b]) => (a < b ? -1 : 1));
    await writeFile(process.env.RESULT_NULLS_OUT, `${JSON.stringify(Object.fromEntries(seen.map(([script, keys]) => [script, [...keys].sort()])), null, 2)}\n`);
  }
  // Only when every entry ran: a partial sweep cannot tell a stale listing from an entry that was skipped.
  if (!only) {
    for (const [script, keys] of Object.entries(NULL_UNITS).filter(([script]) => !HELD_OUT.test(script))) {
      const stale = keys.filter(key => !nullSeen.get(script)?.has(key));
      if (stale.length) problems.push(`${script}: listed null units no longer null: ${stale.join(" ")}`);
    }
  }
  assert.deepEqual(problems, []);
});
