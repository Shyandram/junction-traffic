import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";

import { parseFreewayVdInventory, parseFreewayVdLive } from "./freeway-vd.mjs";
import { ARCHIVE_MIN_INTERVAL_MS, createFetcher, createPoolGuard, fetchDay, samplePlan } from "./meso-data-fetch.mjs";
import { blockedLaneTokens, eventDay, excerptEvents, isBlocking, isBlockingAnyToken, parseLiveEvents } from "./meso-data-events.mjs";
import { excerptVdInventory, excerptVdLive, parseMileKm, selectCorridorDetectors } from "./meso-data-vd.mjs";
import { FIXTURES, computeRegistration } from "./meso-register.mjs";

const SAMPLE = join(FIXTURES, "sample");
const read = (...parts) => readFileSync(join(SAMPLE, ...parts), "utf8");
const RULES = JSON.parse(readFileSync(join(FIXTURES, "rules.json"), "utf8"));
const CORRIDOR = RULES.corridor;
const PLAN = samplePlan(RULES);
const EVENTS = PLAN.events.length;
const VD = PLAN.vd.length;

const ok = (body) => ({ status: 200, arrayBuffer: async () => new TextEncoder().encode(body).buffer });
const status = (code) => ({ status: code, arrayBuffer: async () => new ArrayBuffer(0) });
// 20250428 is before the registered window, so it is not a pool day.
const PRE_POOL = "https://tisvcloud.freeway.gov.tw/history/motc20/VD/20250428/VDLive_0745.xml.gz";

test("parseMileKm reads all three feed spellings", () => {
  assert.equal(parseMileKm("31+100"), 31.1); // VD.xml LocationMile
  assert.equal(parseMileKm("33K+500"), 33.5); // LiveEvents StartKM
  assert.equal(parseMileKm("0k+500"), 0.5); // ETag.xml LocationMile
  assert.throws(() => parseMileKm("31.470"), /mileage/);
  assert.throws(() => parseMileKm("31+1000"), /mileage/);
});

test("corridor selection keeps N3 S 24–45 and flags ramps", () => {
  const rows = parseFreewayVdInventory(read("vd", "VD.xml"));
  assert.equal(rows.length, 4);
  assert.deepEqual(selectCorridorDetectors(rows, CORRIDOR), [
    { id: "VD-N3-S-31-O-NW-1-安坑", link_id: "0000301010000F", lanes: 1, km: 31.1, role: "ramp" },
    { id: "VD-N3-S-31.470-N-LOOP", link_id: "0000300003100F", lanes: 3, km: 31.47, role: "mainline" },
  ]);
  // 23+000 is outside 24–45 and the N1 station is on another road; widening the window admits the first only.
  assert.deepEqual(selectCorridorDetectors(rows, { ...CORRIDOR, from_km: 23 }).map((d) => d.id), ["VD-N3-S-23.000-M-LOOP", "VD-N3-S-31-O-NW-1-安坑", "VD-N3-S-31.470-N-LOOP"]);
});

// Synthetic inventory rows. The ids and link ids are real 2025-04-28 corridor pairs; the row objects are made up here.
const row = (id, link_id, location_mile = "31+100") => ({ id, link_id, lane_count: 1, location_mile, road_id: CORRIDOR.road_id, road_direction: CORRIDOR.direction });

test("R11 roles: -A- stations are connectors and a corridor disagreement throws", () => {
  const roles = selectCorridorDetectors([
    row("VD-N3-T-31-A-W-31-安坑", "0000301010060F"),
    row("VD-N3-S-31-I-WS-21-安坑", "0000301010110F"),
    row("VD-N3-S-31.470-N-LOOP", "0000300003100F", "31+470"),
    row("VD-N3-S-30.120-M-RS", "0000300003000F", "30+120"),
  ], CORRIDOR).map((d) => [d.id, d.role]);
  assert.deepEqual(roles, [["VD-N3-S-30.120-M-RS", "mainline"], ["VD-N3-S-31-I-WS-21-安坑", "ramp"], ["VD-N3-T-31-A-W-31-安坑", "connector"], ["VD-N3-S-31.470-N-LOOP", "mainline"]]);
  // A mainline id on a ramp link, a ramp id on a mainline link, and an id with no R11 token all throw.
  assert.throws(() => selectCorridorDetectors([row("VD-N3-S-31.470-N-LOOP", "0000301003100F")], CORRIDOR), /R11/);
  assert.throws(() => selectCorridorDetectors([row("VD-N3-S-31-O-NW-1-安坑", "0000300010000F")], CORRIDOR), /R11/);
  assert.throws(() => selectCorridorDetectors([row("VD-N3-S-31-X-NW-1-安坑", "0000301010000F")], CORRIDOR), /R11/);
  // Outside the corridor window nothing is classified, so nothing throws.
  assert.deepEqual(selectCorridorDetectors([row("VD-N3-S-31.470-N-LOOP", "0000301003100F", "50+000")], CORRIDOR), []);
});

