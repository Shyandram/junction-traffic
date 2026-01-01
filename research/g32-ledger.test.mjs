import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import test from "node:test";
import { assertUsable, ROOT } from "../parity/ledger.mjs";
import {
  G32_LEDGER_PATH,
  assertG32Usable,
  fillG32Hashes,
  linkPathFor,
  loadG32Ledger,
  main,
  registerUs101Files,
  verifyG32Ledger,
} from "./g32/ledger.mjs";

const ledger = () => loadG32Ledger();

// Task 14 (2026-12-02) registered the 97 US-101 pages: the committed ledger is now `local`. The
// not_acquired behaviour is still tested below on a copy with the files removed.
const notAcquired = () => ({
  ...ledger(),
  datasets: [{
    ...ledger().datasets[0],
    status: "not_acquired",
    files: [],
    license: ledger().datasets[0].license.replace(/Accessed \d{4}-\d{2}-\d{2}/, "Accessed {ACCESSED}"),
  }],
});

test("g32 the G32 ledger has exactly one external_check row, local with 97 sorted hashed pages, and no I-80 row", () => {
  const l = ledger();
  assert.equal(l.datasets.length, 1);
  const d = l.datasets[0];
  assert.deepEqual([d.id, d.role, d.status, d.files.length, d.contaminated], ["ngsim-us101", "external_check", "local", 97, false]);
  d.files.forEach((f, i) => {
    assert.equal(f.path, `.junction-env/data/ngsim-us101/page-${String(i).padStart(3, "0")}.csv`);
    assert.match(f.sha256, /^[0-9a-f]{64}$/);
    assert.ok(Number.isInteger(f.bytes) && f.bytes > 0);
  });
  assert.match(d.license, /Accessed 2026-12-02/);
  assert.ok(!l.datasets.some(x => /i-?80/i.test(x.id)));
  assert.ok(l.notes.some(n => /I-80/.test(n)) && l.notes.some(n => /G27/.test(n) && /第 3/.test(n)));
  assert.match(d.prior_uses[0], /四個地點/);
  assert.match(d.license, /CC BY-SA|Share Alike/);
  assert.ok(d.conditional.includes("I-80 is a G15 holdout and is never fetched, opened or summarised; Lankershim and Peachtree are not used"));
});

test("g32 not_acquired refuses probe_structural and score_holdout; fit and develop are never allowed", () => {
  assert.throws(() => assertUsable(notAcquired(), "ngsim-us101", "probe_structural"), /not_acquired/);
  assert.throws(() => assertUsable(notAcquired(), "ngsim-us101", "score_holdout"), /not_acquired/);
  // The committed ledger (local, 97 files) allows the structural probe and external-check scoring only.
  assert.doesNotThrow(() => assertG32Usable("ngsim-us101", "probe_structural"));
  assert.throws(() => assertG32Usable("ngsim-us101", "fit"), /not allowed/);
  const local = { ...notAcquired(), datasets: [{ ...notAcquired().datasets[0], status: "local" }] };
  assert.doesNotThrow(() => assertUsable(local, "ngsim-us101", "probe_structural"));
  assert.throws(() => assertUsable(local, "ngsim-us101", "score_holdout"), /lists no files/);
  assert.throws(() => assertUsable(local, "ngsim-us101", "fit"), /external_check; fit not allowed/);
  assert.throws(() => assertUsable(local, "ngsim-us101", "develop"), /not allowed/);
});

