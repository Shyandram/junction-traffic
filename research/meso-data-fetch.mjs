// Paced HTTP fetcher for the 高公局 tisvcloud archive (spec §3.4, plan Task 8), with the pool-day guard and the
// Task 10 allow path, scoped to the registered walk of the fetch CLI (meso-data-cli.mjs).
import { createHash } from "node:crypto";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { gunzipSync, gzipSync } from "node:zlib";

import { buildObservedVdSeries } from "./freeway-vd-study.mjs";
import { parseFreewayVdInventory, parseFreewayVdLive } from "./freeway-vd.mjs";
import { eventDay, excerptEvents } from "./meso-data-events.mjs";
import { excerptVdInventory, excerptVdLive, selectCorridorDetectors } from "./meso-data-vd.mjs";
import { FIXTURES, computeRegistration, registrationMismatches } from "./meso-register.mjs";
import { ENV_ROOT } from "./meso-references.mjs";
import { assertUsable, loadLedger } from "../parity/ledger.mjs";
import { LEDGER_V2_PATH, assertUsableV2, loadLedgerV2 } from "../parity/ledger-v2.mjs";

// tisvcloud 使用下載資料應注意事項 (版本 202605061553) item 10: 重複擷取資料週期間距應大於40秒. Request starts are
// spaced by 41 s (ruling after the Tasks 8+9 NEEDS_CONTEXT); every request counts, including 404s and retries.
export const ARCHIVE_MIN_INTERVAL_MS = 41000;
// The pacing clock is module-level, so every fetcher in one process shares the spacing (ruling after the Tasks 8+9
// review): two fetchers cannot together fetch faster than one. Fetchers with an injected fetchImpl and no stamp use it.
let nextStart = 0;

// Cross-process pacing (final review I2). Every real-network attempt, from every caller (research/meso-data-cli.mjs,
// parity/ankeng-fetch.mjs), checks and sets one shared stamp under an exclusive lock: the stamp holds the wall time
// (ms since the epoch) at which the last attempt fired. An attempt fires only when now ≥ stamp + minIntervalMs;
// otherwise it releases the lock, sleeps the remainder and checks again. A missing stamp means no wait. A stamp more
// than ARCHIVE_MIN_INTERVAL_MS in the future, or one that is not an integer, is corrupt: the attempt fails loudly,
// is never retried, and the file is left for inspection. The lock is never held across a sleep or a request.
export const PACING_STAMP = join(ENV_ROOT, "data", "tisvcloud-last-request");
const LOCK_TRIES = 400; // 400 × 5 ms: the holder only reads and writes one small file
const pause = new Int32Array(new SharedArrayBuffer(4));
const pidAlive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
};
function withLock(stampPath, body) {
  const lockPath = `${stampPath}.lock`;
  mkdirSync(dirname(stampPath), { recursive: true });
  let fd = null;
  for (let k = 0; fd === null; k++) {
    try {
      fd = openSync(lockPath, "wx");
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      let holder;
      try { holder = Number(readFileSync(lockPath, "utf8").trim()); } catch (gone) { if (gone.code === "ENOENT") continue; throw gone; }
      if (Number.isSafeInteger(holder) && holder > 0 && !pidAlive(holder)) { rmSync(lockPath, { force: true }); continue; } // dead holder
      if (k >= LOCK_TRIES) throw Object.assign(new Error(`tisvcloud pacing lock ${lockPath} is held (pid ${holder || "unknown"}); remove it if no fetch is running`), { noRetry: true });
      Atomics.wait(pause, 0, 0, 5);
    }
  }
  try {
    writeSync(fd, String(process.pid));
    return body();
  } finally {
    closeSync(fd);
    unlinkSync(lockPath);
  }
}
// Returns 0 once this attempt holds the slot (the stamp is then this attempt's time), else the ms still to wait.
function claimSlot(stampPath, minIntervalMs, now) {
  return withLock(stampPath, () => {
    const t = now();
    let last = null;
    if (existsSync(stampPath)) {
      const text = readFileSync(stampPath, "utf8").trim();
      last = /^\d+$/.test(text) ? Number(text) : NaN;
      if (!Number.isSafeInteger(last) || last - t > ARCHIVE_MIN_INTERVAL_MS) {
        throw Object.assign(new Error(`tisvcloud pacing stamp ${stampPath} is corrupt (${JSON.stringify(text.slice(0, 40))}, now ${t}): more than ${ARCHIVE_MIN_INTERVAL_MS} ms ahead or not a time; inspect it before any fetch`), { noRetry: true });
      }
    }
    if (last !== null && t < last + minIntervalMs) return last + minIntervalMs - t;
    const temp = `${stampPath}.${process.pid}.tmp`;
    writeFileSync(temp, `${t}\n`);
    renameSync(temp, stampPath);
    return 0;
  });
}
const realClock = { now: () => Date.now(), sleep: (ms, signal) => delay(ms, undefined, { signal }) };