test("an excerpt parses to the same readings as the full file", () => {
  const full = read("vd", "VDLive_0745.full.xml");
  const ids = selectCorridorDetectors(parseFreewayVdInventory(read("vd", "VD.xml")), CORRIDOR).map((d) => d.id);
  const excerpt = excerptVdLive(full, ids);
  assert.equal(excerpt, read("vd", "VDLive_0745.excerpt.xml"));
  const parsedFull = parseFreewayVdLive(full);
  const parsedExcerpt = parseFreewayVdLive(excerpt);
  assert.deepEqual(parsedExcerpt, { ...parsedFull, detectors: parsedFull.detectors.filter((d) => ids.includes(d.id)) });
  assert.equal(parsedExcerpt.detectors.length, 2);
  // Every excerpt character occurs in the source in the same order (kept bytes are a subsequence of the source).
  let at = 0;
  for (const char of excerpt) { at = full.indexOf(char, at); assert.ok(at >= 0); at++; }
  const inventory = read("vd", "VD.xml");
  assert.deepEqual(parseFreewayVdInventory(excerptVdInventory(inventory, ids)).map((r) => r.id).sort(), [...ids].sort());
  assert.equal(excerptVdInventory(inventory, parseFreewayVdInventory(inventory).map((r) => r.id)), inventory);
});

// Non-pool sample minutes (ruling after the Tasks 8+9 NEEDS_CONTEXT): a corridor shoulder-only event (SHOULDER_FILE),
// a 天候 event on N3 南向 0K–42K with BlockedLanes -1 plus an N1 weather event on RS, and N1/N3 congestion events.
const SHOULDER_FILE = "LiveEventList_20260403_1000.shoulder.xml";
const WEATHER_FILE = "LiveEventList_20260403_1000.weather.xml";
const SHOULDER_ID = "A15040100H-01-20260403090717893100023";
const swap = (text, from, to) => { const out = text.replace(from, to); assert.notEqual(out, text, `${from} not found`); return out; };

