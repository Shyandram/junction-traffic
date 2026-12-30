#!/usr/bin/env node
// The native suite gate. Runs every *.test.mjs that git tracks against built C++ core binaries and compares the failures, skips
// and todos with scripts/suite-baseline.json. It does not judge the known items: a run that matches the baseline still has them.
//
//   JUNCTION_CORE_CLI=<build>/junction_core_cli JUNCTION_NATIVE_CORE=<build>/junction_core.node \
//     node scripts/run-suite.mjs [--out DIR] [--concurrency N] [--baseline FILE] [--root DIR] [file.test.mjs ...]
//
// Build both binaries from the commit under test first: their hashes are recorded, their origin cannot be checked here.
// Naming files gives a partial run (only their baseline entries are checked). Exit 0 matches the baseline, 1 does not, 2 cannot run.
//
// Not zero: an unlisted failure, skip or todo; a listed item in another state; a listed failure or skip that now passes
// (categories environment and flaky are only printed); a listed item that did not appear; or a process error. A process error
// is: no test registered, or a report that did not reach its end (a crash or process.exit, however many failures had been
// reported); an exit code other than 0, or other than 1 beside a reported failure; an error raised after its test had ended.
//
// Matching is by file, name and status only: a listed failure that now fails for another reason still counts as known, and a
// listed todo matches whether or not its body passes. There is no time limit: a test that never settles hangs the run. One case
// is not seen: a top-level await that never settles in a file that already has a failed test exits 1 like any failure, and the
// tests registered after the await never exist (with no failure it exits 13 and is a process error).
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const BASELINE_SCHEMA = "junction-suite-baseline-v1";
export const CATEGORIES = ["environment", "flaky", "frozen-js", "threshold-abolished", "cpp-defect", "untriaged"];
const TOLERATED = ["environment", "flaky"];
const STATUSES = ["fail", "skip", "todo"];
const BINARIES = ["JUNCTION_CORE_CLI", "JUNCTION_NATIVE_CORE"];
const HERE = fileURLToPath(new URL(".", import.meta.url));

const setup = message => Object.assign(new Error(message), { setup: true });
const text = value => typeof value === "string" && value.length > 0;
const key = row => `${row.file}\0${row.name}`;

export function loadBaseline(path) {
  const doc = JSON.parse(readFileSync(path, "utf8"));
  if (doc.schema !== BASELINE_SCHEMA || !Array.isArray(doc.exclude) || !Array.isArray(doc.entries)) throw setup(`${path}: not a ${BASELINE_SCHEMA} file`);
  for (const row of doc.exclude) if (!text(row.file) || !text(row.reason)) throw setup(`${path}: an exclusion needs file and reason (${row.file})`);
  const seen = new Set();
  for (const row of doc.entries) {
    const where = `${path}: ${row.file} :: ${row.name}`;
    if (!text(row.file) || !text(row.name) || !text(row.source)) throw setup(`${where}: an entry needs file, name and source`);
    if (!STATUSES.includes(row.status)) throw setup(`${where}: unknown status ${row.status}`);
    if (!CATEGORIES.includes(row.category)) throw setup(`${where}: unknown category ${row.category}`);
    if (seen.has(key(row))) throw setup(`${where}: listed twice`);
    seen.add(key(row));
  }
  return doc;
}

/** Path and SHA-256 of both core binaries; throws when a variable is unset or does not name a usable file. */
function coreBinaries(env) {
  return Object.fromEntries(BINARIES.map(variable => {
    if (!env[variable]) throw setup(`${variable} is not set`);
    const path = resolve(env[variable]);
    try {
      if (!statSync(path).isFile()) throw new Error("not a file");
      if (variable === "JUNCTION_CORE_CLI") accessSync(path, constants.X_OK);
    } catch (error) {
      throw setup(`${variable}=${path}: ${error.message}`);
    }
    return [variable, { path, sha256: createHash("sha256").update(readFileSync(path)).digest("hex") }];
  }));
}

/**
 * The reporter events of one test file → [{ name, status }]. A name is the path of test names ("suite > test"), with " #2" and so
 * on for repeats; "(file)" stands for the file itself (load error, crashed process). A parent that failed only because a subtest
 * did has status "aggregate".
 */
