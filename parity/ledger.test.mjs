import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { LEDGER_PATH, assertUsable, assertVerified, fillHashes, loadLedger, validateLedger, verifyLedger } from "./ledger.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const sha = text => createHash("sha256").update(text).digest("hex");
const row = (id, files) => ({ id, role: "development", contaminated: false, conditional: null, prior_uses: [], files, license: null, status: "local" });

function tmpWith(content) {
  const dir = mkdtempSync(join(tmpdir(), "g15-ledger-"));
  writeFileSync(join(dir, "a.csv"), content);
  return dir;
}

test("ledger roles follow spec §4", () => {
  const l = loadLedger();
  assert.equal(l.schema, "g15-data-ledger-v1");
  const role = id => l.datasets.find(d => d.id === id)?.role;
  for (const [id, expected] of [["amit-A01", "development"], ["amit-A02-01", "development"], ["amit-A03-02", "calibration"], ["amit-A04-03", "holdout"],
    ["amit-A05-04", "holdout"], ["amit-A06-01", "holdout"], ["seattle-2011", "external_check"], ["yingcai-c01", "external_check"],
    ["ankeng-2025-04-14", "calibration"], ["ankeng-2025-03-24", "development"], ["ankeng-2025-04-28", "development"], ["ngsim-i80", "holdout"], ["follownet", "holdout"]])
    assert.equal(role(id), expected, id);
  assert.ok(l.datasets.filter(d => /^amit-A0[45]-/.test(d.id)).every(d => d.contaminated === true));
  assert.ok(l.datasets.filter(d => /^amit-A06-/.test(d.id)).every(d => d.contaminated === false));
  assert.equal(l.datasets.filter(d => d.role === "holdout" && d.id.startsWith("ankeng-")).length, 3);
  assert.equal(new Set(l.datasets.map(d => d.id)).size, l.datasets.length);
});

test("the clip rows exist for every AMIT clip the spec lists", () => {
  const ids = new Set(loadLedger().datasets.map(d => d.id));
  const expected = [...[1, 2, 3].map(n => `amit-A02-0${n}`), ...[1, 2, 3].map(n => `amit-A03-0${n}`), ...[1, 2, 3].map(n => `amit-A04-0${n}`),
    ...[1, 2, 3, 4].map(n => `amit-A05-0${n}`), ...[1, 2, 3, 4].map(n => `amit-A06-0${n}`)];
  for (const id of expected) assert.ok(ids.has(id), id);
});

test("Ankeng rows cover every day already used (pre-flight F3)", () => {
  const l = loadLedger();
  const byId = new Map(l.datasets.map(d => [d.id, d]));
  for (const id of ["ankeng-2025-03-17", "ankeng-2025-03-24", "ankeng-2025-03-31", "ankeng-2025-04-07", "ankeng-2025-04-14", "ankeng-2025-04-21", "ankeng-2025-04-28"])
    assert.ok(byId.has(id), id);
  const dirs = id => new Set(byId.get(id).files.map(f => f.path.split("/").slice(0, -1).join("/")));
  assert.ok([...dirs("ankeng-2025-03-17")].some(d => d.endsWith("research/fixtures/ankeng-vd")));
  assert.ok([...dirs("ankeng-2025-03-17")].some(d => d.endsWith("research/fixtures/ankeng-vd-calibration")));
  assert.ok([...dirs("ankeng-2025-03-24")].every(d => d.endsWith("research/fixtures/ankeng-vd-holdout")));
});

test("every local file is hashed, and not_acquired rows carry no files", () => {
  for (const d of loadLedger().datasets) {
    if (d.status === "not_acquired") { assert.deepEqual(d.files, [], d.id); continue; }
    assert.equal(d.status, "local", d.id);
    assert.ok(d.files.length > 0, d.id);
    for (const f of d.files) {
      assert.match(f.sha256, /^[0-9a-f]{64}$/, `${d.id} ${f.path}`);
      assert.ok(Number.isInteger(f.bytes) && f.bytes > 0, `${d.id} ${f.path}`);
    }
    assert.ok(d.prior_uses.length > 0, d.id);
  }
});