// Concurrency, retries and backoff are `// assumed` (plan Global Constraints, ruling F12). A spacing below 41 s is
// refused unless fetchImpl is injected, so the real network is always paced (ruling, reviewer note (a)).
// `onRequest(url)` is called before every HTTP attempt (retries included); the fetch CLI counts requests with it.
export function createFetcher(options = {}) {
  const {
    fetchImpl = globalThis.fetch, concurrency = 4, minIntervalMs = ARCHIVE_MIN_INTERVAL_MS, retries = 3, userAgent = "junction-research-fetch/1",
    backoffMs = [1000, 2000, 4000], onRequest = () => {}, clock = realClock,
  } = options;
  // The real stamp is used only on the real network (no injected fetchImpl); tests pass a temp stampPath and a clock.
  const stampPath = options.stampPath ?? (options.fetchImpl === undefined ? PACING_STAMP : null);
  if (options.fetchImpl === undefined && !(minIntervalMs >= ARCHIVE_MIN_INTERVAL_MS)) {
    throw new Error(`createFetcher: minIntervalMs ${minIntervalMs} is below ${ARCHIVE_MIN_INTERVAL_MS} (archive terms item 10); only an injected fetchImpl may use it`);
  }
  let active = 0;
  const waiting = [];
  const acquire = () => new Promise((resolve) => {
    if (active < concurrency) { active++; resolve(); } else waiting.push(resolve);
  });
  const release = () => {
    const next = waiting.shift();
    if (next) next(); else active--;
  };
  async function attempt(url, signal) {
    // Space request starts by minIntervalMs across all workers of all fetchers (and, with a stamp, of all processes).
    // The wait honours the signal, and the signal is checked again before the request, so a failure stops the queue.
    if (stampPath !== null) {
      for (let wait = claimSlot(stampPath, minIntervalMs, clock.now); wait > 0; wait = claimSlot(stampPath, minIntervalMs, clock.now)) {
        await clock.sleep(wait, signal);
        signal?.throwIfAborted();
      }
    } else {
      const now = performance.now();
      const start = Math.max(now, nextStart);
      nextStart = start + minIntervalMs;
      if (start > now) await delay(start - now, undefined, { signal });
    }
    signal?.throwIfAborted();
    try {
      onRequest(url);
    } catch (error) {
      throw Object.assign(error, { noRetry: true }); // e.g. the CLI request cap: never retried
    }
    const response = await fetchImpl(url, { headers: { "user-agent": userAgent } });
    if (response.status === 200) return { status: 200, bytes: Buffer.from(await response.arrayBuffer()) };
    if (response.status === 404) return { status: 404 };
    throw new Error(`HTTP ${response.status}`);
  }
  return {
    // `signal` (optional) cancels a queued or retrying request before its next attempt.
    async get(url, { signal } = {}) {
      defaultGuard().check(url); // not injectable; pool days pass only through a registered walk's admit
      defaultHoldoutGuard().check(url); // not injectable; G15 holdout days pass only through admitStructuralProbe
      await acquire();
      try {
        let lastError;
        for (let k = 0; k <= retries; k++) {
          if (k > 0) await delay(backoffMs[Math.min(k - 1, backoffMs.length - 1)]);
          signal?.throwIfAborted();
          try {
            return await attempt(url, signal);
          } catch (error) {
            if (signal?.aborted) throw signal.reason ?? error;
            if (error?.noRetry) throw error;
            lastError = error;
          }
        }
        throw new Error(`fetch ${url}: ${lastError.message} after ${retries + 1} attempts`);
      } finally {
        release();
      }
    },
    minIntervalMs,
    stampPath,
  };
}

