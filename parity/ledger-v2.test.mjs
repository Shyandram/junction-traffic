import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { createFetcher } from "../research/meso-data-fetch.mjs";
import { LEDGER_PATH, loadLedger } from "./ledger.mjs";
import { fetchDay } from "./ankeng-fetch.mjs";
import { LEDGER_V2_PATH, assertUsableV2, assertVerifiedV2, fillHashesV2, loadLedgerV2, registerFilesV2, validateLedgerV2Document, verifyLedgerV2, writeLedgerV2 } from "./ledger-v2.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PURPOSES = ["fit", "develop", "score_holdout", "probe_structural"];
const sha = text => createHash("sha256").update(text).digest("hex");

// Synthetic ledgers only (outside the repo fixtures): the dates here are made up and never real candidates.
const v1Row = (id, role, files = []) => ({ id, role, contaminated: false, conditional: null, prior_uses: ["synthetic"], files, license: null, status: "local" });
const v2Row = (id, files = null, role = "holdout") => ({ id, role, contaminated: false, conditional: null, prior_uses: ["synthetic"], files, license: null, status: "local" });
const alternate = (id, order) => ({ id, role: "holdout_alternate", order, use_only_if: "synthetic", prior_uses: [], files: null, license: null, status: "not_acquired" });

function synthetic({ v1 = [v1Row("day-a", "holdout"), v1Row("day-b", "holdout"), v1Row("day-dev", "development")], v2 = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "g15-v2-"));
  const v1Path = join(dir, "v1.json");
  const v2Path = join(dir, "v2.json");
  writeFileSync(v1Path, JSON.stringify({ schema: "g15-data-ledger-v1", datasets: v1 }));
  const doc = {
    schema: "g15-data-ledger-v2",
    contamination: [{ id: "day-a", contaminated: true, reason: "synthetic read" }],
    datasets: [v2Row("day-new")],
    alternates: [alternate("day-alt1", 1), alternate("day-alt2", 2)],
    ...v2,
  };
  writeFileSync(v2Path, JSON.stringify(doc));
  return { dir, v1Path, v2Path, doc, load: () => loadLedgerV2({ ledgerV2Path: v2Path, ledgerPath: v1Path }) };
}

test("v09 ledger-v2 refuses every purpose on a day marked contaminated", () => {
  const ledger = synthetic().load();
  // day-a is a v1 holdout row (v1 alone would allow probe_structural); the v2 mark wins for every purpose.
  for (const purpose of PURPOSES) assert.throws(() => assertUsableV2(ledger, "day-a", purpose), /day-a is marked contaminated \(synthetic read\)/, purpose);
  // An unmarked v1 holdout still follows the v1 rule.
  assertUsableV2(ledger, "day-b", "probe_structural");
  assert.throws(() => assertUsableV2(ledger, "day-b", "fit"), /holdout; fit not allowed/);
});

test("v09 ledger-v2 lists a replacement day as holdout with empty hashes and allows only probe_structural", () => {
  const ledger = synthetic().load();
  const row = ledger.datasets.find(d => d.id === "day-new");
  assert.equal(row.role, "holdout");
  assert.deepEqual(row.files, []);
  assertUsableV2(ledger, "day-new", "probe_structural");
  for (const purpose of ["fit", "develop", "score_holdout"]) assert.throws(() => assertUsableV2(ledger, "day-new", purpose), /not allowed|needs verified hashes/, purpose);
  // With listed paths but empty hashes the score purpose still refuses (needs verified hashes).
  const listed = synthetic({ v2: { datasets: [v2Row("day-new", [{ path: "x/raw/a.gz", sha256: "", bytes: 0 }])] } }).load();
  assert.throws(() => assertUsableV2(listed, "day-new", "score_holdout"), /unhashed files/);
  assertUsableV2(listed, "day-new", "probe_structural");
});

