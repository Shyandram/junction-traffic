// G15 data ledger v2 (v0.9, plan docs/superpowers/plans/2026-12-09-v09-field-calibration.md, controller ruling C16).
// The v1 ledger (research/fixtures/g15/data-ledger.json) is locked by hash inside the v1 protocol lock and never changes.
// This wrapper reads it read-only, adds the v2 ledger (research/fixtures/g15/data-ledger-v2.json), and lets the v2
// contamination marks win: a day marked contaminated refuses EVERY purpose, probe_structural included. Organised like
// research/g32/ledger.mjs: the same row structure as v1, a wrapper, a validator, and write helpers that touch the v2 path only.
// Holdout files are hashed here, never parsed.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LEDGER_PATH, ROOT, assertUsable, fillHashes, loadLedger, usageReport, validateLedger, verifyLedger } from "./ledger.mjs";
import { markUsed } from "./ledger-usage.mjs";

export const LEDGER_V2_SCHEMA = "g15-data-ledger-v2";
export const LEDGER_V2_PATH = join(ROOT, "research/fixtures/g15/data-ledger-v2.json");

const ROLES = ["calibration", "development", "holdout", "external_check"];
const STATUSES = ["local", "not_acquired"];
const PURPOSES = ["fit", "develop", "score_holdout", "probe_structural"];
const fail = message => new Error(`G15 ledger v2: ${message}`);

function validateFiles(id, files) {
  if (files === null) return;
  if (!Array.isArray(files)) throw fail(`${id}: files must be null (registered before download) or an array`);
  for (const file of files) {
    if (typeof file?.path !== "string" || !file.path) throw fail(`${id}: a file entry has no path`);
  }
}

/**
 * Structural rules of the v2 file itself (no v1 needed): schema, contamination marks, rows, alternates.
 * A row with `files: null` is a day registered before its download (parity/ankeng-fetch.mjs requires that order);
 * T6 lists the files, downloads, and `fillHashesV2` fills the hashes.
 */
export function validateLedgerV2Document(raw) {
  if (raw?.schema !== LEDGER_V2_SCHEMA) throw fail(`unexpected schema ${raw?.schema}`);
  for (const key of ["contamination", "datasets", "alternates"]) {
    if (!Array.isArray(raw[key])) throw fail(`${key} must be an array`);
  }
  const marked = new Set();
  for (const mark of raw.contamination) {
    if (typeof mark?.id !== "string" || !mark.id) throw fail("a contamination mark has no id");
    if (mark.contaminated !== true) throw fail(`${mark.id}: a contamination mark must say contaminated: true`);
    if (typeof mark.reason !== "string" || !mark.reason) throw fail(`${mark.id}: a contamination mark needs a reason`);
    if (marked.has(mark.id)) throw fail(`${mark.id} is marked twice`);
    marked.add(mark.id);
  }
  const ids = new Set();
  const claim = id => {
    if (typeof id !== "string" || !id) throw fail("a row has no id");
    if (ids.has(id)) throw fail(`duplicate id ${id}`);
    if (marked.has(id)) throw fail(`${id} is marked contaminated and cannot also be a usable row or alternate`);
    ids.add(id);
  };
  for (const row of raw.datasets) {
    claim(row.id);
    if (!ROLES.includes(row.role)) throw fail(`${row.id}: unknown role ${row.role}`);
    if (!STATUSES.includes(row.status)) throw fail(`${row.id}: unknown status ${row.status}`);
    if (row.contaminated !== false) throw fail(`${row.id}: a v2 row must say contaminated: false (contamination goes in the contamination list)`);
    if (!Array.isArray(row.prior_uses)) throw fail(`${row.id}: prior_uses must be an array`);
    validateFiles(row.id, row.files);
    if (row.status === "not_acquired" && row.files !== null && row.files.length) throw fail(`${row.id}: a not_acquired row lists no files`);
  }
  const orders = new Set();
  for (const row of raw.alternates) {
    claim(row.id);
    if (row.role !== "holdout_alternate") throw fail(`${row.id}: an alternate has role holdout_alternate`);
    if (!Number.isInteger(row.order) || row.order < 1 || orders.has(row.order)) throw fail(`${row.id}: alternates need distinct integer orders from 1`);
    orders.add(row.order);
    if (row.status !== "not_acquired" || (row.files !== null && row.files.length)) throw fail(`${row.id}: an unpromoted alternate is not_acquired with no files`);
  }
  return raw;
}

