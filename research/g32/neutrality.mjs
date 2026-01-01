// G32 phase A neutrality gate: proves phase A changed no simulator behaviour.
//   digests   : sha256 of canonical JSON for fixed corridor and vehicle-dynamics runs (record / compare)
//   pathGuard : only additions under the G32 prefixes (and anything under docs/) are allowed
//   suite     : per-file `node --test` TAP runs; tapdiff compares two TAP sets
//   g15hash   : byte hash of every tracked research/fixtures/g15 file
//   lockorder : git-history check that each lock was last changed before its first governed output
//   frozen    : lock B files unchanged since a given commit
// CLI: node research/g32/neutrality.mjs <record|compare|paths|suite|tapdiff|g15hash|lockorder|frozen> ...
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, globSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { canonicalJson } from "../../studio/lab/provenance.mjs";
// The corridor demos and the physics modules are imported lazily inside digestAll, so the git-only commands
// (paths, lockorder, tapdiff, frozen) still work when the native core lacks an export.

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

// ---------------------------------------------------------------- digests

export const digestOf = (value) => sha256(canonicalJson(value) ?? "null");

const DT = 0.005;
const state = (car) => [car.x, car.y, car.yaw, car.vx, car.vy, car.r];

// physics/check.mjs brake("dry", 100 km/h) with the per-step state recorded.
function brakeTrace({ VehicleBody, vehicleSpec, tyreFriction }) {
  const car = new VehicleBody(vehicleSpec("car"), { speed: 100 / 3.6 });
  car.setControl({ ax: -12, steer: 0 });
  const states = [];
  let distance = 0, t = 0;
  while (car.u > 0.05 && t < 30) {
    const before = car.x;
    car.step(DT, { mu: tyreFriction("dry", car.speed, { waterFilmMm: 0 }), abs: true });
    distance += car.x - before;
    t += DT;
    states.push(state(car));
  }
  return { distance, t, states };
}

// physics/check.mjs step steer at 80 km/h with the per-step state recorded.
function stepSteerTrace({ VehicleBody, vehicleSpec, tyreFriction }) {
  const car = new VehicleBody(vehicleSpec("car"), { speed: 80 / 3.6 });
  car.setControl({ ax: 0, steer: 0.02 });
  const states = [];
  for (let t = 0; t < 4; t += DT) {
    car.step(DT, { mu: tyreFriction("dry", car.speed) });
    states.push(state(car));
  }
  return states;
}

// physics/faults-check.mjs item 1: front-left tyre deflation at 0.5 s, cruise then brake from 1.5 s (same driver input).
function tyreDeflationTrace({ VehicleBody, vehicleSpec, tyreFriction }) {
  const car = new VehicleBody(vehicleSpec("car"), { speed: 100 / 3.6 });
  car.setFaults([{ id: "ego:wheel-front-left:tyre", kind: "tyre_deflation", component_id: "wheel-front-left", residual_pressure: 0, start_s: 0.5, onset_s: 0.5 }]);
  const states = [];
  for (let t = 0; t < 12; t += DT) {
    const control = t < 1.5 ? { ax: 0, steer: 0 } : { ax: -12, steer: 0, brakeStart: true };
    car.setControl(control);
    car.step(DT, { mu: tyreFriction("dry", car.speed) });
    if (car.faults) car.faults.update(car.time, "ego");
    states.push(state(car));
    if (t >= 1.5 && car.speed < 0.05) break;
  }
  return states;
}