test("BlockedLanes ruling: travel lanes exclude the day; shoulders, -1 and weather do not", () => {
  // value, blocks (ruling reading), blocks under "anything but -1"
  for (const [value, blocks, any] of [
    ["-1", false, false], ["", false, false], [null, false, false], ["RS", false, true], ["LS", false, true], ["RS,LS", false, true],
    ["0", true, true], ["1", true, true], ["0,1,RS", true, true], ["111111", true, true], ["255", true, true], ["XX", true, true],
  ]) {
    assert.equal(isBlocking({ blocked_lanes: value }), blocks, `ruling reading of ${value}`);
    assert.equal(isBlockingAnyToken({ blocked_lanes: value }), any, `any-token reading of ${value}`);
  }
  assert.deepEqual(blockedLaneTokens("-1"), []);
  assert.deepEqual(blockedLaneTokens("0,1,RS"), ["0", "1", "RS"]);
  const shoulder = read("events", SHOULDER_FILE);
  assert.deepEqual(blockedLaneTokens(parseLiveEvents(shoulder).events[0].blocked_lanes), ["RS"]);
  // The real shoulder-only event does not exclude; day.json still records it under the "anything but -1" reading.
  assert.deepEqual(eventDay([shoulder], CORRIDOR), { exclude: false, blocking_event_ids: [], blocking_event_ids_any_token: [SHOULDER_ID], unplaceable_event_ids: [], weather_event_minutes: 0 });
  // SYNTHETIC: the same event with BlockedLanes RS changed to travel lane 1 (no real travel-lane block was found on non-pool dates).
  const lane = swap(shoulder, "<BlockedLanes>RS</BlockedLanes>", "<BlockedLanes>1</BlockedLanes>");
  assert.deepEqual(eventDay([lane], CORRIDOR), { exclude: true, blocking_event_ids: [SHOULDER_ID], blocking_event_ids_any_token: [SHOULDER_ID], unplaceable_event_ids: [], weather_event_minutes: 0 });
  // Overlap on the synthetic lane block: reversed StartKM/EndKM (46K→44K) overlaps, 50K→46K does not.
  const moved = (start, end) => swap(swap(lane, "<StartKM>29K+000</StartKM>", `<StartKM>${start}</StartKM>`), "<EndKM>29K+000</EndKM>", `<EndKM>${end}</EndKM>`);
  assert.equal(eventDay([moved("46K+000", "44K+000")], CORRIDOR).exclude, true);
  assert.equal(eventDay([moved("50K+000", "46K+000")], CORRIDOR).exclude, false);
  // SYNTHETIC: a corridor event without StartKM/EndKM cannot be placed; it is recorded as unplaceable and does not exclude.
  const noKm = swap(swap(lane, /\s*<StartKM>29K\+000<\/StartKM>/, ""), /\s*<EndKM>29K\+000<\/EndKM>/, "");
  assert.deepEqual(eventDay([noKm, noKm], CORRIDOR), { exclude: false, blocking_event_ids: [], blocking_event_ids_any_token: [], unplaceable_event_ids: [SHOULDER_ID], weather_event_minutes: 0 });
  const weatherFile = read("events", WEATHER_FILE);
  const weather = eventDay([weatherFile], CORRIDOR);
  assert.deepEqual(weather, { exclude: false, blocking_event_ids: [], blocking_event_ids_any_token: [], unplaceable_event_ids: [], weather_event_minutes: 1 });
  const reversedWeather = swap(weatherFile, "<StartKM>0K+000</StartKM>\n\t\t\t\t<EndKM>42K+000</EndKM>", "<StartKM>42K+000</StartKM>\n\t\t\t\t<EndKM>0K+000</EndKM>");
  assert.deepEqual(eventDay([reversedWeather], CORRIDOR), weather);
  // SYNTHETIC: the N3 天候 event on the right shoulder counts as weather and does not exclude.
  const weatherRs = swap(weatherFile, "<BlockedLanes>-1</BlockedLanes>", "<BlockedLanes>RS</BlockedLanes>");
  const rs = eventDay([weatherRs], CORRIDOR);
  assert.equal(rs.exclude, false);
  assert.equal(rs.weather_event_minutes, 1);
  assert.equal(rs.blocking_event_ids_any_token.length, 1);
  // Two minutes with the weather event count twice; a corridor congestion minute adds nothing.
  assert.equal(eventDay([weatherFile, weatherFile, read("events", "LiveEventList_20261122_1200.congestion.xml")], CORRIDOR).weather_event_minutes, 2);
});

test("event excerpts keep the corridor road and directions only", () => {
  const full = read("events", WEATHER_FILE);
  const excerpt = excerptEvents(full, CORRIDOR);
  assert.deepEqual(parseLiveEvents(excerpt).events.map((e) => [e.road, e.direction]), [["國道三號", "南向"]]);
  assert.equal(parseLiveEvents(excerpt).updated_at, parseLiveEvents(full).updated_at);
  assert.equal(eventDay([excerpt], CORRIDOR).weather_event_minutes, 1);
  // The N1 weather event is on a shoulder (RS) and on another road, so it never excludes.
  assert.ok(parseLiveEvents(full).events.some((e) => e.road === "國道一號" && isBlockingAnyToken(e)));
  assert.equal(eventDay([full], CORRIDOR).exclude, false);
  const congestion = parseLiveEvents(excerptEvents(read("events", "LiveEventList_20261122_1200.congestion.xml"), CORRIDOR)).events;
  assert.deepEqual(congestion.map((e) => e.start_km), ["16K+300", "43K+000"]);
});