test("conditional rows state their condition, and the public-data rows carry a licence statement", () => {
  const byId = new Map(loadLedger().datasets.map(d => [d.id, d]));
  assert.match(byId.get("amit-A05-01").conditional, /field-probes\.json/);
  assert.match(byId.get("amit-A06-01").conditional, /field-probes\.json/);
  for (const id of ["ngsim-i80", "follownet"]) {
    assert.equal(byId.get(id).status, "not_acquired");
    assert.match(byId.get(id).license, /https:\/\/.*accessed 2026-11-2\d/);
  }
  assert.match(byId.get("ngsim-i80").license, /Share Alike 3\.0/);
  assert.match(byId.get("follownet").license, /CC0/);
});

test("assertUsable refuses holdout data for fitting", () => {
  assert.throws(() => assertUsable(loadLedger(), "amit-A04-01", "fit"), /amit-A04-01 is holdout; fit not allowed/);
  assert.throws(() => assertUsable(loadLedger(), "amit-A02-01", "fit"), /development; fit not allowed/);
  assert.doesNotThrow(() => assertUsable(loadLedger(), "amit-A03-01", "fit"));
});

test("assertUsable follows the role table, including probe_structural (pre-flight F4)", () => {
  // A clone carries no usage record, so this checks the locked roles alone; the used rows are ledger-usage.test.mjs.
  const l = structuredClone(loadLedger());
  const allowed = { calibration: ["fit", "develop"], development: ["develop"], holdout: ["score_holdout", "probe_structural"], external_check: ["score_holdout", "probe_structural"] };
  const sample = { calibration: "amit-A03-01", development: "amit-A02-01", holdout: "amit-A06-01", external_check: "seattle-2011" };
  for (const [role, id] of Object.entries(sample))
    for (const purpose of ["fit", "develop", "score_holdout", "probe_structural"]) {
      const check = () => assertUsable(l, id, purpose);
      if (allowed[role].includes(purpose)) assert.doesNotThrow(check, `${role} ${purpose}`);
      else assert.throws(check, new RegExp(`${id} is ${role}; ${purpose} not allowed`));
    }
  assert.throws(() => assertUsable(l, "no-such-dataset", "fit"), /unknown dataset no-such-dataset/);
  assert.throws(() => assertUsable(l, "amit-A03-01", "peek"), /unknown purpose peek/);
  assert.throws(() => assertUsable(l, "ngsim-i80", "score_holdout"), /ngsim-i80 is not_acquired/);
});

test("verify reports a changed file by id and path", async () => {
  const dir = tmpWith("a,b\n1,2\n");
  const ledger = { schema: "g15-data-ledger-v1", datasets: [row("x", [{ path: "a.csv", sha256: sha("a,b\n1,2\n"), bytes: 8 }])] };
  assert.deepEqual(await verifyLedger(ledger, dir), { verified: 1, mismatched: [], missing: [] });
  writeFileSync(join(dir, "a.csv"), "a,b\n1,3\n");
  assert.deepEqual((await verifyLedger(ledger, dir)).mismatched, [{ id: "x", path: "a.csv" }]);
});

test("verify reports a missing file and an unfilled hash", async () => {
  const dir = tmpWith("hello");
  const ledger = { schema: "g15-data-ledger-v1", datasets: [row("x", [{ path: "gone.csv", sha256: sha("q"), bytes: 1 }, { path: "a.csv", sha256: "", bytes: 0 }])] };
  const out = await verifyLedger(ledger, dir);
  assert.deepEqual(out.missing, [{ id: "x", path: "gone.csv" }]);
  assert.deepEqual(out.mismatched, [{ id: "x", path: "a.csv" }]);
  assert.equal(out.verified, 0);
});

test("fillHashes fills empty hashes and never rewrites a stored one", async () => {
  const dir = tmpWith("hello");
  const empty = { schema: "g15-data-ledger-v1", datasets: [row("x", [{ path: "a.csv", sha256: "", bytes: 0 }])] };
  const filled = await fillHashes(empty, dir);
  assert.deepEqual(filled.datasets[0].files[0], { path: "a.csv", sha256: sha("hello"), bytes: 5 });
  assert.equal(empty.datasets[0].files[0].sha256, "", "the input is not mutated");
  assert.deepEqual(await fillHashes(filled, dir), filled, "filling a filled ledger is a no-op");
  const tampered = { schema: "g15-data-ledger-v1", datasets: [row("x", [{ path: "a.csv", sha256: sha("other"), bytes: 5 }])] };
  await assert.rejects(fillHashes(tampered, dir), /stored sha256 differs/);
});

