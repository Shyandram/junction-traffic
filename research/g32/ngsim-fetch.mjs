// G32 phase A Task 13: hardened US-101 downloader (in-memory page guard, count preflight, counts-only errors and logs).
// Spec §7.2 (docs/superpowers/specs/2026-12-01-g32-av-interaction-validation-design.md); K3 §1.2 ($order=:id, select_columns).
// Note: request pacing (MIN_SPACING_S) is per-process; if a run aborts, wait at least MIN_SPACING_S (41 s) before re-running.
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, statfsSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadLocked } from "./acceptance.mjs";
import { NgsimPageError, logCounts, wrapUnexpected } from "./counts-only.mjs";
import { linkPathFor } from "./ledger.mjs";

export const BASE = "https://data.transportation.gov/resource/8ect-6jqj";
export const EXPECTED_ROWS = 4_802_933; // design spec §7.2; K3 §1.1
export const PAGE = 50_000;             // design spec §7.2; K3 §1.2
export const PAGES = 97;                // design spec §7.2; K3 §1.2
export const MIN_SPACING_S = 41;        // brief (design spec §7.2 / K3 §1.2 require > 40 s)
export const FETCH_TIMEOUT_S = 120;     // assumed: abort hung HTTP requests (not specified in design spec §7.2)
export const USER_AGENT = "research-fetch/1.0"; // brief (generic non-identifying User-Agent)
// Ruling G32A-29 (2026-12-02): two full runs aborted on a transient network TypeError (pages 81 and 53).
// A request that fails at the transport level (connection reset, socket error, body stream terminated,
// timeout) is retried up to NETWORK_RETRIES times, still >= MIN_SPACING_S apart. HTTP statuses, redirects
// and validation failures are never retried.
export const NETWORK_RETRIES = 2;
const RETRYABLE_CODES = new Set([
  "ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EPIPE", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH",
  "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_CLOSED",
]);
/** True only for transport-level failures; a redirect refusal or any other error is not retryable. */
export function isRetryableNetworkError(err) {
  if (!err || err instanceof NgsimPageError) return false;
  if (err.name === "TimeoutError") return true;
  if (!(err instanceof TypeError)) return false;
  const cause = err.cause;
  if (cause && /redirect/i.test(String(cause.message ?? ""))) return false;
  if (cause && RETRYABLE_CODES.has(cause.code)) return true;
  return err.message === "terminated";
}

const MS_PER_S = 1000;
const HTTP_OK = 200;
const PAGE_PAD = 3; // page-000.csv .. page-096.csv (brief & Task 12 ledger)
const EXIT_OK = 0;
const EXIT_FAIL = 1;
const EXIT_USAGE = 2;

const CH_LF = 10;
const CH_CR = 13;
const CH_QUOTE = 34;
const CH_COMMA = 44;

/** Registered aggregate count URL (US-101 only). */
export function countUrl() {
  return `${BASE}.json?$select=count(*)&$where=location%3D%27us-101%27`;
}

/** Registered paginated CSV URL for `offset` (0..4,800,000 in steps of 50,000). */
export function pageUrl(offset, selectColumns = loadLocked("B").select_columns) {
  const maxOffset = (PAGES - 1) * PAGE;
  if (!Number.isInteger(offset) || offset < 0 || offset > maxOffset || offset % PAGE !== 0) {
    throw new Error(`ngsim: invalid offset (must be a multiple of ${PAGE} in 0..${maxOffset})`);
  }
  if (!Array.isArray(selectColumns) || selectColumns.length === 0 || !selectColumns.includes("location")) {
    throw new NgsimPageError("ngsim: select_columns must include location");
  }
  return `${BASE}.csv?$select=${selectColumns.join(",")}&$where=location%3D%27us-101%27&$order=:id&$limit=${PAGE}&$offset=${offset}`;
}