export function resultsFromEvents(events, fileNames) {
  const stack = [];
  const count = new Map();
  const results = [];
  for (const event of events) {
    if (event.type === "start") { stack.length = event.nesting; stack[event.nesting] = event.name; continue; }
    if (event.type !== "pass" && event.type !== "fail") continue;
    let name = event.nesting === 0 && fileNames.includes(event.name) ? "(file)" : [...stack.slice(0, event.nesting), event.name].join(" > ");
    count.set(name, (count.get(name) ?? 0) + 1);
    if (count.get(name) > 1) name = `${name} #${count.get(name)}`;
    const status = event.skip !== undefined ? "skip" : event.todo !== undefined ? "todo" : event.type === "pass" ? "pass"
      : event.failureType === "subtestsFailed" ? "aggregate" : "fail";
    results.push({ name, status });
  }
  return results;
}

/** Compare the results of `files` with the baseline entries. `full` also reports entries of files that were not run at all. */
export function compare(results, entries, files, full) {
  const listed = new Map(entries.map(row => [key(row), row]));
  const seen = new Set();
  const out = { known: { fail: 0, skip: 0, todo: 0 }, new: [], changed: [], now_passing: [], tolerated: [], missing: [] };
  for (const result of results) {
    const entry = listed.get(key(result));
    seen.add(key(result));
    const counted = STATUSES.includes(result.status);
    if (!entry) { if (counted) out.new.push(result); continue; }
    if (result.status === entry.status) out.known[entry.status] += 1;
    else if (result.status !== "pass") out.changed.push({ ...result, listed: entry.status });
    else (TOLERATED.includes(entry.category) ? out.tolerated : out.now_passing).push({ ...entry });
  }
  const run = new Set(files);
  out.missing = entries.filter(row => (full || run.has(row.file)) && !seen.has(key(row)));
  return out;
}

/**
 * One process per file, so that every result belongs to the file that ran it (helper modules define tests too). It is `node file`,
 * not `node --test file`: under --test a process that dies after reporting one failure looks like a file that ran to its end, and
 * the tests it never reached vanish.
 */
function runFile(file, index, { root, out, env }) {
  const events = join(out, "events", `${index}.jsonl`);
  const tap = join(out, "tap", `${index}.tap`);
  const args = ["--test-reporter=tap", `--test-reporter-destination=${tap}`,
    `--test-reporter=${pathToFileURL(join(HERE, "suite-reporter.mjs")).href}`, `--test-reporter-destination=${events}`, file];
  return new Promise(done => {
    let stderr = "";
    const child = spawn(process.execPath, args, { cwd: root, env, stdio: ["ignore", "ignore", "pipe"] });
    child.stderr.on("data", chunk => { stderr = `${stderr}${chunk}`.slice(-4000); });
    child.on("error", error => done({ file, error: error.message }));
    child.on("close", (code, signal) => {
      let lines = [];
      try { lines = readFileSync(events, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)); } catch (error) { stderr += `\n${error.message}`; }
      const results = resultsFromEvents(lines, [file, join(root, file)]).map(row => ({ file, ...row }));
      // Exit code 1 is explained only by a reported failure (a todo failure or a skip does not explain it); no other code is.
      const failed = results.some(row => row.status === "fail" || row.status === "aggregate");
      const late = lines.find(row => row.type === "late");
      const problem = signal ? `killed by ${signal}` : lines.at(-1)?.type !== "end" ? `incomplete report (exit ${code})`
        : late ? late.message : code !== 0 && !(code === 1 && failed) ? `exit ${code}${failed ? "" : " with no failed test"}` : null;
      done({ file, results, error: problem && `${problem}: ${stderr.trim()}` });
    });
  });
}

async function runPool(files, concurrency, run) {
  const done = new Array(files.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, async () => {
    while (next < files.length) { const index = next++; done[index] = await run(files[index], index); }
  }));
  return done;
}

function options(argv) {
  const out = { root: resolve(HERE, ".."), baseline: null, out: null, concurrency: 8, files: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i].startsWith("--") ? argv[i].slice(2) : null;
    if (name === null) { out.files.push(argv[i]); continue; }
    if (!["root", "baseline", "out", "concurrency"].includes(name) || argv[i + 1] === undefined) throw setup(`unknown or incomplete option ${argv[i]}`);
    out[name] = argv[++i];
  }
  out.concurrency = Number(out.concurrency);
  if (!Number.isInteger(out.concurrency) || out.concurrency < 1) throw setup("--concurrency must be a positive integer");
  out.root = resolve(out.root);
  out.baseline = resolve(out.baseline ?? join(out.root, "scripts/suite-baseline.json"));
  return out;
}