export async function digestAll() {
  const [{ compareEgoBraking }, { compareMovingCrash }, { runPileup }, { createPileupResponseReplay }, vehicle, weather] = await Promise.all([
    import("../corridor-ego-braking-demo.mjs"), import("../corridor-moving-crash-demo.mjs"), import("../corridor-pileup-demo.mjs"),
    import("../corridor-pileup-response.mjs"), import("../../physics/vehicle.js"), import("../../physics/weather.js")]);
  const phys = { VehicleBody: vehicle.VehicleBody, vehicleSpec: vehicle.vehicleSpec, tyreFriction: weather.tyreFriction };
  return {
    "corridor.ego-braking": digestOf(compareEgoBraking()),
    "corridor.moving-crash": digestOf(compareMovingCrash()),
    "corridor.pileup-2": digestOf(runPileup(2)),
    "corridor.pileup-response-2-blocked-access": digestOf(createPileupResponseReplay(2, "blocked-access").result),
    "physics.brake-100-dry": digestOf(brakeTrace(phys)),
    "physics.step-steer-80": digestOf(stepSteerTrace(phys)),
    "physics.tyre-deflation-front-left": digestOf(tyreDeflationTrace(phys)),
  };
}

// native mode must really run the native core (activate.sh sets JUNCTION_NATIVE_CORE); js mode must not.
export function assertMode(mode) {
  if (mode !== "js" && mode !== "native") throw new Error("--mode must be js or native");
  const set = Boolean(process.env.JUNCTION_NATIVE_CORE);
  if (mode === "native" && !set) throw new Error("mode native needs JUNCTION_NATIVE_CORE set (source .junction-env/activate.sh)");
  if (mode === "js" && set) throw new Error("mode js needs JUNCTION_NATIVE_CORE unset (run with env -u JUNCTION_NATIVE_CORE)");
}
const envMode = () => (process.env.JUNCTION_NATIVE_CORE ? "native" : "js");

export async function recordDigests({ out, mode = envMode() }) {
  assertMode(mode);
  const digests = await digestAll();
  writeFileSync(out, `${JSON.stringify({ mode, digests }, null, 2)}\n`);
  return { mode, count: Object.keys(digests).length };
}

export async function compareDigests({ base: basePath, mode = envMode() }) {
  assertMode(mode);
  const file = JSON.parse(readFileSync(basePath, "utf8"));
  if (!file.mode || !file.digests) throw new Error(`${basePath} is not a mode-tagged base file (re-record it)`);
  if (file.mode !== mode) throw new Error(`mode mismatch: base was recorded in ${file.mode} mode, comparing in ${mode} mode`);
  const now = await digestAll();
  const bad = [...new Set([...Object.keys(file.digests), ...Object.keys(now)])].filter((k) => file.digests[k] !== now[k]).sort();
  return { bad, total: Object.keys(now).length };
}

// ---------------------------------------------------------------- git helpers

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 });
const lines = (text) => text.split("\n").filter(Boolean);

// ---------------------------------------------------------------- path guard

const ADD_ALLOWED = [/^research\/g32\//, /^research\/g32-[^/]*$/, /^research\/fixtures\/g32\//, /^physics\/g32-[^/]*$/];

export function pathGuard({ base, cwd = REPO_ROOT }) {
  const violations = [];
  const tokens = git(cwd, "diff", "--name-status", "-z", "--no-renames", base).split("\0");
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const status = tokens[i], path = tokens[i + 1];
    if (path.startsWith("docs/")) continue;
    if (status === "A" && ADD_ALLOWED.some((re) => re.test(path))) continue;
    violations.push(path);
  }
  for (const path of git(cwd, "ls-files", "--others", "--exclude-standard", "-z").split("\0").filter(Boolean)) {
    if (path.startsWith("docs/")) continue;
    if (ADD_ALLOWED.some((re) => re.test(path))) continue;
    violations.push(path);
  }
  const unique = [...new Set(violations)].sort();
  return { ok: unique.length === 0, violations: unique };
}

// ---------------------------------------------------------------- TAP parsing and diff

