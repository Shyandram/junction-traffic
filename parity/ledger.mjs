// G15 data ledger: which dataset may be used for what, and a SHA-256 lock on every local file.
// Spec §4 (docs/superpowers/specs/2026-11-24-car-traffic-parity-design.md). Holdout files are hashed here, never parsed.
import { createHash } from "node:crypto";
import { createReadStream, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { markUsed, usageOf } from "./ledger-usage.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const LEDGER_PATH = join(ROOT, "research/fixtures/g15/data-ledger.json");

const ALLOWED = {
  calibration: ["fit", "develop"],
  development: ["develop"],
  holdout: ["score_holdout", "probe_structural"],
  external_check: ["score_holdout", "probe_structural"],
};
const PURPOSES = ["fit", "develop", "score_holdout", "probe_structural"];

/**
 * Structural rules that code must enforce, not documentation. FollowNet redistributes highD-derived slices
 * (spec 決定紀錄 Q3: the user chose not to apply for highD), so its row carries an allow-list of figshare
 * article ids; a local file must sit under `.junction-env/data/follownet/<allowed id>/`, and the row cannot be local
 * without the list. A path with a `..` segment or an absolute path is refused outright; others are normalised before matching.
 */
export function validateLedger(ledger) {
  for (const dataset of ledger.datasets) {
    if (dataset.id !== "follownet") continue;
    const allowed = dataset.allowed_articles;
    const listed = Array.isArray(allowed) && allowed.length > 0 && allowed.every(Number.isInteger);
    if (dataset.status === "local" && !listed) throw new Error("G15 ledger: follownet: status local needs allowed_articles");
    for (const file of dataset.files) {
      if (file.path.split(/[\\/]/).includes("..")) throw new Error(`G15 ledger: follownet: ${file.path} has a .. segment`);
      if (/^(?:[\\/]|[A-Za-z]:)/.test(file.path)) throw new Error(`G15 ledger: follownet: ${file.path} is an absolute path`);
      const match = /^\.junction-env\/data\/follownet\/(\d+)\//.exec(posix.normalize(file.path.replaceAll("\\", "/")));
      if (!listed || !match || !allowed.includes(Number(match[1])))
        throw new Error(`G15 ledger: follownet: ${file.path} is not under an allowed article`);
    }
  }
  return ledger;
}

export function loadLedger(path = LEDGER_PATH) {
  const ledger = JSON.parse(readFileSync(path, "utf8"));
  if (ledger.schema !== "g15-data-ledger-v1") throw new Error(`G15 ledger: unexpected schema ${ledger.schema}`);
  validateLedger(ledger);
  // Only the real ledger carries usage records (ledger-usage.mjs); a synthetic or copied ledger is judged by its own rows.
  if (resolve(path) === LEDGER_PATH) markUsed(ledger.datasets);
  return ledger;
}

const hashed = file => typeof file.sha256 === "string" && /^[0-9a-f]{64}$/.test(file.sha256) && Number.isSafeInteger(file.bytes);

/**
 * Throws unless the dataset's role allows the purpose; score_holdout is also refused on a row of the real ledgers that has been
 * used since the lock (ledger-usage.mjs). probe_structural may only leave counts and gzip integrity
 * (pre-flight F4, R10). Every other purpose needs at least one file and every file of the row hashed: a row entered
 * with empty hashes or no files (a holdout day before its fetch and `fill`) refuses fit, develop and score_holdout
 * (Tasks 4+5 rulings).
 */
export function assertUsable(ledger, id, purpose) {
  const dataset = ledger.datasets.find(d => d.id === id);
  if (!dataset) throw new Error(`G15 ledger: unknown dataset ${id}`);
  if (!PURPOSES.includes(purpose)) throw new Error(`G15 ledger: unknown purpose ${purpose}`);
  if (dataset.status !== "local") throw new Error(`G15 ledger: ${id} is ${dataset.status}; ${purpose} not allowed`);
  if (!ALLOWED[dataset.role]?.includes(purpose)) throw new Error(`G15 ledger: ${id} is ${dataset.role}; ${purpose} not allowed`);
  const used = usageOf(dataset);
  if (used && purpose === "score_holdout") throw new Error(`G15 ledger: ${id} has been used (${used.actual}; ${used.source}); score_holdout not allowed`);
  if (purpose === "probe_structural") return;
  // A local row with no files would pass every hash check vacuously (fix round 1).
  if (!dataset.files.length) throw new Error(`G15 ledger: ${id} lists no files; ${purpose} needs verified hashes`);
  const unhashed = dataset.files.filter(file => !hashed(file)).map(file => file.path);
  if (unhashed.length) throw new Error(`G15 ledger: ${id} has unhashed files (${unhashed.join(", ")}); ${purpose} needs verified hashes`);
}

/** assertUsable, then rehash the row's files: any mismatch or missing file refuses the purpose and names the files. */
export async function assertVerified(ledger, id, purpose, root = ROOT) {
  assertUsable(ledger, id, purpose);
  if (purpose === "probe_structural") return;
  const check = await verifyLedger({ ...ledger, datasets: ledger.datasets.filter(d => d.id === id) }, root);
  const bad = [...check.mismatched, ...check.missing].map(row => row.path);
  if (bad.length) throw new Error(`G15 ledger: ${id} files differ from the lock (${bad.join(", ")}); ${purpose} not allowed`);
}

export function hashFile(path) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    let bytes = 0;
    createReadStream(path)
      .on("data", chunk => { hash.update(chunk); bytes += chunk.length; })
      .on("error", reject)
      .on("end", () => resolveHash({ sha256: hash.digest("hex"), bytes }));
  });
}