/** Parse the Socrata `[{"count":"4802933"}]` response without ever quoting the response body. */
export function parseCount(body) {
  if (typeof body !== "string") {
    throw new NgsimPageError("ngsim: invalid count response (non-string)");
  }
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new NgsimPageError("ngsim: invalid count response (malformed JSON)");
  }
  if (!Array.isArray(parsed) || parsed.length !== 1 || !parsed[0] || typeof parsed[0] !== "object") {
    throw new NgsimPageError("ngsim: invalid count response (unexpected shape)");
  }
  const raw = parsed[0].count;
  if (typeof raw !== "string" && typeof raw !== "number") {
    throw new NgsimPageError("ngsim: invalid count response (missing count)");
  }
  if (typeof raw === "string" && raw.trim() === "") {
    throw new NgsimPageError("ngsim: invalid count response (empty count)");
  }
  const count = Number(raw);
  if (!Number.isInteger(count) || count < 0) {
    throw new NgsimPageError("ngsim: invalid count response (non-integer count)");
  }
  return count;
}

function readHeaderRecord(csvText, pageIndex) {
  const len = csvText.length;
  let pos = 0;
  const header = [];
  while (true) {
    if (pos < len && csvText.charCodeAt(pos) === CH_QUOTE) {
      pos++;
      let value = "";
      let closed = false;
      while (pos < len) {
        const ch = csvText.charCodeAt(pos);
        if (ch === CH_QUOTE) {
          if (pos + 1 < len && csvText.charCodeAt(pos + 1) === CH_QUOTE) {
            value += '"';
            pos += 2;
          } else {
            pos++;
            closed = true;
            break;
          }
        } else {
          value += csvText[pos];
          pos++;
        }
      }
      if (!closed) throw new NgsimPageError(`page ${pageIndex}: malformed CSV header`);
      header.push(value);
    } else {
      const start = pos;
      while (pos < len) {
        const ch = csvText.charCodeAt(pos);
        if (ch === CH_COMMA || ch === CH_LF || ch === CH_CR) break;
        if (ch === CH_QUOTE) throw new NgsimPageError(`page ${pageIndex}: malformed CSV header`);
        pos++;
      }
      header.push(csvText.slice(start, pos));
    }

    if (pos >= len) break;
    const sep = csvText.charCodeAt(pos);
    if (sep === CH_COMMA) {
      pos++;
      continue;
    }
    if (sep === CH_CR) {
      if (pos + 1 < len && csvText.charCodeAt(pos + 1) === CH_LF) {
        pos += 2;
        break;
      }
      throw new NgsimPageError(`page ${pageIndex}: malformed CSV header`);
    }
    if (sep === CH_LF) {
      pos++;
      break;
    }
    throw new NgsimPageError(`page ${pageIndex}: malformed CSV header`);
  }
  return { header, nextPos: pos };
}

/**
 * Validate a CSV page in memory per RFC 4180: verifies header matches `expectedColumns`, quote balance,
 * column count, `location === "us-101"` on every row, and exact expected row count for `pageIndex`.
 */
