// G15 protocol v2 (v0.9, plan docs/superpowers/plans/2026-12-09-v09-field-calibration.md Task 1 and 22, controller ruling C16).
// The v1 protocol (research/fixtures/g15/protocol.json, protocol.lock.json) stays byte-identical; its loader, parity/protocol.mjs,
// is not touched. Protocol v2 is a new file that
//   - inherits the locked v1 delta table by hash (it never copies a number), and may only add delta tables for suites v1 left
//     "pending" or new metrics inside a suite, never override a locked row;
//   - locks BOTH ledgers (v1 and v2) and the v1 protocol by SHA-256;
//   - carries the v0.9 rules in machine-readable form (collision policy, replacement-day rule, mapping table, budget, labels,
//     machine-learning trigger, US-101 opening condition). Every rule cites its register row (K-5xx) in
//     docs/superpowers/research/2026-12-09-v09-rules-register.md.
// The draft lives in research/v09/protocol-v2.json (status "draft"); the controller moves it to research/fixtures/g15/ at Task 22.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { LEDGER_PATH, ROOT } from "./ledger.mjs";
import { LEDGER_V2_PATH, loadLedgerV2 } from "./ledger-v2.mjs";
import { PROTOCOL_PATH, deltasSha256, requireDelta } from "./protocol.mjs";

export const PROTOCOL_V2_SCHEMA = "g15-protocol-v2";
export const PROTOCOL_V2_DRAFT_PATH = join(ROOT, "research/v09/protocol-v2.json");
export const PROTOCOL_V2_PATH = join(ROOT, "research/fixtures/g15/protocol-v2.json");
export const LOCK_V2_PATH = join(ROOT, "research/fixtures/g15/protocol-v2.lock.json");
export const REGISTER_PATH = "docs/superpowers/research/2026-12-09-v09-rules-register.md";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const sha256File = path => sha256(readFileSync(path));
const HEX = /^[0-9a-f]{64}$/;
const ISO_DATE = /\d{4}-\d{2}-\d{2}/;

/** Top-level keys every protocol v2 document carries, draft or locked. */
export const REQUIRED_FIELDS = [
  "schema", "status", "plan", "register", "data_ledger_sha256", "data_ledger_v2_sha256", "inherits", "seeds", "delta_rule", "deltas",
  "scoring_suites", "collision_policy", "replacement_days", "mapping_table", "budget", "fitting", "confirmation", "labels", "h0",
  "machine_learning", "us101", "data_roles",
];

const fail = why => new Error(`G15 protocol v2 is not locked: ${why}`);
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Structure of a protocol v2 document. `locked: false` accepts the draft (hash fields and pending tables may be null/pending);
 * `locked: true` is what the loader demands. Throws a plain Error naming the first problem.
 */
export function validateProtocolV2Document(doc, { locked = false } = {}) {
  const bad = why => new Error(`G15 protocol v2 document: ${why}`);
  if (!isObject(doc)) throw bad("not an object");
  if (doc.schema !== PROTOCOL_V2_SCHEMA) throw bad(`unexpected schema ${doc.schema}`);
  for (const key of REQUIRED_FIELDS) if (!(key in doc)) throw bad(`missing field ${key}`);
  if (doc.status !== (locked ? "locked" : "draft")) throw bad(`status is ${doc.status}`);
  if (JSON.stringify(doc.replacement_days).match(ISO_DATE)) throw bad("replacement_days must not contain a date (the dates live only in the ledger)");
  if (typeof doc.register !== "string" || doc.register !== REGISTER_PATH) throw bad("register path");
  if (!isObject(doc.inherits) || !("v1_protocol_sha256" in doc.inherits) || !("v1_deltas_sha256" in doc.inherits)) throw bad("inherits needs v1_protocol_sha256 and v1_deltas_sha256");
  if (!isObject(doc.deltas)) throw bad("deltas must be an object (new tables only)");
  if (!Array.isArray(doc.scoring_suites) || !doc.scoring_suites.length) throw bad("scoring_suites");
  if (doc.collision_policy?.gate !== false || !Array.isArray(doc.collision_policy?.report)) throw bad("collision_policy: report only, never a gate (K-513)");
  if (!Array.isArray(doc.seeds?.field) || doc.seeds.field.length !== 10) throw bad("seeds.field (K-500)");
  const budget = doc.budget;
  if (!(budget?.restarts === 3 && Array.isArray(budget.restart_seeds) && budget.restart_seeds.join() === "1,2,3")) throw bad("budget restarts (K-503)");
  if (!(budget.min_evaluations_per_dimension === 40)) throw bad("budget floor (K-503)");
  if (!Array.isArray(doc.labels?.values) || doc.labels.values.join() !== "pass,equivalent-within-δ,worse,insufficient_data") throw bad("labels (K-520)");
  if (!Array.isArray(doc.mapping_table?.hypotheses) || doc.mapping_table.hypotheses.length !== 3) throw bad("mapping_table hypotheses (K-522)");
  if (!Array.isArray(doc.us101?.r_us) || !doc.us101.r_us.length) throw bad("us101.r_us (K-521)");
  const hashes = [["data_ledger_sha256", doc.data_ledger_sha256], ["data_ledger_v2_sha256", doc.data_ledger_v2_sha256],
    ["inherits.v1_protocol_sha256", doc.inherits.v1_protocol_sha256], ["inherits.v1_deltas_sha256", doc.inherits.v1_deltas_sha256]];
  for (const [name, value] of hashes) {
    if (locked ? !HEX.test(value) : !(value === null || HEX.test(value))) throw bad(`${name} must be ${locked ? "a sha256" : "null or a sha256"}`);
  }
  if (locked) {
    if (doc.mapping_table.status !== "locked") throw bad("mapping_table is not locked (Task 14)");
    if (doc.budget.status !== "locked") throw bad("budget is not locked (Task 7)");
    if (!Number.isInteger(doc.budget.evaluations_per_restart)) throw bad("budget.evaluations_per_restart is not filled");
  }
  return doc;
}

