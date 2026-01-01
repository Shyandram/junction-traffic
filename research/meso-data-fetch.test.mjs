// Cross-process pacing (final review I2) and the G15 holdout guard (final review M6) of the shared tisvcloud fetcher.
// Every stamp lives in a temp dir and the clock is injected; no test touches the real data dir or the network.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";

import { loadLedger } from "../parity/ledger.mjs";
import { ARCHIVE_MIN_INTERVAL_MS, admitStructuralProbe, createFetcher, createHoldoutGuard, PACING_STAMP } from "./meso-data-fetch.mjs";
import { ENV_ROOT } from "./meso-references.mjs";

const scratch = mkdtempSync(join(tmpdir(), "meso-fetch-pacing-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
let n = 0;
const stampPath = () => join(scratch, `stamp-${++n}`, "tisvcloud-last-request");
const ok = { status: 200, arrayBuffer: async () => new TextEncoder().encode("x").buffer };
const URL = "https://tisvcloud.freeway.gov.tw/history/motc20/VD/20250428/VDLive_0745.xml.gz"; // G15 development day

// A fake wall clock: sleep advances it, and every sleep is recorded.
function fakeClock(start = 1_800_000_000_000) {
  const clock = { t: start, sleeps: [], now: () => clock.t, sleep: async (ms) => { clock.sleeps.push(ms); clock.t += ms; } };
  return clock;
}
const readStamp = (path) => Number(readFileSync(path, "utf8").trim());

test("the default stamp is <ENV_ROOT>/data/tisvcloud-last-request, and building a fetcher touches nothing", () => {
  assert.equal(PACING_STAMP, join(ENV_ROOT, "data", "tisvcloud-last-request"));
  assert.equal(createFetcher().stampPath, PACING_STAMP);
  // An injected fetchImpl never reaches the real stamp unless a stamp path is given.
  assert.equal(createFetcher({ fetchImpl: async () => ok, minIntervalMs: 0 }).stampPath, null);
});

test("a missing stamp means no wait; every attempt writes the time it fires", async () => {
  const clock = fakeClock();
  const path = stampPath();
  const fetcher = createFetcher({ fetchImpl: async () => ok, minIntervalMs: ARCHIVE_MIN_INTERVAL_MS, stampPath: path, clock });
  await fetcher.get(URL);
  assert.deepEqual(clock.sleeps, []);
  assert.equal(readStamp(path), clock.t);
  const first = clock.t;
  await fetcher.get(URL);
  assert.equal(clock.t - first, ARCHIVE_MIN_INTERVAL_MS);
  assert.equal(readStamp(path), first + ARCHIVE_MIN_INTERVAL_MS);
});

test("the first attempt of a process waits until last_at + 41 s written by another caller", async () => {
  const clock = fakeClock();
  const path = stampPath();
  // Another caller (e.g. parity/ankeng-fetch.mjs in another process) fired 10 s ago on the same stamp.
  await createFetcher({ fetchImpl: async () => ok, minIntervalMs: ARCHIVE_MIN_INTERVAL_MS, stampPath: path, clock: { ...clock, now: () => clock.t - 10000 } }).get(URL);
  const last = readStamp(path);
  const fires = [];
  await createFetcher({ fetchImpl: async () => { fires.push(clock.t); return ok; }, minIntervalMs: ARCHIVE_MIN_INTERVAL_MS, stampPath: path, clock }).get(URL);
  assert.deepEqual(clock.sleeps, [31000]);
  assert.deepEqual(fires, [last + ARCHIVE_MIN_INTERVAL_MS]);
  assert.equal(readStamp(path), fires[0]);
});

test("retries are attempts: each one waits its 41 s and moves the stamp", async () => {
  const clock = fakeClock();
  const path = stampPath();
  const fires = [];
  let calls = 0;
  const fetchImpl = async () => { fires.push(clock.t); return ++calls < 3 ? { status: 500 } : ok; };
  const fetcher = createFetcher({ fetchImpl, minIntervalMs: ARCHIVE_MIN_INTERVAL_MS, stampPath: path, clock, backoffMs: [0, 0, 0] });
  await fetcher.get(URL);
  assert.equal(fires.length, 3);
  for (let k = 1; k < fires.length; k++) assert.ok(fires[k] - fires[k - 1] >= ARCHIVE_MIN_INTERVAL_MS, `gap ${fires[k] - fires[k - 1]}`);
  assert.equal(readStamp(path), fires.at(-1));
});

test("concurrent workers on one stamp never fire closer than 41 s", async () => {
  const clock = fakeClock();
  const path = stampPath();
  const fires = [];
  const fetchImpl = async () => { fires.push(clock.t); return ok; };
  const a = createFetcher({ fetchImpl, minIntervalMs: ARCHIVE_MIN_INTERVAL_MS, stampPath: path, clock });
  const b = createFetcher({ fetchImpl, minIntervalMs: ARCHIVE_MIN_INTERVAL_MS, stampPath: path, clock });
  await Promise.all([a.get(URL), b.get(URL), a.get(URL), b.get(URL), a.get(URL)]);
  fires.sort((x, y) => x - y);
  assert.equal(fires.length, 5);
  for (let k = 1; k < fires.length; k++) assert.ok(fires[k] - fires[k - 1] >= ARCHIVE_MIN_INTERVAL_MS, `gap ${fires[k] - fires[k - 1]}`);
});

test("a stamp more than 41 s in the future, or unreadable, is corrupt and fails loudly before any request", async () => {
  for (const content of [String(1_800_000_000_000 + ARCHIVE_MIN_INTERVAL_MS + 1), "not a time"]) {
    const clock = fakeClock();
    const path = stampPath();
    let calls = 0;
    const counting = createFetcher({ fetchImpl: async () => { calls++; return ok; }, minIntervalMs: ARCHIVE_MIN_INTERVAL_MS, stampPath: path, clock, backoffMs: [0, 0, 0] });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    await assert.rejects(counting.get(URL), /pacing stamp .* corrupt/);
    assert.equal(calls, 0);
    assert.equal(readFileSync(path, "utf8"), content, "a corrupt stamp is left for inspection");
  }
  // Exactly 41 s ahead is not corrupt (the wait is then 82 s).
  const clock = fakeClock();
  const path = stampPath();
  const fetcher = createFetcher({ fetchImpl: async () => ok, minIntervalMs: ARCHIVE_MIN_INTERVAL_MS, stampPath: path, clock });
  await fetcher.get(URL); // creates the directory
  writeFileSync(path, String(clock.t + ARCHIVE_MIN_INTERVAL_MS));
  clock.sleeps.length = 0;
  await fetcher.get(URL);
  assert.deepEqual(clock.sleeps, [2 * ARCHIVE_MIN_INTERVAL_MS]);
});

test("a lock left by a dead process is cleared; the lock file is gone after every attempt", async () => {
  const clock = fakeClock();
  const path = stampPath();
  const fetcher = createFetcher({ fetchImpl: async () => ok, minIntervalMs: ARCHIVE_MIN_INTERVAL_MS, stampPath: path, clock });
  await fetcher.get(URL);
  assert.equal(existsSync(`${path}.lock`), false);
  writeFileSync(`${path}.lock`, "2147483646"); // a pid no process has
  await fetcher.get(URL);
  assert.equal(existsSync(`${path}.lock`), false);
});

// ---- M6: G15 holdout days. Synthetic ledger rows only; no real holdout date is written in this file. ----
const syntheticLedger = {
  schema: "g15-data-ledger-v1",
  datasets: [
    { id: "ankeng-2031-02-03", role: "holdout", status: "local", files: [] },
    { id: "ankeng-2031-02-10", role: "holdout", status: "missing", files: [] },
    { id: "ankeng-2031-01-27", role: "development", status: "local", files: [] },
    { id: "amit-X01", role: "holdout", status: "local", files: [{ path: "a", sha256: "2031020320310203203102032031020320310203203102032031020320310203" }] },
  ],
};
const VD = (compact) => `https://tisvcloud.freeway.gov.tw/history/motc20/VD/${compact}/VDLive_0745.xml.gz`;

test("the holdout guard refuses every role-holdout date of the ledger, by its id only", () => {
  const guard = createHoldoutGuard({ ledger: syntheticLedger });
  assert.throws(() => guard.check(VD("20310203")), /G15 holdout day/);
  assert.throws(() => guard.check(VD("20310210")), /G15 holdout day/); // refused whatever its status
  guard.check(VD("20310127")); // development
  guard.check("https://example.test/203102032031"); // digits inside a longer run are not a date token
  assert.equal(guard.isHoldoutDay("20310203"), true);
  assert.equal(guard.isHoldoutDay("20310127"), false);
});

test("a structural probe admits one holdout day through the ledger's probe_structural rule, until released", () => {
  const guard = createHoldoutGuard({ ledger: syntheticLedger });
  const release = guard.admitStructuralProbe("2031-02-03");
  guard.check(VD("20310203"));
  assert.throws(() => guard.check(VD("20310210")), /G15 holdout day/);
  release();
  assert.throws(() => guard.check(VD("20310203")), /G15 holdout day/);
  // The ledger decides: a missing row refuses probe_structural, and so do a development day and an unknown day.
  assert.throws(() => guard.admitStructuralProbe("2031-02-10"), /missing; probe_structural not allowed/);
  assert.throws(() => guard.admitStructuralProbe("2031-01-27"), /not a G15 holdout day/);
  assert.throws(() => guard.admitStructuralProbe("2031-03-03"), /not a G15 holdout day/);
});

// The committed ledger, read at run time: the shared fetcher refuses its holdout dates for any caller.
test("the shared fetcher refuses the committed ledger's holdout dates unless the structural probe admits them", async () => {
  const holdouts = loadLedger().datasets.filter((d) => d.role === "holdout" && /^ankeng-\d{4}-\d{2}-\d{2}$/.test(d.id)).map((d) => d.id.slice("ankeng-".length));
  assert.ok(holdouts.length > 0);
  let calls = 0;
  const fetcher = createFetcher({ fetchImpl: async () => { calls++; return ok; }, minIntervalMs: 0, backoffMs: [0, 0, 0] });
  for (const iso of holdouts) await assert.rejects(fetcher.get(VD(iso.replaceAll("-", ""))), /G15 holdout day/);
  assert.equal(calls, 0);
  const release = admitStructuralProbe(holdouts[0]);
  try {
    assert.equal((await fetcher.get(VD(holdouts[0].replaceAll("-", "")))).status, 200);
  } finally {
    release();
  }
  await assert.rejects(fetcher.get(VD(holdouts[0].replaceAll("-", ""))), /G15 holdout day/);
  assert.equal(calls, 1);
});