async function measure(root, path) {
  try {
    return await hashFile(resolve(root, path));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/** Compare every local file with its stored hash. An unfilled hash counts as mismatched. */
export async function verifyLedger(ledger, root = ROOT) {
  const out = { verified: 0, mismatched: [], missing: [] };
  for (const dataset of ledger.datasets) {
    if (dataset.status !== "local") continue;
    for (const file of dataset.files) {
      const got = await measure(root, file.path);
      if (!got) out.missing.push({ id: dataset.id, path: file.path });
      else if (!file.sha256 || got.sha256 !== file.sha256 || got.bytes !== file.bytes) out.mismatched.push({ id: dataset.id, path: file.path });
      else out.verified += 1;
    }
  }
  return out;
}

/** Fill empty sha256 and bytes fields. A stored value that differs from the file is an error, never rewritten. */
export async function fillHashes(ledger, root = ROOT) {
  const out = structuredClone(ledger);
  for (const dataset of out.datasets) {
    if (dataset.status !== "local") continue;
    for (const file of dataset.files) {
      const got = await measure(root, file.path);
      if (!got) throw new Error(`G15 ledger: ${dataset.id} ${file.path} is missing`);
      if (file.sha256 && file.sha256 !== got.sha256) throw new Error(`G15 ledger: stored sha256 differs for ${dataset.id} ${file.path}`);
      if (file.sha256 && file.bytes && file.bytes !== got.bytes) throw new Error(`G15 ledger: stored bytes differ for ${dataset.id} ${file.path}`);
      file.sha256 = got.sha256;
      file.bytes = got.bytes;
    }
  }
  return out;
}

/** The fields `role` and `check` add for a used row; nothing for any other row. */
export function usageReport(row) {
  const used = usageOf(row);
  return used ? { effective_role: used.effective_role, used: { actual: used.actual, source: used.source } } : {};
}

async function main(argv) {
  const [command, id, purpose] = argv;
  if (command === "verify") {
    const result = await verifyLedger(loadLedger());
    console.log(JSON.stringify(result));
    return result.mismatched.length || result.missing.length ? 1 : 0;
  }
  if (command === "fill") {
    const filled = await fillHashes(loadLedger());
    writeFileSync(LEDGER_PATH, `${JSON.stringify(filled, null, 2)}\n`);
    console.log(JSON.stringify({ filled: filled.datasets.reduce((n, d) => n + d.files.length, 0) }));
    return 0;
  }
  if (command === "role") {
    const dataset = loadLedger().datasets.find(d => d.id === id);
    if (!dataset) { console.error(`G15 ledger: unknown dataset ${id}`); return 1; }
    console.log(JSON.stringify({ id: dataset.id, role: dataset.role, contaminated: dataset.contaminated, ...usageReport(dataset) }));
    return 0;
  }
  // check: exit 0 only when the role allows the purpose and every file of the row matches the lock (assertVerified);
  // 1 with the refusal on stderr otherwise. For callers that cannot import this module (parity/fit/lognormal_fit.py).
  if (command === "check") {
    if (!id || !purpose) { console.error("usage: node parity/ledger.mjs check <id> <purpose>"); return 2; }
    const ledger = loadLedger();
    try {
      await assertVerified(ledger, id, purpose);
    } catch (error) {
      console.error(error.message);
      return 1;
    }
    const row = ledger.datasets.find(d => d.id === id);
    console.log(JSON.stringify({ id, purpose, role: row.role, allowed: true, ...usageReport(row) }));
    return 0;
  }
  console.error("usage: node parity/ledger.mjs verify | fill | role <id> | check <id> <purpose>");
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