// ---- G15 holdout days (final review M6; v0.9 T6: the v2 ledger). ----
// The shared fetcher refuses every date of a role-holdout row of research/fixtures/g15/data-ledger.json, read from the
// row id (ankeng-YYYY-MM-DD) and held as hashes. v0.9 (controller ruling at T6, STEP 0) adds the v2 ledger
// (research/fixtures/g15/data-ledger-v2.json, parity/ledger-v2.mjs): its replacement holdout rows, its unpromoted
// alternates and its contamination marks are held the same way. Contaminated days and alternates are never admitted;
// a v2 replacement day is admitted only by the v2 probe (fetchDay with ledgerV2Path), which re-checks the ledger with
// assertUsableV2. The v1 probe cannot admit a v2-only or contaminated day.
// The only exception to the refusal is parity/ankeng-fetch.mjs fetchDay, the ledger's probe_structural fetch:
// admitStructuralProbe re-checks the ledger (assertUsable / assertUsableV2, probe_structural) and admits that one day
// until the returned release is called.
const isoDateOf = (id) => /^ankeng-(\d{4}-\d{2}-\d{2})$/.exec(id)?.[1] ?? null;
const dayKey = (iso) => sha256(String(iso).replaceAll("-", ""));
// `ledgerV2` is a merged ledger from loadLedgerV2. Default: with the default v1 ledger, the committed v2 ledger when the
// file exists (an invalid file fails closed); with a custom v1 ledger (tests), none.
export function createHoldoutGuard({ ledger, ledgerV2 } = {}) {
  const customV1 = ledger !== undefined;
  const v1 = ledger ?? loadLedger();
  const v2 = ledgerV2 !== undefined ? ledgerV2 : customV1 || !existsSync(LEDGER_V2_PATH) ? null : loadLedgerV2();
  const held = new Map(); // sha256(YYYYMMDD) → ledger row id
  const v1Held = new Set();
  const never = new Map(); // contaminated and alternate days: no admission at all
  const v2Only = new Set(); // v2 replacement days: admissible through the v2 probe only
  for (const dataset of v1.datasets) {
    const iso = dataset.role === "holdout" ? isoDateOf(dataset.id) : null;
    if (iso) { held.set(dayKey(iso), dataset.id); v1Held.add(dayKey(iso)); }
  }
  if (v2) {
    for (const row of v2.raw.datasets) {
      const iso = row.role === "holdout" ? isoDateOf(row.id) : null;
      if (iso) { held.set(dayKey(iso), row.id); v2Only.add(dayKey(iso)); }
    }
    for (const row of v2.raw.alternates) {
      const iso = isoDateOf(row.id);
      if (iso) { held.set(dayKey(iso), row.id); never.set(dayKey(iso), "an unpromoted alternate"); }
    }
    for (const mark of v2.raw.contamination) {
      const iso = isoDateOf(mark.id);
      if (iso) { held.set(dayKey(iso), mark.id); never.set(dayKey(iso), "marked contaminated"); }
    }
  }
  const probing = new Set();
  const isHoldoutDay = (compact) => held.has(sha256(compact));
  return {
    isHoldoutDay,
    check(url) {
      for (const [token] of String(url).matchAll(/(?<!\d)\d{8}(?!\d)/g)) {
        if (isHoldoutDay(token) && !probing.has(sha256(token))) throw new Error("refusing a G15 holdout day (only the ledger's probe_structural fetch may request it)");
      }
    },
    // `probeLedgerV2` (a loadLedgerV2 result) selects the v2 probe; without it only a v1 holdout day can be admitted.
    admitStructuralProbe(isoDate, { ledgerV2: probeLedgerV2 } = {}) {
      const key = dayKey(isoDate);
      const id = held.get(key);
      if (never.has(key)) throw new Error(`admitStructuralProbe: ${id} is ${never.get(key)}; no purpose allowed`);
      if (probeLedgerV2) {
        // A day outside the shared guard's holdout set (a synthetic ledger in tests) admits trivially: nothing refuses it.
        assertUsableV2(probeLedgerV2, `ankeng-${isoDate}`, "probe_structural");
      } else {
        if (!id || !v1Held.has(key)) throw new Error(v2Only.has(key) ? "admitStructuralProbe: a v2 replacement day needs the v2 probe (fetchDay with ledgerV2Path)" : "admitStructuralProbe: not a G15 holdout day");
        assertUsable(v1, id, "probe_structural");
      }
      probing.add(key);
      return () => probing.delete(key);
    },
  };
}
let sharedHoldout;
function defaultHoldoutGuard() {
  sharedHoldout ??= createHoldoutGuard();
  return sharedHoldout;
}
export const admitStructuralProbe = (isoDate, options) => defaultHoldoutGuard().admitStructuralProbe(isoDate, options);