test("g32 registerUs101Files on 97 synthetic pages fills sorted, repo-relative, hashed entries and flips to local", async t => {
  const dir = mkdtempSync(join(tmpdir(), "g32-pages-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (let i = 0; i < 97; i++) writeFileSync(join(dir, `page-${String(i).padStart(3, "0")}.csv`), `page ${i}\n`);
  const out = await registerUs101Files({ dir, ledger: notAcquired(), accessed: "2026-12-02" });
  const d = out.datasets[0];
  assert.equal(d.status, "local");
  assert.equal(d.files.length, 97);
  assert.equal(d.files[0].path, ".junction-env/data/ngsim-us101/page-000.csv");
  assert.equal(d.files[96].path, ".junction-env/data/ngsim-us101/page-096.csv");
  assert.match(d.files[5].sha256, /^[0-9a-f]{64}$/);
  assert.equal(d.files[5].sha256, createHash("sha256").update("page 5\n").digest("hex"));
  assert.equal(d.files[5].bytes, 7);
  assert.match(d.license, /Accessed 2026-12-02/);
  assert.doesNotMatch(d.license, /\{ACCESSED\}/);
  assert.doesNotThrow(() => assertUsable(out, "ngsim-us101", "score_holdout"));
});

test("g32 registerUs101Files refuses a wrong page count, a gap, a bad date and an already-local ledger", async t => {
  const dir = mkdtempSync(join(tmpdir(), "g32-pages-"));
  const ok = mkdtempSync(join(tmpdir(), "g32-pages-ok-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(ok, { recursive: true, force: true });
  });
  for (let i = 0; i < 96; i++) writeFileSync(join(dir, `page-${String(i).padStart(3, "0")}.csv`), "x");
  await assert.rejects(registerUs101Files({ dir, ledger: notAcquired(), accessed: "2026-12-02" }), /expected 97 pages, found 96/);
  writeFileSync(join(dir, "page-097.csv"), "x");
  await assert.rejects(registerUs101Files({ dir, ledger: notAcquired(), accessed: "2026-12-02" }), /missing page-096/);
  for (let i = 0; i < 97; i++) writeFileSync(join(ok, `page-${String(i).padStart(3, "0")}.csv`), "x");
  await assert.rejects(registerUs101Files({ dir: ok, ledger: notAcquired(), accessed: "02/12/2026" }), /accessed/);
  await assert.rejects(registerUs101Files({ dir: ok, ledger: notAcquired(), accessed: "2026-02-30" }), /accessed/);
  const done = await registerUs101Files({ dir: ok, ledger: notAcquired(), accessed: "2026-12-02" });
  await assert.rejects(registerUs101Files({ dir: ok, ledger: done, accessed: "2026-12-02" }), /already local/);
  writeFileSync(join(ok, "extra.txt"), "stray");
  await assert.rejects(registerUs101Files({ dir: ok, ledger: notAcquired(), accessed: "2026-12-02" }), /unexpected non-page entries/);
});

test("g32 linkPathFor is absolute and ROOT-based, independent of the cwd", () => {
  assert.equal(linkPathFor(), join(ROOT, ".junction-env/data/ngsim-us101"));
  assert.ok(isAbsolute(linkPathFor()));
  const old = process.cwd();
  process.chdir(tmpdir());
  try {
    assert.equal(linkPathFor(), join(ROOT, ".junction-env/data/ngsim-us101"));
  } finally {
    process.chdir(old);
  }
});

test("g32 the G15 ledger is untouched: its bytes hash to protocol.lock.json data_ledger_sha256", () => {
  const lock = JSON.parse(readFileSync(join(ROOT, "research/fixtures/g15/protocol.lock.json"), "utf8"));
  assert.equal(createHash("sha256").update(readFileSync(join(ROOT, "research/fixtures/g15/data-ledger.json"))).digest("hex"), lock.data_ledger_sha256);
});

test("g32 ledger.mjs never writes the G15 path", () => {
  assert.doesNotMatch(readFileSync(join(ROOT, "research/g32/ledger.mjs"), "utf8"), /g15\/data-ledger|parity\/ledger\.mjs fill/);
});

test("g32 loadG32Ledger rejects an unexpected schema or non-US-101 dataset id, and G32_LEDGER_PATH points to fixtures/g32", t => {
  assert.equal(G32_LEDGER_PATH, join(ROOT, "research/fixtures/g32/data-ledger.json"));
  const dir = mkdtempSync(join(tmpdir(), "g32-schema-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const badSchema = join(dir, "bad-schema.json");
  writeFileSync(badSchema, JSON.stringify({ schema: "wrong-schema", datasets: [] }));
  assert.throws(() => loadG32Ledger(badSchema), /unexpected schema/);
  const badId = join(dir, "bad-id.json");
  writeFileSync(badId, JSON.stringify({
    schema: "g15-data-ledger-v1",
    datasets: [ledger().datasets[0], { id: "ngsim-i80", role: "holdout", files: [], status: "not_acquired" }],
  }));
  assert.throws(() => loadG32Ledger(badId), /unexpected dataset id/);
});

test("g32 verifyG32Ledger succeeds with zero local files on not_acquired, checks the committed 97 pages, and CLI validates args", async () => {
  assert.deepEqual(await verifyG32Ledger(ROOT, notAcquired()), { verified: 0, mismatched: [], missing: [] });
  // The committed ledger lists 97 pages. They exist only on the machine that fetched them (never in CI or git):
  // there every page must verify; elsewhere every page is reported missing and the CLI exits 1, never 0.
  const res = await verifyG32Ledger();
  const present = existsSync(join(ROOT, ".junction-env/data/ngsim-us101/page-000.csv"));
  const proc = spawnSync(process.execPath, [join(ROOT, "research/g32/ledger.mjs"), "verify"], { encoding: "utf8" });
  if (present) {
    assert.deepEqual(res, { verified: 97, mismatched: [], missing: [] });
    assert.equal(proc.status, 0, proc.stderr);
  } else {
    assert.equal(res.verified, 0);
    assert.deepEqual(res.mismatched, []);
    assert.equal(res.missing.length, 97);
    assert.equal(proc.status, 1);
  }
  const sink = { out: { write() {} }, err: { write() {} } };
  assert.equal(await main(["unknown-cmd"], sink), 2);
  assert.equal(await main(["register", "--dir", "/tmp/x"], sink), 2);
  assert.equal(await main(["register", "--dir", "/tmp/x", "--accessed", "2026-12-02", "--bogus", "1"], sink), 2);
});

test("g32 verifyG32Ledger on a synthetic local ledger covers clean 97-file match, tampered file and missing file", async t => {
  const tempRoot = mkdtempSync(join(tmpdir(), "g32-verify-"));
  t.after(() => rmSync(tempRoot, { recursive: true, force: true }));
  const dataDir = join(tempRoot, ".junction-env/data/ngsim-us101");
  mkdirSync(dataDir, { recursive: true });
  for (let i = 0; i < 97; i++) writeFileSync(join(dataDir, `page-${String(i).padStart(3, "0")}.csv`), `row ${i}\n`);
  const registered = await registerUs101Files({ dir: dataDir, ledger: notAcquired(), accessed: "2026-12-02" });

  assert.deepEqual(await verifyG32Ledger(tempRoot, registered), { verified: 97, mismatched: [], missing: [] });

  writeFileSync(join(dataDir, "page-005.csv"), "tampered\n");
  assert.deepEqual(await verifyG32Ledger(tempRoot, registered), {
    verified: 96,
    mismatched: [{ id: "ngsim-us101", path: ".junction-env/data/ngsim-us101/page-005.csv" }],
    missing: [],
  });

  rmSync(join(dataDir, "page-010.csv"));
  assert.deepEqual(await verifyG32Ledger(tempRoot, registered), {
    verified: 95,
    mismatched: [{ id: "ngsim-us101", path: ".junction-env/data/ngsim-us101/page-005.csv" }],
    missing: [{ id: "ngsim-us101", path: ".junction-env/data/ngsim-us101/page-010.csv" }],
  });
});

test("g32 fillG32Hashes fills unfilled local hashes in a synthetic temp root and refuses other repo fixtures", async t => {
  const tempRoot = mkdtempSync(join(tmpdir(), "g32-fill-"));
  t.after(() => rmSync(tempRoot, { recursive: true, force: true }));
  const dataDir = join(tempRoot, ".junction-env/data/ngsim-us101");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "page-000.csv"), "hello\n");
  const tempLedgerPath = join(tempRoot, "data-ledger.json");
  const base = ledger();
  base.datasets[0].status = "local";
  base.datasets[0].files = [{ path: ".junction-env/data/ngsim-us101/page-000.csv", sha256: "", bytes: 0 }];
  writeFileSync(tempLedgerPath, JSON.stringify(base, null, 2));

  const filled = await fillG32Hashes(tempRoot, tempLedgerPath);
  const expectedSha = createHash("sha256").update("hello\n").digest("hex");
  assert.deepEqual(filled.datasets[0].files[0], {
    path: ".junction-env/data/ngsim-us101/page-000.csv",
    sha256: expectedSha,
    bytes: 6,
  });
  assert.deepEqual(loadG32Ledger(tempLedgerPath).datasets[0].files[0], filled.datasets[0].files[0]);

  await assert.rejects(
    fillG32Hashes(tempRoot, join(ROOT, "research/fixtures/other/data-ledger.json")),
    /refusing to write non-G32 fixture path/,
  );
});
