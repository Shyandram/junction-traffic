// Used data must not answer as clean holdout. Ledger rows only: no data file is opened (assertUsable reads the ledgers, never the files).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { LEDGER_PATH, assertUsable, loadLedger } from "./ledger.mjs";
import { LEDGER_V2_PATH, assertUsableV2, loadLedgerV2 } from "./ledger-v2.mjs";
import { USAGE_ADDENDUM_PATH, loadUsage, usageOf } from "./ledger-usage.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const addendum = JSON.parse(readFileSync(USAGE_ADDENDUM_PATH, "utf8"));
const marked = JSON.parse(readFileSync(LEDGER_V2_PATH, "utf8")).contamination.map(mark => mark.id);
const v1Ids = new Set(JSON.parse(readFileSync(LEDGER_PATH, "utf8")).datasets.map(row => row.id));
const temp = (name, value) => {
  const path = join(mkdtempSync(join(tmpdir(), "g15-usage-")), name);
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
  return path;
};

test("every addendum id and every v2 contamination mark is a usage record", () => {
  const usage = loadUsage();
  assert.ok(addendum.used.length > 0 && marked.length > 0);
  for (const entry of addendum.used) {
    assert.equal(usage.get(entry.id).actual, entry.actual, entry.id);
    assert.equal(usage.get(entry.id).source, entry.source, entry.id);
    assert.equal(usage.get(entry.id).effective_role, "development", entry.id);
  }
  // A day read in error is never read again: it gets no development role.
  for (const id of marked) assert.equal(usage.get(id).effective_role, null, id);
});

test("both real-ledger entry points refuse score_holdout on used data, and open nothing else", () => {
  const v1 = loadLedger();
  const v2 = loadLedgerV2();
  for (const { id } of addendum.used) {
    assert.throws(() => assertUsableV2(v2, id, "score_holdout"), new RegExp(`${id} has been used .*score_holdout not allowed`), id);
    if (v1Ids.has(id)) assert.throws(() => assertUsable(v1, id, "score_holdout"), new RegExp(`${id} has been used .*score_holdout not allowed`), id);
    for (const purpose of ["fit", "develop"]) assert.throws(() => assertUsableV2(v2, id, purpose), /holdout; \w+ not allowed/, `${id} ${purpose}`);
    assert.doesNotThrow(() => assertUsableV2(v2, id, "probe_structural"), id);
  }
  // The v1 entry point sees the v2 marks too.
  for (const id of marked) assert.throws(() => assertUsable(v1, id, "score_holdout"), /has been used .*score_holdout not allowed/, id);
  // The marks stay where they were: usage is not merged into `contaminated`.
  assert.deepEqual([...v2.contaminated.keys()].sort(), [...marked].sort());
});

test("a ledger at another path carries no usage record, and the real ledger serialises unchanged", () => {
  const bytes = readFileSync(LEDGER_PATH, "utf8");
  const copy = loadLedger(temp("v1.json", bytes));
  assert.doesNotThrow(() => assertUsable(copy, "amit-A06-01", "score_holdout"));
  assert.ok(copy.datasets.every(row => usageOf(row) === null));
  // `ledger.mjs fill` writes the loaded object back to the hash-locked file: nothing may be added to it.
  assert.equal(JSON.stringify(loadLedger()), JSON.stringify(JSON.parse(bytes)));
  const v2Rows = JSON.parse(readFileSync(LEDGER_V2_PATH, "utf8")).datasets;
  const loaded = loadLedgerV2();
  for (const raw of v2Rows) assert.deepEqual(Object.keys(loaded.datasets.find(row => row.id === raw.id)), Object.keys(raw), raw.id);
});

test("a usage record for an unknown id, or a malformed addendum, fails the load", () => {
  const doc = used => ({ schema: "g15-data-usage-addendum-v1", used });
  assert.throws(() => loadUsage({ addendumPath: temp("a.json", doc([{ id: "amit-A06-1", actual: "x", source: "y" }])) }), /amit-A06-1 is in neither ledger/);
  assert.throws(() => loadUsage({ addendumPath: temp("a.json", doc([{ id: "amit-A06-01", actual: "x" }])) }), /needs id, actual and source/);
  assert.throws(() => loadUsage({ addendumPath: temp("a.json", { schema: "other", used: [] }) }), /unexpected schema/);
  assert.throws(() => loadUsage({ addendumPath: join(tmpdir(), "no-such-addendum.json") }), /ENOENT/);
});

test("the role and check CLIs report the use and its source", () => {
  const run = (script, ...args) => spawnSync(process.execPath, [`parity/${script}`, ...args], { cwd: ROOT, encoding: "utf8" });
  const v1 = JSON.parse(run("ledger.mjs", "role", "amit-A06-01").stdout);
  assert.equal(v1.role, "holdout");
  assert.equal(v1.effective_role, "development");
  assert.match(v1.used.source, /v09-holdout-result/);
  const v2 = JSON.parse(run("ledger-v2.mjs", "role", "ankeng-2025-05-21").stdout);
  assert.equal(v2.effective_role, "development");
  assert.match(v2.used.actual, /holdout gate/);
  for (const [script, id] of [["ledger.mjs", "amit-A06-01"], ["ledger-v2.mjs", "ankeng-2025-05-21"]]) {
    const refused = run(script, "check", id, "score_holdout");
    assert.equal(refused.status, 1, `${script} ${refused.stdout}`);
    assert.match(refused.stderr, /has been used .*v09-holdout-result.*score_holdout not allowed/);
  }
});