/**
 * Merge the inherited v1 delta tables with the v2 ones. v2 may fill a suite v1 left `pending` (the whole table) or add
 * metrics to a suite; it may not replace a metric row v1 locked.
 */
export function mergeDeltas(inherited, own) {
  const merged = structuredClone(inherited ?? {});
  for (const [suite, table] of Object.entries(own ?? {})) {
    const base = merged[suite];
    if (!base || base.status === "pending") { merged[suite] = structuredClone(table); continue; }
    for (const [metric, row] of Object.entries(table)) {
      if (metric in base) throw new Error(`G15 protocol v2: δ ${suite}.${metric} is locked in v1 and cannot be overridden`);
      base[metric] = structuredClone(row);
    }
  }
  return merged;
}

/**
 * The locked protocol v2. Throws `G15 protocol v2 is not locked` when the v2 protocol's bytes differ from its lock, when the v1
 * ledger, the v2 ledger or the v1 protocol differ from the lock or from what the protocol records, when the v1 δ table differs
 * from the hash the protocol inherits, when the two ledgers do not merge (a contamination mark on an unknown id, a reused id),
 * when a scoring suite's δ table is still pending, or when the status is not locked. Paths are injectable for tampered copies.
 * Returns the protocol with `merged_deltas` (v1 locked tables plus the v2 additions) for `requireDeltaV2`.
 */
export function loadLockedProtocolV2({ protocolPath = PROTOCOL_V2_PATH, lockPath = LOCK_V2_PATH, ledgerPath = LEDGER_PATH,
  ledgerV2Path = LEDGER_V2_PATH, v1ProtocolPath = PROTOCOL_PATH } = {}) {
  let lock;
  let bytes;
  let v1Bytes;
  try {
    lock = JSON.parse(readFileSync(lockPath, "utf8"));
    bytes = readFileSync(protocolPath);
    v1Bytes = readFileSync(v1ProtocolPath);
  } catch (error) {
    throw fail(`cannot read the protocol, its lock or the v1 protocol (${error.code ?? error.message})`);
  }
  if (sha256(bytes) !== lock.protocol_sha256) throw fail("protocol-v2.json differs from protocol-v2.lock.json protocol_sha256");
  let protocol;
  try {
    protocol = JSON.parse(bytes.toString("utf8"));
    validateProtocolV2Document(protocol, { locked: true });
  } catch (error) {
    throw fail(error.message);
  }
  const v1Sha = sha256(v1Bytes);
  if (v1Sha !== lock.v1_protocol_sha256 || v1Sha !== protocol.inherits.v1_protocol_sha256) throw fail("v1 protocol.json differs: the inherited protocol changed after the lock");
  const ledgerSha = sha256File(ledgerPath);
  if (ledgerSha !== lock.data_ledger_sha256 || ledgerSha !== protocol.data_ledger_sha256) throw fail("data_ledger_sha256 differs: the v1 data ledger changed after the lock");
  const ledgerV2Sha = sha256File(ledgerV2Path);
  if (ledgerV2Sha !== lock.data_ledger_v2_sha256 || ledgerV2Sha !== protocol.data_ledger_v2_sha256) throw fail("data_ledger_v2_sha256 differs: the v2 data ledger changed after the lock");
  try {
    loadLedgerV2({ ledgerV2Path, ledgerPath });
  } catch (error) {
    throw fail(`the two ledgers do not merge (${error.message})`);
  }
  const v1 = JSON.parse(v1Bytes.toString("utf8"));
  if (deltasSha256(v1.deltas) !== protocol.inherits.v1_deltas_sha256) throw fail("the v1 δ table differs from the hash this protocol inherits");
  let merged;
  try {
    merged = mergeDeltas(v1.deltas, protocol.deltas);
  } catch (error) {
    throw fail(error.message);
  }
  for (const suite of protocol.scoring_suites) {
    if (!merged[suite] || merged[suite].status === "pending") throw fail(`the δ table of scoring suite ${suite} is missing or still pending`);
  }
  return { ...protocol, merged_deltas: merged };
}

/** The locked δ of suite.metric from the merged table; throws like v1 requireDelta when pending, insufficient or unknown. */
export function requireDeltaV2(protocol, suite, metric) {
  if (!protocol?.merged_deltas) throw new Error(`δ for ${suite}.${metric} is unknown (protocol v2 not loaded by loadLockedProtocolV2)`);
  return requireDelta({ deltas: protocol.merged_deltas }, suite, metric);
}