test("the fetcher retries 503 then succeeds, records 404, and caps concurrency", async () => {
  const replies = new Map([["https://example.test/a", [status(503), status(503), ok("A")]]]);
  let inFlight = 0, maxInFlight = 0, calls = 0;
  const fetchImpl = async (url, init) => {
    calls++;
    assert.equal(init.headers["user-agent"], "junction-research-fetch/1");
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setImmediate(resolve));
    inFlight--;
    const queue = replies.get(url);
    return queue ? queue.shift() : url.endsWith("/missing") ? status(404) : ok(url);
  };
  const fetcher = createFetcher({ fetchImpl, minIntervalMs: 0, backoffMs: [0, 0, 0] });
  const a = await fetcher.get("https://example.test/a");
  assert.equal(a.status, 200);
  assert.equal(Buffer.from(a.bytes).toString(), "A");
  assert.deepEqual(await fetcher.get("https://example.test/missing"), { status: 404 });
  calls = 0;
  const many = await Promise.all(Array.from({ length: 20 }, (_, k) => fetcher.get(`https://example.test/n${k}`)));
  assert.equal(many.length, 20);
  assert.equal(calls, 20);
  assert.ok(maxInFlight <= 4, `in flight ${maxInFlight}`);
  assert.ok(maxInFlight > 1, "requests overlap");
  const failing = createFetcher({ fetchImpl: async () => status(500), minIntervalMs: 0, backoffMs: [0, 0, 0] });
  await assert.rejects(failing.get("https://example.test/x"), /500 after 4 attempts/);
  const offline = createFetcher({ fetchImpl: async () => { throw new Error("ECONNRESET"); }, minIntervalMs: 0, backoffMs: [0, 0, 0] });
  await assert.rejects(offline.get("https://example.test/y"), /ECONNRESET/);
});

test("samplePlan: VD every window minute from file m+1, events and M04A every 5 min", () => {
  assert.equal(PLAN.minutes, RULES.window.minutes);
  assert.equal(VD, PLAN.minutes);
  const at = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}${String(m % 60).padStart(2, "0")}`;
  assert.deepEqual(PLAN.vd[0], { minute: PLAN.from, next_day: false, time: at(PLAN.from + 1) });
  assert.deepEqual(PLAN.vd.at(-1), { minute: PLAN.to - 1, next_day: false, time: at(PLAN.to) });
  assert.equal(EVENTS, PLAN.minutes / 5);
  assert.equal(PLAN.events[0], at(PLAN.from));
  assert.deepEqual(PLAN.m04a, PLAN.events.map((t) => `${t}00`));
  assert.equal(PLAN.needsNextDay, false);
  // A window that reaches midnight reads minute 23:59 from (D+1)/VDLive_0000.
  const late = samplePlan({ ...RULES, window: { from: "20:00", to: "24:00", minutes: 240 } });
  assert.deepEqual(late.vd.at(-1), { minute: 1439, next_day: true, time: "0000" });
  assert.equal(late.needsNextDay, true);
  assert.throws(() => samplePlan({ ...RULES, window: { from: "06:00", to: "10:00", minutes: 200 } }), /window/);
  assert.throws(() => samplePlan({ ...RULES, sampling: { ...RULES.sampling, vd_minutes: 5 } }), /every minute/);
});

test("a spacing below 41 s is refused unless fetchImpl is injected", () => {
  assert.throws(() => createFetcher({ minIntervalMs: 0 }), /below 41000/);
  assert.throws(() => createFetcher({ minIntervalMs: 40000 }), /below 41000/);
  assert.equal(createFetcher({ minIntervalMs: 41000 }).minIntervalMs, 41000);
  assert.equal(createFetcher({ fetchImpl: async () => status(404), minIntervalMs: 0 }).minIntervalMs, 0);
});

// No test issues a request at the default interval: the clock is module-level, so one would delay this file by 41 s.
test("archive pacing: the default follows terms item 10 and every fetcher shares one clock", async () => {
  assert.ok(ARCHIVE_MIN_INTERVAL_MS > 40000);
  assert.equal(createFetcher().minIntervalMs, ARCHIVE_MIN_INTERVAL_MS);
  const starts = [];
  const fetchImpl = async () => { starts.push(performance.now()); return ok("x"); };
  const a = createFetcher({ fetchImpl, minIntervalMs: 40, backoffMs: [0, 0, 0] });
  const b = createFetcher({ fetchImpl, minIntervalMs: 40, backoffMs: [0, 0, 0] });
  await Promise.all([a.get("https://example.test/p1"), b.get("https://example.test/p2"), a.get("https://example.test/p3"), b.get("https://example.test/p4")]);
  starts.sort((x, y) => x - y);
  for (let k = 1; k < starts.length; k++) assert.ok(starts[k] - starts[k - 1] >= 35, `gap ${starts[k] - starts[k - 1]} ms`);
});

test("a request waiting for its pacing slot is cancelled by the signal", async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; throw new Error("ECONNRESET"); };
  const fetcher = createFetcher({ fetchImpl, minIntervalMs: 40, retries: 0 });
  const abort = new AbortController();
  const requests = [1, 2, 3].map((k) => fetcher.get(`https://example.test/s${k}`, { signal: abort.signal }));
  await assert.rejects(requests[0], /ECONNRESET/);
  abort.abort(new Error("stopped"));
  for (const request of requests.slice(1)) await assert.rejects(request);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(calls, 1);
});

