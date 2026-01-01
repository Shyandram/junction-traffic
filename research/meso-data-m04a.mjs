// TDCS M04A (gantry-to-gantry travel time) excerpts for the corridor's gantry pairs (plan Task 9).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { parseMapXml } from "./map-xml.mjs";
import { SOURCE_HEADER, assertDayAdmitted, samplePlan } from "./meso-data-fetch.mjs";
import { parseMileKm } from "./meso-data-vd.mjs";

// TDCS 使用手冊 v4.1 (TDCS使用手冊v41b.pdf, §2.2 門架間旅行時間 M04A, p. 6): six columns, no header row.
// TimeStamp is the downstream gantry's; in the archive's 更新資料 "10:00" covers 10:00–10:05 (p. 6).
// VehicleType codes: 31 小客車, 32 小貨車, 41 大客車, 42 大貨車, 5 聯結車 (p. 6); kept as text codes.
export const M04A_COLUMNS = ["TimeStamp", "GantryFrom", "GantryTo", "VehicleType", "TravelTime", "Volume"];
const M04A_NUMERIC = ["TravelTime", "Volume"]; // TravelTime: median seconds; Volume: vehicles in the interval
const [, M04A_FROM, M04A_TO] = M04A_COLUMNS;

const MEMBER = /^\d{8}\/\d{2}\/TDCS_M04A_\d{8}_\d{6}\.csv$/; // plan Task 9; checked against a real listing (F18)
const NUMERIC = new Set(M04A_NUMERIC);
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

const octal = (field) => {
  const text = field.toString("ascii").replace(/\0.*$/s, "").trim();
  return text === "" ? 0 : parseInt(text, 8);
};
const string = (field) => field.toString("utf8").replace(/\0.*$/s, "");

// ustar reader: regular members whose names match MEMBER; anything else, and any name with `..`, is skipped.
export function readTarGz(bytes) {
  const tar = gunzipSync(bytes);
  const members = [];
  for (let at = 0; at + 512 <= tar.length;) {
    const header = tar.subarray(at, at + 512);
    if (header.every((byte) => byte === 0)) break;
    let sum = 0;
    for (let k = 0; k < 512; k++) sum += k >= 148 && k < 156 ? 0x20 : header[k];
    if (sum !== octal(header.subarray(148, 156))) throw new Error(`tar: header checksum mismatch at byte ${at}`);
    const size = octal(header.subarray(124, 136));
    const type = String.fromCharCode(header[156] || 0x30);
    const prefix = string(header.subarray(345, 500));
    const name = (prefix ? `${prefix}/` : "") + string(header.subarray(0, 100));
    const start = at + 512;
    if (start + size > tar.length) throw new Error(`tar: member ${name} runs past the archive`);
    if (type === "0" && !name.split("/").includes("..") && !name.includes("..") && MEMBER.test(name)) {
      members.push({ name, data: Buffer.from(tar.subarray(start, start + size)) });
    }
    at = start + Math.ceil(size / 512) * 512;
  }
  return members;
}

// ETag.xml (MOTC v2): gantries on the corridor road and direction, by LocationMile (`0k+500` spelling).
export function selectCorridorGantries(etagXml, corridor) {
  const root = parseMapXml(etagXml);
  const name = (element) => element.name.slice(element.name.indexOf(":") + 1);
  const child = (element, tag) => element.children.find((c) => name(c) === tag);
  const text = (element, tag) => child(element, tag)?.text.trim() ?? null;
  const list = child(root, "ETags");
  if (name(root) !== "ETagList" || !list) throw new SyntaxError("Expected an ETagList XML document");
  return list.children.filter((e) => name(e) === "ETag")
    .filter((e) => text(e, "RoadID") === corridor.road_id && text(e, "RoadDirection") === corridor.direction)
    .map((e) => ({ id: text(e, "ETagGantryID"), km: parseMileKm(text(e, "LocationMile")) }))
    .filter((g) => g.km >= corridor.from_km && g.km <= corridor.to_km)
    .sort((a, b) => a.km - b.km);
}

