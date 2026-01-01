import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";

import { createFetcher, samplePlan } from "./meso-data-fetch.mjs";
import { M04A_COLUMNS, corridorGantriesOfDay, countM04AZeros, etagKmById, fetchM04A, gantryFromId, keepCorridorRows, parseM04A, readTarGz, selectCorridorGantries } from "./meso-data-m04a.mjs";
import { FIXTURES, computeRegistration } from "./meso-register.mjs";

const SAMPLE = join(FIXTURES, "sample", "m04a");
const RULES = JSON.parse(readFileSync(join(FIXTURES, "rules.json"), "utf8"));
const CORRIDOR = RULES.corridor;
const PLAN = samplePlan(RULES);

// Minimal ustar writer for the test: one 512-byte header per member, data padded to 512, two zero blocks at the end.
function tarMember(name, data, { type = "0", corrupt = false } = {}) {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, 100, "utf8");
  header.write("0000644\0", 100, "ascii");
  header.write("0000000\0", 108, "ascii");
  header.write("0000000\0", 116, "ascii");
  header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  header.write("00000000000\0", 136, "ascii");
  header.write("        ", 148, "ascii");
  header.write(type, 156, "ascii");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${(corrupt ? sum + 1 : sum).toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  const body = Buffer.alloc(Math.ceil(data.length / 512) * 512, 0);
  data.copy(body);
  return Buffer.concat([header, body]);
}
const tar = (...members) => gzipSync(Buffer.concat([...members, Buffer.alloc(1024, 0)]));

test("readTarGz reads ustar members and ignores unsafe names", () => {
  const good = Buffer.from("a,b\n");
  const name = "20250101/08/TDCS_M04A_20250101_080000.csv";
  const members = readTarGz(tar(
    tarMember(name, good),
    tarMember("../evil.csv", Buffer.from("x")),
    tarMember("20250101/../20250101/08/TDCS_M04A_20250101_080500.csv", Buffer.from("y")),
    tarMember("20250101/08/", Buffer.alloc(0), { type: "5" }),
    tarMember("notes.txt", Buffer.from("z")),
  ));
  assert.deepEqual(members.map((m) => m.name), [name]);
  assert.equal(members[0].data.toString(), "a,b\n");
  assert.throws(() => readTarGz(tar(tarMember(name, good, { corrupt: true }))), /tar/);
});

test("M04A rows parse with the manual's columns", () => {
  const rows = parseM04A(readFileSync(join(SAMPLE, "TDCS_M04A_sample.csv"), "utf8"));
  assert.equal(rows.length, 2);
  for (const row of rows) assert.deepEqual(Object.keys(row), M04A_COLUMNS);
  assert.equal(M04A_COLUMNS.length, 6);
  assert.throws(() => parseM04A("2025/01/01 00:00,03F0006S,01F0061S,5,358\n"), /M04A/);
  // Ruling: TravelTime 0 with Volume 0 is missing (no vehicle observed), never a zero travel time. Fixture row 1 is one.
  assert.equal(rows[0].TravelTime, null);
  assert.equal(rows[0].Volume, 0);
  assert.equal(rows[1].TravelTime, 139);
  // The other zero combinations are only counted; no meaning is assigned to them.
  const odd = parseM04A("2026/11/01 08:00,03F0301S,03F0337S,31,0,4\n2026/11/01 08:00,03F0301S,03F0337S,32,57,0\n");
  assert.deepEqual(odd.map((r) => [r.TravelTime, r.Volume]), [[0, 4], [57, 0]]);
  assert.deepEqual(countM04AZeros([...rows, ...odd]), { travel_time_0_volume_0: 1, travel_time_0_volume_positive: 1, travel_time_positive_volume_0: 1 });
});