// Entry checks run before any request, whatever fetcher the caller passes, so a stub cannot bypass the URL check in
// get() (review of Tasks 8+9). assertNotPoolDay ignores the allow path (parity/ankeng-fetch); assertDayAdmitted
// (fetchDay, fetchM04A) accepts a pool day only while the registered fetch admits it.
export function assertNotPoolDay(...dates) {
  for (const date of dates) {
    if (defaultGuard().isPoolDay(date)) throw new Error("refusing a registered pool day (no allow path for this caller)");
  }
}
export function assertDayAdmitted(date, { needsNextDay = false } = {}) {
  if (defaultHoldoutGuard().isHoldoutDay(date) || (needsNextDay && defaultHoldoutGuard().isHoldoutDay(nextDate(date)))) {
    throw new Error("refusing a G15 holdout day (only the ledger's probe_structural fetch may request it)");
  }
  const guard = defaultGuard();
  if (guard.isPoolDay(date) && !isAllowed(date)) throw new Error("refusing a registered pool day (not admitted by the registered fetch)");
  // An admitted day also admits its single D+1 VDLive_0000 file (ruling, reviewer note (b)); nothing else of D+1.
  if (needsNextDay && guard.isPoolDay(nextDate(date)) && !isAllowed(date)) throw new Error("refusing a registered pool day (D+1 of a day not admitted)");
}

// ---- Allow path (Task 10, walk-scoped after the Task 10 review). ----
// Train and holdout days are admitted alike: both are screened under the same rules, and openMesoDay keeps holdout
// days closed for fitting. There is no exported way to admit a chosen date. A registered walk admits only the next
// day of the committed permutation (recomputed from the committed calendar and rules, not read from the data
// directory) that is unfinished in its data directory and whose partition quota is open, plus that day's single
// D+1 VDLive_0000 (reviewer note (b)). One day at a time; held as hashes, like the pool itself.
// Residual: the data directory is the caller's; a caller who plants finished day.json files can move the walk
// forward, but only in permutation order.
const allowed = new Set();
const isAllowed = (date) => allowed.has(sha256(date));

// A day is finished when its day.json exists and it is excluded, or it is included and its M04A is recorded.
export function dayFinished(dayDir) {
  const dayPath = join(dayDir, "day.json");
  if (!existsSync(dayPath)) return false;
  if (JSON.parse(readFileSync(dayPath, "utf8")).status !== "included") return true;
  const sourcesPath = join(dayDir, "sources.json");
  return existsSync(sourcesPath) && JSON.parse(readFileSync(sourcesPath, "utf8")).m04a !== undefined;
}

export function createRegisteredWalk({ dataDir, quotas }) {
  const permutation = defaultGuard().permutation();
  // The day the CLI loop would fetch next, from the files on disk at the time of the call.
  const nextDay = () => {
    const included = { train: 0, holdout: 0 };
    for (const entry of permutation) {
      if (included.train >= quotas.train && included.holdout >= quotas.holdout) return null;
      if (included[entry.partition] >= quotas[entry.partition]) continue;
      const dayDir = join(dataDir, entry.date);
      if (!dayFinished(dayDir)) return entry;
      if (JSON.parse(readFileSync(join(dayDir, "day.json"), "utf8")).status === "included") included[entry.partition]++;
    }
    return null;
  };
  return {
    admit(date) {
      const next = nextDay();
      if (!next || next.date !== date) throw new Error("refusing a registered pool day (not the walk's next permutation day)");
      const key = sha256(date);
      allowed.clear();
      allowed.add(key);
      return () => allowed.delete(key);
    },
  };
}

// One header for every day's sources.json (fetchDay and fetchM04A both write it).
export const SOURCE_HEADER = {
  provider: "交通部高速公路局", license: "https://data.gov.tw/license", license_name: "政府資料開放授權條款",
  attribution: "交通部高速公路局「交通資料庫」",
  terms: "https://tisvcloud.freeway.gov.tw/history/ (使用下載資料應注意事項, 版本 202605061553; item 9 attribution, item 10 more than 40 s between repeated fetches)",
};