// Pool days come from the committed registration at run time; no date is written here.
test("the fetcher refuses registered pool days before any request", async () => {
  const { permutation } = computeRegistration();
  const train = permutation.find((p) => p.partition === "train").date;
  const holdout = permutation.find((p) => p.partition === "holdout").date;
  let calls = 0;
  const fetcher = createFetcher({ fetchImpl: async () => { calls++; return ok("x"); }, minIntervalMs: 0, backoffMs: [0, 0, 0] });
  for (const date of [train, holdout]) {
    for (const url of [
      `https://tisvcloud.freeway.gov.tw/history/motc20/VD/${date}/VDLive_0001.xml.gz`,
      `https://tisvcloud.freeway.gov.tw/history/motc20/LiveEvents/${date}/LiveEventList_0001.xml.gz`,
      `https://tisvcloud.freeway.gov.tw/history/TDCS/M04A/M04A_${date}.tar.gz`,
      `https://tisvcloud.freeway.gov.tw/history/TDCS/M04A/${date}/08/TDCS_M04A_${date}_080000.csv`,
    ]) await assert.rejects(fetcher.get(url), /registered pool day/);
  }
  assert.equal(calls, 0);
  assert.equal((await fetcher.get(PRE_POOL)).status, 200);
  assert.equal((await fetcher.get("https://tisvcloud.freeway.gov.tw/history/motc20/ETag.xml")).status, 200);
  assert.equal(calls, 2);
  const guard = createPoolGuard();
  assert.equal(guard.isPoolDay(train), true);
  assert.equal(guard.isPoolDay(holdout), true);
  assert.equal(guard.isPoolDay("20250428"), false);
});

// Injected fixture server for the pre-pool sample date: every LiveEvents minute serves the non-excluding sample,
// VD_0000 the reduced inventory, every VDLive minute the reduced minute, and one VDLive minute is a 404.
const DAY = "20250428";
const GONE = `https://tisvcloud.freeway.gov.tw/history/motc20/VD/${DAY}/VDLive_0800.xml.gz`;
// eventSamples: only the first k LiveEvents sample times of the window are served; the rest are 404.
function fixtureServer({ failFrom = Infinity, eventSamples = Infinity } = {}) {
  const files = { events: gzipSync(read("events", "LiveEventList_20261122_1200.congestion.xml")), inventory: gzipSync(read("vd", "VD.xml")), live: gzipSync(read("vd", "VDLive_0745.full.xml")) };
  const server = { calls: 0 };
  server.fetchImpl = async (url) => {
    server.calls++;
    if (server.calls >= failFrom) throw new Error("ECONNRESET");
    if (url === GONE) return status(404);
    const minute = /LiveEventList_(\d{2})(\d{2})\.xml\.gz$/.exec(url);
    if (minute && PLAN.events.indexOf(`${minute[1]}${minute[2]}`) >= eventSamples) return status(404);
    const body = url.includes("/LiveEvents/") ? files.events : url.endsWith("/VD_0000.xml.gz") ? files.inventory : url.includes("/VDLive_") ? files.live : null;
    return body ? { status: 200, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) } : status(404);
  };
  return server;
}
const dayOptions = (fetchImpl, dataDir) => ({ fetcher: createFetcher({ fetchImpl, minIntervalMs: 0, backoffMs: [0, 0, 0] }), dataDir, corridor: CORRIDOR, rules: RULES, partition: "pre-pool sample" });

