// The suite gate (scripts/run-suite.mjs), run on a fake small tree: a temporary git repository with a few test files and two
// stand-in core binaries. Nothing of the real suite runs here.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadBaseline } from "./run-suite.mjs";

const SCRIPT = fileURLToPath(new URL("./run-suite.mjs", import.meta.url));
const IMPORT = 'import test, { after, describe, it } from "node:test";\nimport assert from "node:assert/strict";\n';
const sha = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const entry = (file, name, status, category = "cpp-defect") => ({ file, name, status, category, goal: null, source: "synthetic" });

/** A git repository holding `files` (path → source), with `untracked` written after the commit, and both stand-in binaries. */
function tree(t, files, { untracked = {} } = {}) {
  const top = mkdtempSync(join(tmpdir(), "run-suite-"));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const root = join(top, "tree");
  const write = set => {
    for (const [path, source] of Object.entries(set)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), source);
    }
  };
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@invalid", ...args], { cwd: root, encoding: "utf8" });
  mkdirSync(root);
  write(files);
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "fake tree");
  write(untracked);
  const cli = join(top, "junction_core_cli");
  const native = join(top, "junction_core.node");
  writeFileSync(cli, "cli bytes");
  chmodSync(cli, 0o755);
  writeFileSync(native, "addon bytes");
  return { top, root, cli, native, commit: git("rev-parse", "HEAD").trim() };
}

/** Run the gate on a tree. `env` overrides the two binary variables (undefined removes one). */
function gate(fake, { entries = [], exclude = [], args = [], env = {} } = {}) {
  const baseline = join(fake.top, "baseline.json");
  writeFileSync(baseline, JSON.stringify({ schema: "junction-suite-baseline-v1", exclude, entries }));
  const out = mkdtempSync(join(fake.top, "out-"));
  const childEnv = { ...process.env, JUNCTION_CORE_CLI: fake.cli, JUNCTION_NATIVE_CORE: fake.native, ...env };
  for (const [key, value] of Object.entries(childEnv)) if (value === undefined) delete childEnv[key];
  const run = spawnSync(process.execPath, [SCRIPT, "--root", fake.root, "--baseline", baseline, "--out", out, ...args], { env: childEnv, encoding: "utf8" });
  const report = existsSync(join(out, "report.json")) ? JSON.parse(readFileSync(join(out, "report.json"), "utf8")) : null;
  return { status: run.status, text: `${run.stdout}${run.stderr}`, report };
}
const keys = rows => rows.map(row => `${row.file}::${row.name}::${row.status}`).sort();

const PASS = `${IMPORT}test("ok", () => {});\n`;
const MIXED = `${IMPORT}
test("boom", () => assert.fail("x"));
test("skipped", { skip: "no data" }, () => {});
test("later", { todo: "not built" }, () => assert.fail("y"));
test("parent", async t => { await t.test("child", () => assert.fail("z")); });
describe("suite", () => { it("inner", t => t.skip()); });
describe("skipped suite", { skip: true }, () => { it("hidden", () => {}); });
test("twice", () => {});
test("twice", () => assert.fail("second"));
`;
const MIXED_ENTRIES = file => [
  entry(file, "boom", "fail"), entry(file, "skipped", "skip", "environment"), entry(file, "later", "todo", "untriaged"),
  entry(file, "parent > child", "fail"), entry(file, "suite > inner", "skip", "environment"), entry(file, "skipped suite", "skip", "environment"),
  entry(file, "twice #2", "fail")];

test("the gate refuses to run without both core binaries", t => {
  const marker = "import { writeFileSync } from 'node:fs';\nwriteFileSync(new URL('./ran', import.meta.url), 'x');\n";
  const fake = tree(t, { "a.test.mjs": marker + PASS });
  const plain = join(fake.top, "not-executable");
  writeFileSync(plain, "x");
  for (const [variable, value] of [["JUNCTION_CORE_CLI", undefined], ["JUNCTION_NATIVE_CORE", undefined], ["JUNCTION_CORE_CLI", join(fake.top, "gone")],
    ["JUNCTION_NATIVE_CORE", join(fake.top, "gone")], ["JUNCTION_NATIVE_CORE", fake.top], ["JUNCTION_CORE_CLI", plain]]) {
    const got = gate(fake, { env: { [variable]: value } });
    assert.equal(got.status, 2, `${variable}=${value}: ${got.text}`);
    assert.match(got.text, new RegExp(variable), got.text);
  }
  assert.equal(existsSync(join(fake.root, "ran")), false, "no test file may run");
});