test("the role CLI prints the dataset and exits 1 for an unknown id", () => {
  const run = id => spawnSync(process.execPath, ["parity/ledger.mjs", "role", id], { encoding: "utf8" });
  const ok = run("amit-A04-01");
  assert.equal(ok.status, 0);
  assert.deepEqual(JSON.parse(ok.stdout), { id: "amit-A04-01", role: "holdout", contaminated: true });
  assert.equal(run("nope").status, 1);
  assert.ok(LEDGER_PATH.endsWith("research/fixtures/g15/data-ledger.json"));
});

test("the check CLI exits 0 only when the role allows the purpose and the files match the lock (Tasks 2+3 carry, for the Python fit)", t => {
  const run = (...args) => spawnSync(process.execPath, ["parity/ledger.mjs", "check", ...args], { encoding: "utf8" });
  // The allowed case reads the locked AMIT A03-01 files under .junction-env: with it present they must match (the 5a39239
  // rule); a checkout without it checks the refusals only (final review I4).
  if (existsSync(join(ROOT, ".junction-env"))) {
    const ok = run("amit-A03-01", "fit");
    assert.equal(ok.status, 0, ok.stderr);
    assert.deepEqual(JSON.parse(ok.stdout), { id: "amit-A03-01", purpose: "fit", role: "calibration", allowed: true });
  } else t.diagnostic("no .junction-env in this checkout: the allowed amit-A03-01 case is not checked");
  for (const [id, pattern] of [["amit-A02-01", /amit-A02-01 is development; fit not allowed/], ["amit-A04-01", /amit-A04-01 is holdout; fit not allowed/],
    ["nope", /unknown dataset nope/]]) {
    const refused = run(id, "fit");
    assert.equal(refused.status, 1, id);
    assert.match(refused.stderr, pattern);
    assert.equal(refused.stdout, "");
  }
  assert.match(run("amit-A03-01", "steal").stderr, /unknown purpose steal/);
  assert.equal(run("amit-A03-01").status, 2);
});

test("FollowNet is allow-listed to the four NGSIM I-80 figshare articles", () => {
  const follownet = loadLedger().datasets.find(d => d.id === "follownet");
  assert.deepEqual(follownet.allowed_articles, [23898519, 23898531, 23898474, 23898486]);
  assert.equal(follownet.status, "not_acquired");
  assert.doesNotThrow(() => validateLedger(loadLedger()));
});

test("a FollowNet row cannot become local without the allow-list, and its files must sit under an allowed article", () => {
  const base = () => ({ schema: "g15-data-ledger-v1", datasets: [{ ...row("follownet", []), role: "holdout", allowed_articles: [111, 222] }] });
  const local = ledger => { ledger.datasets[0].status = "local"; return ledger; };
  const file = path => ({ path, sha256: "a".repeat(64), bytes: 1 });
  assert.doesNotThrow(() => validateLedger(base()));
  const noList = local(base()); delete noList.datasets[0].allowed_articles; noList.datasets[0].files = [file(".junction-env/data/follownet/111/x.npy")];
  assert.throws(() => validateLedger(noList), /follownet: status local needs allowed_articles/);
  const emptyList = local(base()); emptyList.datasets[0].allowed_articles = []; emptyList.datasets[0].files = [file(".junction-env/data/follownet/111/x.npy")];
  assert.throws(() => validateLedger(emptyList), /follownet: status local needs allowed_articles/);
  const outside = local(base()); outside.datasets[0].files = [file(".junction-env/data/follownet/333/x.npy")];
  assert.throws(() => validateLedger(outside), /follownet: .*follownet\/333\/x\.npy is not under an allowed article/);
  const inside = local(base()); inside.datasets[0].files = [file(".junction-env/data/follownet/222/x.npy")];
  assert.doesNotThrow(() => validateLedger(inside));
  const stray = base(); stray.datasets[0].files = [file(".junction-env/data/follownet/333/x.npy")];
  assert.throws(() => validateLedger(stray), /not under an allowed article/);
});

