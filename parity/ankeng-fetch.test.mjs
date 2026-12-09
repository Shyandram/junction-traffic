import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { createFetcher } from "../research/meso-data-fetch.mjs";
import { computeRegistration } from "../research/meso-register.mjs";
import { loadLedger } from "./ledger.mjs";
import { LEDGER_V2_PATH, loadLedgerV2 } from "./ledger-v2.mjs";
import { ARCHIVE_BASE, REFERENCE_DATE, archiveBytes, fetchDay, holdoutFileNames, listDay, listingHasAll, planFetch, retargetStudy, selectHoldoutMondays, weekdayOf } from "./ankeng-fetch.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REF = ".junction-env/data/ankeng-20250428";
// An unregistered date that can never be a holdout candidate (selection starts after REFERENCE_DATE), so a red run
// of the gate tests can never download real holdout data (progress.md, Tasks 2+3 incident).
const NEVER_CANDIDATE = "2000-01-03";
const haveReference = existsSync(`${REF}/raw`) && existsSync(`${REF}-warmup/raw`);

function syntheticReference() {
  const dir = mkdtempSync(join(tmpdir(), "g15-ref-"));
  for (const [sub, names, start, minutes] of [
    ["main", ["VD_0000.xml.gz", "VDLive_0745.xml.gz", "VDLive_0746.xml.gz"], "2025-04-28T07:44:00+08:00", 2],
    ["warm", ["VDLive_0734.xml.gz"], "2025-04-28T07:33:00+08:00", 1],
  ]) {
    mkdirSync(join(dir, sub, "raw"), { recursive: true });
    for (const name of names) writeFileSync(join(dir, sub, "raw", name), "x");
    writeFileSync(join(dir, sub, "study.json"), JSON.stringify({ start_at: start, minutes, timestamp_at: "start" }));
  }
  return { main: join(dir, "main"), warmup: join(dir, "warm") };
}

test("holdout Mondays skip non-working days and incomplete archives", () => {
  const cal = { non_working: ["2025-05-05"] };
  assert.deepEqual(selectHoldoutMondays(cal, "2025-04-28", 3, iso => iso !== "2025-05-19"), ["2025-05-12", "2025-05-26", "2025-06-02"]);
});

test("the search stops at the window end and returns what it found", () => {
  const cal = { non_working: [] };
  assert.deepEqual(selectHoldoutMondays(cal, "2025-04-28", 5, () => true, { until: "2025-05-20" }), ["2025-05-05", "2025-05-12", "2025-05-19"]);
  assert.deepEqual(selectHoldoutMondays(cal, "2025-04-28", 3, () => false), []);
});

test("weekdayOf agrees with the DGPA calendar for known Mondays", () => {
  assert.equal(weekdayOf("2025-04-28"), 1);
  assert.equal(weekdayOf("2025-05-05"), 1);
  assert.equal(weekdayOf("2025-05-04"), 0);
  assert.equal(weekdayOf("2025-05-10"), 6);
});

test("retargetStudy replaces only the date of start_at", () => {
  const out = retargetStudy({ start_at: "2025-04-28T07:44:00+08:00", minutes: 51, slowdown: { speed_below_kph: 40 } }, "2025-05-12");
  assert.deepEqual(out, { start_at: "2025-05-12T07:44:00+08:00", minutes: 51, slowdown: { speed_below_kph: 40 } });
  assert.throws(() => retargetStudy({ start_at: "bad" }, "2025-05-12"), /start_at/);
});

test("the fetch plan builds archive URLs for the reference file names under the target date", () => {
  const ref = syntheticReference();
  const plan = planFetch("2025-05-12", { referenceRawDir: join(ref.main, "raw"), referenceWarmupRawDir: join(ref.warmup, "raw") });
  assert.deepEqual(plan.main.files.map(f => f.url), ["VDLive_0745.xml.gz", "VDLive_0746.xml.gz", "VD_0000.xml.gz"].map(n => `${ARCHIVE_BASE}20250512/${n}`));
  assert.deepEqual(plan.warmup.files.map(f => f.url), [`${ARCHIVE_BASE}20250512/VDLive_0734.xml.gz`]);
  assert.equal(plan.main.dir, ".junction-env/data/ankeng-20250512");
  assert.equal(plan.warmup.dir, ".junction-env/data/ankeng-20250512-warmup");
});