export function checkPage(csvText, pageIndex, expectedColumns = loadLocked("B").select_columns) {
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= PAGES) {
    throw new NgsimPageError("ngsim: invalid page index");
  }
  if (!Array.isArray(expectedColumns) || expectedColumns.length === 0 || !expectedColumns.includes("location")) {
    throw new NgsimPageError("ngsim: expectedColumns must include location");
  }
  if (typeof csvText !== "string" || csvText.length === 0) {
    throw new NgsimPageError(`page ${pageIndex}: empty response`);
  }

  const { header, nextPos } = readHeaderRecord(csvText, pageIndex);
  const numCols = header.length;
  if (numCols !== expectedColumns.length) {
    throw new NgsimPageError(`page ${pageIndex}: header mismatch (expected ${expectedColumns.length} columns, got ${numCols})`);
  }
  for (let i = 0; i < numCols; i++) {
    if (header[i].trim().toLowerCase() !== expectedColumns[i].toLowerCase()) {
      throw new NgsimPageError(`page ${pageIndex}: header columns mismatch (expected ${expectedColumns.length} columns)`);
    }
  }
  const locIdx = expectedColumns.indexOf("location");

  const len = csvText.length;
  let pos = nextPos;
  let rowCount = 0;
  let foreignCount = 0;

  while (pos < len) {
    let col = 0;
    let locOk = false;
    while (true) {
      if (pos < len && csvText.charCodeAt(pos) === CH_QUOTE) {
        pos++;
        let value = col === locIdx ? "" : null;
        let closed = false;
        while (pos < len) {
          const ch = csvText.charCodeAt(pos);
          if (ch === CH_QUOTE) {
            if (pos + 1 < len && csvText.charCodeAt(pos + 1) === CH_QUOTE) {
              if (value !== null) value += '"';
              pos += 2;
            } else {
              pos++;
              closed = true;
              break;
            }
          } else {
            if (value !== null) value += csvText[pos];
            pos++;
          }
        }
        if (!closed) {
          throw new NgsimPageError(`page ${pageIndex}: malformed CSV at row ${rowCount + 1}`);
        }
        if (col === locIdx) locOk = value === "us-101";
      } else {
        const start = pos;
        while (pos < len) {
          const ch = csvText.charCodeAt(pos);
          if (ch === CH_COMMA || ch === CH_LF || ch === CH_CR) break;
          if (ch === CH_QUOTE) {
            throw new NgsimPageError(`page ${pageIndex}: malformed CSV at row ${rowCount + 1}`);
          }
          pos++;
        }
        if (col === locIdx) {
          locOk = pos - start === 6 && csvText.startsWith("us-101", start);
        }
      }

      col++;
      if (pos >= len) break;
      const sep = csvText.charCodeAt(pos);
      if (sep === CH_COMMA) {
        pos++;
        continue;
      }
      if (sep === CH_CR) {
        if (pos + 1 < len && csvText.charCodeAt(pos + 1) === CH_LF) {
          pos += 2;
          break;
        }
        throw new NgsimPageError(`page ${pageIndex}: malformed CSV at row ${rowCount + 1}`);
      }
      if (sep === CH_LF) {
        pos++;
        break;
      }
      throw new NgsimPageError(`page ${pageIndex}: malformed CSV at row ${rowCount + 1}`);
    }

    if (col !== numCols) {
      throw new NgsimPageError(`page ${pageIndex}: column count mismatch at row ${rowCount + 1}`);
    }
    if (!locOk) foreignCount++;
    rowCount++;
  }

  if (foreignCount > 0) {
    throw new NgsimPageError(`page ${pageIndex}: ${foreignCount} non-us-101 rows`);
  }
  const expectedRows = pageIndex === PAGES - 1 ? EXPECTED_ROWS - (PAGES - 1) * PAGE : PAGE;
  if (rowCount !== expectedRows) {
    throw new NgsimPageError(`page ${pageIndex}: expected ${expectedRows} rows, got ${rowCount}`);
  }
  return { rows: rowCount };
}

function defaultSleep(seconds) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, seconds * MS_PER_S));
}

