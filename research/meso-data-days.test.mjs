import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { gzipSync } from "node:zlib";

import { parseFreewayVdInventory } from "./freeway-vd.mjs";
import { reasonCategory, runFetch, statusLines } from "./meso-data-cli.mjs";
import { listDays, openMesoDay, sufficiency } from "./meso-data-days.mjs";
import * as fetchModule from "./meso-data-fetch.mjs";
import { createFetcher, createRegisteredWalk, nextDate, samplePlan } from "./meso-data-fetch.mjs";
import { excerptVdInventory, selectCorridorDetectors } from "./meso-data-vd.mjs";
import { REPO_ROOT } from "./meso-references.mjs";
import { FIXTURES, computeRegistration } from "./meso-register.mjs";

const RULES = JSON.parse(readFileSync(join(FIXTURES, "rules.json"), "utf8"));
const SAMPLE = join(FIXTURES, "sample");
const read = (...parts) => readFileSync(join(SAMPLE, ...parts), "utf8");
const { registration, permutation } = computeRegistration();
const PLAN = samplePlan(RULES);
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}${String(m % 60).padStart(2, "0")}`;
const ARCHIVE = "https://tisvcloud.freeway.gov.tw/history/motc20";

// Pool days come from the registration at run time; no date is written in this file.
const firstOf = (partition) => permutation.find((p) => p.partition === partition).date;
function tmpData(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "assignment.json"), JSON.stringify({ rules_version: RULES.version, ...registration, permutation }));
  return dir;
}

// A VDLive file for one DataCollectTime minute, from the real 2025-04-28 07:44 excerpt with its lane speeds replaced.
const LIVE = read("vd", "VDLive_0745.excerpt.xml");
function live(date, minute, speed) {
  const stamp = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${hhmm(minute).slice(0, 2)}:${hhmm(minute).slice(2)}:00+08:00`;
  return LIVE.replace(/<DataCollectTime>[^<]*<\/DataCollectTime>/g, `<DataCollectTime>${stamp}</DataCollectTime>`)
    .replace(/(<LaneType>\d+<\/LaneType>\s*)<Speed>\d+<\/Speed>/g, `$1<Speed>${speed}</Speed>`);
}
const INVENTORY = read("vd", "VD.xml");
const DETECTORS = selectCorridorDetectors(parseFreewayVdInventory(INVENTORY), RULES.corridor);

// A fetched day as fetchDay leaves it: day.json, the inventory excerpt and one VDLive excerpt per window minute.
function plantDay(dataDir, date, partition, speedAt) {
  const dir = join(dataDir, date);
  mkdirSync(join(dir, "vd"), { recursive: true });
  writeFileSync(join(dir, "vd", "VD.xml.gz"), gzipSync(excerptVdInventory(INVENTORY, DETECTORS.map((d) => d.id))));
  for (const v of PLAN.vd) writeFileSync(join(dir, "vd", `VDLive_${v.time}.xml.gz`), gzipSync(live(date, v.minute, speedAt(v.minute - PLAN.from))));
  writeFileSync(join(dir, "day.json"), JSON.stringify({ date, partition, status: "included", reasons: [], detectors: DETECTORS }));
}

test("fit access to a holdout day throws", () => {
  const dataDir = tmpData("meso-days-");
  const holdout = firstOf("holdout");
  plantDay(dataDir, holdout, "holdout", () => 90);
  assert.throws(() => openMesoDay(holdout, { purpose: "fit", dataDir, registration }), (error) => error.message === `holdout day ${holdout} is closed for fitting`);
});

test("score access is allowed", () => {
  const dataDir = tmpData("meso-days-");
  const holdout = firstOf("holdout");
  const train = firstOf("train");
  plantDay(dataDir, holdout, "holdout", () => 90);
  plantDay(dataDir, train, "train", () => 90);
  const opened = openMesoDay(holdout, { purpose: "score", dataDir, registration });
  assert.equal(opened.manifest.partition, "holdout");
  assert.equal(opened.vdDir, join(dataDir, holdout, "vd"));
  assert.equal(opened.m04aPath, join(dataDir, holdout, "m04a.csv.gz"));
  assert.equal(openMesoDay(train, { purpose: "fit", dataDir, registration }).manifest.partition, "train");
  assert.deepEqual(listDays({ dataDir, partition: "train", registration }), [train]);
  assert.deepEqual(listDays({ dataDir, partition: "holdout", status: "included", registration }), [holdout]);
});

