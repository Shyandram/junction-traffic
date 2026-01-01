import test from "node:test";
import assert from "node:assert/strict";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { digestAll, digestOf, parseTap, tapDiff, tapDiffFails, pathGuard, lockOrder, frozenSince, gridFreezeProblems, assertMode, recordDigests, compareDigests } from "./g32/neutrality.mjs";
import { tempGitRepo, commit, write, tmp } from "./g32/test-helpers.mjs";

const REPO = resolve(import.meta.dirname, "..");
const withEnv = (value, fn) => {
  const old = process.env.JUNCTION_NATIVE_CORE;
  if (value === undefined) delete process.env.JUNCTION_NATIVE_CORE; else process.env.JUNCTION_NATIVE_CORE = value;
  try { return fn(); } finally { if (old === undefined) delete process.env.JUNCTION_NATIVE_CORE; else process.env.JUNCTION_NATIVE_CORE = old; }
};
const generated = (key, status) => Object.defineProperty({ key, status }, "generated", { value: true });

const NESTED = `TAP version 13\n# Subtest: a\n    # Subtest: inner\n    ok 1 - inner\n    1..1\nok 1 - a\n# Subtest: b\nnot ok 2 - b\n# Subtest: c\nok 3 - c # SKIP\n`;
test("g32 digestAll is deterministic and keyed", async () => {
  const a = await digestAll(), b = await digestAll();
  assert.deepEqual(a, b);
  assert.deepEqual(Object.keys(a).sort(), ["corridor.ego-braking","corridor.moving-crash","corridor.pileup-2","corridor.pileup-response-2-blocked-access","physics.brake-100-dry","physics.step-steer-80","physics.tyre-deflation-front-left"]);
  for (const v of Object.values(a)) assert.match(v, /^[0-9a-f]{64}$/);
});
test("g32 digestOf sees a one-ulp change", () => assert.notEqual(digestOf({ a: 1 }), digestOf({ a: 1 + Number.EPSILON })));
test("g32 parseTap builds nested keys and statuses", () => {
  assert.deepEqual(parseTap(NESTED, "f.mjs"), [
    { key: "f.mjs::a > inner", status: "ok" }, { key: "f.mjs::a", status: "ok" },
    { key: "f.mjs::b", status: "not ok" }, { key: "f.mjs::c", status: "skip" }]);
});
test("g32 parseTap disambiguates a duplicated key with an occurrence suffix", () => {
  const t = parseTap(`ok 1 - x\nok 2 - x\n`, "f");
  assert.deepEqual(t.map(r => r.key), ["f::x", "f::x#2"]);
});
test("g32 parseTap ignores result-looking lines inside a YAML block and maps TODO to ok", () => {
  const text = `# Subtest: a\nnot ok 1 - a\n  ---\n  error: |-\n    ok 9 - fake\n    # Subtest: ghost\n  ...\n# Subtest: t\nok 2 - t # TODO later\n`;
  assert.deepEqual(parseTap(text), [{ key: "a", status: "not ok" }, { key: "t", status: "ok" }]);
});
test("g32 tapDiff: base failures may stay failing or turn ok, any new failure fails", () => {
  const base = [{ key: "k1", status: "ok" }, { key: "k2", status: "not ok" }, { key: "k3", status: "not ok" }, { key: "k4", status: "ok" }];
  const next = [{ key: "k1", status: "not ok" }, { key: "k2", status: "not ok" }, { key: "k3", status: "ok" }, { key: "k5", status: "not ok" }];
  const r = tapDiff(base, next);
  assert.deepEqual(r.improved, ["k3"]);
  assert.deepEqual(r.missing, ["k4"]);
  assert.deepEqual(r.changed, ["k1"]);
  assert.deepEqual(r.new_failures.sort(), ["k1", "k5"]);
});
test("g32 tapDiff reports ok->skip as changed and skip->ok as not an error", () => {
  assert.deepEqual(tapDiff([{ key: "a", status: "ok" }], [{ key: "a", status: "skip" }]).changed, ["a"]);
  const r = tapDiff([{ key: "a", status: "skip" }], [{ key: "a", status: "ok" }]);
  assert.deepEqual([r.changed, r.new_failures, r.missing], [[], [], []]);
});
test("g32 tapDiff flags a generated duplicate key that is new, not a test legitimately named with #N", () => {
  assert.deepEqual(tapDiff([{ key: "a", status: "ok" }], [{ key: "a", status: "ok" }, generated("a#2", "ok")]).duplicates_new, ["a#2"]);
  assert.deepEqual(tapDiff([], [{ key: "case #3", status: "ok" }]).duplicates_new, []);
  assert.equal(parseTap("ok 1 - case #3\nok 2 - x\nok 3 - x\n").map((t) => t.generated === true).join(), "false,false,true");
});
test("g32 tapDiff reports a base failure that becomes skip under changed", () => {
  assert.deepEqual(tapDiff([{ key: "a", status: "not ok" }], [{ key: "a", status: "skip" }]).changed, ["a"]);
});
test("g32 tapDiffFails: changed, new failure, missing and new duplicate fail; improved, added ok and skip->ok do not", () => {
  const fails = (base, next) => tapDiffFails(tapDiff(base, next));
  const ok = (key) => ({ key, status: "ok" });
  assert.equal(fails([ok("a")], [{ key: "a", status: "skip" }]), true);
  assert.equal(fails([ok("a")], [{ key: "a", status: "not ok" }]), true);
  assert.equal(fails([ok("a")], []), true);
  assert.equal(fails([], [{ key: "n", status: "not ok" }]), true);
  assert.equal(fails([ok("a")], [ok("a"), generated("a#2", "ok")]), true);
  assert.equal(fails([{ key: "a", status: "not ok" }], [ok("a")]), false);
  assert.equal(fails([ok("a")], [ok("a"), ok("new")]), false);
  assert.equal(fails([{ key: "a", status: "skip" }], [ok("a")]), false);
});
test("g32 pathGuard allows G32 additions and docs edits, refuses edits of existing code and any g15 change", () => {
  const repo = tempGitRepo({ "physics/vehicle.js": "a", "docs/a.md": "a", "research/fixtures/g15/x.json": "{}" });
  write(repo, "research/g32/x.mjs", "x"); write(repo, "docs/a.md", "b");
  assert.deepEqual(pathGuard({ base: repo.base, cwd: repo.dir }), { ok: true, violations: [] });
  write(repo, "physics/vehicle.js", "b"); write(repo, "research/corridor-new.mjs", "x"); write(repo, "research/fixtures/g15/x.json", "[]");
  const r = pathGuard({ base: repo.base, cwd: repo.dir });
  assert.equal(r.ok, false);
  assert.deepEqual(r.violations.sort(), ["physics/vehicle.js", "research/corridor-new.mjs", "research/fixtures/g15/x.json"]);
});
test("g32 pathGuard refuses deleting an existing file and renaming one, even into an allowed prefix", () => {
  const repo = tempGitRepo({ "physics/vehicle.js": "a", "keep/b.txt": "b" });
  commit(repo, { "research/g32/old.mjs": "same content\n".repeat(20) });
  const base = commit(repo, { "other.txt": "1" });
  execFileSync("git", ["rm", "-q", "physics/vehicle.js"], { cwd: repo.dir });
  let r = pathGuard({ base, cwd: repo.dir });
  assert.equal(r.ok, false); assert.deepEqual(r.violations, ["physics/vehicle.js"]);
  execFileSync("git", ["reset", "-q", "--hard", "HEAD"], { cwd: repo.dir });
  execFileSync("git", ["mv", "keep/b.txt", "research/g32/b.txt"], { cwd: repo.dir });
  r = pathGuard({ base, cwd: repo.dir });
  assert.equal(r.ok, false); assert.ok(r.violations.includes("keep/b.txt"), r.violations.join());
});
test("g32 pathGuard handles paths with special characters (git -z)", () => {
  const repo = tempGitRepo({ "x.txt": "1" });
  write(repo, "research/g32/we\u00e9ird name.mjs", "x");
  commit(repo, { "docs/a b.md": "x" });
  assert.deepEqual(pathGuard({ base: repo.base, cwd: repo.dir }), { ok: true, violations: [] });
  commit(repo, { "src/caf\u00e9.js": "x" });
  assert.deepEqual(pathGuard({ base: repo.base, cwd: repo.dir }).violations, ["src/caf\u00e9.js"]);
});
test("g32 pathGuard reports an uncommitted non-ASCII file by its real name (ls-files -z)", () => {
  const repo = tempGitRepo({ "x.txt": "1" });
  write(repo, "src/caf\u00e9 \u6e2c\u8a66.js", "x");
  assert.deepEqual(pathGuard({ base: repo.base, cwd: repo.dir }).violations, ["src/caf\u00e9 \u6e2c\u8a66.js"]);
  write(repo, "research/g32/\u00fcber.mjs", "x");
  assert.deepEqual(pathGuard({ base: repo.base, cwd: repo.dir }).violations, ["src/caf\u00e9 \u6e2c\u8a66.js"]);
});
test("g32 lockOrder: a lock committed after its first governed output fails, before passes, no output passes", () => {
  const repo = tempGitRepo({ "a.txt": "1" });
  const locks = [{ name: "T", lockFile: "t.lock.json", governs: [{ paths: ["results/*.json"] }] }];
  commit(repo, { "t.lock.json": "1" }); assert.equal(lockOrder({ locks, cwd: repo.dir }).ok, true);
  commit(repo, { "results/r.json": "1" }); assert.equal(lockOrder({ locks, cwd: repo.dir }).ok, true);
  commit(repo, { "t.lock.json": "2" });
  const r = lockOrder({ locks, cwd: repo.dir });
  assert.equal(r.ok, false); assert.match(r.problems[0], /T: lock changed after its first output/);
});
test("g32 lockOrder pickaxe governs a ledger flipped to local", () => {
  const repo = tempGitRepo({ "l.json": '{"status": "not_acquired"}' });
  const locks = [{ name: "B", lockFile: "b.lock.json", governs: [{ paths: ["l.json"], pickaxe: '"status": "local"' }] }];
  commit(repo, { "b.lock.json": "1" }); commit(repo, { "l.json": '{"status": "local"}' });
  assert.equal(lockOrder({ locks, cwd: repo.dir }).ok, true);
  commit(repo, { "b.lock.json": "2" });
  assert.equal(lockOrder({ locks, cwd: repo.dir }).ok, false);
});
test("g32 lockOrder for lock A: a lock committed after the first harness commit fails", () => {
  const repo = tempGitRepo({ "a.txt": "1" });
  const locks = [{ name: "A", lockFile: "a.lock.json", governs: [{ paths: ["physics/g32-layer1.mjs", "physics/g32-layer1.test.mjs", "results/layer1-*.json"] }] }];
  commit(repo, { "a.lock.json": "1" }); commit(repo, { "physics/g32-layer1.mjs": "x" });
  assert.equal(lockOrder({ locks, cwd: repo.dir }).ok, true);
  commit(repo, { "a.lock.json": "2" });
  assert.equal(lockOrder({ locks, cwd: repo.dir }).ok, false);
});
test("g32 frozenSince reports a change to any lock B file since the fetch start", () => {
  const repo = tempGitRepo({ "research/g32/ngsim.lock.json": JSON.stringify({ code_files: { "research/g32/ngsim-detector.mjs": "h" } }), "research/g32/ngsim-detector.mjs": "a", "research/g32/acceptance-params.json": "{}", "other.txt": "1" });
  const since = repo.base;
  commit(repo, { "other.txt": "2" });
  assert.deepEqual(frozenSince({ since, lockFile: "research/g32/ngsim.lock.json", cwd: repo.dir }), { ok: true, changed: [] });
  commit(repo, { "research/g32/ngsim-detector.mjs": "b" });
  write(repo, "research/g32/acceptance-params.json", "{ }");
  const r = frozenSince({ since, lockFile: "research/g32/ngsim.lock.json", cwd: repo.dir });
  assert.equal(r.ok, false); assert.deepEqual(r.changed.sort(), ["research/g32/acceptance-params.json", "research/g32/ngsim-detector.mjs"]);
});
test("g32 gridFreezeProblems: an edit without a ledgered ruling fails, with a chained ruling passes", () => {
  const dir = tmp({}); const params = { baseline_grid: { e1: { speeds_mps: [15, 25] } } };
  const sec = g => digestOf(g);
  writeFileSync(join(dir, "freeze.json"), JSON.stringify({ sections: { e1: { sha256: sec(params.baseline_grid.e1) } }, rulings: [] }));
  writeFileSync(join(dir, "params.json"), JSON.stringify(params));
  assert.deepEqual(gridFreezeProblems({ paramsPath: join(dir, "params.json"), freezePath: join(dir, "freeze.json") }), []);
  params.baseline_grid.e1.speeds_mps = [15]; writeFileSync(join(dir, "params.json"), JSON.stringify(params));
  assert.match(gridFreezeProblems({ paramsPath: join(dir, "params.json"), freezePath: join(dir, "freeze.json") })[0], /e1/);
  const frz = JSON.parse(readFileSync(join(dir, "freeze.json"), "utf8"));
  frz.rulings.push({ section: "e1", from_sha256: frz.sections.e1.sha256, to_sha256: sec(params.baseline_grid.e1), case: "e1 speed 25 no_event", reason: "infeasible at 25 m/s" });
  writeFileSync(join(dir, "freeze.json"), JSON.stringify(frz));
  assert.deepEqual(gridFreezeProblems({ paramsPath: join(dir, "params.json"), freezePath: join(dir, "freeze.json") }), []);
  frz.rulings[0].case = ""; writeFileSync(join(dir, "freeze.json"), JSON.stringify(frz));
  assert.match(gridFreezeProblems({ paramsPath: join(dir, "params.json"), freezePath: join(dir, "freeze.json") })[0], /case/);
  assert.deepEqual(gridFreezeProblems({ paramsPath: join(dir, "params.json"), freezePath: join(dir, "absent.json") }), []);
});
test("g32 gridFreezeProblems requires the chain end: an intermediate state and a revert after a ruling both fail", () => {
  const dir = tmp({});
  const grid = (speeds) => ({ speeds_mps: speeds });
  const [g0, g1, g2] = [[15, 25, 35], [15, 25], [15]].map(grid);
  const paramsPath = join(dir, "params.json"), freezePath = join(dir, "freeze.json");
  const run = (current) => { writeFileSync(paramsPath, JSON.stringify({ baseline_grid: { e1: current } })); return gridFreezeProblems({ paramsPath, freezePath }); };
  writeFileSync(freezePath, JSON.stringify({ sections: { e1: { sha256: digestOf(g0) } }, rulings: [
    { section: "e1", from_sha256: digestOf(g0), to_sha256: digestOf(g1), case: "c1", reason: "r1" },
    { section: "e1", from_sha256: digestOf(g1), to_sha256: digestOf(g2), case: "c2", reason: "r2" }] }));
  assert.deepEqual(run(g2), []);
  assert.match(run(g1)[0], /e1/);
  assert.match(run(g0)[0], /e1/);
  const frz = JSON.parse(readFileSync(freezePath, "utf8"));
  frz.rulings[1].reason = " "; writeFileSync(freezePath, JSON.stringify(frz));
  assert.match(run(g2)[0], /reason|case/);
});
test("g32 mode guard: native without JUNCTION_NATIVE_CORE throws, js with it set throws, record stores the mode and compare refuses a mismatch", async () => {
  withEnv(undefined, () => { assert.throws(() => assertMode("native"), /JUNCTION_NATIVE_CORE/); assert.doesNotThrow(() => assertMode("js")); });
  withEnv("/some/core", () => { assert.doesNotThrow(() => assertMode("native")); assert.throws(() => assertMode("js"), /JUNCTION_NATIVE_CORE/); });
  const out = join(tmp({}), "base.json");
  await withEnv(undefined, () => assert.rejects(recordDigests({ out, mode: "native" }), /JUNCTION_NATIVE_CORE/));
  writeFileSync(out, JSON.stringify({ mode: "native", digests: {} }));
  await withEnv(undefined, () => assert.rejects(compareDigests({ base: out, mode: "js" }), /mode mismatch/));
  await withEnv(undefined, () => assert.rejects(compareDigests({ base: out, mode: "native" }), /JUNCTION_NATIVE_CORE/));
});
test("g32 every new test title starts with 'g32 ' and is unique within its file", () => {
  const files = globSync(["research/g32-*.test.mjs", "physics/g32-*.test.mjs"], { cwd: REPO });
  assert.ok(files.length >= 1, "no g32 test files scanned");
  for (const file of files) {
    const titles = [...readFileSync(join(REPO, file), "utf8").matchAll(/^\s*(?:test|it)(?:\.(?:skip|only|todo))?\(\s*(["'`])(.+?)\1/gm)].map((m) => m[2]);
    for (const t of titles) assert.ok(t.startsWith("g32 "), `${file}: ${t}`);
    assert.equal(new Set(titles).size, titles.length, file);
  }
});