test("only corridor gantry pairs are kept", () => {
  const gantries = selectCorridorGantries(readFileSync(join(SAMPLE, "ETag.xml"), "utf8"), CORRIDOR);
  assert.ok(gantries.length >= 2);
  for (const g of gantries) assert.ok(g.km >= CORRIDOR.from_km && g.km <= CORRIDOR.to_km && /^03F\d{4}S$/.test(g.id), g.id);
  const rows = parseM04A(readFileSync(join(SAMPLE, "TDCS_M04A_sample.csv"), "utf8"));
  const kept = keepCorridorRows(rows, gantries);
  assert.equal(kept.length, 1);
  assert.match(kept[0][M04A_COLUMNS[1]], /^03F\d{4}S$/);
  assert.match(kept[0][M04A_COLUMNS[2]], /^03F\d{4}S$/);
  assert.ok(rows.some((r) => r[M04A_COLUMNS[1]] === "03F0006S" && r[M04A_COLUMNS[2]] === "01F0061S"));
  // The reduced ETag also holds an N3 S gantry before 24 K and an N3 N gantry inside it; neither is selected.
  assert.deepEqual(gantries.map((g) => g.id), ["03F0301S", "03F0337S", "03F0385S", "03F0447S"]);
});

test("corridor gantries are read from the day's own M04A rows, km from the id, cross-checked with ETag.xml", () => {
  assert.deepEqual(gantryFromId("03F0394S"), { id: "03F0394S", road: "03", km: 39.4, direction: "S" });
  assert.equal(gantryFromId("01H0163S"), null);
  const etag = etagKmById(readFileSync(join(SAMPLE, "ETag.xml"), "utf8"));
  assert.equal(etag.get("03F0385S"), 38.5);
  // SYNTHETIC rows with the 2025 ids (03F0394S, seen in the non-pool 2025-06-07 tar), plus N-bound and out-of-window ids.
  const rows = parseM04A([
    "2025/06/07 08:00,03F0301S,03F0337S,31,139,91", "2025/06/07 08:00,03F0337S,03F0394S,31,120,80",
    "2025/06/07 08:00,03F0394S,03F0447S,31,180,70", "2025/06/07 08:00,03F0447S,03F0498S,31,200,60",
    "2025/06/07 08:00,03F0337N,03F0301N,31,140,90", "2025/06/07 08:00,03F0217S,03F0301S,31,300,95",
  ].join("\n"));
  const gantries = corridorGantriesOfDay(rows, CORRIDOR, etag);
  assert.deepEqual(gantries, [
    { id: "03F0301S", km: 30.1, etag_km: 30.1 }, { id: "03F0337S", km: 33.7, etag_km: 33.7 },
    { id: "03F0394S", km: 39.4, etag_km: null }, { id: "03F0447S", km: 44.7, etag_km: 44.7 },
  ]);
  assert.equal(keepCorridorRows(rows, gantries).length, 3);
  // An ETag km more than 0.05 km from the id's km throws.
  assert.throws(() => corridorGantriesOfDay(rows, CORRIDOR, new Map([["03F0337S", 33.9]])), /03F0337S/);
});