const previousDate = (date) => new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8) - 1)).toISOString().slice(0, 10).replace(/-/g, "");

test("fetchDay refuses a pool day at entry, whatever fetcher it is given", async () => {
  const { permutation } = computeRegistration();
  const pool = new Set(permutation.map((p) => p.date));
  const train = permutation.find((p) => p.partition === "train").date;
  const holdout = permutation.find((p) => p.partition === "holdout").date;
  // A non-pool day whose next day is a pool day: refused only when the window reaches midnight, so that fetchDay
  // would read the next day's VDLive_0000.
  const before = permutation.map((p) => previousDate(p.date)).find((date) => !pool.has(date));
  assert.ok(before);
  const midnight = { ...RULES, window: { from: "20:00", to: "24:00", minutes: 240 } };
  const dataDir = mkdtempSync(join(tmpdir(), "meso-guard-"));
  after(() => rmSync(dataDir, { recursive: true, force: true }));
  let calls = 0;
  const stub = { get: async () => { calls++; return { status: 404 }; } };
  for (const date of [train, holdout]) {
    await assert.rejects(fetchDay(date, { fetcher: stub, dataDir, corridor: CORRIDOR, rules: RULES, partition: "stub" }), /registered pool day/);
  }
  await assert.rejects(fetchDay(before, { fetcher: stub, dataDir, corridor: CORRIDOR, rules: midnight, partition: "stub" }), /registered pool day/);
  assert.equal(calls, 0);
  assert.deepEqual(readdirSync(dataDir), []);
});

test("a day without enough LiveEvents samples is unscreened: excluded, and its VD is not fetched", async () => {
  const run = async (eventSamples) => {
    const dataDir = mkdtempSync(join(tmpdir(), "meso-unscreened-"));
    after(() => rmSync(dataDir, { recursive: true, force: true }));
    const server = fixtureServer({ eventSamples });
    return { day: await fetchDay(DAY, dayOptions(server.fetchImpl, dataDir)), calls: server.calls, vd: existsSync(join(dataDir, DAY, "vd")) };
  };
  const threshold = RULES.quality.min_complete_fraction_mainline * EVENTS;
  // The events loop stops once the threshold can no longer be reached.
  const stopAfter = EVENTS - Math.ceil(threshold) + 1;
  const none = await run(0);
  assert.equal(none.calls, stopAfter);
  assert.equal(none.vd, false);
  assert.equal(none.day.status, "excluded");
  assert.deepEqual(none.day.reasons, ["unscreened: no LiveEvents record"]);
  assert.equal(none.day.event_minutes_present, 0);
  assert.equal(none.day.event_samples_skipped, EVENTS - stopAfter);
  assert.deepEqual(none.day.detectors, []);
  // rules.quality.min_complete_fraction_mainline (0.8) of the window's sample times.
  const sparse = await run(Math.ceil(threshold) - 1);
  assert.equal(sparse.calls, EVENTS);
  assert.equal(sparse.vd, false);
  assert.deepEqual(sparse.day.reasons, [`unscreened: LiveEvents cover ${Math.ceil(threshold) - 1} of ${EVENTS} sample times < ${threshold}`]);
  const enough = await run(Math.ceil(threshold));
  assert.equal(enough.calls, EVENTS + 1 + VD);
  assert.equal(enough.vd, true);
  assert.ok(enough.day.reasons.every((reason) => !reason.startsWith("unscreened")));
});