test("every *.test.mjs in git is run, exclusions need a reason, and the commit and binary hashes are recorded", t => {
  const fake = tree(t, { "a.test.mjs": PASS, "deep/er/b.test.mjs": PASS, "skip/me.test.mjs": `${IMPORT}test("never", () => assert.fail("x"));\n`, "helper.mjs": "export {};\n" },
    { untracked: { "new.test.mjs": `${IMPORT}test("untracked", () => assert.fail("x"));\n` } });
  const exclude = [{ file: "skip/me.test.mjs", reason: "synthetic" }];
  const got = gate(fake, { exclude });
  assert.equal(got.status, 0, got.text);
  assert.deepEqual(got.report.files, ["a.test.mjs", "deep/er/b.test.mjs"]);
  assert.deepEqual(got.report.excluded, exclude);
  assert.equal(got.report.commit, fake.commit);
  assert.equal(got.report.dirty_files, 1);
  assert.equal(got.report.partial, false);
  assert.deepEqual(got.report.binaries.JUNCTION_CORE_CLI, { path: fake.cli, sha256: sha(fake.cli) });
  assert.deepEqual(got.report.binaries.JUNCTION_NATIVE_CORE, { path: fake.native, sha256: sha(fake.native) });
  assert.equal(gate(fake, { exclude: [{ file: "skip/me.test.mjs" }] }).status, 2);
  assert.equal(gate(fake, { exclude: [{ file: "gone.test.mjs", reason: "stale" }] }).status, 2);
});

test("unlisted failures, skips and todos fail the gate, by file and name", t => {
  const fake = tree(t, { "a.test.mjs": MIXED, "b/c.test.mjs": MIXED });
  const none = gate(fake);
  assert.equal(none.status, 1, none.text);
  assert.deepEqual(keys(none.report.new), keys([...MIXED_ENTRIES("a.test.mjs"), ...MIXED_ENTRIES("b/c.test.mjs")]));
  // The same test name in two files: listing it for one does not cover the other.
  const one = gate(fake, { entries: MIXED_ENTRIES("a.test.mjs") });
  assert.equal(one.status, 1, one.text);
  assert.deepEqual(keys(one.report.new), keys(MIXED_ENTRIES("b/c.test.mjs")));
});

test("a run that matches the baseline exits 0 and is not called passed", t => {
  const fake = tree(t, { "a.test.mjs": MIXED, "b.test.mjs": PASS });
  const got = gate(fake, { entries: MIXED_ENTRIES("a.test.mjs") });
  assert.equal(got.status, 0, got.text);
  assert.match(got.text, /matches baseline: 3 known failures, 3 skips, 1 todo/);
  assert.doesNotMatch(got.text, /passed/i);
  assert.deepEqual(got.report.new, []);
});

test("a listed item that now passes fails the gate unless it is environment or flaky", t => {
  const fake = tree(t, { "a.test.mjs": PASS });
  for (const category of ["cpp-defect", "frozen-js", "threshold-abolished", "untriaged"]) {
    const got = gate(fake, { entries: [entry("a.test.mjs", "ok", "fail", category)] });
    assert.equal(got.status, 1, `${category}: ${got.text}`);
    assert.deepEqual(keys(got.report.now_passing), ["a.test.mjs::ok::fail"]);
  }
  for (const category of ["environment", "flaky"]) {
    const got = gate(fake, { entries: [entry("a.test.mjs", "ok", "fail", category)] });
    assert.equal(got.status, 0, `${category}: ${got.text}`);
    assert.deepEqual(keys(got.report.tolerated), ["a.test.mjs::ok::fail"]);
    assert.match(got.text, /a\.test\.mjs :: ok/);
  }
});

test("a failure that became a skip, and a listed item that no longer exists, fail the gate in every category", t => {
  const fake = tree(t, { "a.test.mjs": `${IMPORT}test("boom", t => t.skip("hidden now"));\n` });
  const turned = gate(fake, { entries: [entry("a.test.mjs", "boom", "fail", "environment")] });
  assert.equal(turned.status, 1, turned.text);
  assert.deepEqual(keys(turned.report.changed), ["a.test.mjs::boom::skip"]);
  for (const gone of [entry("a.test.mjs", "removed", "fail", "flaky"), entry("gone.test.mjs", "boom", "fail", "environment")]) {
    const got = gate(fake, { entries: [entry("a.test.mjs", "boom", "skip", "environment"), gone] });
    assert.equal(got.status, 1, got.text);
    assert.deepEqual(keys(got.report.missing), keys([gone]));
  }
});