const RESULT = /^(\s*)(not ok|ok) \d+(?: - (.*))?$/;
const SUBTEST = /^(\s*)# Subtest: (.*)$/;
const unescape = (text) => text.replace(/\\#/g, "#").replace(/\\\\/g, "\\");

export function parseTap(text, fileKey) {
  const names = [];
  const seen = new Map();
  const out = [];
  let inYaml = false, yamlIndent = 0;
  for (const raw of text.split(/\r?\n/)) {
    if (inYaml) {
      if (/^\s*\.\.\.\s*$/.test(raw) && raw.search(/\S/) === yamlIndent) inYaml = false;
      continue;
    }
    if (/^\s*---\s*$/.test(raw)) { inYaml = true; yamlIndent = raw.search(/\S/); continue; }
    const sub = SUBTEST.exec(raw);
    if (sub) {
      const level = Math.floor(sub[1].length / 4);
      names.length = level;
      names[level] = unescape(sub[2]);
      continue;
    }
    const res = RESULT.exec(raw);
    if (!res) continue;
    const level = Math.floor(res[1].length / 4);
    let description = res[3] ?? "";
    let status = res[2] === "ok" ? "ok" : "not ok";
    const directive = /^(.*?)\s+#\s*(SKIP|TODO)\b.*$/i.exec(description);
    if (directive) {
      description = directive[1];
      status = directive[2].toUpperCase() === "SKIP" ? "skip" : status === "not ok" ? "ok" : status;
    }
    const ancestors = names.slice(0, level).filter((n) => n !== undefined);
    let key = [...ancestors, unescape(description)].join(" > ");
    if (fileKey !== undefined) key = `${fileKey}::${key}`;
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    const entry = { key: count === 1 ? key : `${key}#${count}`, status };
    if (count > 1) Object.defineProperty(entry, "generated", { value: true }); // non-enumerable: marks a suffix we added
    out.push(entry);
    names.length = level;
  }
  return out;
}

export function tapDiff(base, next) {
  const before = new Map(base.map((t) => [t.key, t.status]));
  const after = new Map(next.map((t) => [t.key, t.status]));
  const generatedKeys = new Set(next.filter((t) => t.generated).map((t) => t.key));
  const r = { changed: [], improved: [], new_failures: [], missing: [], duplicates_new: [], added: 0 };
  for (const [key, status] of after) {
    if (!before.has(key)) {
      r.added++;
      if (generatedKeys.has(key)) r.duplicates_new.push(key);
      if (status === "not ok") r.new_failures.push(key);
      continue;
    }
    const was = before.get(key);
    if ((was === "ok" && (status === "not ok" || status === "skip")) || (was === "not ok" && status === "skip")) r.changed.push(key);
    if (was === "not ok" && status === "ok") r.improved.push(key);
    if (status === "not ok" && was !== "not ok") r.new_failures.push(key);
  }
  for (const key of before.keys()) if (!after.has(key)) r.missing.push(key);
  return r;
}

export const tapDiffFails = (r) => r.changed.length + r.new_failures.length + r.missing.length + r.duplicates_new.length > 0;

// ---------------------------------------------------------------- suite

export const SUITE_GLOBS = ["library/*.test.mjs", "library/behaviour/*.test.mjs", "physics/*.test.mjs", "studio/*.test.mjs", "studio/lab/*.test.mjs", "studio/sandbox/*.test.mjs",
  "studio/js/render/*.test.mjs", "studio/js/ui/*.test.mjs", "research/*.test.mjs", "cosim/boundary-transport.test.mjs", "port/*.test.mjs", "port/*/*.test.mjs",
  "parity/*.test.mjs", "scripts/static-export.test.mjs"];

export const tapFileName = (path) => `${path.replaceAll("/", "__")}.tap`;

export function suiteFiles(cwd = REPO_ROOT) {
  return [...new Set(globSync(SUITE_GLOBS, { cwd }))].sort();
}

function runOne(file, mode, outDir, cwd) {
  return new Promise((done) => {
    const env = { ...process.env };
    if (mode === "js") delete env.JUNCTION_NATIVE_CORE;
    const child = spawn(process.execPath, ["--test", "--test-reporter=tap", file], { cwd, env, stdio: ["ignore", "pipe", "ignore"] });
    const chunks = [];
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      writeFileSync(join(outDir, tapFileName(file)), Buffer.concat(chunks));
      done({ file, code });
    };
    child.on("error", () => finish(-1)); // spawn failure: empty TAP, counted as a nonzero file
    child.stdout.on("data", (c) => chunks.push(c));
    const timer = setTimeout(() => child.kill("SIGKILL"), 30 * 60 * 1000);
    child.on("close", (code) => finish(code ?? -1));
  });
}