function assertStoreOutsideOrIgnored(resolvedStore) {
  const realStore = realpathSync(resolvedStore);
  const rp = spawnSync("git", ["-C", realStore, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (rp.error || rp.status === null) {
    throw new NgsimPageError("ngsim: unable to verify storeDir is outside git work trees");
  }
  if (rp.status !== 0) {
    if (rp.status === 128 && /not a git repository/i.test(rp.stderr ?? "")) {
      return;
    }
    throw new NgsimPageError("ngsim: unable to verify storeDir is outside git work trees");
  }
  const top = (rp.stdout ?? "").trim();
  if (!top) {
    throw new NgsimPageError("ngsim: unable to verify storeDir is outside git work trees");
  }
  const realTop = realpathSync(top);
  if (realStore === realTop) {
    throw new NgsimPageError("ngsim: storeDir cannot be the repository root");
  }
  const ci = spawnSync("git", ["-C", realTop, "check-ignore", "-q", "--", realStore], { stdio: "ignore" });
  if (ci.error || ci.status !== 0) {
    throw new NgsimPageError("ngsim: storeDir inside a git work tree must be git-ignored");
  }
}

function checkLinkTarget(linkPath, resolvedStore) {
  let st;
  try {
    st = lstatSync(linkPath);
  } catch (err) {
    if (err?.code === "ENOENT") return "absent";
    throw err;
  }
  if (!st.isSymbolicLink()) {
    throw new NgsimPageError("ngsim: linkPath already exists and is not a symlink");
  }
  const target = readlinkSync(linkPath);
  if (!isAbsolute(target) || resolve(dirname(linkPath), target) !== resolvedStore) {
    throw new NgsimPageError("ngsim: linkPath already points to a different store");
  }
  return "matches";
}

// Ruling G32A-28 (user, 2026-12-01: no bulk data on the system disk): the store lives on the data disk
// mounted at STORE_MOUNT, and the fetch refuses to start unless MIN_FREE_BYTES are free there, so a full
// disk cannot abort it half-way. The mount is the one the checkout lives on (no environment override: the module has no hook).
export const STORE_MOUNT = fileURLToPath(new URL("../../", import.meta.url));
export const MIN_FREE_BYTES = 5 * 1024 ** 3;
function defaultFreeBytes(dir) {
  const s = statfsSync(dir);
  return s.bavail * s.bsize;
}

/**
 * Download all 97 NGSIM US-101 pages with lock verification, empty data-disk store checks (G32A-28),
 * count preflight, >= 41 s request spacing, in-memory page validation, and absolute symlink setup.
 */
export async function fetchUs101({
  storeDir,
  linkPath = linkPathFor(),
  fetchImpl = fetch,
  sleep = defaultSleep,
  now = () => Date.now(),
  storeDev = null, // resolved lazily inside the store stage, after the lock check (STORE_MOUNT may not exist on CI)
  freeBytes = defaultFreeBytes,
  log = () => {},
  lockLoader = () => loadLocked("B"),
} = {}) {
  const locked = lockLoader();
  const selectColumns = locked?.select_columns;
  if (!Array.isArray(selectColumns) || selectColumns.length === 0 || !selectColumns.includes("location")) {
    throw new Error("ngsim: lockLoader must return select_columns including location");
  }
  const logFn = log ?? (() => {});

  const resolvedStore = await wrapUnexpected(async () => {
    if (typeof storeDir !== "string" || !storeDir) {
      throw new NgsimPageError("ngsim: storeDir is required");
    }
    const target = resolve(storeDir);
    const st = statSync(target);
    if (!st.isDirectory()) {
      throw new NgsimPageError("ngsim: storeDir is not a directory");
    }
    if (st.dev !== (storeDev ?? statSync(STORE_MOUNT).dev)) {
      throw new NgsimPageError(`ngsim: storeDir is not on the data device (${STORE_MOUNT})`);
    }
    if (!(freeBytes(target) >= MIN_FREE_BYTES)) {
      throw new NgsimPageError("ngsim: storeDir has less than MIN_FREE_BYTES free space");
    }
    assertStoreOutsideOrIgnored(target);
    if (readdirSync(target).length > 0) {
      throw new NgsimPageError("ngsim: storeDir is not empty");
    }
    checkLinkTarget(linkPath, target);
    return target;
  }, { stage: "store" });

  let lastRequestMs = null;
  async function pacedFetch(url, stage, page) {
    if (lastRequestMs !== null) {
      const minMs = MIN_SPACING_S * MS_PER_S;
      while (now() - lastRequestMs < minMs) {
        const waitS = (minMs - (now() - lastRequestMs)) / MS_PER_S;
        await sleep(waitS);
      }
    }
    lastRequestMs = now();
    const res = await fetchImpl(url, {
      headers: { "User-Agent": USER_AGENT },
      redirect: "error",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_S * MS_PER_S),
    });
    lastRequestMs = now();
    if (!res || res.status !== HTTP_OK) {
      const pagePart = page !== undefined && page !== null ? ` page ${page}` : "";
      throw new NgsimPageError(`ngsim: HTTP status ${res?.status ?? "unknown"} at ${stage}${pagePart}`);
    }
    const text = await res.text();
    lastRequestMs = now();
    return text;
  }

  async function fetchWithRetry(url, stage, page) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await pacedFetch(url, stage, page);
      } catch (err) {
        if (attempt >= NETWORK_RETRIES || !isRetryableNetworkError(err)) throw err;
        lastRequestMs = now();
        logCounts(logFn, { page: page ?? -1, retry: attempt + 1, network_error: true });
      }
    }
  }

  await wrapUnexpected(async () => {
    const body = await fetchWithRetry(countUrl(), "count", null);
    const count = parseCount(body);
    if (count !== EXPECTED_ROWS) {
      throw new NgsimPageError(`ngsim: count ${count} does not match expected ${EXPECTED_ROWS}`);
    }
    logCounts(logFn, { stage_count: true, rows: count });
  }, { stage: "count" });

  const writtenPages = [];
  let totalRows = 0;

  try {
    for (let page = 0; page < PAGES; page++) {
      await wrapUnexpected(async () => {
        const csvText = await fetchWithRetry(pageUrl(page * PAGE, selectColumns), "page", page);
        const { rows } = checkPage(csvText, page, selectColumns);
        const pagePath = join(resolvedStore, `page-${String(page).padStart(PAGE_PAD, "0")}.csv`);
        writtenPages.push(pagePath);
        writeFileSync(pagePath, csvText, "utf8");
        totalRows += rows;
        logCounts(logFn, { page, rows, ok: true });
      }, { stage: "page", page });
    }

    await wrapUnexpected(async () => {
      if (totalRows !== EXPECTED_ROWS) {
        throw new NgsimPageError(`ngsim: total rows ${totalRows} does not match expected ${EXPECTED_ROWS}`);
      }
    }, { stage: "total" });

    await wrapUnexpected(async () => {
      mkdirSync(dirname(linkPath), { recursive: true });
      if (checkLinkTarget(linkPath, resolvedStore) === "absent") {
        symlinkSync(resolvedStore, linkPath);
      }
      logCounts(logFn, { pages: PAGES, rows: totalRows, ok: true });
    }, { stage: "symlink" });
  } catch (err) {
    for (const p of writtenPages) rmSync(p, { force: true });
    throw err;
  }

  return { pages: PAGES, rows: totalRows };
}

const USAGE = "usage: node research/g32/ngsim-fetch.mjs --store <dir>\n";

function parseCliArgs(argv) {
  if (!Array.isArray(argv) || argv.length !== 2) return null;
  if (argv[0] !== "--store" || typeof argv[1] !== "string" || argv[1].length === 0 || argv[1].startsWith("--")) {
    return null;
  }
  return argv[1];
}

/** CLI entry point; accepts `--store <dir>` only and prints counts or error class/message without stack traces. */
export async function main({ argv, deps = {}, out = process.stdout, err = process.stderr } = {}) {
  const storeDir = parseCliArgs(argv);
  if (!storeDir) {
    err.write(USAGE);
    return EXIT_USAGE;
  }
  try {
    await fetchUs101({
      ...deps,
      storeDir,
      log: deps.log ?? ((obj) => out.write(`${JSON.stringify(obj)}\n`)),
    });
    return EXIT_OK;
  } catch (error) {
    const name = error?.name || "Error";
    const msg = error?.message || "unexpected error";
    err.write(`${name}: ${msg}\n`);
    return EXIT_FAIL;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main({ argv: process.argv.slice(2), out: process.stdout, err: process.stderr });
}