/**
 * Load v1 (read-only) and v2 and return one view: `datasets` is the v1 rows plus the normalised v2 rows (files null → []),
 * `contaminated` maps a marked id to its reason, `alternates` holds the unpromoted rows. A marked id must exist in v1 or v2
 * (a typo would silently protect nothing), and a v2 row may not reuse a v1 id (no overrides: v2 only adds rows and marks).
 */
export function loadLedgerV2({ ledgerV2Path = LEDGER_V2_PATH, ledgerPath = LEDGER_PATH } = {}) {
  const raw = validateLedgerV2Document(JSON.parse(readFileSync(ledgerV2Path, "utf8")));
  const v1 = loadLedger(ledgerPath);
  const v1Ids = new Set(v1.datasets.map(d => d.id));
  for (const row of [...raw.datasets, ...raw.alternates]) {
    if (v1Ids.has(row.id)) throw fail(`${row.id} already exists in the v1 ledger; v2 cannot override a v1 row`);
  }
  const known = new Set([...v1Ids, ...raw.datasets.map(d => d.id), ...raw.alternates.map(d => d.id)]);
  for (const mark of raw.contamination) {
    if (!v1Ids.has(mark.id)) throw fail(`${mark.id} is marked contaminated but is not a v1 row (known: ${known.has(mark.id) ? "v2 only" : "unknown id"})`);
  }
  const v2Rows = raw.datasets.map(row => ({ ...structuredClone(row), files: structuredClone(row.files ?? []) }));
  const datasets = [...v1.datasets, ...v2Rows];
  validateLedger({ datasets });
  // The v1 rows are marked by loadLedger; the v2 rows are copies and are marked here, again only for the real files.
  if (resolve(ledgerV2Path) === LEDGER_V2_PATH && resolve(ledgerPath) === LEDGER_PATH) markUsed(v2Rows);
  return {
    schema: LEDGER_V2_SCHEMA,
    raw,
    datasets,
    v2Ids: new Set(raw.datasets.map(d => d.id)),
    contaminated: new Map(raw.contamination.map(mark => [mark.id, mark.reason])),
    alternates: raw.alternates,
  };
}

/**
 * assertUsable for the merged ledger. A v2 contamination mark refuses every purpose (probe_structural too); an unpromoted
 * alternate refuses every purpose; everything else follows the v1 role rules (a holdout row with no files and no hashes
 * allows only probe_structural, the download gate).
 */
export function assertUsableV2(ledger, id, purpose) {
  if (!PURPOSES.includes(purpose)) throw fail(`unknown purpose ${purpose}`);
  if (ledger.contaminated.has(id)) throw fail(`${id} is marked contaminated (${ledger.contaminated.get(id)}); ${purpose} not allowed`);
  if (ledger.alternates.some(row => row.id === id)) throw fail(`${id} is an unpromoted alternate; ${purpose} not allowed`);
  return assertUsable(ledger, id, purpose);
}

/** assertUsableV2, then rehash the row's files (as v1 assertVerified). */
export async function assertVerifiedV2(ledger, id, purpose, root = ROOT) {
  assertUsableV2(ledger, id, purpose);
  if (purpose === "probe_structural") return;
  const row = ledger.datasets.find(d => d.id === id);
  const check = await verifyLedger({ datasets: [row] }, root);
  const bad = [...check.mismatched, ...check.missing].map(entry => entry.path);
  if (bad.length) throw fail(`${id} files differ from the lock (${bad.join(", ")}); ${purpose} not allowed`);
}

/**
 * Rehash local files. Default scope "v2" checks only the rows this ledger adds (the v1 rows are verified by
 * `node parity/ledger.mjs verify`); scope "all" also rehashes the v1 rows. Rows registered before download (no files) are
 * listed in `unfilled` and are not an error.
 */
export async function verifyLedgerV2(ledger, root = ROOT, { scope = "v2" } = {}) {
  const rows = ledger.datasets.filter(d => scope === "all" || ledger.v2Ids.has(d.id));
  const out = await verifyLedger({ datasets: rows }, root);
  out.unfilled = rows.filter(d => d.status === "local" && d.files.length === 0).map(d => d.id);
  return out;
}