// Non-pool dates only: the fetcher refuses pool days. One date serves a daily tar, the other only five-minute files.
test("fetchM04A reads the daily tar, falls back to five-minute files, and appends sources", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "meso-m04a-"));
  after(() => rmSync(dataDir, { recursive: true, force: true }));
  const sample = readFileSync(join(SAMPLE, "TDCS_M04A_sample.csv"));
  const etagXml = readFileSync(join(SAMPLE, "ETag.xml"), "utf8");
  const options = { dataDir, corridor: CORRIDOR, rules: RULES, etagXml };
  // Two members inside the rules window and one outside it (22:00), which is not kept.
  const archive = tar(tarMember("20250607/08/TDCS_M04A_20250607_080000.csv", sample), tarMember("20250607/08/TDCS_M04A_20250607_080500.csv", sample), tarMember("20250607/22/TDCS_M04A_20250607_220000.csv", sample));
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    const body = url.endsWith("M04A_20250607.tar.gz") ? archive : url.includes("/20261101/") && !url.endsWith(`_${PLAN.m04a.at(-1)}.csv`) ? sample : null;
    return body ? { status: 200, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) } : { status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
  };
  const fetcher = createFetcher({ fetchImpl, minIntervalMs: 0, backoffMs: [0, 0, 0] });
  const fromTar = await fetchM04A("20250607", { fetcher, ...options });
  const noZeros = { travel_time_0_volume_0: 0, travel_time_0_volume_positive: 0, travel_time_positive_volume_0: 0 };
  const corridorGantries = [{ id: "03F0301S", km: 30.1, etag_km: 30.1 }, { id: "03F0337S", km: 33.7, etag_km: 33.7 }];
  assert.deepEqual(fromTar, { rows_kept: 2, files: ["20250607/08/TDCS_M04A_20250607_080000.csv", "20250607/08/TDCS_M04A_20250607_080500.csv"], gantries: corridorGantries, zero_counts: noZeros });
  const tarSources = JSON.parse(readFileSync(join(dataDir, "20250607", "sources.json"), "utf8"));
  assert.equal(tarSources.attribution, "交通部高速公路局「交通資料庫」");
  assert.equal(tarSources.license_name, "政府資料開放授權條款");
  assert.equal(tarSources.datasets.m04a, "https://tisvcloud.freeway.gov.tw/history/TDCS/M04A/");
  const tarEntry = tarSources.sources.find((s) => s.url.endsWith("M04A_20250607.tar.gz"));
  assert.equal(tarEntry.members, 3);
  assert.equal(tarEntry.expected_members, 288);
  assert.equal(tarEntry.window_members, 2);
  assert.deepEqual(tarSources.m04a.gantries, corridorGantries);
  assert.equal(tarSources.m04a.expected_files, PLAN.m04a.length);
  // A rerun replaces this function's entries instead of appending them again.
  urls.length = 0;
  await fetchM04A("20250607", { fetcher, ...options });
  assert.deepEqual(JSON.parse(readFileSync(join(dataDir, "20250607", "sources.json"), "utf8")), tarSources);
  assert.deepEqual(urls, ["https://tisvcloud.freeway.gov.tw/history/TDCS/M04A/M04A_20250607.tar.gz"]);
  const kept = gunzipSync(readFileSync(join(dataDir, "20250607", "m04a.csv.gz"))).toString("utf8");
  assert.equal(kept, "2026/11/01 08:00,03F0301S,03F0337S,31,139,91\n".repeat(2));
  urls.length = 0;
  const fromFiles = await fetchM04A("20261101", { fetcher, ...options });
  assert.equal(urls.length, 1 + PLAN.m04a.length);
  const first = PLAN.m04a[0];
  assert.equal(urls[1], `https://tisvcloud.freeway.gov.tw/history/TDCS/M04A/20261101/${first.slice(0, 2)}/TDCS_M04A_20261101_${first}.csv`);
  assert.equal(fromFiles.rows_kept, PLAN.m04a.length - 1);
  assert.equal(fromFiles.files.length, PLAN.m04a.length - 1);
  const sources = JSON.parse(readFileSync(join(dataDir, "20261101", "sources.json"), "utf8")).sources;
  assert.equal(sources.filter((s) => s.status === 404).length, 1);
  assert.equal(sources.filter((s) => s.file === "m04a.csv.gz").length, PLAN.m04a.length - 1);
});

test("fetchM04A refuses a pool day at entry, whatever fetcher it is given", async () => {
  const { permutation } = computeRegistration();
  const dataDir = mkdtempSync(join(tmpdir(), "meso-m04a-guard-"));
  after(() => rmSync(dataDir, { recursive: true, force: true }));
  let calls = 0;
  const stub = { get: async () => { calls++; return { status: 404 }; } };
  for (const partition of ["train", "holdout"]) {
    const date = permutation.find((p) => p.partition === partition).date;
    await assert.rejects(fetchM04A(date, { fetcher: stub, dataDir, corridor: CORRIDOR, rules: RULES }), /registered pool day/);
  }
  assert.equal(calls, 0);
  assert.deepEqual(readdirSync(dataDir), []);
});
