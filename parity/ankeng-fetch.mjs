// Fetch Ankeng holdout days from the public Freeway Bureau VD archive (data.gov.tw 37662, Open Government Data License v1.0).
// The reference day 2025-04-28 fixes the file set. Downloaded gzip files are checked by gunzipSync integrity only:
// no XML is parsed and no value is read (plan R10), so a holdout day stays unopened until its one scored run.
// `fetchDay` refuses any date the ledger does not register for probe_structural (pre-flight F4).
// Every request goes through the meso fetcher (research/meso-data-fetch.mjs): the archive's 41 s (terms item 10),
// paced across processes by the shared stamp <ENV_ROOT>/data/tisvcloud-last-request, and the G17 pool guard, since
// this is the same N3S corridor in the same archive (ruling after the G17 Tasks 8+9 review). A registered meso pool
// day is refused before the ledger and any request. The shared fetcher also refuses every G15 holdout day; fetchDay,
// the ledger's probe_structural fetch, admits its own day for the duration of the call (G17 final review M6).
// `--select` lists candidate Mondays through the same fetcher and is now refused on the holdout days.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { admitStructuralProbe, assertNotPoolDay, createFetcher } from "../research/meso-data-fetch.mjs";
import { assertUsable, loadLedger } from "./ledger.mjs";
import { assertUsableV2, loadLedgerV2 } from "./ledger-v2.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
export const ARCHIVE_BASE = "https://tisvcloud.freeway.gov.tw/history/motc20/VD/";
export const DATA_DIR = ".junction-env/data";
export const REFERENCE_DATE = "2025-04-28";
/** Search window for holdout Mondays (plan R16, `assumed`): the archive must serve complete days inside it. */
export const SEARCH_END = "2025-07-31";
export const CALENDAR_PATH = join(ROOT, "research/fixtures/g15/dgpa-2025-calendar.json");