test("a tampered assignment is refused", () => {
  const dataDir = tmpData("meso-days-");
  const swapped = permutation.map((p, k) => (k < 3 ? { ...p, partition: p.partition === "train" ? "holdout" : "train" } : p));
  writeFileSync(join(dataDir, "assignment.json"), JSON.stringify({ ...registration, permutation: swapped }));
  plantDay(dataDir, firstOf("holdout"), "holdout", () => 90);
  assert.throws(() => openMesoDay(firstOf("holdout"), { purpose: "score", dataDir, registration }), /registration/);
  assert.throws(() => listDays({ dataDir, partition: "train", registration }), /registration/);
});

test("sufficiency reads train days only", () => {
  const dataDir = tmpData("meso-days-");
  // Train day: free flow with one 11-minute slowdown that starts and recovers inside the window.
  plantDay(dataDir, firstOf("train"), "train", (k) => (k >= 30 && k <= 40 ? 20 : 90));
  const before = sufficiency({ dataDir, rules: RULES, registration });
  const mainline = DETECTORS.filter((d) => d.role === "mainline").map((d) => d.id);
  assert.deepEqual(Object.keys(before), mainline);
  assert.deepEqual(before[mainline[0]], { free_minutes: PLAN.minutes - 11, congested_minutes: 11, onset_days: 1, days: 1, meets: { congested_minutes: false, onset_days: false } });
  // A holdout day planted with congestion in every minute changes nothing: it is never opened.
  plantDay(dataDir, firstOf("holdout"), "holdout", () => 20);
  assert.deepEqual(sufficiency({ dataDir, rules: RULES, registration }), before);
});

test("fetch refuses to start without a committed registration", () => {
  const empty = mkdtempSync(join(tmpdir(), "meso-cli-"));
  after(() => rmSync(empty, { recursive: true, force: true }));
  const run = spawnSync(process.execPath, [join(REPO_ROOT, "research/meso-data-cli.mjs"), "fetch", "--data-dir", empty], { encoding: "utf8", cwd: empty });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /meso-register/);
});

// ---- The fetch loop on an injected archive (no network). ----
const ok = (body) => ({ status: 200, arrayBuffer: async () => { const b = gzipSync(body); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); } });
const missing = { status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
// SYNTHETIC lane block: the real non-pool shoulder event with BlockedLanes RS changed to travel lane 1.
const BLOCKING = read("events", "LiveEventList_20260403_1000.shoulder.xml").replace("<BlockedLanes>RS</BlockedLanes>", "<BlockedLanes>1</BlockedLanes>");
const QUIET = read("events", "LiveEventList_20261122_1200.congestion.xml");
const indexOf = new Map(permutation.map((p, k) => [p.date, k]));
// kind(index) → "blocked" | "unscreened" | "included" for the permutation day at that index.
// m04a(date) → five-minute CSV text served for every window file of that date (default: none, so 404).
const raw = (text) => ({ status: 200, arrayBuffer: async () => { const b = Buffer.from(text); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); } });
function archive(kind, { m04a } = {}) {
  const server = { urls: [] };
  server.fetchImpl = async (url) => {
    server.urls.push(url);
    const date = /\/(\d{8})\//.exec(url)?.[1] ?? /M04A_(\d{8})/.exec(url)?.[1];
    const day = kind(indexOf.get(date) ?? indexOf.get(permutation.find((p) => nextDate(p.date) === date)?.date));
    if (url.includes("/LiveEvents/")) return day === "unscreened" ? missing : ok(day === "blocked" ? BLOCKING : QUIET);
    if (url.endsWith("/VD_0000.xml.gz")) return ok(INVENTORY);
    const file = /VDLive_(\d{2})(\d{2})\.xml\.gz$/.exec(url);
    if (file) return ok(live(date, +file[1] * 60 + +file[2] - 1, 90));
    if (m04a && /\/TDCS_M04A_\d{8}_\d{6}\.csv$/.test(url)) return raw(m04a(date));
    return missing; // M04A: no tar, and no five-minute files unless m04a serves them
  };
  return server;
}
const rulesWith = (batch) => ({ ...RULES, batch: { ...RULES.batch, ...batch } });
async function fetchRun(dataDir, kind, options = {}) {
  const server = archive(kind, options.archive);
  const lines = [];
  const { archive: _archive, ...rest } = options;
  const code = await runFetch({ dataDir, rules: options.rules ?? RULES, registration, fetchImpl: server.fetchImpl, minIntervalMs: 0, log: (line) => lines.push(line), ...rest });
  return { code, lines, server };
}