let shared;
function defaultGuard() {
  shared ??= createPoolGuard();
  return shared;
}

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

// Every registered pool day (train and holdout) is refused unless a registered walk admitted it. Membership is
// recomputed from the committed calendar and rules, checked against registration.json, and held only as hashes.
export function createPoolGuard({ fixtures = FIXTURES } = {}) {
  const stored = JSON.parse(readFileSync(join(fixtures, "registration.json"), "utf8"));
  const { registration, permutation } = computeRegistration(fixtures);
  const mismatches = registrationMismatches(stored, registration);
  if (mismatches.length) throw new Error(`pool guard: registration mismatch (${mismatches.join(", ")})`);
  const pool = new Set(permutation.map((p) => sha256(p.date)));
  const isPoolDay = (date) => pool.has(sha256(date));
  return {
    isPoolDay,
    permutation: () => permutation.map((entry) => ({ ...entry })),
    check(url) {
      // Any 8-digit run in the URL counts: /VD/<date>/, M04A_<date>.tar.gz, TDCS_M04A_<date>_HHMMSS.csv.
      for (const [token] of String(url).matchAll(/(?<!\d)\d{8}(?!\d)/g)) {
        if (!isPoolDay(token) || isAllowed(token)) continue;
        if (String(url) === `${ARCHIVE}/VD/${token}/VDLive_0000.xml.gz` && isAllowed(previousDate(token))) continue; // note (b)
        throw new Error("refusing a URL on a registered pool day (not admitted by the registered fetch)");
      }
    },
  };
}

// ---- One day of VD and LiveEvents (plan Task 8). ----
const ARCHIVE = "https://tisvcloud.freeway.gov.tw/history/motc20";
export const hhmm = (minute) => `${String(Math.floor(minute / 60)).padStart(2, "0")}${String(minute % 60).padStart(2, "0")}`;
const shiftDate = (date, days) => new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8) + days)).toISOString().slice(0, 10).replace(/-/g, "");
export const nextDate = (date) => shiftDate(date, 1);
const previousDate = (date) => shiftDate(date, -1);

// Rules v2 sampling (scaled-down Task 10 ruling): VDLive every minute of the window, LiveEvents and M04A every
// rules.sampling.*_minutes. File VDLive_HHMM holds DataCollectTime HHMM−1 (DataCollectTime is the minute start; the
// 2025-04-28 publication files 07:45–08:35 carry labels 07:44–08:34, docs/engine-field-validation-results.md), so
// minute m is read from file m+1, and minute 23:59 from (D+1)/VDLive_0000.
const minuteOf = (text) => {
  const match = /^(\d{2}):(\d{2})$/.exec(String(text));
  if (!match || +match[2] > 59) throw new Error(`samplePlan: bad time ${text}`);
  return +match[1] * 60 + +match[2];
};
export function samplePlan(rules) {
  const { window, sampling } = rules;
  if (!window || !sampling) throw new Error("samplePlan: rules need window and sampling (rules v2)");
  const from = minuteOf(window.from);
  const to = minuteOf(window.to);
  if (!(from >= 0 && from < to && to <= 1440) || window.minutes !== to - from) throw new Error(`samplePlan: bad window ${JSON.stringify(window)}`);
  if (rules.vd?.bin_by !== "DataCollectTime" || sampling.vd_minutes !== 1) throw new Error("samplePlan: VD must be every minute, binned by DataCollectTime");
  const every = (step) => {
    if (!Number.isSafeInteger(step) || step < 1) throw new Error(`samplePlan: bad step ${step}`);
    const out = [];
    for (let m = from; m < to; m += step) out.push(m);
    return out;
  };
  return {
    from, to, minutes: to - from, needsNextDay: to === 1440,
    vd: every(1).map((m) => (m + 1 === 1440 ? { minute: m, next_day: true, time: "0000" } : { minute: m, next_day: false, time: hhmm(m + 1) })),
    events: every(sampling.events_minutes).map(hhmm),
    m04a: every(sampling.m04a_minutes).map((m) => `${hhmm(m)}00`),
  };
}
const readJsonIf = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null);
const updateTime = (xml) => /<UpdateTime>([^<]*)<\/UpdateTime>/.exec(xml)?.[1] ?? null;