// Civil-day arithmetic on integers: no clock, no Date.
function toDays(iso) {
  const [y0, m, d] = iso.split("-").map(Number);
  const y = m <= 2 ? y0 - 1 : y0;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function fromDays(z0) {
  const z = z0 + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  const y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** 0 = Sunday ... 6 = Saturday. 1970-01-01 was a Thursday. */
export function weekdayOf(iso) {
  return (((toDays(iso) + 4) % 7) + 7) % 7;
}

/** First `count` working Mondays after `afterIso` whose archive is complete, searched up to `until`. Returns fewer when the window runs out. */
export function selectHoldoutMondays(calendar, afterIso, count, available, { until = SEARCH_END } = {}) {
  const nonWorking = new Set(calendar.non_working);
  const found = [];
  const end = toDays(until);
  for (let day = toDays(afterIso) + 1; day <= end && found.length < count; day += 1) {
    const iso = fromDays(day);
    if (weekdayOf(iso) === 1 && !nonWorking.has(iso) && available(iso)) found.push(iso);
  }
  return found;
}

export function holdoutFileNames(referenceRawDir) {
  return readdirSync(referenceRawDir).filter(name => name.endsWith(".xml.gz")).sort();
}

const compact = iso => iso.replaceAll("-", "");

export function planFetch(date, { referenceRawDir, referenceWarmupRawDir }) {
  const part = (suffix, referenceDir) => ({
    dir: `${DATA_DIR}/ankeng-${compact(date)}${suffix}`,
    reference: dirname(referenceDir),
    files: holdoutFileNames(referenceDir).map(name => ({ name, url: `${ARCHIVE_BASE}${compact(date)}/${name}` })),
  });
  return { main: part("", referenceRawDir), warmup: part("-warmup", referenceWarmupRawDir) };
}

/** Replace the date of `start_at` and keep time and offset. */
export function retargetStudy(study, date) {
  const match = /^\d{4}-\d{2}-\d{2}(T.*)$/.exec(study.start_at ?? "");
  if (!match) throw new Error(`G15 fetch: study start_at is not an ISO timestamp: ${study.start_at}`);
  return { ...study, start_at: `${date}${match[1]}` };
}

export function listingHasAll(html, names) {
  return names.every(name => html.includes(`href="${name}"`));
}

let archive;
/** Bytes of one archive URL through the shared paced, pool-guarded fetcher; a 404 is an error here, as before. */
export async function archiveBytes(url, fetcher = (archive ??= createFetcher())) {
  const response = await fetcher.get(url);
  if (response.status !== 200) throw new Error(`G15 fetch: ${url}: HTTP ${response.status}`);
  return response.bytes;
}

/** Download one day, verify every gzip, then write all files. Existing files are kept, never overwritten. */
// `fetcher` (default: the shared archive fetcher) or `fetchBytes` (a test stub that bypasses the shared fetcher).
// `ledgerV2Path` (v0.9, ruling C16) switches the gate to the merged v1 + v2 ledger (parity/ledger-v2.mjs): a day the v2 ledger
// marks contaminated or lists as an unpromoted alternate is refused for every purpose, a v2 replacement day is admitted for
// probe_structural. Absent, the default path is the v1 ledger exactly as before. `ledgerPath` only points the v1 side elsewhere (tests).
export async function fetchDay(date, { referenceRawDir, referenceWarmupRawDir, outRoot = join(ROOT, DATA_DIR), fetcher, fetchBytes, concurrency = 4, ledgerPath, ledger = loadLedger(ledgerPath), ledgerV2Path } = {}) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) assertNotPoolDay(compact(date));
  // Gate order. Before any download, the day is entered in research/fixtures/g15/data-ledger.json as
  // `role: "holdout"`, `status: "local"`, with every file path listed and `sha256`/`bytes` empty. While any hash is
  // empty, assertUsable refuses every purpose except `probe_structural` (this fetch), and `ledger verify` fails, until
  // `node parity/ledger.mjs fill` writes the hashes. There is no separate `pending` status (Tasks 4+5 rulings).
  // Downloading is a structural probe of a holdout day: only gzip integrity may leave it (pre-flight F4, R10).
  // v2 mode: the same entry, in data-ledger-v2.json (`files: null` before the download), is the registration.
  const v2 = ledgerV2Path ? loadLedgerV2({ ledgerV2Path, ...(ledgerPath ? { ledgerPath } : {}) }) : null;
  if (v2) assertUsableV2(v2, `ankeng-${date}`, "probe_structural");
  else assertUsable(ledger, `ankeng-${date}`, "probe_structural");
  // Through the shared fetcher, the probe admits this one holdout day. The shared fetcher's holdout guard holds the v1 holdout
  // days and (v0.9 T6) the v2 replacement days, alternates and contaminated days: a v2 day is admitted only here, by the v2
  // probe, which re-checks the merged ledger (assertUsableV2); a contaminated day or an alternate is never admitted.
  const release = fetchBytes ? () => {} : admitStructuralProbe(date, v2 ? { ledgerV2: v2 } : undefined);
  try {
    return await download(date, { referenceRawDir, referenceWarmupRawDir, outRoot, concurrency, fetchBytes: fetchBytes ?? ((url) => archiveBytes(url, fetcher)) });
  } finally {
    release();
  }
}

/**
 * File names of one registered day's archive directory listing (v0.9 T6 covariate check): names only, from the HTML index.
 * Same gate as fetchDay (probe_structural, v2 ledger required). No archive file is requested and nothing is parsed.
 */
export async function listDay(date, { fetcher, ledgerV2Path, ledgerPath } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) throw new Error(`G15 fetch: bad date ${date}`);
  assertNotPoolDay(compact(date));
  if (!ledgerV2Path) throw new Error("G15 fetch: listDay needs the v2 ledger path");
  const v2 = loadLedgerV2({ ledgerV2Path, ...(ledgerPath ? { ledgerPath } : {}) });
  assertUsableV2(v2, `ankeng-${date}`, "probe_structural");
  const release = admitStructuralProbe(date, { ledgerV2: v2 });
  try {
    const html = (await archiveBytes(`${ARCHIVE_BASE}${compact(date)}/`, fetcher)).toString("utf8");
    return [...html.matchAll(/href="([^"?/][^"]*)"/g)].map(match => match[1]).sort();
  } finally {
    release();
  }
}