const line = row => `  ${row.file} :: ${row.name} [${row.listed ? `listed ${row.listed}, now ${row.status}` : row.status}]`;

export async function main(argv, env = process.env) {
  const opts = options(argv);
  const binaries = coreBinaries(env);
  const baseline = loadBaseline(opts.baseline);
  const git = (...args) => execFileSync("git", args, { cwd: opts.root, encoding: "utf8", maxBuffer: 1 << 26 });
  const tracked = git("ls-files", "-z", "--", "*.test.mjs").split("\0").filter(Boolean).sort();
  const excluded = new Set(baseline.exclude.map(row => row.file));
  for (const file of excluded) if (!tracked.includes(file)) throw setup(`excluded file ${file} is not a test file in git`);
  const all = tracked.filter(file => !excluded.has(file));
  for (const file of opts.files) if (!all.includes(file)) throw setup(`${file} is not a test file in git, or is excluded`);
  const files = opts.files.length ? all.filter(file => opts.files.includes(file)) : all;
  if (!files.length) throw setup("no test files");

  const out = resolve(opts.out ?? mkdtempSync(join(tmpdir(), "junction-suite-")));
  for (const dir of ["events", "tap"]) mkdirSync(join(out, dir), { recursive: true });
  const manifest = {
    commit: git("rev-parse", "HEAD").trim(), dirty_files: git("status", "--porcelain").split("\n").filter(Boolean).length,
    node: process.version, binaries, behaviour_legacy: env.JUNCTION_BEHAVIOUR_LEGACY ?? null,
    partial: files.length !== all.length, excluded: baseline.exclude, files,
  };
  const save = extra => writeFileSync(join(out, "report.json"), `${JSON.stringify({ ...manifest, ...extra }, null, 2)}\n`);
  save({ finished: false }); // a killed run still says what it was running
  console.log(`suite: ${files.length} files at ${manifest.commit} (${manifest.dirty_files} dirty), output ${out}`);
  for (const [variable, { path, sha256 }] of Object.entries(binaries)) console.log(`  ${variable} ${sha256} ${path}`);

  const childEnv = { ...env };
  for (const [variable, { path }] of Object.entries(binaries)) childEnv[variable] = path;
  delete childEnv.NODE_TEST_CONTEXT; // inherited from a parent `node --test`, it would turn the file runs into its subtests
  let finished = 0;
  const runs = await runPool(files, opts.concurrency, async (file, index) => {
    const result = await runFile(file, index, { root: opts.root, out, env: childEnv });
    console.log(`[${++finished}/${files.length}] ${file}`);
    return result;
  });

  const results = runs.flatMap(run => run.results ?? []);
  const verdict = compare(results, baseline.entries, files, !manifest.partial);
  const errors = runs.filter(run => run.error).map(run => ({ file: run.file, error: run.error }));
  const bad = [["unlisted", verdict.new], ["in another state than listed", verdict.changed], ["listed but now passing", verdict.now_passing],
    ["listed but not found", verdict.missing.map(row => ({ ...row, listed: undefined }))]];
  const matches = !errors.length && bad.every(([, rows]) => !rows.length);
  save({ finished: true, matches_baseline: matches, tests: results.length, errors, ...verdict });

  if (verdict.tolerated.length) console.log(`environment or flaky items that passed this time (${verdict.tolerated.length}):\n${verdict.tolerated.map(line).join("\n")}`);
  for (const [label, rows] of bad) if (rows.length) console.log(`${label} (${rows.length}):\n${rows.map(line).join("\n")}`);
  for (const { file, error } of errors) console.log(`process error in ${file}: ${error}`);
  const { fail, skip, todo } = verdict.known;
  const scope = manifest.partial ? ` (partial run, ${files.length} of ${all.length} files)` : "";
  console.log(matches ? `matches baseline: ${fail} known failures, ${skip} skips, ${todo} todo${scope}` : `DOES NOT MATCH the baseline${scope}`);
  return matches ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    if (!error.setup) throw error;
    console.error(`suite cannot run: ${error.message}`);
    process.exitCode = 2;
  }
}