test("v09 ledger-v2 refuses an unpromoted alternate for every purpose and an unknown id", () => {
  const ledger = synthetic().load();
  for (const purpose of PURPOSES) assert.throws(() => assertUsableV2(ledger, "day-alt1", purpose), /unpromoted alternate/, purpose);
  assert.throws(() => assertUsableV2(ledger, "nope", "develop"), /unknown dataset nope/);
  assert.throws(() => assertUsableV2(ledger, "day-new", "browse"), /unknown purpose browse/);
});

test("v09 ledger-v2 validates the v2 document and its cross-checks against v1", () => {
  const bad = (v2, pattern, v1) => assert.throws(() => synthetic({ v2, ...(v1 ? { v1 } : {}) }).load(), pattern);
  bad({ schema: "g15-data-ledger-v1" }, /unexpected schema/);
  bad({ contamination: [{ id: "day-a", contaminated: false, reason: "x" }] }, /must say contaminated: true/);
  bad({ contamination: [{ id: "day-a", contaminated: true, reason: "" }] }, /needs a reason/);
  bad({ contamination: [{ id: "day-a", contaminated: true, reason: "r" }, { id: "day-a", contaminated: true, reason: "r" }] }, /marked twice/);
  bad({ contamination: [{ id: "ghost", contaminated: true, reason: "r" }] }, /not a v1 row/);
  bad({ datasets: [v2Row("day-new"), v2Row("day-new")] }, /duplicate id day-new/);
  bad({ datasets: [v2Row("day-b")] }, /already exists in the v1 ledger/);
  bad({ datasets: [v2Row("day-new", null, "browse")] }, /unknown role/);
  bad({ datasets: [{ ...v2Row("day-new"), contaminated: true }] }, /contaminated: false/);
  bad({ contamination: [{ id: "day-a", contaminated: true, reason: "r" }], datasets: [v2Row("day-a")] }, /cannot also be a usable row/);
  bad({ alternates: [alternate("day-alt1", 1), alternate("day-alt2", 1)] }, /distinct integer orders/);
  bad({ alternates: [{ ...alternate("day-alt1", 1), status: "local" }] }, /not_acquired with no files/);
  bad({ datasets: [{ ...v2Row("day-new", [{ path: "a" }]), status: "not_acquired" }] }, /lists no files/);
  assert.throws(() => validateLedgerV2Document({ schema: "g15-data-ledger-v2", contamination: [{ id: "q", contaminated: true, reason: "r" }], datasets: [v2Row("q")], alternates: [] }), /cannot also be a usable row/);
});

test("v09 ledger-v2 fills hashes of v2 rows only, verifies them and writes only a v2 path", async () => {
  const s = synthetic();
  const root = join(s.dir, "root");
  mkdirSync(join(root, "data"), { recursive: true });
  writeFileSync(join(root, "data/a.gz"), "alpha");
  const listed = registerFilesV2(s.doc, "day-new", ["data/a.gz"]);
  assert.deepEqual(listed.datasets[0].files, [{ path: "data/a.gz", sha256: "", bytes: 0 }]);
  assert.equal(s.doc.datasets[0].files, null, "registerFilesV2 does not mutate its input");
  assert.throws(() => registerFilesV2(listed, "day-new", ["data/b.gz"]), /already lists files/);
  assert.throws(() => registerFilesV2(s.doc, "day-new", ["../x"]), /\.\. segment/);
  assert.throws(() => registerFilesV2(s.doc, "day-alt1", ["a"]), /unknown v2 row/);
  writeLedgerV2(listed, s.v2Path);
  let ledger = s.load();
  const before = await verifyLedgerV2(ledger, root);
  assert.deepEqual(before.unfilled, []);
  assert.equal(before.mismatched.length, 1, "an unfilled hash counts as mismatched");
  const filled = await fillHashesV2(ledger, root);
  assert.equal(filled.datasets[0].files[0].sha256, sha("alpha"));
  assert.equal(filled.datasets[0].files[0].bytes, 5);
  assert.equal(filled.datasets[0].role, "holdout", "fill never changes a role");
  writeLedgerV2(filled, s.v2Path);
  ledger = s.load();
  const after = await verifyLedgerV2(ledger, root);
  assert.deepEqual({ ...after, unfilled: undefined }, { verified: 1, mismatched: [], missing: [], unfilled: undefined });
  assertUsableV2(ledger, "day-new", "score_holdout");
  await assertVerifiedV2(ledger, "day-new", "score_holdout", root);
  writeFileSync(join(root, "data/a.gz"), "tampered");
  await assert.rejects(assertVerifiedV2(ledger, "day-new", "score_holdout", root), /files differ from the lock/);
  // A day registered before download shows up as unfilled, not as an error.
  const pending = await verifyLedgerV2(synthetic().load(), root);
  assert.deepEqual(pending.unfilled, ["day-new"]);
  assert.equal(pending.mismatched.length + pending.missing.length, 0);
  // Write guards.
  assert.throws(() => writeLedgerV2(filled, LEDGER_PATH), /refusing to write the v1 ledger/);
  assert.throws(() => writeLedgerV2(filled, join(ROOT, "research/fixtures/g15/other.json")), /refusing to write non-v2 fixture path/);
});