// Serial by default (Ruling G32A-2, deviating from the plan's 8): the machine has a CPU cooling fault and powers off
// under load, so the user limits it to one core. Raise --concurrency only on a healthy machine. Run it as `flock <suite.lock> nice -n 19 node research/g32/neutrality.mjs suite ...`.
export async function runSuite({ mode, out, cwd = REPO_ROOT, concurrency = 1 }) {
  assertMode(mode);
  mkdirSync(out, { recursive: true });
  const files = suiteFiles(cwd);
  const results = [];
  let next = 0;
  const worker = async () => { while (next < files.length) results.push(await runOne(files[next++], mode, out, cwd)); };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return { files: files.length, nonzero: results.filter((r) => r.code !== 0).map((r) => r.file).sort() };
}

export function summariseTap(tests) {
  const count = (s) => tests.filter((t) => t.status === s).length;
  return { total: tests.length, pass: count("ok"), fail: count("not ok"), skipped: count("skip") };
}

// A path is a TAP directory (per-file mode) or one TAP file (flat mode).
export function loadTap(path) {
  if (statSync(path).isDirectory()) {
    return readdirSync(path).filter((f) => f.endsWith(".tap")).sort().flatMap((f) => parseTap(readFileSync(join(path, f), "utf8"), f.slice(0, -4)));
  }
  return parseTap(readFileSync(path, "utf8"));
}

// ---------------------------------------------------------------- g15 hash

export function g15Hash(cwd = REPO_ROOT) {
  const files = lines(git(cwd, "ls-files", "research/fixtures/g15")).sort();
  const manifest = files.map((f) => `${sha256(readFileSync(join(cwd, f)))}  ${f}`).join("\n");
  return { hash: sha256(manifest), files: files.length };
}

// ---------------------------------------------------------------- lock order

export const DEFAULT_LOCKS = [
  { name: "A", lockFile: "research/g32/layer1.lock.json", governs: [{ paths: ["physics/g32-layer1.mjs", "physics/g32-layer1.test.mjs", "research/g32/results/layer1-*.json"] }] },
  { name: "B", lockFile: "research/g32/ngsim.lock.json", governs: [{ paths: ["research/g32/results/ngsim-*.json"] }, { paths: ["research/fixtures/g32/data-ledger.json"], pickaxe: '"status": "local"' }] },
  { name: "C", lockFile: "research/g32/acceptance.lock.json", governs: [{ paths: ["research/g32/results/baseline-*.json"] }] },
];

const isAncestor = (cwd, a, b) => {
  try { git(cwd, "merge-base", "--is-ancestor", a, b); return true; } catch { return false; }
};
const commitTime = (cwd, sha) => Number(git(cwd, "log", "-1", "--format=%ct", sha).trim());

function earliest(cwd, commits) {
  return commits.reduce((a, b) => {
    if (a === b) return a;
    if (isAncestor(cwd, a, b)) return a;
    if (isAncestor(cwd, b, a)) return b;
    return commitTime(cwd, b) < commitTime(cwd, a) ? b : a;
  });
}