export async function fetchDay(date, { fetcher, dataDir, corridor, rules, partition }) {
  if (!/^\d{8}$/.test(date)) throw new Error(`fetchDay: bad date ${date}`);
  const plan = samplePlan(rules);
  assertDayAdmitted(date, { needsNextDay: plan.needsNextDay });
  const dayDir = join(dataDir, date);
  const previous = readJsonIf(join(dayDir, "sources.json"));
  const previousDay = readJsonIf(join(dayDir, "day.json"));
  // Entries this function does not own (e.g. fetchM04A's) are kept as they are.
  const owned = (source) => source.file?.startsWith("events/") || source.file?.startsWith("vd/");
  const foreign = (previous?.sources ?? []).filter((source) => !owned(source));
  // A partial log makes an interrupted run resumable: every written excerpt is appended as one JSON line.
  const partialPath = join(dayDir, "sources.partial.jsonl");
  const logged = existsSync(partialPath) ? readFileSync(partialPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
  const known = new Map([...(previous?.sources ?? []).filter(owned), ...logged.filter((entry) => entry.file)].map((source) => [source.url, source]));
  mkdirSync(dayDir, { recursive: true });
  // Ruling F20: a 404 is not refetched on resume, whether the earlier run finished or not.
  const knownMissing = new Set([...(previousDay?.missing_files ?? []), ...logged.filter((entry) => entry.status === 404).map((entry) => entry.url)]);
  let failure = null; // the first error stops the remaining requests of this run
  const abort = new AbortController();
  const sources = [];
  const missing = [];

  // Returns the excerpt text, or null for a missing file. Resumes from a file whose fixture_sha256 still matches.
  async function obtain(fileDate, url, file, transform) {
    const path = join(dayDir, file);
    const old = known.get(url);
    if (old && old.file === file && existsSync(path)) {
      const bytes = readFileSync(path);
      if (sha256(bytes) === old.fixture_sha256) {
        sources.push(old);
        return { text: gunzipSync(bytes).toString("utf8"), full: null };
      }
    }
    if (knownMissing.has(url)) { missing.push(url); return null; }
    if (failure) throw failure;
    let response;
    try {
      response = await fetcher.get(url, { signal: abort.signal });
    } catch (error) {
      if (!failure) { failure = error; abort.abort(error); }
      throw failure;
    }
    if (response.status === 404) {
      appendFileSync(partialPath, `${JSON.stringify({ url, status: 404 })}\n`);
      missing.push(url);
      return null;
    }
    const full = gunzipSync(response.bytes).toString("utf8");
    const text = transform(full);
    const gz = gzipSync(Buffer.from(text, "utf8"), { level: 9 });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, gz);
    const entry = { date: fileDate, file, url, archive_sha256: sha256(response.bytes), fixture_sha256: sha256(gz), updated_at: updateTime(full) };
    appendFileSync(partialPath, `${JSON.stringify(entry)}\n`);
    sources.push(entry);
    return { text, full };
  }

  const minutes = plan.minutes;
  const eventTimes = plan.events; // the LiveEvents sample times of this day
  // Unscreened days (rulings after the Tasks 8+9 review): a missing sample cannot show a blocking event, so a day
  // whose LiveEvents samples cover less than rules.quality.min_complete_fraction_mainline (0.8, spec §7.2-5) of its
  // sample times is unscreened and excluded on both sides of the split, and its VD is not fetched. The rule lives here,
  // not in rules.json, because rules.json is hashed into the registration. The samples are read in order and the loop
  // stops once 0.8 can no longer be reached (same outcome, fewer requests; Task 10 proposal §2).
  const screenedFrom = rules.quality.min_complete_fraction_mainline * eventTimes.length;
  const eventFiles = [];
  let eventsMissing = 0;
  let eventsSkipped = 0;
  for (const time of eventTimes) {
    if (eventTimes.length - eventsMissing < screenedFrom) { eventsSkipped++; continue; }
    const file = await obtain(date, `${ARCHIVE}/LiveEvents/${date}/LiveEventList_${time}.xml.gz`, `events/LiveEventList_${time}.xml.gz`, (xml) => excerptEvents(xml, corridor));
    if (file) eventFiles.push(file); else eventsMissing++;
  }
  const events = eventDay(eventFiles.map((f) => f.text), corridor);
  const eventMinutes = eventFiles.length;
  const reasons = [];
  let detectors = [];
  const complete = {};
  if (eventMinutes === 0) reasons.push("unscreened: no LiveEvents record");
  else if (eventMinutes < screenedFrom) reasons.push(`unscreened: LiveEvents cover ${eventMinutes} of ${eventTimes.length} sample times < ${screenedFrom}`);
  if (events.exclude) reasons.push(`blocking event on the corridor: ${events.blocking_event_ids.join(", ")}`);
  if (reasons.length === 0) {
    // The inventory excerpt keeps only the selected detectors, so a resumed run selects from the excerpt itself.
    let selected = null;
    const inventory = await obtain(date, `${ARCHIVE}/VD/${date}/VD_0000.xml.gz`, "vd/VD.xml.gz", (xml) => {
      selected = selectCorridorDetectors(parseFreewayVdInventory(xml), corridor);
      return excerptVdInventory(xml, selected.map((d) => d.id));
    });
    if (!inventory) reasons.push("VD inventory missing");
    else {
      const rows = parseFreewayVdInventory(inventory.text);
      detectors = selected ?? selectCorridorDetectors(rows, corridor);
      const ids = detectors.map((d) => d.id);
      const live = plan.vd.map((v) => (v.next_day ? [nextDate(date), "0000", "vd/next-day/VDLive_0000.xml.gz"] : [date, v.time, `vd/VDLive_${v.time}.xml.gz`]));
      const snapshots = (await Promise.all(live.map(([fileDate, time, file]) => obtain(fileDate,
        `${ARCHIVE}/VD/${fileDate}/VDLive_${time}.xml.gz`, file, (xml) => excerptVdLive(xml, ids)))))
        .filter(Boolean).map((f) => parseFreewayVdLive(f.text));
      const studyId = (d) => (detectors.filter((x) => x.id === d.id).length > 1 ? `${d.id}@${d.link_id}` : d.id);
      const config = {
        start_at: `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${hhmm(plan.from).slice(0, 2)}:${hhmm(plan.from).slice(2)}:00+08:00`, timestamp_at: "start", minutes,
        detectors: detectors.map((d) => ({ id: studyId(d), field_detector_id: d.id, field_link_id: d.link_id, role: d.role,
          lanes: Array.from({ length: d.lanes }, (_, k) => ({ id: String(k), field_lane_id: k })) })),
      };
      const series = buildObservedVdSeries(config, rows, snapshots);
      const threshold = rules.quality.min_complete_fraction_mainline * minutes;
      for (const total of series.totals) {
        complete[total.id] = total.complete_minutes;
        if (total.role === "mainline" && total.complete_minutes < threshold) reasons.push(`${total.id}: ${total.complete_minutes} complete minutes < ${threshold}`);
      }
    }
  }
  const manifest = {
    date, partition, status: reasons.length ? "excluded" : "included", reasons, detectors, complete_minutes: complete,
    weather_event_minutes: events.weather_event_minutes, blocking_event_ids: events.blocking_event_ids,
    blocking_event_ids_any_token: events.blocking_event_ids_any_token, unplaceable_event_ids: events.unplaceable_event_ids,
    event_minutes_present: eventMinutes, event_samples: eventTimes.length, event_samples_skipped: eventsSkipped,
    window: { from: rules.window.from, to: rules.window.to, minutes },
    missing_files: missing.sort(),
  };
  sources.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  mkdirSync(dayDir, { recursive: true });
  // Keys this function does not own (fetchM04A's datasets.m04a and m04a summary) are kept.
  const { sources: _previousSources, ...previousHeader } = previous ?? {};
  writeFileSync(join(dayDir, "sources.json"), `${JSON.stringify({
    ...previousHeader, ...SOURCE_HEADER,
    datasets: { ...previous?.datasets, vd: `${ARCHIVE}/VD/`, events: `${ARCHIVE}/LiveEvents/` },
    transformation: "解壓官方 XML，移除未選測站或非走廊道路方向的完整元素（連同其前的空白），其餘位元組與順序不變，再以 gzip level 9 儲存。",
    detector_ids: detectors.map((d) => d.id), sources: [...sources, ...foreign],
  }, null, 2)}\n`);
  writeFileSync(join(dayDir, "day.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  rmSync(partialPath, { force: true });
  return manifest;
}
