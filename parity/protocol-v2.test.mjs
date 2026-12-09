import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadLedgerV2 } from "./ledger-v2.mjs";
import { deltasSha256 } from "./protocol.mjs";
import { PROTOCOL_V2_DRAFT_PATH, REGISTER_PATH, REQUIRED_FIELDS, loadLockedProtocolV2, mergeDeltas, requireDeltaV2, validateProtocolV2Document } from "./protocol-v2.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sha = text => createHash("sha256").update(text).digest("hex");
const draft = () => JSON.parse(readFileSync(PROTOCOL_V2_DRAFT_PATH, "utf8"));

// A synthetic v1 protocol (only its delta table matters here), two synthetic ledgers and a locked v2 protocol, all in a temp dir.
function world(edit = doc => doc) {
  const dir = mkdtempSync(join(tmpdir(), "g15-p2-"));
  const paths = { protocolPath: join(dir, "protocol-v2.json"), lockPath: join(dir, "protocol-v2.lock.json"), ledgerPath: join(dir, "data-ledger.json"),
    ledgerV2Path: join(dir, "data-ledger-v2.json"), v1ProtocolPath: join(dir, "protocol.json") };
  const v1Deltas = { amit: { headway_w1_s: { status: "locked", value: 0.2 } }, seattle: { status: "pending", basis: "v1" }, yingcai: { status: "pending", basis: "v1" },
    ankeng: { flow_wape: { status: "locked", value: 0.05 } } };
  const row = (id, role) => ({ id, role, contaminated: false, conditional: null, prior_uses: ["synthetic"], files: [], license: null, status: "local" });
  writeFileSync(paths.ledgerPath, JSON.stringify({ schema: "g15-data-ledger-v1", datasets: [row("day-a", "holdout")] }));
  writeFileSync(paths.ledgerV2Path, JSON.stringify({ schema: "g15-data-ledger-v2", contamination: [{ id: "day-a", contaminated: true, reason: "synthetic" }],
    datasets: [{ ...row("day-new", "holdout"), files: null }], alternates: [] }));
  writeFileSync(paths.v1ProtocolPath, JSON.stringify({ schema: "g15-protocol-v1", status: "locked", deltas: v1Deltas }));
  const doc = draft();
  Object.assign(doc, {
    status: "locked",
    data_ledger_sha256: sha(readFileSync(paths.ledgerPath)),
    data_ledger_v2_sha256: sha(readFileSync(paths.ledgerV2Path)),
    inherits: { ...doc.inherits, v1_protocol_sha256: sha(readFileSync(paths.v1ProtocolPath)), v1_deltas_sha256: deltasSha256(v1Deltas) },
    deltas: { seattle: { flow_error: { status: "locked", value: 3 } }, yingcai: { wape: { status: "locked", value: 0.04 } } },
  });
  doc.mapping_table.status = "locked";
  doc.budget.status = "locked";
  doc.budget.evaluations_per_restart = 600;
  edit(doc, paths);
  const bytes = JSON.stringify(doc, null, 2);
  writeFileSync(paths.protocolPath, bytes);
  writeFileSync(paths.lockPath, JSON.stringify({ protocol_sha256: sha(bytes), data_ledger_sha256: doc.data_ledger_sha256, data_ledger_v2_sha256: doc.data_ledger_v2_sha256,
    v1_protocol_sha256: doc.inherits.v1_protocol_sha256 }));
  return paths;
}

test("v09 protocol-v2 draft validates its required fields", () => {
  const doc = draft();
  validateProtocolV2Document(doc);
  assert.deepEqual(REQUIRED_FIELDS.filter(key => !(key in doc)), []);
  for (const key of REQUIRED_FIELDS) {
    const copy = structuredClone(doc);
    delete copy[key];
    assert.throws(() => validateProtocolV2Document(copy), /missing field|unexpected schema/, key);
  }
  assert.throws(() => validateProtocolV2Document(doc, { locked: true }), /status is draft/);
  const bad = edit => { const copy = structuredClone(doc); edit(copy); return copy; };
  assert.throws(() => validateProtocolV2Document(bad(d => { d.collision_policy.gate = true; })), /report only, never a gate/);
  assert.throws(() => validateProtocolV2Document(bad(d => { d.budget.min_evaluations_per_dimension = 10; })), /budget floor/);
  assert.throws(() => validateProtocolV2Document(bad(d => { d.labels.values.reverse(); })), /labels/);
  assert.throws(() => validateProtocolV2Document(bad(d => { d.replacement_days.rule = "taken on 2025-01-06"; })), /must not contain a date/);
  assert.throws(() => validateProtocolV2Document(bad(d => { d.data_ledger_sha256 = "abc"; })), /null or a sha256/);
});