test("v09 ledger-v2 real v2 ledger: the three Ankeng days are marked, three replacements are registered, alternates are ordered", () => {
  const ledger = loadLedgerV2();
  const v1Holdout = loadLedger().datasets.filter(d => d.role === "holdout" && /^ankeng-\d{4}-\d{2}-\d{2}$/.test(d.id)).map(d => d.id);
  assert.equal(v1Holdout.length, 3);
  assert.deepEqual([...ledger.contaminated.keys()].sort(), [...v1Holdout].sort());
  for (const id of v1Holdout) for (const purpose of PURPOSES) assert.throws(() => assertUsableV2(ledger, id, purpose), /marked contaminated/, `${id} ${purpose}`);
  // Other datasets (the G10 role rows, T18) live in the same list; the Ankeng replacements are the ankeng-<date> rows.
  const replacements = ledger.raw.datasets.filter(row => /^ankeng-/.test(row.id));
  assert.equal(replacements.length, 3);
  for (const row of replacements) {
    assert.match(row.id, /^ankeng-\d{4}-\d{2}-\d{2}$/);
    assert.equal(row.role, "holdout");
    assert.equal(row.status, "local");
    assertUsableV2(ledger, row.id, "probe_structural");
    // Registered before download (files null) or downloaded and hashed (T6 fills the hashes; the controller commits them).
    const hashed = Array.isArray(row.files) && row.files.length > 0 && row.files.every(f => /^[0-9a-f]{64}$/.test(f.sha256));
    assert.ok(row.files === null || hashed, `${row.id}: files are null or fully hashed`);
    // A holdout row is never fit or developed on; scoring it is allowed only once its hashes are filled.
    for (const purpose of hashed ? ["fit", "develop"] : ["fit", "develop", "score_holdout"]) assert.throws(() => assertUsableV2(ledger, row.id, purpose), /not allowed|needs verified hashes/, `${row.id} ${purpose}`);
  }
  assert.deepEqual(ledger.alternates.map(a => a.order), [1, 2, 3]);
  const all = [...v1Holdout, ...replacements.map(r => r.id), ...ledger.alternates.map(a => a.id)];
  assert.equal(new Set(all).size, all.length, "replacement and alternate days are new days");
});

// ankeng-fetch.mjs: the default ledger path is the v1 ledger, unchanged; ledgerV2Path switches the gate to the merged ledger.
const syntheticReference = () => {
  const dir = mkdtempSync(join(tmpdir(), "g15-v2-ref-"));
  const main = join(dir, "main");
  const warm = join(dir, "warm");
  for (const [sub, names, start] of [[main, ["VD_0000.xml.gz", "VDLive_0745.xml.gz"], "2025-04-28T07:44:00+08:00"], [warm, ["VDLive_0734.xml.gz"], "2025-04-28T07:33:00+08:00"]]) {
    mkdirSync(join(sub, "raw"), { recursive: true });
    for (const name of names) writeFileSync(join(sub, "raw", name), "x");
    writeFileSync(join(sub, "study.json"), JSON.stringify({ start_at: start, minutes: 2, timestamp_at: "start" }));
  }
  return { referenceRawDir: join(main, "raw"), referenceWarmupRawDir: join(warm, "raw") };
};

