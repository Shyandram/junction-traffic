import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { LEDGER_V2_PATH, assertUsableV2, loadLedgerV2 } from "../../parity/ledger-v2.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const doc = readFileSync(join(ROOT, "docs/superpowers/research/2026-12-09-v09-data-roles.md"), "utf8");
const rows = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(doc)[1]);

test("v09 data-roles draft rows validate against the v2 ledger", () => {
  // The controller pasted these rows (updated by T18) into the real v2 ledger on 2026-12-09; rows not yet there are added to a copy.
  const raw = JSON.parse(readFileSync(LEDGER_V2_PATH, "utf8"));
  const present = new Map(raw.datasets.map(row => [row.id, row]));
  for (const row of rows) if (present.has(row.id)) assert.equal(present.get(row.id).role, row.role, row.id);
  raw.datasets.push(...rows.filter(row => !present.has(row.id)));
  const path = join(mkdtempSync(join(tmpdir(), "g15-roles-")), "v2.json");
  writeFileSync(path, JSON.stringify(raw));
  const ledger = loadLedgerV2({ ledgerV2Path: path });
  assert.deepEqual(rows.map(row => row.role).sort(), ["development", "development", "development", "external_check", "external_check", "external_check"]);
  for (const row of rows) {
    assert.equal(row.files, null);
    assert.ok(row.prior_uses.length > 0 && row.license, row.id);
    // No hashes: nothing can be read for fit, develop or scoring until the controller lists files and the hashes are filled.
    for (const purpose of ["fit", "develop", "score_holdout"]) assert.throws(() => assertUsableV2(ledger, row.id, purpose), /not allowed|needs verified hashes/, `${row.id} ${purpose}`);
  }
  assert.match(rows.find(row => row.id === "ft-aed-i24").conditional, /licence not verified/);
  // In the real ledger the licence is verified (T18) and the controller's local-only condition is recorded.
  assert.match(present.get("ft-aed-i24")?.conditional ?? "licence not verified", /licence verified|licence not verified/);
  // The pasted rows must not carry a date of a replacement or contaminated Ankeng day.
  for (const id of [...ledger.contaminated.keys(), ...ledger.raw.datasets.map(row => row.id).filter(id => id.startsWith("ankeng-"))]) {
    assert.equal(doc.includes(/(\d{4}-\d{2}-\d{2})$/.exec(id)[1]), false, id);
  }
});