/**
 * Pure: list the files of a registered row (paths only, hashes empty), the step between registering a day and filling its hashes.
 * Refuses a row that already lists files, a contaminated id and an alternate (promote an alternate by moving its row into
 * `datasets`, a controller edit).
 */
export function registerFilesV2(raw, id, paths) {
  validateLedgerV2Document(raw);
  const out = structuredClone(raw);
  const row = out.datasets.find(d => d.id === id);
  if (!row) throw fail(`unknown v2 row ${id}`);
  if (row.files !== null && row.files.length) throw fail(`${id} already lists files`);
  if (!Array.isArray(paths) || !paths.length || !paths.every(path => typeof path === "string" && path)) throw fail(`${id}: no file paths given`);
  if (paths.some(path => path.split(/[\\/]/).includes("..") || /^(?:[\\/]|[A-Za-z]:)/.test(path))) throw fail(`${id}: a path is absolute or has a .. segment`);
  row.files = paths.map(path => ({ path, sha256: "", bytes: 0 }));
  return out;
}

/** Fill empty sha256 and bytes of the v2 rows that list files. A stored value that differs from the file is an error. Pure. */
export async function fillHashesV2(ledger, root = ROOT) {
  const out = structuredClone(ledger.raw);
  const listed = out.datasets.filter(row => row.status === "local" && Array.isArray(row.files) && row.files.length);
  const filled = await fillHashes({ datasets: listed.map(row => ({ ...row })) }, root);
  filled.datasets.forEach((row, index) => { listed[index].files = row.files; });
  return out;
}

/** Write a v2 ledger document. Refuses the v1 ledger path and any other path under research/fixtures. */
export function writeLedgerV2(raw, path = LEDGER_V2_PATH) {
  const target = resolve(path);
  const fixtures = `${resolve(ROOT, "research/fixtures")}/`;
  if (target === resolve(LEDGER_PATH)) throw fail("refusing to write the v1 ledger");
  if (target !== resolve(LEDGER_V2_PATH) && target.startsWith(fixtures)) throw fail(`refusing to write non-v2 fixture path ${path}`);
  validateLedgerV2Document(raw);
  writeFileSync(target, `${JSON.stringify(raw, null, 2)}\n`);
}

async function main(argv) {
  const [command, id, purpose] = argv;
  if (command === "verify") {
    const result = await verifyLedgerV2(loadLedgerV2());
    console.log(JSON.stringify(result));
    return result.mismatched.length || result.missing.length ? 1 : 0;
  }
  if (command === "fill") {
    const ledger = loadLedgerV2();
    const filled = await fillHashesV2(ledger);
    writeLedgerV2(filled);
    console.log(JSON.stringify({ filled: filled.datasets.reduce((n, d) => n + (d.files?.length ?? 0), 0) }));
    return 0;
  }
  if (command === "role") {
    const ledger = loadLedgerV2();
    if (ledger.contaminated.has(id)) { console.log(JSON.stringify({ id, contaminated: true, reason: ledger.contaminated.get(id) })); return 0; }
    const row = ledger.datasets.find(d => d.id === id) ?? ledger.alternates.find(d => d.id === id);
    if (!row) { console.error(`G15 ledger v2: unknown dataset ${id}`); return 1; }
    console.log(JSON.stringify({ id: row.id, role: row.role, contaminated: row.contaminated ?? false, ...usageReport(row) }));
    return 0;
  }
  if (command === "check") {
    if (!id || !purpose) { console.error("usage: node parity/ledger-v2.mjs check <id> <purpose>"); return 2; }
    const ledger = loadLedgerV2();
    try {
      await assertVerifiedV2(ledger, id, purpose);
    } catch (error) {
      console.error(error.message);
      return 1;
    }
    const row = ledger.datasets.find(d => d.id === id);
    console.log(JSON.stringify({ id, purpose, role: row.role, allowed: true, ...usageReport(row) }));
    return 0;
  }
  console.error("usage: node parity/ledger-v2.mjs verify | fill | role <id> | check <id> <purpose>");
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
