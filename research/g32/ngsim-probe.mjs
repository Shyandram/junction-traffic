// G32 phase A Task 15: US-101 structural probe (quality counts only).
// Streams each page line-by-line via readPage, verifies Lock B and the G32 ledger first,
// wraps all data-processing failures with wrapUnexpected (stage, page, and error class only),
// and writes only { attribution, counts, pages } with no trajectory row content.
import { closeSync, mkdirSync, openSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { pathToFileURL } from "node:url";
import { ROOT, loadLocked } from "./acceptance.mjs";
import { wrapUnexpected } from "./counts-only.mjs";
import { assertG32Usable, loadG32Ledger } from "./ledger.mjs";
import { FT_TO_M, parseRow } from "./ngsim-detector.mjs";
import { qualityCounts } from "./ngsim-quality.mjs";

export const EXPECTED_ROWS = 4_802_933; // design spec §7.2; K3 §1.1
export const PAGES = 97; // design spec §7.2; K3 §1.2
export const RESULTS_REL_PATH = "research/g32/results/ngsim-us101-quality-counts.json";
export const RESULTS_PATH = join(ROOT, RESULTS_REL_PATH);

const DATASET_ID = "ngsim-us101";
const PURPOSE = "probe_structural";
const STREAM_CHUNK_BYTES = 65_536; // assumed: 64 KiB read buffer keeps per-page streaming memory O(1) while limiting syscalls
const EXIT_OK = 0;
const EXIT_FAIL = 1;
const EXIT_USAGE = 2;
const USAGE = "usage: node research/g32/ngsim-probe.mjs\n";

/** Synchronously stream UTF-8 lines from `filePath` in fixed-size chunks without loading the page into memory. */
export function* streamPageLines(filePath) {
  const fd = openSync(filePath, "r");
  const buf = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
  const decoder = new StringDecoder("utf8");
  let carry = "";
  try {
    while (true) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      carry += decoder.write(buf.subarray(0, n));
      let start = 0;
      while (true) {
        const nl = carry.indexOf("\n", start);
        if (nl === -1) break;
        let line = carry.slice(start, nl);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        yield line;
        start = nl + 1;
      }
      if (start > 0) carry = carry.slice(start);
    }
    carry += decoder.end();
    if (carry.length > 0) {
      if (carry.endsWith("\r")) carry = carry.slice(0, -1);
      yield carry;
    }
  } finally {
    closeSync(fd);
  }
}

function parseCsvLine(line) {
  if (!line.includes('"')) return line.split(",");
  const fields = [];
  const len = line.length;
  let pos = 0;
  while (true) {
    if (pos < len && line[pos] === '"') {
      pos++;
      let value = "";
      let closed = false;
      while (pos < len) {
        const ch = line[pos];
        if (ch === '"') {
          if (pos + 1 < len && line[pos + 1] === '"') {
            value += '"';
            pos += 2;
          } else {
            pos++;
            closed = true;
            break;
          }
        } else {
          value += ch;
          pos++;
        }
      }
      if (!closed) throw new SyntaxError("malformed CSV record");
      fields.push(value);
      if (pos >= len) break;
      if (line[pos] !== ",") throw new SyntaxError("malformed CSV record");
      pos++;
    } else {
      const start = pos;
      while (pos < len && line[pos] !== ",") {
        if (line[pos] === '"') throw new SyntaxError("malformed CSV record");
        pos++;
      }
      fields.push(line.slice(start, pos));
      if (pos >= len) break;
      pos++;
    }
  }
  return fields;
}

function resolveSafePagePath(root, relPath) {
  if (typeof relPath !== "string" || relPath.length === 0) throw new Error("invalid page path");
  if (isAbsolute(relPath) || relPath.split(/[\\/]/).includes("..")) throw new Error("invalid page path");
  const rootAbs = resolve(root);
  const target = resolve(rootAbs, relPath);
  const rel = relative(rootAbs, target);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error("invalid page path");
  return target;
}

function headerMatches(header, expectedColumns) {
  if (!Array.isArray(header) || header.length === 0) return false;
  if (!Array.isArray(expectedColumns) || expectedColumns.length === 0) return true;
  if (header.length !== expectedColumns.length) return false;
  for (let i = 0; i < header.length; i++) {
    if (String(header[i]).trim().toLowerCase() !== String(expectedColumns[i]).toLowerCase()) return false;
  }
  return true;
}

function isIntegerTree(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
  return Object.values(obj).every((v) => Number.isInteger(v) || isIntegerTree(v));
}

function buildAttribution(cfg, dataset) {
  const match = /Accessed (\d{4}-\d{2}-\d{2})/.exec(String(dataset?.license ?? ""));
  if (!match) throw new Error("ledger license missing Accessed date");
  if (typeof cfg?.attribution !== "string" || !cfg.attribution.includes("{ACCESSED}")) {
    throw new Error("locked attribution template missing placeholder");
  }
  const attribution = cfg.attribution.replaceAll("{ACCESSED}", match[1]);
  if (attribution.includes("{ACCESSED}")) throw new Error("attribution still contains placeholder");
  return attribution;
}