test("fetchDay resumes without refetching", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "meso-day-"));
  after(() => rmSync(dataDir, { recursive: true, force: true }));
  const date = DAY;
  const gone = GONE;
  const server = fixtureServer();
  let calls = 0;
  const fetchImpl = (url) => { calls++; return server.fetchImpl(url); };
  const fetcher = createFetcher({ fetchImpl, minIntervalMs: 0, backoffMs: [0, 0, 0] });
  const options = { fetcher, dataDir, corridor: CORRIDOR, rules: RULES, partition: "pre-pool sample" };
  const first = await fetchDay(date, options);
  assert.equal(calls, EVENTS + 1 + VD);
  assert.deepEqual(first.missing_files, [gone]);
  assert.deepEqual(first.detectors.map((d) => d.id), ["VD-N3-S-31-O-NW-1-安坑", "VD-N3-S-31.470-N-LOOP"]);
  assert.deepEqual(first.blocking_event_ids, []);
  assert.deepEqual(first.blocking_event_ids_any_token, []);
  assert.deepEqual(first.unplaceable_event_ids, []);
  assert.equal(first.weather_event_minutes, 0);
  assert.equal(first.event_minutes_present, EVENTS);
  assert.deepEqual(first.window, { from: RULES.window.from, to: RULES.window.to, minutes: PLAN.minutes });
  // One real minute repeated: each station is complete for its one collected minute only, so quality excludes the day.
  assert.deepEqual(first.complete_minutes, { "VD-N3-S-31-O-NW-1-安坑": 1, "VD-N3-S-31.470-N-LOOP": 1 });
  assert.equal(first.status, "excluded");
  assert.deepEqual(first.reasons, [`VD-N3-S-31.470-N-LOOP: 1 complete minutes < ${RULES.quality.min_complete_fraction_mainline * PLAN.minutes}`]);
  const sources = JSON.parse(readFileSync(join(dataDir, date, "sources.json"), "utf8"));
  assert.equal(sources.sources.length, EVENTS + 1 + VD - 1);
  assert.deepEqual(sources.detector_ids, ["VD-N3-S-31-O-NW-1-安坑", "VD-N3-S-31.470-N-LOOP"]);
  assert.equal(sources.sources.find((s) => s.file === "vd/next-day/VDLive_0000.xml.gz"), undefined, "the window does not reach midnight");
  assert.equal(gunzipSync(readFileSync(join(dataDir, date, "vd", "VDLive_0745.xml.gz"))).toString("utf8"), read("vd", "VDLive_0745.excerpt.xml"));
  assert.ok(existsSync(join(dataDir, date, "events", `LiveEventList_${PLAN.events.at(-1)}.xml.gz`)));
  // An entry another fetcher appended (M04A) survives a rerun.
  const m04a = { date, file: "m04a.csv.gz", url: "https://tisvcloud.freeway.gov.tw/history/TDCS/M04A/M04A_20250428.tar.gz", archive_sha256: "0".repeat(64) };
  assert.equal(sources.attribution, "交通部高速公路局「交通資料庫」");
  const withM04a = { ...sources, datasets: { ...sources.datasets, m04a: "https://tisvcloud.freeway.gov.tw/history/TDCS/M04A/" }, m04a: { rows_kept: 0 }, sources: [...sources.sources, m04a] };
  writeFileSync(join(dataDir, date, "sources.json"), JSON.stringify(withM04a));
  calls = 0;
  const second = await fetchDay(date, options);
  assert.equal(calls, 0);
  assert.deepEqual(second, first);
  assert.deepEqual(JSON.parse(readFileSync(join(dataDir, date, "sources.json"), "utf8")), withM04a);
  assert.equal(existsSync(join(dataDir, date, "sources.partial.jsonl")), false);
});

test("an interrupted fetchDay resumes from its partial log", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "meso-day-"));
  after(() => rmSync(dataDir, { recursive: true, force: true }));
  const failFrom = 200;
  const broken = fixtureServer({ failFrom });
  await assert.rejects(fetchDay(DAY, dayOptions(broken.fetchImpl, dataDir)), /ECONNRESET/);
  assert.ok(existsSync(join(dataDir, DAY, "sources.partial.jsonl")));
  assert.equal(existsSync(join(dataDir, DAY, "day.json")), false);
  const settled = broken.calls;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(broken.calls, settled, "no requests after the failure");
  const healthy = fixtureServer();
  const resumed = await fetchDay(DAY, dayOptions(healthy.fetchImpl, dataDir));
  // Calls before the failure succeeded; only the rest (plus at most the few in flight) are fetched again.
  assert.ok(healthy.calls <= EVENTS + 1 + VD - (failFrom - 1) + 4, `refetched ${healthy.calls}`);
  const clean = mkdtempSync(join(tmpdir(), "meso-day-"));
  after(() => rmSync(clean, { recursive: true, force: true }));
  assert.deepEqual(resumed, await fetchDay(DAY, dayOptions(fixtureServer().fetchImpl, clean)));
  assert.deepEqual(JSON.parse(readFileSync(join(dataDir, DAY, "sources.json"), "utf8")), JSON.parse(readFileSync(join(clean, DAY, "sources.json"), "utf8")));
});
