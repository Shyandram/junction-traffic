import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { LEDGER_PATH } from "../../parity/ledger.mjs";
import { LEDGER_V2_PATH, loadLedgerV2 } from "../../parity/ledger-v2.mjs";
import { PROTOCOL_PATH, loadLockedProtocol } from "../../parity/protocol.mjs";
import { LOCK_V2_PATH, PROTOCOL_V2_DRAFT_PATH, PROTOCOL_V2_PATH, loadLockedProtocolV2, requireDeltaV2 } from "../../parity/protocol-v2.mjs";
import { lockProtocolV2 } from "./protocol-v2-lock.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const fileSha = rel => sha(readFileSync(join(ROOT, rel)));
const locked = () => JSON.parse(readFileSync(PROTOCOL_V2_PATH, "utf8"));

test("v09 T22 the committed lock is exactly what the draft and the three inherited files produce", () => {
  const out = lockProtocolV2({ draft: JSON.parse(readFileSync(PROTOCOL_V2_DRAFT_PATH, "utf8")), v1ProtocolBytes: readFileSync(PROTOCOL_PATH),
    ledgerBytes: readFileSync(LEDGER_PATH), ledgerV2Bytes: readFileSync(LEDGER_V2_PATH) });
  assert.equal(out.text, readFileSync(PROTOCOL_V2_PATH, "utf8"));
  assert.equal(out.lock, readFileSync(LOCK_V2_PATH, "utf8"));
});

test("v09 T22 protocol v2 loads locked and protocol v1 still loads locked", () => {
  const protocol = loadLockedProtocolV2();
  assert.equal(protocol.status, "locked");
  assert.deepEqual(protocol.scoring_suites, ["amit"]);
  assert.equal(requireDeltaV2(protocol, "amit", "travel_time_mae_s"), 0.5214067279588122, "the v1 δ, used by hash");
  assert.equal(loadLockedProtocol().status, "locked");
  assert.equal(JSON.parse(readFileSync(LOCK_V2_PATH, "utf8")).v1_protocol_sha256, fileSha("research/fixtures/g15/protocol.json"));
});

test("v09 T22 Seattle, Yingcai and Ankeng are report-only and the budget and mapping table are filled", () => {
  const doc = locked();
  assert.deepEqual(Object.keys(doc.report_only_suites.suites).sort(), ["ankeng", "seattle", "yingcai"]);
  assert.equal(doc.budget.status, "locked");
  assert.equal(doc.budget.evaluations_per_restart, 1500);
  assert.ok(doc.budget.evaluations_per_restart >= doc.budget.floors.junction && doc.budget.evaluations_per_restart >= doc.budget.floors.sumo);
  assert.equal(doc.mapping_table.status, "locked");
  assert.equal(doc.mapping_table.result.table_sha256, fileSha("research/v09/results/sumo-mapping-table.json"));
  assert.equal(doc.us101.decision.startsWith("closed"), true);
  assert.ok(doc.user_decisions.some(d => d.id === "U-ankeng") && doc.user_decisions.some(d => d.id === "U-entry") && doc.user_decisions.some(d => d.id === "U-motorcycle"));
});

test("v09 T22 every referenced result file and frozen vector hash matches the repository", () => {
  const { frozen } = locked();
  assert.equal(frozen.file_sha256, fileSha(frozen.file));
  assert.equal(frozen.parameter_set.file_sha256, fileSha(frozen.parameter_set.file));
  const params = JSON.parse(readFileSync(join(ROOT, frozen.file), "utf8"));
  assert.equal(params.status, "frozen");
  assert.equal(params.junction.x_sha256, frozen.junction.x_sha256);
  assert.equal(params.sumo.x_sha256, frozen.sumo.x_sha256);
  assert.equal(params.junction.parameter_set.canonical_sha256, frozen.parameter_set.canonical_sha256);
  for (const [name, row] of Object.entries(frozen.development_results)) assert.equal(row.sha256, fileSha(row.file), name);
  const confirmation = JSON.parse(readFileSync(join(ROOT, frozen.development_results.confirmation_round_1.file), "utf8"));
  assert.equal(confirmation.provenance.junction_core_cli_sha256, frozen.core.junction_core_cli_sha256, "the binary the confirmation ran");
  assert.equal(confirmation.frozen.junction.x_sha256, frozen.junction.x_sha256);
});

test("v09 T22 the protocol text carries no day of a replacement, alternate or contaminated row", () => {
  const text = readFileSync(PROTOCOL_V2_PATH, "utf8");
  const ledger = loadLedgerV2();
  const days = [...ledger.raw.datasets, ...ledger.raw.alternates, ...ledger.raw.contamination].map(row => /(\d{4})-?(\d{2})-?(\d{2})$/.exec(row.id)).filter(Boolean);
  assert.ok(days.length >= 9);
  for (const m of days) for (const date of [`${m[1]}-${m[2]}-${m[3]}`, `${m[1]}${m[2]}${m[3]}`]) assert.equal(text.includes(date), false, date);
});