const [, , , , M04A_TRAVEL, M04A_VOLUME] = M04A_COLUMNS;

// One row per line, no header. Ruling after the Tasks 8+9 review: TravelTime 0 with Volume 0 is missing (no vehicle
// observed), never a zero travel time, so it reads as null. Other zero combinations are kept as read and only counted.
export function parseM04A(csvText) {
  return csvText.split(/\r?\n/).filter((line) => line.trim() !== "").map((line) => {
    const cells = line.split(",");
    if (cells.length !== M04A_COLUMNS.length) throw new Error(`M04A row has ${cells.length} columns, expected ${M04A_COLUMNS.length}: ${line}`);
    const row = Object.fromEntries(M04A_COLUMNS.map((column, k) => [column, NUMERIC.has(column) ? Number(cells[k]) : cells[k]]));
    if (row[M04A_TRAVEL] === 0 && row[M04A_VOLUME] === 0) row[M04A_TRAVEL] = null;
    return row;
  });
}

// Counts of the zero combinations, for the record (no meaning is assigned to the last two).
export function countM04AZeros(rows) {
  const counts = { travel_time_0_volume_0: 0, travel_time_0_volume_positive: 0, travel_time_positive_volume_0: 0 };
  for (const row of rows) {
    const travel = row[M04A_TRAVEL];
    const volume = row[M04A_VOLUME];
    if (travel === null && volume === 0) counts.travel_time_0_volume_0++;
    else if (travel === 0 && volume > 0) counts.travel_time_0_volume_positive++;
    else if (travel > 0 && volume === 0) counts.travel_time_positive_volume_0++;
  }
  return counts;
}

export function keepCorridorRows(rows, gantries) {
  const ids = new Set(gantries.map((g) => g.id));
  return rows.filter((row) => ids.has(row[M04A_FROM]) && ids.has(row[M04A_TO]));
}

// Date-valid corridor gantries (ruling 2026-11-26): the gantries are read from that day's own M04A rows, not from the
// current ETag.xml, because ids change over time (2025 days carry 03F0394S where the 2026 ETag has 03F0385S).
// An F-gantry id is RRFddddD: road RR, km = dddd/10, direction D. [推導] In the 2026-11-25 ETag.xml (LinkVersion
// 25.12.1) all 322 F-gantries have |dddd/10 − LocationMile| ≤ 0.05 km, RR equal to RoadID digits 4–5 (000030 → 03)
// and D equal to RoadDirection. Where an id is still in the given ETag.xml its km is cross-checked; a gap over
// 0.05 km throws.
export function gantryFromId(id) {
  const match = /^(\d{2})F(\d{4})([NS])$/.exec(String(id));
  return match ? { id, road: match[1], km: Number(match[2]) / 10, direction: match[3] } : null;
}

export function etagKmById(etagXml) {
  const root = parseMapXml(etagXml);
  const name = (element) => element.name.slice(element.name.indexOf(":") + 1);
  const child = (element, tag) => element.children.find((c) => name(c) === tag);
  const list = child(root, "ETags");
  if (name(root) !== "ETagList" || !list) throw new SyntaxError("Expected an ETagList XML document");
  return new Map(list.children.filter((e) => name(e) === "ETag")
    .map((e) => [child(e, "ETagGantryID")?.text.trim(), parseMileKm(child(e, "LocationMile")?.text.trim())]));
}

export function corridorGantriesOfDay(rows, corridor, etagKm = new Map()) {
  const road = corridor.road_id.slice(-3, -1); // 000030 → 03
  const ids = new Set(rows.flatMap((row) => [row[M04A_FROM], row[M04A_TO]]));
  const gantries = [];
  for (const id of [...ids].sort()) {
    const gantry = gantryFromId(id);
    if (!gantry || gantry.road !== road || gantry.direction !== corridor.direction) continue;
    if (gantry.km < corridor.from_km || gantry.km > corridor.to_km) continue;
    const listed = etagKm.get(id);
    if (listed !== undefined && Math.abs(listed - gantry.km) > 0.05) throw new Error(`gantry ${id}: km ${gantry.km} from its id differs from ETag.xml ${listed}`);
    gantries.push({ id, km: gantry.km, etag_km: listed ?? null });
  }
  return gantries.sort((a, b) => a.km - b.km);
}