export function lockOrder({ locks = DEFAULT_LOCKS, cwd = REPO_ROOT } = {}) {
  if (git(cwd, "rev-parse", "--is-shallow-repository").trim() === "true") {
    console.warn("lockorder: shallow clone, lock order check skipped");
    return { ok: true, problems: [], skipped: true };
  }
  const problems = [];
  for (const { name, lockFile, governs } of locks) {
    const lastLock = git(cwd, "log", "-1", "--format=%H", "--", lockFile).trim();
    const firsts = [];
    for (const { paths, pickaxe } of governs) {
      const args = pickaxe === undefined
        ? ["log", "--diff-filter=A", "--reverse", "--format=%H", "--", ...paths]
        : ["log", `-S${pickaxe}`, "--reverse", "--format=%H", "--", ...paths];
      const first = lines(git(cwd, ...args))[0];
      if (first) firsts.push(first);
    }
    if (!lastLock || firsts.length === 0) continue;
    const firstOut = earliest(cwd, firsts);
    if (lastLock === firstOut || !isAncestor(cwd, lastLock, firstOut)) {
      problems.push(`${name}: lock changed after its first output (lock ${lockFile} at ${lastLock.slice(0, 9)}, first output at ${firstOut.slice(0, 9)})`);
    }
  }
  return { ok: problems.length === 0, problems };
}

// ---------------------------------------------------------------- frozen since