test("fetch file list mirrors the 2025-04-28 reference", { skip: !haveReference }, () => {
  // The expected names come from the publication window in the reference study (07:45-08:35 main, 07:34-07:44 warm-up), not from readdir.
  const minute = m => `VDLive_${String(Math.floor(m / 60)).padStart(2, "0")}${String(m % 60).padStart(2, "0")}.xml.gz`;
  const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => minute(from + i));
  assert.deepEqual(holdoutFileNames(`${REF}/raw`), [...range(7 * 60 + 45, 8 * 60 + 35), "VD_0000.xml.gz"]);
  assert.deepEqual(holdoutFileNames(`${REF}-warmup/raw`), range(7 * 60 + 34, 7 * 60 + 44));
  const plan = planFetch("2025-04-28", { referenceRawDir: `${REF}/raw`, referenceWarmupRawDir: `${REF}-warmup/raw` });
  const recorded = JSON.parse(readFileSync(`${REF}/sources.json`, "utf8")).files.map(f => f.source_uri);
  assert.deepEqual(plan.main.files.map(f => f.url).sort(), recorded.sort());
});

test("listingHasAll needs every file name in the directory listing", () => {
  const html = '<a href="VD_0000.xml.gz">a</a><a href="VDLive_0745.xml.gz">b</a>';
  assert.equal(listingHasAll(html, ["VD_0000.xml.gz", "VDLive_0745.xml.gz"]), true);
  assert.equal(listingHasAll(html, ["VD_0000.xml.gz", "VDLive_0746.xml.gz"]), false);
});

test("fetchDay writes verified gzip files and a retargeted study.json, and rejects a corrupt archive", async () => {
  const ref = syntheticReference();
  const out = mkdtempSync(join(tmpdir(), "g15-out-"));
  const options = { referenceRawDir: join(ref.main, "raw"), referenceWarmupRawDir: join(ref.warmup, "raw"), outRoot: out };
  const good = async () => gzipSync("<xml/>");
  await fetchDay("2025-05-12", { ...options, fetchBytes: good });
  assert.deepEqual(readdirSync(join(out, "ankeng-20250512", "raw")).sort(), ["VDLive_0745.xml.gz", "VDLive_0746.xml.gz", "VD_0000.xml.gz"]);
  assert.deepEqual(readdirSync(join(out, "ankeng-20250512-warmup", "raw")), ["VDLive_0734.xml.gz"]);
  assert.equal(JSON.parse(readFileSync(join(out, "ankeng-20250512", "study.json"), "utf8")).start_at, "2025-05-12T07:44:00+08:00");
  assert.equal(JSON.parse(readFileSync(join(out, "ankeng-20250512-warmup", "study.json"), "utf8")).start_at, "2025-05-12T07:33:00+08:00");
  await assert.rejects(fetchDay("2025-05-19", { ...options, fetchBytes: async () => Buffer.from("not gzip") }), /gzip/);
  assert.equal(existsSync(join(out, "ankeng-20250519", "raw", "VD_0000.xml.gz")), false);
});

test("fetchDay is gated by the ledger: unregistered and development dates throw before any download", async () => {
  const ref = syntheticReference();
  const out = mkdtempSync(join(tmpdir(), "g15-gate-"));
  let calls = 0;
  const counting = async () => { calls += 1; return gzipSync("<xml/>"); };
  const options = { referenceRawDir: join(ref.main, "raw"), referenceWarmupRawDir: join(ref.warmup, "raw"), outRoot: out, fetchBytes: counting };
  assert.ok(NEVER_CANDIDATE < REFERENCE_DATE);
  await assert.rejects(fetchDay(NEVER_CANDIDATE, options), /unknown dataset ankeng-2000-01-03/);
  await assert.rejects(fetchDay("2025-04-28", options), /ankeng-2025-04-28 is development; probe_structural not allowed/);
  assert.equal(calls, 0);
  assert.deepEqual(readdirSync(out), []);
});