test("a FollowNet path cannot climb out of its allowed article with a .. segment", () => {
  const ledger = path => ({ schema: "g15-data-ledger-v1", datasets: [{ ...row("follownet", [{ path, sha256: "a".repeat(64), bytes: 1 }]),
    role: "holdout", allowed_articles: [111] }] });
  for (const path of [".junction-env/data/follownet/111/../333/x.npy", ".junction-env/data/follownet/111/..\\333\\x.npy",
    "../follownet/111/x.npy", ".junction-env/data/follownet/111/sub/../../333/x.npy"])
    assert.throws(() => validateLedger(ledger(path)), /follownet: .* has a \.\. segment/, path);
  // Harmless spellings normalise to an allowed article.
  assert.doesNotThrow(() => validateLedger(ledger(".junction-env/data/follownet/111/./x.npy")));
  assert.doesNotThrow(() => validateLedger(ledger(".junction-env/data//follownet//111/x.npy")));
});

test("a holdout row with empty hashes refuses score_holdout but admits probe_structural (Tasks 4+5 ruling)", async () => {
  const dir = tmpWith("a,b\n1,2\n");
  const ledger = hash => ({ schema: "g15-data-ledger-v1", datasets: [{ ...row("ankeng-2099-01-05", [{ path: "a.csv", sha256: hash, bytes: hash ? 8 : null }]), role: "holdout" }] });
  assert.throws(() => assertUsable(ledger(""), "ankeng-2099-01-05", "score_holdout"), /ankeng-2099-01-05 has unhashed files \(a\.csv\); score_holdout needs verified hashes/);
  assert.doesNotThrow(() => assertUsable(ledger(""), "ankeng-2099-01-05", "probe_structural"));
  await assert.rejects(assertVerified(ledger(""), "ankeng-2099-01-05", "score_holdout", dir), /unhashed files/);
  // Filled and matching: allowed. Filled but different: refused, naming the file.
  await assertVerified(ledger(sha("a,b\n1,2\n")), "ankeng-2099-01-05", "score_holdout", dir);
  await assert.rejects(assertVerified(ledger(sha("other")), "ankeng-2099-01-05", "score_holdout", dir), /files differ from the lock \(a\.csv\)/);
  const development = { schema: "g15-data-ledger-v1", datasets: [row("d", [{ path: "a.csv", sha256: "", bytes: null }])] };
  assert.throws(() => assertUsable(development, "d", "develop"), /unhashed files/);
});

test("a local row with no files refuses every purpose except probe_structural (fix round 1)", async () => {
  const ledger = role => ({ schema: "g15-data-ledger-v1", datasets: [{ ...row("empty", []), role }] });
  assert.throws(() => assertUsable(ledger("holdout"), "empty", "score_holdout"), /empty lists no files; score_holdout needs verified hashes/);
  await assert.rejects(assertVerified(ledger("holdout"), "empty", "score_holdout"), /lists no files/);
  assert.doesNotThrow(() => assertUsable(ledger("holdout"), "empty", "probe_structural"));
  assert.throws(() => assertUsable(ledger("development"), "empty", "develop"), /lists no files/);
  assert.throws(() => assertUsable(ledger("calibration"), "empty", "fit"), /lists no files/);
  // Every real local row lists files, so the rule refuses none of them.
  for (const dataset of loadLedger().datasets) if (dataset.status === "local") assert.ok(dataset.files.length > 0, dataset.id);
});

test("a FollowNet path must be relative and sit under .junction-env/data/follownet (fix round 1)", () => {
  const ledger = path => ({ schema: "g15-data-ledger-v1", datasets: [{ ...row("follownet", [{ path, sha256: "a".repeat(64), bytes: 1 }]),
    role: "holdout", allowed_articles: [111] }] });
  for (const path of ["/etc/follownet/111/x.npy", "\\\\host\\follownet\\111\\x.npy", "C:/data/follownet/111/x.npy"])
    assert.throws(() => validateLedger(ledger(path)), /follownet: .* is an absolute path/, path);
  for (const path of ["elsewhere/follownet/111/x.npy", "follownet/111/x.npy"])
    assert.throws(() => validateLedger(ledger(path)), /not under an allowed article/, path);
  assert.doesNotThrow(() => validateLedger(ledger("./.junction-env/data/follownet/111/x.npy")));
});
