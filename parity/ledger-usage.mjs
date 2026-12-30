// What happened to the data after the ledgers were locked. data-ledger.json and data-ledger-v2.json are hash-locked and are never
// edited; this module only READS them, plus data-usage-addendum.json (uses after the lock) and the v2 contamination marks.
// ledger.mjs and ledger-v2.mjs import this module to refuse score_holdout on used data, so it imports neither of them.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURES = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "research/fixtures/g15");
export const USAGE_ADDENDUM_PATH = join(FIXTURES, "data-usage-addendum.json");
const MARKS_SOURCE = "research/fixtures/g15/data-ledger-v2.json contamination";

const read = path => JSON.parse(readFileSync(path, "utf8"));
const fail = message => new Error(`G15 usage: ${message}`);

/**
 * id → { actual, source, effective_role }. An addendum entry is data that was scored or opened: it is development data from then on
 * (docs/RULES.md §2), which this record states and no purpose is opened for. A v2 contamination mark has no effective role (the
 * day is never read again) and wins over an addendum entry. Every id must exist in the v1 or v2 ledger, so a typo cannot
 * silently protect nothing. Any unreadable or malformed input throws.
 */
export function loadUsage({ addendumPath = USAGE_ADDENDUM_PATH, ledgerPath = join(FIXTURES, "data-ledger.json"),
  ledgerV2Path = join(FIXTURES, "data-ledger-v2.json") } = {}) {
  const addendum = read(addendumPath);
  if (addendum.schema !== "g15-data-usage-addendum-v1" || !Array.isArray(addendum.used)) throw fail(`unexpected schema ${addendum.schema}`);
  const v2 = read(ledgerV2Path);
  const known = new Set([...read(ledgerPath).datasets, ...v2.datasets, ...v2.alternates].map(row => row.id));
  const usage = new Map();
  for (const { id, actual, source } of addendum.used) {
    if (![id, actual, source].every(text => typeof text === "string" && text)) throw fail(`an addendum entry needs id, actual and source (${id})`);
    if (usage.has(id)) throw fail(`${id} is listed twice`);
    usage.set(id, Object.freeze({ actual, source, effective_role: "development" }));
  }
  for (const mark of v2.contamination) usage.set(mark.id, Object.freeze({ actual: mark.reason, source: MARKS_SOURCE, effective_role: null }));
  for (const id of usage.keys()) if (!known.has(id)) throw fail(`${id} is in neither ledger`);
  return usage;
}

// The record is kept beside the row object, not on it: `ledger.mjs fill` writes loaded rows back to the hash-locked file.
const records = new WeakMap();

/** Attach the usage records to loaded rows of the real ledgers. A structuredClone of a row does not carry its record. */
export function markUsed(rows, usage = loadUsage()) {
  for (const row of rows) if (usage.has(row.id)) records.set(row, usage.get(row.id));
}

/** The usage record of a loaded row, or null (synthetic ledgers and ledgers read from another path have none). */
export const usageOf = row => records.get(row) ?? null;