export function frozenSince({ since, lockFile = "research/g32/ngsim.lock.json", cwd = REPO_ROOT }) {
  const watched = new Set([lockFile, "research/g32/acceptance-params.json"]);
  const lockPath = join(cwd, lockFile);
  if (existsSync(lockPath)) {
    const code = JSON.parse(readFileSync(lockPath, "utf8")).code_files ?? {};
    for (const file of Array.isArray(code) ? code : Object.keys(code)) watched.add(file);
  }
  const touched = new Set(lines(git(cwd, "diff", "--name-only", "--no-renames", since)));
  for (const entry of git(cwd, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all").split("\0").filter(Boolean)) touched.add(entry.slice(3));
  const changed = [...watched].filter((f) => touched.has(f)).sort();
  return { ok: changed.length === 0, changed };
}

// ---------------------------------------------------------------- grid freeze

export function gridFreezeProblems({ paramsPath, freezePath }) {
  if (!existsSync(freezePath)) return [];
  const freeze = JSON.parse(readFileSync(freezePath, "utf8"));
  if (!existsSync(paramsPath)) return [`grid freeze: ${paramsPath} is missing`];
  const params = JSON.parse(readFileSync(paramsPath, "utf8"));
  const problems = [];
  for (const [section, { sha256: frozen }] of Object.entries(freeze.sections ?? {})) {
    const current = digestOf(params.baseline_grid?.[section]);
    // chain end: follow the rulings from the frozen value, validating every link
    let head = frozen, broken = false;
    const used = new Set();
    for (;;) {
      const ruling = (freeze.rulings ?? []).find((r) => r.section === section && r.from_sha256 === head && !used.has(r));
      if (!ruling) break;
      used.add(ruling);
      if (!String(ruling.case ?? "").trim() || !String(ruling.reason ?? "").trim()) {
        problems.push(`${section}: ruling ${String(ruling.to_sha256).slice(0, 12)} lacks a non-empty case and reason naming the failed case`);
        broken = true;
        break;
      }
      head = ruling.to_sha256;
    }
    if (!broken && current !== head) {
      problems.push(`${section}: baseline_grid.${section} is not the end of its ruling chain (changed from the frozen grid without a ledgered ruling, or reverted/intermediate)`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------- CLI

const flag = (argv, name) => { const i = argv.indexOf(name); return i < 0 ? undefined : argv[i + 1]; };
const print = (text) => process.stdout.write(`${text}\n`);

async function main(argv) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "record": {
      const r = await recordDigests({ out: rest[0], mode: flag(rest, "--mode") });
      print(`recorded ${r.count} ${r.mode}-mode digests to ${rest[0]}`);
      return 0;
    }
    case "compare": {
      const { bad, total } = await compareDigests({ base: rest[0], mode: flag(rest, "--mode") });
      for (const k of bad) print(`DIGEST MISMATCH ${k}`);
      print(bad.length ? `${bad.length} digest(s) differ` : `${total} digests match`);
      return bad.length ? 1 : 0;
    }
    case "paths": {
      const base = flag(rest, "--base");
      if (!base) throw new Error("paths needs --base <sha>");
      const r = pathGuard({ base });
      for (const v of r.violations) print(`PATH VIOLATION ${v}`);
      print(r.ok ? "paths ok" : `${r.violations.length} path violation(s)`);
      return r.ok ? 0 : 1;
    }
    case "suite": {
      const r = await runSuite({ mode: flag(rest, "--mode"), out: flag(rest, "--out"), concurrency: Number(flag(rest, "--concurrency") ?? 1) });
      const s = summariseTap(loadTap(flag(rest, "--out")));
      print(`suite ${flag(rest, "--mode")}: ${r.files} files, ${s.total} tests, pass ${s.pass}, fail ${s.fail}, skipped ${s.skipped}`);
      for (const f of r.nonzero) print(`file exit nonzero: ${f}`);
      return 0;
    }
    case "tapdiff": {
      const [basePath, nextPath] = rest;
      const bothDirs = statSync(basePath).isDirectory() && statSync(nextPath).isDirectory();
      const bothFiles = statSync(basePath).isFile() && statSync(nextPath).isFile();
      if (!bothDirs && !bothFiles) throw new Error("tapdiff needs two directories (per-file) or two files (flat)");
      const base = loadTap(basePath), next = loadTap(nextPath);
      const r = tapDiff(base, next);
      print(`base ${JSON.stringify(summariseTap(base))}`);
      print(`next ${JSON.stringify(summariseTap(next))}`);
      for (const k of ["changed", "new_failures", "missing", "duplicates_new", "improved"]) for (const key of r[k]) print(`${k.toUpperCase()} ${key}`);
      print(`added ${r.added}`);
      return tapDiffFails(r) ? 1 : 0;
    }
    case "g15hash": {
      const { hash, files } = g15Hash();
      if (flag(rest, "--write")) { writeFileSync(flag(rest, "--write"), `${hash}\n`); print(`g15 hash written (${files} files)`); return 0; }
      if (flag(rest, "--expect")) {
        const want = readFileSync(flag(rest, "--expect"), "utf8").trim();
        print(want === hash ? `g15 unchanged (${files} files)` : `G15 CHANGED (${files} files)`);
        return want === hash ? 0 : 1;
      }
      print(`${hash} (${files} files)`);
      return 0;
    }
    case "lockorder": {
      const problems = [...lockOrder({ locks: DEFAULT_LOCKS, cwd: REPO_ROOT }).problems,
        ...gridFreezeProblems({ paramsPath: join(REPO_ROOT, "research/g32/acceptance-params.json"), freezePath: join(REPO_ROOT, "research/g32/grid-freeze.json") })];
      for (const p of problems) print(`LOCK PROBLEM ${p}`);
      print(problems.length ? `${problems.length} lock problem(s)` : "lock order ok");
      return problems.length ? 1 : 0;
    }
    case "frozen": {
      const since = flag(rest, "--since");
      if (!since) throw new Error("frozen needs --since <sha>");
      const r = frozenSince({ since });
      for (const f of r.changed) print(`FROZEN FILE CHANGED ${f}`);
      print(r.ok ? "frozen ok" : `${r.changed.length} frozen file(s) changed`);
      return r.ok ? 0 : 1;
    }
    default:
      throw new Error(`usage: neutrality.mjs <command> ...
  record <out.json> [--mode js|native]   digests tagged with the mode (native needs JUNCTION_NATIVE_CORE set, js needs it unset)
  compare <base.json> [--mode js|native] refuses a mode mismatch
  paths --base <sha> | lockorder | frozen --since <sha> | g15hash [--write f | --expect f]
  tapdiff <base> <next>                  two TAP directories (per-file) or two TAP files (flat)
  suite --mode js|native --out <dir> [--concurrency N]
         concurrency defaults to 1 (Ruling G32A-2, plan said 8): the machine has a CPU cooling fault and powers
         off under load. Keep it at 1; run under flock + nice, and only with the controller's go-ahead.`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try { process.exitCode = await main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 2; }
}
