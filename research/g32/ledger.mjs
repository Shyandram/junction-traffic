// G32 NGSIM US-101 data ledger wrapper and file-registration helper.
// Spec §7.1–7.2 (docs/superpowers/specs/2026-12-01-g32-av-interaction-validation-design.md).
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ROOT, assertUsable, fillHashes, hashFile, validateLedger, verifyLedger } from "../../parity/ledger.mjs";

export const G32_LEDGER_PATH = join(ROOT, "research/fixtures/g32/data-ledger.json");

const EXPECTED_PAGES = 97;
const NGSIM_DATASET_ID = "ngsim-us101";
const NGSIM_REL_DIR = ".junction-env/data/ngsim-us101";

/** Load and validate the G32 data ledger. */
export function loadG32Ledger(path = G32_LEDGER_PATH) {
  const ledger = JSON.parse(readFileSync(path, "utf8"));
  if (ledger.schema !== "g15-data-ledger-v1") {
    throw new Error(`G32 ledger: unexpected schema ${ledger.schema}`);
  }
  if (!Array.isArray(ledger.datasets) || !ledger.datasets.every(d => d?.id === NGSIM_DATASET_ID)) {
    throw new Error(`G32 ledger: unexpected dataset id (only ${NGSIM_DATASET_ID} is allowed)`);
  }
  return validateLedger(ledger);
}

/** Assert that a G32 dataset row is usable for the requested purpose. */
export function assertG32Usable(id, purpose, ledger = loadG32Ledger()) {
  return assertUsable(ledger, id, purpose);
}

/** Verify hashes and byte sizes of all local files in the G32 ledger against root. */
export function verifyG32Ledger(root = ROOT, ledger = loadG32Ledger()) {
  return verifyLedger(ledger, root);
}

/** Fill empty sha256/bytes fields for local rows and write only G32_LEDGER_PATH (or an injected test path outside repo fixtures). */
export async function fillG32Hashes(root = ROOT, ledgerPath = G32_LEDGER_PATH) {
  const target = resolve(ledgerPath);
  const fixturesDir = `${resolve(ROOT, "research/fixtures")}/`;
  if (target !== resolve(G32_LEDGER_PATH) && target.startsWith(fixturesDir)) {
    throw new Error(`G32 ledger: refusing to write non-G32 fixture path ${ledgerPath}`);
  }
  const filled = await fillHashes(loadG32Ledger(target), root);
  writeFileSync(target, `${JSON.stringify(filled, null, 2)}\n`);
  return filled;
}

/** Return the absolute symlink/data path under root regardless of process.cwd(). */
export function linkPathFor(root = ROOT) {
  return resolve(root, NGSIM_REL_DIR);
}

function assertIsoDate(accessed) {
  if (typeof accessed !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(accessed)) {
    throw new Error(`G32 ledger: invalid accessed date ${accessed}; expected YYYY-MM-DD`);
  }
  const [year, month, day] = accessed.split("-").map(Number);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() + 1 !== month ||
    dt.getUTCDate() !== day
  ) {
    throw new Error(`G32 ledger: invalid accessed calendar date ${accessed}`);
  }
}

/**
 * Hash the 97 US-101 CSV pages (page-000.csv..page-096.csv) in dir and return a new
 * ledger object with status "local", fixed repo-relative file paths, and accessed date.
 * Does not write to disk or mutate the input ledger.
 */
export async function registerUs101Files({ dir, ledger = loadG32Ledger(), accessed, root = ROOT }) {
  assertIsoDate(accessed);
  if (typeof dir !== "string" || !dir) {
    throw new Error("G32 ledger: dir is required");
  }
  if (!ledger || !Array.isArray(ledger.datasets)) {
    throw new Error("G32 ledger: invalid ledger object");
  }

  const out = structuredClone(ledger);
  const dataset = out.datasets.find(d => d.id === NGSIM_DATASET_ID);
  if (!dataset) {
    throw new Error(`G32 ledger: missing ${NGSIM_DATASET_ID} dataset`);
  }
  if (dataset.status === "local") {
    throw new Error(`G32 ledger: ${NGSIM_DATASET_ID} is already local`);
  }

  const resolvedDir = resolve(root, dir);
  const entries = readdirSync(resolvedDir);
  const pages = entries.filter(name => /^page-\d+\.csv$/.test(name));
  if (pages.length !== EXPECTED_PAGES) {
    throw new Error(`ledger: expected ${EXPECTED_PAGES} pages, found ${pages.length}`);
  }
  if (entries.length !== EXPECTED_PAGES) {
    throw new Error(`ledger: unexpected non-page entries in ${resolvedDir}`);
  }

  const pageSet = new Set(pages);
  const pageNames = [];
  for (let i = 0; i < EXPECTED_PAGES; i++) {
    const name = `page-${String(i).padStart(3, "0")}.csv`;
    if (!pageSet.has(name)) {
      throw new Error(`ledger: missing ${name.replace(/\.csv$/, "")}`);
    }
    pageNames.push(name);
  }

  const files = [];
  for (const name of pageNames) {
    const { sha256, bytes } = await hashFile(join(resolvedDir, name));
    files.push({
      path: `${NGSIM_REL_DIR}/${name}`,
      sha256,
      bytes,
    });
  }

  if (typeof dataset.license !== "string" || !dataset.license.includes("{ACCESSED}")) {
    throw new Error("G32 ledger: license template is missing {ACCESSED}");
  }
  dataset.license = dataset.license.replaceAll("{ACCESSED}", accessed);
  dataset.files = files;
  dataset.status = "local";
  return validateLedger(out);
}

const USAGE = "usage: node research/g32/ledger.mjs verify | register --dir <dir> --accessed <YYYY-MM-DD>\n";

function parseRegisterArgs(rest) {
  let dir = null;
  let accessed = null;
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i];
    const value = rest[i + 1];
    if (!value || value.startsWith("--")) return null;
    if (flag === "--dir") dir = value;
    else if (flag === "--accessed") accessed = value;
    else return null;
  }
  return dir && accessed ? { dir, accessed } : null;
}

/** CLI entry point for verifying or registering the G32 US-101 ledger. */
export async function main(argv, { out = process.stdout, err = process.stderr } = {}) {
  const [command, ...rest] = argv;
  if (command === "verify") {
    if (rest.length > 0) {
      err.write(USAGE);
      return 2;
    }
    const result = await verifyG32Ledger();
    out.write(`${JSON.stringify(result)}\n`);
    return result.mismatched.length || result.missing.length ? 1 : 0;
  }
  if (command === "register") {
    const parsed = parseRegisterArgs(rest);
    if (!parsed) {
      err.write(USAGE);
      return 2;
    }
    try {
      const updated = await registerUs101Files({ ...parsed, ledger: loadG32Ledger() });
      writeFileSync(G32_LEDGER_PATH, `${JSON.stringify(updated, null, 2)}\n`);
      const row = updated.datasets.find(d => d.id === NGSIM_DATASET_ID);
      out.write(`${JSON.stringify({ id: row.id, status: row.status, files: row.files.length })}\n`);
      return 0;
    } catch (error) {
      err.write(`${error.message}\n`);
      return 1;
    }
  }
  err.write(USAGE);
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