test("fetch stops early when most of the first ten days are excluded", async () => {
  const dataDir = tmpData("meso-fetch-");
  const { code, lines } = await fetchRun(dataDir, (k) => (k < 6 ? "blocked" : "included"));
  assert.equal(code, 3);
  assert.equal(lines.at(-1), "exclusion rate 6/10: quotas likely unreachable; review rules before continuing");
  assert.equal(lines.filter((line) => line.startsWith("day ")).length, 10);
  assert.ok(lines.every((line) => !/\d{8}/.test(line)), "no date in the output");
});

test("unscreened days skip VD and are not counted by the early check", async () => {
  const dataDir = tmpData("meso-fetch-");
  const kind = (k) => (k < 3 ? "unscreened" : k < 9 ? "blocked" : "included");
  const { code, lines, server } = await fetchRun(dataDir, kind);
  assert.equal(code, 3);
  assert.equal(lines.filter((line) => line.startsWith("day ")).length, 13, "3 unscreened days, then 10 screened");
  for (const { date } of permutation.slice(0, 3)) {
    const day = JSON.parse(readFileSync(join(dataDir, date, "day.json"), "utf8"));
    assert.deepEqual(day.reasons, ["unscreened: no LiveEvents record"]);
    assert.equal(reasonCategory(day), "unscreened");
    assert.equal(server.urls.filter((url) => url.includes(`/VD/${date}/`)).length, 0);
    // The events loop stops once 0.8 of the samples can no longer be reached.
    const asked = server.urls.filter((url) => url.includes(`/LiveEvents/${date}/`)).length;
    assert.equal(asked, PLAN.events.length - Math.ceil(RULES.quality.min_complete_fraction_mainline * PLAN.events.length) + 1);
  }
});

test("the request cap stops the run with budget exhausted, and a rerun resumes", async () => {
  const dataDir = tmpData("meso-fetch-");
  const small = rulesWith({ request_cap: 100 });
  const first = await fetchRun(dataDir, () => "included", { rules: small });
  assert.equal(first.code, 0);
  assert.match(first.lines.at(-1), /^budget exhausted: train 0\/\d+, holdout 0\/\d+; requests 100\/100; \d+ new files$/);
  assert.equal(readFileSync(join(dataDir, "requests.jsonl"), "utf8").trim().split("\n").length, 100);
  const again = await fetchRun(dataDir, () => "included", { rules: small });
  assert.match(again.lines.at(-1), /^budget exhausted: .*requests 100\/100; 0 new files$/);
  assert.equal(again.server.urls.length, 0);
  // With room in the cap the same day finishes without refetching the 99 files it already has.
  const done = await fetchRun(dataDir, () => "included", { rules: rulesWith({ request_cap: 100 + 400 }), maxDays: 1 });
  assert.ok(done.server.urls.length <= PLAN.events.length + 1 + PLAN.vd.length + 1 + PLAN.m04a.length - 100 + 4, `refetched ${done.server.urls.length}`);
  assert.equal(JSON.parse(readFileSync(join(dataDir, permutation[0].date, "day.json"), "utf8")).status, "included");
});

test("quotas stop the run, and a rerun prints 0 new files", async () => {
  const dataDir = tmpData("meso-fetch-");
  const tiny = rulesWith({ quotas: { train: 1, holdout: 1 } });
  const first = await fetchRun(dataDir, () => "included", { rules: tiny });
  assert.equal(first.code, 0);
  assert.match(first.lines.at(-1), /^quotas met: train 1\/1, holdout 1\/1; requests \d+\/14751; \d+ new files$/);
  const perDay = PLAN.events.length + 1 + PLAN.vd.length + 1 + PLAN.m04a.length;
  assert.equal(first.server.urls.length, 2 * perDay, "train days after the first are skipped once train is full");
  const rerun = await fetchRun(dataDir, () => "included", { rules: tiny });
  assert.match(rerun.lines.at(-1), /; 0 new files$/);
  assert.equal(rerun.server.urls.length, 0);
  assert.deepEqual(statusLines({ dataDir, registration }), ["train: included 1", "holdout: included 1", `requests ${2 * perDay}`]);
});