const ARCHIVE = "https://tisvcloud.freeway.gov.tw/history/TDCS/M04A";
const FILES_PER_DAY = 288; // 24 h of five-minute files; a full daily tar held 288 csv members (sample/m04a/sources.json)

// The daily tar when it exists (seen up to an October 2026 date in the archive listing), otherwise the window's
// five-minute files. Only the rules v2 window's five-minute files are kept (samplePlan(rules).m04a; file HHMM00
// covers HH:MM–HH:MM+5, manual p. 6).
export async function fetchM04A(date, { fetcher, dataDir, corridor, rules, etagXml = null }) {
  if (!/^\d{8}$/.test(date)) throw new Error(`fetchM04A: bad date ${date}`);
  const plan = samplePlan(rules);
  assertDayAdmitted(date);
  const dayDir = join(dataDir, date);
  const etagKm = etagXml ? etagKmById(etagXml) : new Map();
  const wanted = new Set(plan.m04a);
  const read = []; // [name, text] of the window's files
  const entries = [];
  const tarUrl = `${ARCHIVE}/M04A_${date}.tar.gz`;
  const tar = await fetcher.get(tarUrl);
  if (tar.status === 200) {
    const members = readTarGz(tar.bytes);
    for (const member of members) if (wanted.has(/_(\d{6})\.csv$/.exec(member.name)[1])) read.push([member.name, member.data.toString("utf8")]);
    entries.push({ date, file: "m04a.csv.gz", url: tarUrl, archive_sha256: sha256(tar.bytes), members: members.length, expected_members: FILES_PER_DAY, window_members: read.length });
  } else {
    for (const time of plan.m04a) {
      const url = `${ARCHIVE}/${date}/${time.slice(0, 2)}/TDCS_M04A_${date}_${time}.csv`;
      const response = await fetcher.get(url);
      if (response.status === 404) { entries.push({ date, url, status: 404 }); continue; }
      read.push([url.slice(ARCHIVE.length + 1), response.bytes.toString("utf8")]);
      entries.push({ date, file: "m04a.csv.gz", url, archive_sha256: sha256(response.bytes) });
    }
  }
  const lines = read.flatMap(([, text]) => text.split(/\r?\n/).filter((line) => line.trim() !== ""));
  const gantries = corridorGantriesOfDay(parseM04A(lines.join("\n")), corridor, etagKm);
  const kept = lines.filter((line) => keepCorridorRows(parseM04A(line), gantries).length);
  mkdirSync(dayDir, { recursive: true });
  const gz = gzipSync(Buffer.from(kept.map((line) => `${line}\n`).join(""), "utf8"), { level: 9 });
  writeFileSync(join(dayDir, "m04a.csv.gz"), gz);
  const zeroCounts = countM04AZeros(parseM04A(kept.join("\n")));
  // The day's sources.json is shared with fetchDay: this function replaces its own entries, so a rerun is idempotent.
  const sourcesPath = join(dayDir, "sources.json");
  const previous = existsSync(sourcesPath) ? JSON.parse(readFileSync(sourcesPath, "utf8")) : {};
  const ours = (source) => source.file === "m04a.csv.gz" || String(source.url ?? "").startsWith(`${ARCHIVE}/`);
  const sources = {
    ...SOURCE_HEADER, ...previous,
    datasets: { ...previous.datasets, m04a: `${ARCHIVE}/` },
    m04a: { rows_kept: kept.length, files_read: read.length, expected_files: plan.m04a.length, gantries, zero_counts: zeroCounts },
    sources: [...(previous.sources ?? []).filter((source) => !ours(source)), ...entries.map((entry) => (entry.file ? { ...entry, fixture_sha256: sha256(gz) } : entry))],
  };
  writeFileSync(sourcesPath, `${JSON.stringify(sources, null, 2)}\n`);
  return { rows_kept: kept.length, files: read.map(([name]) => name), gantries, zero_counts: zeroCounts };
}