test("the CLI refuses a date the ledger does not allow", () => {
  const run = date => spawnSync(process.execPath, [join(ROOT, "parity/ankeng-fetch.mjs"), "--date", date], { encoding: "utf8", cwd: ROOT });
  assert.ok(NEVER_CANDIDATE < REFERENCE_DATE);
  const unknown = run(NEVER_CANDIDATE);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /unknown dataset ankeng-2000-01-03/);
  // Role refusals of registered days are covered in-process with a stubbed fetch (the gate test above); the CLI test
  // only ever passes a date that can never be a candidate, so no run of it can reach the archive (fix round 1).
  const malformed = run("2025-4-1");
  assert.equal(malformed.status, 2);
});

// Same corridor, same archive: the meso pool guard and the shared paced fetcher apply here too (ruling after the
// Tasks 8+9 review). Pool days come from the committed registration at run time; no date is written here.
const isoOf = (date) => `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;

test("fetchDay refuses a registered meso pool day before any request, even when the ledger allows it", async () => {
  const ref = syntheticReference();
  const out = mkdtempSync(join(tmpdir(), "g15-pool-"));
  let calls = 0;
  const counting = async () => { calls += 1; return gzipSync("<xml/>"); };
  const { permutation } = computeRegistration();
  for (const partition of ["train", "holdout"]) {
    const date = isoOf(permutation.find(p => p.partition === partition).date);
    const ledger = { datasets: [{ id: `ankeng-${date}`, status: "local", role: "holdout", files: [] }] };
    await assert.rejects(fetchDay(date, { referenceRawDir: join(ref.main, "raw"), referenceWarmupRawDir: join(ref.warmup, "raw"), outRoot: out, fetchBytes: counting, ledger }), /registered pool day/);
  }
  assert.equal(calls, 0);
  assert.deepEqual(readdirSync(out), []);
});

test("archiveBytes goes through the shared fetcher: 200 gives bytes, 404 throws, pool-day and G15 holdout URLs are refused", async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return url.endsWith("/gone.xml.gz") ? { status: 404, arrayBuffer: async () => new ArrayBuffer(0) } : { status: 200, arrayBuffer: async () => new TextEncoder().encode("ok").buffer };
  };
  const fetcher = createFetcher({ fetchImpl, minIntervalMs: 0, backoffMs: [0, 0, 0] });
  // 2025-04-28 is the G15 development day: neither a meso pool day nor a G15 holdout day.
  assert.equal((await archiveBytes(`${ARCHIVE_BASE}20250428/VD_0000.xml.gz`, fetcher)).toString(), "ok");
  await assert.rejects(archiveBytes(`${ARCHIVE_BASE}20250428/gone.xml.gz`, fetcher), /HTTP 404/);
  const pool = computeRegistration().permutation[0].date;
  await assert.rejects(archiveBytes(`${ARCHIVE_BASE}${pool}/VD_0000.xml.gz`, fetcher), /registered pool day/);
  // A G15 holdout day of the committed ledger, read at run time (final review M6): refused outside fetchDay's probe.
  const holdout = loadLedger().datasets.find(d => d.role === "holdout" && /^ankeng-\d{4}-\d{2}-\d{2}$/.test(d.id)).id.slice("ankeng-".length).replaceAll("-", "");
  await assert.rejects(archiveBytes(`${ARCHIVE_BASE}${holdout}/VD_0000.xml.gz`, fetcher), /G15 holdout day/);
  assert.equal(urls.length, 2);
});

// fetchDay is the ledger's probe_structural fetch: through the shared fetcher it admits its own holdout day for the
// duration of the call, and only that day (final review M6). v0.9 T6: the days are the v2 replacement days, read from the
// committed v2 ledger at run time; the v1 holdout days are contaminated and no fetch admits them.
test("v09 fetchDay with the v2 ledger admits its replacement day only while it runs, through the shared fetcher", async () => {
  const v2 = loadLedgerV2();
  const [day, other] = v2.raw.datasets.filter(d => d.role === "holdout").map(d => d.id.slice("ankeng-".length));
  const urls = [];
  const fetcher = createFetcher({ fetchImpl: async (url) => { urls.push(url); return { status: 200, arrayBuffer: async () => new Uint8Array(gzipSync("<xml/>")).buffer }; }, minIntervalMs: 0, backoffMs: [0, 0, 0] });
  const ref = syntheticReference();
  const out = mkdtempSync(join(tmpdir(), "g15-probe-"));
  const result = await fetchDay(day, { referenceRawDir: join(ref.main, "raw"), referenceWarmupRawDir: join(ref.warmup, "raw"), outRoot: out, fetcher, ledgerV2Path: LEDGER_V2_PATH });
  assert.equal(result.written, 6);
  assert.equal(urls.length, 4);
  assert.ok(urls.every(url => url.includes(`/${day.replaceAll("-", "")}/`)));
  // Released afterwards, and never covering another day.
  await assert.rejects(archiveBytes(`${ARCHIVE_BASE}${day.replaceAll("-", "")}/VD_0000.xml.gz`, fetcher), /G15 holdout day/);
  await assert.rejects(archiveBytes(`${ARCHIVE_BASE}${other.replaceAll("-", "")}/VD_0000.xml.gz`, fetcher), /G15 holdout day/);
  assert.equal(urls.length, 4);
  // Without the v2 path the v1 gate does not know the day, and the contaminated v1 holdout days are refused with or without it.
  await assert.rejects(fetchDay(day, { referenceRawDir: join(ref.main, "raw"), referenceWarmupRawDir: join(ref.warmup, "raw"), outRoot: out, fetcher }), /unknown dataset/);
  for (const id of v2.contaminated.keys()) {
    const iso = id.slice("ankeng-".length);
    await assert.rejects(fetchDay(iso, { referenceRawDir: join(ref.main, "raw"), referenceWarmupRawDir: join(ref.warmup, "raw"), outRoot: out, fetcher, ledgerV2Path: LEDGER_V2_PATH }), /marked contaminated/, id);
    await assert.rejects(fetchDay(iso, { referenceRawDir: join(ref.main, "raw"), referenceWarmupRawDir: join(ref.warmup, "raw"), outRoot: out, fetcher }), /marked contaminated/, `${id} v1 path`);
  }
  assert.equal(urls.length, 4);
});

test("v09 listDay lists names of a registered day through the v2 probe and refuses alternates and contaminated days", async () => {
  const v2 = loadLedgerV2();
  const [day] = v2.raw.datasets.filter(d => d.role === "holdout").map(d => d.id.slice("ankeng-".length));
  const urls = [];
  const html = '<a href="?C=N;O=D">Name</a><a href="/history/motc20/">Parent</a><a href="VD_0000.xml.gz">a</a><a href="VDLive_0745.xml.gz">b</a>';
  const fetcher = createFetcher({ fetchImpl: async (url) => { urls.push(url); return { status: 200, arrayBuffer: async () => new TextEncoder().encode(html).buffer }; }, minIntervalMs: 0, backoffMs: [0, 0, 0] });
  assert.deepEqual(await listDay(day, { fetcher, ledgerV2Path: LEDGER_V2_PATH }), ["VDLive_0745.xml.gz", "VD_0000.xml.gz"]);
  assert.deepEqual(urls, [`${ARCHIVE_BASE}${day.replaceAll("-", "")}/`]);
  for (const id of [...v2.contaminated.keys(), ...v2.raw.alternates.map(a => a.id)]) await assert.rejects(listDay(id.slice("ankeng-".length), { fetcher, ledgerV2Path: LEDGER_V2_PATH }), /contaminated|alternate/, id);
  await assert.rejects(listDay(day, { fetcher }), /needs the v2 ledger path/);
  assert.equal(urls.length, 1);
});