test("--max-days 1 fetches exactly one permutation day", async () => {
  const dataDir = tmpData("meso-fetch-");
  const { code, lines } = await fetchRun(dataDir, () => "included", { maxDays: 1 });
  assert.equal(code, 0);
  assert.equal(lines.filter((line) => line.startsWith("day ")).length, 1);
  assert.match(lines.at(-1), /^stopped after 1 day\(s\) \(--max-days\)/);
  assert.ok(existsSync(join(dataDir, permutation[0].date, "m04a.csv.gz")));
});

// Plant finished (excluded) day.json files for the permutation days before index k, so day k is the walk's next.
function excludeBefore(dataDir, k) {
  for (const { date, partition } of permutation.slice(0, k)) {
    mkdirSync(join(dataDir, date), { recursive: true });
    writeFileSync(join(dataDir, date, "day.json"), JSON.stringify({ date, partition, status: "excluded", reasons: ["blocking event on the corridor: x"] }));
  }
}

test("the walk admits its next day's files and that day's single D+1 VDLive_0000", async () => {
  // A pool day whose next day is also a pool day, made the walk's next day by finishing every day before it.
  const pool = new Set(permutation.map((p) => p.date));
  const k = permutation.findIndex((p) => pool.has(nextDate(p.date)));
  const day = permutation[k].date;
  const next = nextDate(day);
  const dataDir = tmpData("meso-walk-");
  excludeBefore(dataDir, k);
  const urls = [];
  const fetcher = createFetcher({ fetchImpl: async (url) => { urls.push(url); return missing; }, minIntervalMs: 0, backoffMs: [0, 0, 0] });
  const refusedNow = () => Promise.all([
    assert.rejects(fetcher.get(`${ARCHIVE}/VD/${day}/VDLive_0601.xml.gz`), /pool day/),
    assert.rejects(fetcher.get(`${ARCHIVE}/VD/${next}/VDLive_0000.xml.gz`), /pool day/),
  ]);
  await refusedNow();
  const revoke = createRegisteredWalk({ dataDir, quotas: RULES.batch.quotas }).admit(day);
  await fetcher.get(`${ARCHIVE}/VD/${day}/VDLive_0601.xml.gz`);
  await fetcher.get(`${ARCHIVE}/LiveEvents/${day}/LiveEventList_0600.xml.gz`);
  await fetcher.get(`https://tisvcloud.freeway.gov.tw/history/TDCS/M04A/M04A_${day}.tar.gz`);
  await fetcher.get(`${ARCHIVE}/VD/${next}/VDLive_0000.xml.gz`);
  await assert.rejects(fetcher.get(`${ARCHIVE}/VD/${next}/VDLive_0001.xml.gz`), /pool day/);
  await assert.rejects(fetcher.get(`${ARCHIVE}/LiveEvents/${next}/LiveEventList_0000.xml.gz`), /pool day/);
  assert.equal(urls.length, 4);
  revoke();
  await refusedNow();
  assert.equal(urls.length, 4);
});

test("the walk refuses an out-of-order pool day, and no export admits a chosen date", async () => {
  const dataDir = tmpData("meso-walk-");
  const walk = createRegisteredWalk({ dataDir, quotas: RULES.batch.quotas });
  const notOutOfOrder = /not the walk's next permutation day/;
  // The walk's next day is permutation day 1; day 2, a later holdout day and a non-pool date are refused.
  assert.throws(() => walk.admit(permutation[1].date), notOutOfOrder);
  assert.throws(() => walk.admit(permutation.filter((p) => p.partition === "holdout")[2].date), notOutOfOrder);
  assert.throws(() => walk.admit("20250428"), notOutOfOrder);
  // A full partition is skipped: with train full, the next day is the first holdout day, not the next train day.
  const tiny = { train: 0, holdout: 1 };
  assert.throws(() => createRegisteredWalk({ dataDir, quotas: tiny }).admit(firstOf("train")), notOutOfOrder);
  createRegisteredWalk({ dataDir, quotas: tiny }).admit(firstOf("holdout"))();
  // Nothing in the module admits a date directly; fetchDay on an out-of-order day is refused before any request.
  assert.equal(fetchModule.allowRegisteredDay, undefined);
  // admitStructuralProbe admits G15 holdout days only (final review M6), never a pool day.
  assert.deepEqual(Object.keys(fetchModule).filter((name) => /allow|admit/i.test(name)).sort(), ["admitStructuralProbe", "assertDayAdmitted"]);
  for (const entry of permutation) assert.throws(() => fetchModule.admitStructuralProbe(`${entry.date.slice(0, 4)}-${entry.date.slice(4, 6)}-${entry.date.slice(6)}`), /not a G15 holdout day/);
  const server = archive(() => "included");
  const fetcher = createFetcher({ fetchImpl: server.fetchImpl, minIntervalMs: 0 });
  await assert.rejects(fetchModule.fetchDay(permutation[1].date, { fetcher, dataDir, corridor: RULES.corridor, rules: RULES, partition: permutation[1].partition }), /pool day/);
  // While day 1 is admitted, day 2 stays refused.
  const revoke = walk.admit(permutation[0].date);
  await assert.rejects(fetchModule.fetchDay(permutation[1].date, { fetcher, dataDir, corridor: RULES.corridor, rules: RULES, partition: permutation[1].partition }), /pool day/);
  revoke();
  assert.equal(server.urls.length, 0);
  // One day at a time: admitting the next day drops an earlier admission even when it was never revoked.
  walk.admit(permutation[0].date);
  excludeBefore(dataDir, 1);
  const revokeSecond = walk.admit(permutation[1].date);
  await assert.rejects(fetcher.get(`${ARCHIVE}/VD/${permutation[0].date}/VDLive_0601.xml.gz`), /pool day/);
  revokeSecond();
  assert.equal(server.urls.length, 0);
});