/** Each source gets its own file; the gate must report every one of them as a process error, whatever is listed. */
function errorsFor(t, sources) {
  const files = Object.fromEntries(Object.entries(sources).map(([name, source]) => [`${name}.test.mjs`, `${IMPORT}${source}`]));
  const listed = Object.keys(files).filter(file => files[file].includes('test("boom"')).map(file => entry(file, "boom", "fail"));
  const got = gate(tree(t, files), { entries: listed });
  assert.equal(got.status, 1, got.text);
  assert.deepEqual(got.report.errors.map(row => row.file).sort(), Object.keys(files).sort(), got.text);
  assert.match(got.text, /DOES NOT MATCH/);
}
const BOOM = 'const wait = ms => new Promise(done => setTimeout(done, ms));\ntest("boom", () => assert.fail("x"));\n';

test("a file that cannot load, or whose process dies at once, fails the gate", t => {
  errorsFor(t, {
    broken: 'import "./nope.mjs";\n',
    exits: `test("first", () => {});\ntest("second", () => process.exit(7));\n`,
    killed: `test("only", () => process.kill(process.pid, "SIGKILL"));\n` });
});

// `node --test` adds no file-level failure once the file has reported a failed test, so a listed failure used to explain the death.
test("a process that dies after a listed failure fails the gate: the tests after it never ran", t => {
  const dies = how => `${BOOM}test("dies", async () => { await wait(300); ${how}; await wait(300); });\ntest("never runs", () => {});\n`;
  errorsFor(t, {
    exit7: dies("process.exit(7)"), exit1: dies("process.exit(1)"), exit0: dies("process.exit(0)"),
    sigkill: dies('process.kill(process.pid, "SIGKILL")'), sigsegv: dies('process.kill(process.pid, "SIGSEGV")'), abort: dies("process.abort()"),
    after7: `${BOOM}after(async () => { await wait(300); process.exit(7); });\n`,
    after0: `${BOOM}after(async () => { await wait(300); process.exit(0); });\n` });
});

test("a process that exits 0 before its later tests, with nothing listed, fails the gate", t => {
  errorsFor(t, { early: `test("ok", () => {});\ntest("leaves", () => new Promise(() => setTimeout(() => process.exit(0), 300)));\ntest("never runs", () => {});\n` });
});

test("an error thrown after its test ended fails the gate, also beside a listed failure", t => {
  const late = how => `${BOOM}test("leaks", () => { setTimeout(() => ${how}, 20); });\ntest("runs on", () => wait(300));\n`;
  errorsFor(t, {
    rejects: late('Promise.reject(new Error("late"))'),
    throws: late('{ throw new Error("late"); }'),
    toplevel: `${BOOM}await wait(300);\nthrow new Error("between two registrations");\ntest("never registered", () => {});\n` });
});

test("a failing hook at the top of a file fails the gate although the process exits 0", t => {
  const fake = tree(t, { "a.test.mjs": `${IMPORT}test("ok", () => {});\nafter(() => { throw new Error("after hook"); });\n` });
  const got = gate(fake);
  assert.equal(got.status, 1, got.text);
  assert.deepEqual(keys(got.report.new), ["a.test.mjs::(file)::fail"]);
});

test("a run of named files is marked partial and checks only their entries", t => {
  const fake = tree(t, { "a.test.mjs": PASS, "b.test.mjs": MIXED });
  const got = gate(fake, { entries: MIXED_ENTRIES("b.test.mjs"), args: ["a.test.mjs"] });
  assert.equal(got.status, 0, got.text);
  assert.equal(got.report.partial, true);
  assert.deepEqual(got.report.files, ["a.test.mjs"]);
  assert.match(got.text, /partial run/);
  assert.equal(gate(fake, { args: ["no-such.test.mjs"] }).status, 2);
});

test("the committed baseline is well formed", () => {
  const baseline = loadBaseline(fileURLToPath(new URL("./suite-baseline.json", import.meta.url)));
  assert.ok(baseline.entries.length > 0);
  const tracked = new Set(execFileSync("git", ["ls-files", "-z", "--", "*.test.mjs"], { cwd: dirname(dirname(SCRIPT)), encoding: "utf8" }).split("\0"));
  for (const row of [...baseline.entries, ...baseline.exclude]) assert.ok(tracked.has(row.file), `${row.file} is not a test file in git`);
});