/**
 * Verify Lock B and G32 ledger usability, then stream each ledger page through `parseRow` and `qualityCounts`.
 * Any failure while reading or counting is replaced by `wrapUnexpected` with stage, page, and error class only.
 */
export async function probeQuality({
  ledger,
  root = ROOT,
  readPage = streamPageLines,
  lockLoader = () => loadLocked("B"),
} = {}) {
  const cfg = lockLoader();
  const activeLedger = ledger === undefined ? loadG32Ledger() : ledger;
  assertG32Usable(DATASET_ID, PURPOSE, activeLedger);

  const ctx = { stage: "ledger", page: null };
  return wrapUnexpected(async () => {
    const dataset = activeLedger.datasets.find((d) => d.id === DATASET_ID);
    if (!Array.isArray(dataset?.files) || dataset.files.length === 0) {
      throw new Error("ledger lists no files");
    }
    const pagePaths = dataset.files.map((f) => resolveSafePagePath(root, f.path));
    const ftToM = cfg?.ft_to_m ?? FT_TO_M;
    if (typeof ftToM !== "number" || !Number.isFinite(ftToM) || ftToM <= 0) {
      throw new Error("invalid ft_to_m");
    }
    const selectColumns = cfg?.select_columns;

    let pass = 0;
    const rowsFactory = function* () {
      pass++;
      const stage = pass === 1 ? "pass1" : "pass2";
      for (let pageIndex = 0; pageIndex < pagePaths.length; pageIndex++) {
        ctx.stage = stage;
        ctx.page = pageIndex;
        const iter = readPage(pagePaths[pageIndex]);
        if (!iter || typeof iter[Symbol.iterator] !== "function") {
          throw new TypeError("readPage must return an iterable");
        }
        let header = null;
        let pageRows = 0;
        for (const line of iter) {
          if (typeof line !== "string") throw new TypeError("readPage must yield strings");
          const fields = parseCsvLine(line);
          if (header === null) {
            if (!headerMatches(fields, selectColumns)) throw new Error("header mismatch");
            header = fields;
            continue;
          }
          if (fields.length !== header.length) throw new Error("column count mismatch");
          const row = parseRow(fields, header, ftToM);
          if (row.location !== "us-101") throw new Error("non-us-101 row");
          pageRows++;
          yield row;
        }
        if (header === null) throw new Error("empty page");
        if (pageRows === 0) throw new Error("page has no data rows");
      }
      ctx.page = null;
      ctx.stage = "quality";
    };

    ctx.stage = "quality";
    ctx.page = null;
    const counts = qualityCounts(rowsFactory, cfg);
    if (!isIntegerTree(counts)) throw new Error("qualityCounts returned non-integer values");
    return counts;
  }, ctx);
}

/** CLI entry point; accepts no path or lock flags and prints only the counts file path and key count. */
export async function main({ argv = [], deps = {}, out = process.stdout, err = process.stderr } = {}) {
  if (!Array.isArray(argv) || argv.length > 0) {
    err.write(USAGE);
    return EXIT_USAGE;
  }
  const root = deps.root ?? ROOT;
  const lockLoader = deps.lockLoader ?? (() => loadLocked("B"));
  const ledgerLoader = deps.ledgerLoader ?? loadG32Ledger;
  const readPage = deps.readPage ?? streamPageLines;
  const outPath = deps.outPath ?? RESULTS_PATH;
  const expectedPages = deps.expectedPages ?? PAGES;
  const expectedRows = deps.expectedRows ?? EXPECTED_ROWS;

  try {
    const cfg = lockLoader();
    const ledger = ledgerLoader();
    const counts = await probeQuality({ ledger, root, readPage, lockLoader: () => cfg });
    const dataset = ledger.datasets.find((d) => d.id === DATASET_ID);

    const payload = await wrapUnexpected(async () => {
      if (dataset.files.length !== expectedPages) throw new Error("unexpected page count");
      if (counts.rows + counts.nonfinite_rows !== expectedRows) throw new Error("unexpected total row count");
      if (!isIntegerTree(counts)) throw new Error("non-integer counts");
      return {
        attribution: buildAttribution(cfg, dataset),
        counts,
        pages: dataset.files.length,
      };
    }, { stage: "validate" });

    await wrapUnexpected(async () => {
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    }, { stage: "write" });

    const displayPath = outPath === RESULTS_PATH ? RESULTS_REL_PATH : outPath;
    out.write(`${JSON.stringify({ path: displayPath, keys: Object.keys(counts).length })}\n`);
    return EXIT_OK;
  } catch (error) {
    const name = error?.name || "Error";
    const msg = error?.message || "unexpected error";
    err.write(`${name}: ${msg}\n`);
    return EXIT_FAIL;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main({ argv: process.argv.slice(2), out: process.stdout, err: process.stderr });
}