test("requests.jsonl lines carry an ISO time from now on, and earlier lines are kept as they are", async () => {
  const dataDir = tmpData("meso-fetch-");
  const earlier = `${JSON.stringify({ url: "https://tisvcloud.freeway.gov.tw/history/motc20/LiveEvents/x/LiveEventList_0600.xml.gz", n: 1 })}\n`;
  writeFileSync(join(dataDir, "requests.jsonl"), earlier);
  await fetchRun(dataDir, () => "blocked", { maxDays: 1 });
  const text = readFileSync(join(dataDir, "requests.jsonl"), "utf8");
  assert.ok(text.startsWith(earlier));
  const added = text.slice(earlier.length).trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(added.length, PLAN.events.length);
  assert.deepEqual(added.map((line) => line.n), added.map((_, k) => k + 2));
  for (const line of added) assert.equal(new Date(line.at).toISOString(), line.at);
});

// SYNTHETIC five-minute M04A rows with the 2026 corridor ids (ETag.xml 2026-11-25), dated by the served file.
const m04aRows = (ids) => (date) => ids.slice(1).map((to, k) => `${date.slice(0, 4)}/${date.slice(4, 6)}/${date.slice(6)} 08:00,${ids[k]},${to},31,139,91`).join("\n");
const FOUR = ["03F0301S", "03F0337S", "03F0385S", "03F0447S"];

test("the progress line shows M04A rows and gantries, and warns on 0 rows or fewer than 4 gantries", async () => {
  const full = await fetchRun(tmpData("meso-fetch-"), () => "included", { maxDays: 1, archive: { m04a: m04aRows(FOUR) } });
  const dayLine = full.lines.find((line) => line.startsWith("day "));
  assert.match(dayLine, new RegExp(`^day 1 \\w+: included \\(\\d+ new files, requests \\d+/14751; M04A rows ${3 * PLAN.m04a.length}, gantries 4\\)$`));
  assert.ok(!full.lines.some((line) => line.startsWith("warning")));
  const three = await fetchRun(tmpData("meso-fetch-"), () => "included", { maxDays: 1, archive: { m04a: m04aRows(FOUR.slice(0, 3)) } });
  assert.ok(three.lines.includes("warning: day 1 has 3 M04A gantries (< 4)"));
  const none = await fetchRun(tmpData("meso-fetch-"), () => "included", { maxDays: 1 });
  assert.match(none.lines.find((line) => line.startsWith("day ")), /; M04A rows 0, gantries 0\)$/);
  assert.ok(none.lines.includes("warning: day 1 is included but has 0 M04A rows"));
  // Excluded days carry no M04A part and no warning.
  const blocked = await fetchRun(tmpData("meso-fetch-"), () => "blocked", { maxDays: 1 });
  assert.match(blocked.lines[0], /^day 1 \w+: blocking event \(\d+ new files, requests \d+\/14751\)$/);
  assert.ok(!blocked.lines.some((line) => line.startsWith("warning")));
});