test("v09 admitStructuralProbe default ledger path is unchanged", async () => {
  // Synthetic registered day, not in the v1 ledger: the default (v1) path still says unknown dataset, before any download.
  const s = synthetic({ v2: { contamination: [], datasets: [v2Row("ankeng-2000-02-07")] }, v1: [v1Row("ankeng-2000-02-14", "holdout"), v1Row("ankeng-2000-01-31", "development")] });
  const out = mkdtempSync(join(tmpdir(), "g15-v2-out-"));
  let calls = 0;
  const counting = async () => { calls += 1; return gzipSync("<xml/>"); };
  const options = { ...syntheticReference(), outRoot: out, fetchBytes: counting };
  await assert.rejects(fetchDay("2000-02-07", options), /unknown dataset ankeng-2000-02-07/);
  // With the v2 path the same day passes the gate; v1 role rules still apply to v1 rows.
  const result = await fetchDay("2000-02-07", { ...options, ledgerV2Path: s.v2Path, ledgerPath: s.v1Path });
  assert.equal(result.written, 5);
  await assert.rejects(fetchDay("2000-01-31", { ...options, ledgerV2Path: s.v2Path, ledgerPath: s.v1Path }), /ankeng-2000-01-31 is development; probe_structural not allowed/);
  assert.equal(calls, 3);
  // The committed ledger path constants did not move.
  assert.ok(LEDGER_PATH.endsWith("research/fixtures/g15/data-ledger.json"));
  assert.ok(LEDGER_V2_PATH.endsWith("research/fixtures/g15/data-ledger-v2.json"));
});

test("v09 fetchDay with a v2 ledger refuses a contaminated day and an alternate before any request", async () => {
  const s = synthetic({ v1: [v1Row("ankeng-2000-02-14", "holdout")], v2: { contamination: [{ id: "ankeng-2000-02-14", contaminated: true, reason: "synthetic read" }], datasets: [v2Row("ankeng-2000-02-07")], alternates: [alternate("ankeng-2000-02-21", 1)] } });
  const out = mkdtempSync(join(tmpdir(), "g15-v2-out-"));
  const urls = [];
  const fetcher = createFetcher({ fetchImpl: async url => { urls.push(url); return { status: 200, arrayBuffer: async () => new Uint8Array(gzipSync("<xml/>")).buffer }; }, minIntervalMs: 0, backoffMs: [0, 0, 0] });
  const options = { ...syntheticReference(), outRoot: out, fetcher, ledgerV2Path: s.v2Path, ledgerPath: s.v1Path };
  await assert.rejects(fetchDay("2000-02-14", options), /marked contaminated/);
  await assert.rejects(fetchDay("2000-02-21", options), /unpromoted alternate/);
  assert.equal(urls.length, 0);
  assert.deepEqual(readdirSync(out), []);
  const ok = await fetchDay("2000-02-07", options);
  assert.equal(ok.written, 5);
  assert.equal(urls.length, 3);
  assert.ok(urls.every(url => url.includes("/20000207/")));
});

test("v09 ledger-v2 CLI role and check answer from the real v2 ledger without reading any data", () => {
  const ledger = loadLedgerV2();
  const [marked] = ledger.contaminated.keys();
  const run = args => spawnCli(args);
  const role = run(["role", marked]);
  assert.equal(role.status, 0);
  assert.equal(JSON.parse(role.stdout).contaminated, true);
  const check = run(["check", marked, "probe_structural"]);
  assert.equal(check.status, 1);
  assert.match(check.stderr, /marked contaminated/);
  assert.equal(run(["bogus"]).status, 2);
  assert.ok(existsSync(join(ROOT, "parity/ledger-v2.mjs")));
  assert.ok(readFileSync(join(ROOT, "parity/ledger-v2.mjs"), "utf8").length > 0);
});

function spawnCli(args) {
  return spawnSync(process.execPath, [join(ROOT, "parity/ledger-v2.mjs"), ...args], { encoding: "utf8", cwd: ROOT });
}