test("v09 protocol-v2 draft carries no replacement-day date and cites only registered rows", () => {
  const text = readFileSync(PROTOCOL_V2_DRAFT_PATH, "utf8");
  const ledger = loadLedgerV2();
  const dates = [...ledger.raw.datasets, ...ledger.raw.alternates, ...ledger.raw.contamination].map(row => /(\d{4}-\d{2}-\d{2})$/.exec(row.id)?.[1]).filter(Boolean);
  assert.ok(dates.length >= 9);
  for (const date of dates) assert.equal(text.includes(date), false, date);
  const register = readFileSync(join(ROOT, REGISTER_PATH), "utf8");
  const cited = new Set(text.match(/K-5\d\d/g));
  assert.ok(cited.size > 15);
  for (const id of cited) assert.match(register, new RegExp(`\\| ${id}[ （(|]`), `${id} has a row in the register`);
});

test("v09 protocol-v2 locks both ledgers and refuses when either changes", () => {
  const paths = world();
  const protocol = loadLockedProtocolV2(paths);
  assert.equal(protocol.status, "locked");
  assert.equal(requireDeltaV2(protocol, "amit", "headway_w1_s"), 0.2, "inherited from v1");
  assert.equal(requireDeltaV2(protocol, "seattle", "flow_error"), 3, "v1 left the suite pending; v2 fills it");
  assert.throws(() => requireDeltaV2(protocol, "amit", "nope"), /unknown/);
  const tamper = (path, text, pattern) => {
    const fresh = world();
    writeFileSync(fresh[path], `${readFileSync(fresh[path], "utf8")}${text}`);
    assert.throws(() => loadLockedProtocolV2(fresh), pattern, path);
  };
  tamper("ledgerPath", " ", /G15 protocol v2 is not locked: data_ledger_sha256 differs/);
  tamper("ledgerV2Path", " ", /G15 protocol v2 is not locked: data_ledger_v2_sha256 differs/);
  tamper("protocolPath", " ", /G15 protocol v2 is not locked: protocol-v2\.json differs/);
  tamper("v1ProtocolPath", " ", /G15 protocol v2 is not locked: v1 protocol\.json differs/);
  assert.throws(() => loadLockedProtocolV2({ ...paths, lockPath: join(paths.lockPath, "missing") }), /G15 protocol v2 is not locked/);
});

test("v09 protocol-v2 refuses a draft, an unfilled mapping table or budget, a pending scoring suite and a changed inherited δ table", () => {
  const refused = (edit, pattern) => assert.throws(() => loadLockedProtocolV2(world(edit)), pattern);
  refused(doc => { doc.status = "draft"; }, /status is draft/);
  refused(doc => { doc.mapping_table.status = "pending_T14"; }, /mapping_table is not locked/);
  refused(doc => { doc.budget.status = "pending_T7"; }, /budget is not locked/);
  refused(doc => { doc.budget.evaluations_per_restart = null; }, /evaluations_per_restart is not filled/);
  refused(doc => { doc.scoring_suites = ["amit", "seattle", "yingcai"]; doc.deltas = { seattle: { status: "pending" } }; }, /scoring suite (seattle|yingcai) is missing or still pending/);
  refused(doc => { doc.inherits.v1_deltas_sha256 = "0".repeat(64); }, /v1 δ table differs/);
  refused(doc => { doc.deltas.amit = { headway_w1_s: { status: "locked", value: 9 } }; }, /cannot be overridden/);
  refused((doc, paths) => { writeFileSync(paths.ledgerV2Path, JSON.stringify({ schema: "g15-data-ledger-v2", contamination: [{ id: "ghost", contaminated: true, reason: "r" }], datasets: [], alternates: [] })); doc.data_ledger_v2_sha256 = sha(readFileSync(paths.ledgerV2Path)); }, /do not merge/);
});

test("v09 protocol-v2 mergeDeltas only fills pending suites and adds metrics", () => {
  const inherited = { a: { m1: { status: "locked", value: 1 } }, b: { status: "pending" } };
  assert.deepEqual(mergeDeltas(inherited, { a: { m2: { status: "locked", value: 2 } }, b: { m: { status: "locked", value: 3 } }, c: { m: 4 } }),
    { a: { m1: { status: "locked", value: 1 }, m2: { status: "locked", value: 2 } }, b: { m: { status: "locked", value: 3 } }, c: { m: 4 } });
  assert.throws(() => mergeDeltas(inherited, { a: { m1: { status: "locked", value: 9 } } }), /cannot be overridden/);
  assert.deepEqual(inherited.a, { m1: { status: "locked", value: 1 } }, "inputs are not mutated");
});