async function download(date, { referenceRawDir, referenceWarmupRawDir, outRoot, fetchBytes, concurrency }) {
  const plan = planFetch(date, { referenceRawDir, referenceWarmupRawDir });
  const staged = [];
  for (const part of [plan.main, plan.warmup]) {
    const dir = join(outRoot, basename(part.dir));
    const pending = part.files.filter(file => !existsSync(join(dir, "raw", file.name)));
    for (let i = 0; i < pending.length; i += concurrency) {
      const batch = await Promise.all(pending.slice(i, i + concurrency).map(async file => {
        const bytes = await fetchBytes(file.url);
        try { gunzipSync(bytes); } catch (error) { throw new Error(`G15 fetch: ${file.url} is not a valid gzip file (${error.message})`); }
        return { path: join(dir, "raw", file.name), bytes };
      }));
      staged.push(...batch);
    }
    const study = retargetStudy(JSON.parse(readFileSync(join(part.reference, "study.json"), "utf8")), date);
    staged.push({ path: join(dir, "study.json"), bytes: Buffer.from(`${JSON.stringify(study, null, 2)}\n`), keep: true });
  }
  let written = 0;
  for (const item of staged) {
    if (item.keep && existsSync(item.path)) continue;
    mkdirSync(dirname(item.path), { recursive: true });
    writeFileSync(item.path, item.bytes);
    written += 1;
  }
  return { date, written, directories: [plan.main.dir, plan.warmup.dir] };
}

async function selectFromArchive() {
  const calendar = JSON.parse(readFileSync(CALENDAR_PATH, "utf8"));
  const referenceRawDir = join(ROOT, DATA_DIR, "ankeng-20250428", "raw");
  const referenceWarmupRawDir = join(ROOT, DATA_DIR, "ankeng-20250428-warmup", "raw");
  const names = [...holdoutFileNames(referenceRawDir), ...holdoutFileNames(referenceWarmupRawDir)];
  const complete = new Map();
  for (let day = toDays(REFERENCE_DATE) + 1; day <= toDays(SEARCH_END); day += 1) {
    const iso = fromDays(day);
    if (weekdayOf(iso) !== 1 || calendar.non_working.includes(iso)) continue;
    const html = (await archiveBytes(`${ARCHIVE_BASE}${compact(iso)}/`)).toString("utf8"); // refused on meso pool days
    complete.set(iso, listingHasAll(html, names));
  }
  const selected = selectHoldoutMondays(calendar, REFERENCE_DATE, 3, iso => complete.get(iso) === true);
  return { window: [REFERENCE_DATE, SEARCH_END], complete: Object.fromEntries(complete), selected };
}

async function main(argv) {
  const flag = name => argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined;
  if (argv.includes("--select")) {
    console.log(JSON.stringify(await selectFromArchive(), null, 2));
    return 0;
  }
  const date = flag("--date");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) { console.error("usage: node parity/ankeng-fetch.mjs --date YYYY-MM-DD [--ledger-v2 PATH] [--data-root DIR] [--list] | --select"); return 2; }
  // --data-root: the data directory that holds the reference day and receives the download (a worktree has no .junction-env).
  const dataRoot = flag("--data-root") ? resolve(flag("--data-root")) : join(ROOT, DATA_DIR);
  const ledgerV2Path = flag("--ledger-v2") ? resolve(flag("--ledger-v2")) : undefined;
  if (argv.includes("--list")) {
    console.log(JSON.stringify({ date, names: await listDay(date, { ledgerV2Path }) }));
    return 0;
  }
  const referenceRawDir = join(dataRoot, "ankeng-20250428", "raw");
  const referenceWarmupRawDir = join(dataRoot, "ankeng-20250428-warmup", "raw");
  console.log(JSON.stringify(await fetchDay(date, { referenceRawDir, referenceWarmupRawDir, outRoot: dataRoot, ledgerV2Path })));
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
