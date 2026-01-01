// TDCS M03A / M05A / M06A / M08A readers (G12 F0 Task 12). Pure: CSV text in, rows out. No file, archive or network access.
// Archive extraction is out of scope (meso-data-m04a.mjs `readTarGz` accepts only M04A member names), and M04A parsing
// stays in that file. Columns, codes and stamp rules are from the TDCS 使用手冊 v4.1b (§2.1 M03A, §2.3 M05A, §2.4 M06A,
// §2.6 M08A). None of the files has a header row. Fields are split on commas, so a field may not contain one (the manual's
// examples have none); a row with the wrong column count throws rather than being misread.

export const M03A_COLUMNS = ["TimeStamp", "GantryID", "Direction", "VehicleType", "Volume"];
export const M05A_COLUMNS = ["TimeStamp", "GantryFrom", "GantryTo", "VehicleType", "Speed", "Volume"];
export const M06A_COLUMNS = ["VehicleType", "DetectionTimeO", "GantryO", "DetectionTimeD", "GantryD", "TripLength", "TripEnd", "TripInformation"];
export const M08A_COLUMNS = ["TimeStamp", "GantryO", "GantryD", "VehicleType", "Trips"];
export const VEHICLE_TYPE_CODES = { 31: "小客車", 32: "小貨車", 41: "大客車", 42: "大貨車", 5: "聯結車" };

const INTERVAL_MINUTES = 5; // the manual's interval for M03A, M05A and M08A
const NUMERIC = {
  M03A: ["Volume"],
  M05A: ["Speed", "Volume"],
  M06A: ["TripLength"],
  M08A: ["Trips"],
};
const COLUMNS = { M03A: M03A_COLUMNS, M05A: M05A_COLUMNS, M06A: M06A_COLUMNS, M08A: M08A_COLUMNS };
// The manual's tables write stamps as YYYY/M/D HH:mm (unpadded), its prose as YYYY-MM-DD HH:mm (TDCS 手冊 v4.1b, tables 2,
// 4, 5, 7 and §2.1): month, day and hour may be one or two digits, the separator "-" or "/", and the date/time gap " " or "T".
const STAMP = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{1,2}))?$/;

const pad = (value) => String(value).padStart(2, "0");
const formatMinute = (ms) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
};

// Every stamp read is returned as zero-padded "YYYY-MM-DD HH:mm" (":ss" kept only when the source had seconds), and must be a
// real calendar time. Calendar checks use UTC arithmetic on the naive stamp, so no time zone or daylight rule is involved.
export function normalizeTdcsStamp(text, where = "TDCS stamp") {
  const match = STAMP.exec(String(text).trim());
  if (!match) throw new Error(`${where}: "${text}" is not YYYY-MM-DD HH:mm`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number);
  const second = match[6] === undefined ? undefined : Number(match[6]);
  const ms = Date.UTC(year, month - 1, day, hour, minute, second ?? 0);
  const d = new Date(ms);
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day || d.getUTCHours() !== hour || d.getUTCMinutes() !== minute || (second ?? 0) !== d.getUTCSeconds()) {
    throw new Error(`${where}: "${text}" is not a calendar time`);
  }
  return `${formatMinute(ms)}${second === undefined ? "" : `:${pad(second)}`}`;
}

// An interval stamp: minute resolution on a 5-minute boundary.
function intervalStamp(normalised, where) {
  const [, year, month, day, hour, minute, second] = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?$/.exec(normalised);
  if (second !== undefined && Number(second) !== 0) throw new Error(`${where}: TimeStamp "${normalised}" has nonzero seconds`);
  if (Number(minute) % INTERVAL_MINUTES !== 0) throw new Error(`${where}: TimeStamp "${normalised}" is not on a ${INTERVAL_MINUTES}-minute boundary`);
  return Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute));
}

function interval(ms, startsAtStamp) {
  const step = INTERVAL_MINUTES * 60_000;
  return startsAtStamp
    ? { interval_start: formatMinute(ms), interval_end: formatMinute(ms + step) }
    : { interval_start: formatMinute(ms - step), interval_end: formatMinute(ms) };
}

// M06A TripInformation: gantry passages "time+gantry" separated by ";" (TDCS 手冊 §2.4), in the order read.
function parseTripInformation(text, where) {
  const passages = text.split(";").map((part) => part.trim()).filter((part) => part !== "");
  if (passages.length === 0) throw new Error(`${where}: TripInformation is empty`);
  return passages.map((part) => {
    const at = part.indexOf("+");
    const time = at < 0 ? "" : part.slice(0, at).trim();
    const gantry = at < 0 ? "" : part.slice(at + 1).trim();
    if (!STAMP.test(time) || gantry === "") throw new Error(`${where}: TripInformation passage "${part}" is not time+gantry`);
    return { time: normalizeTdcsStamp(time, `${where}: TripInformation`), gantry };
  });
}

function checkKind(kind, { timestamp_kind, release }) {
  if (!COLUMNS[kind]) throw new Error(`unknown TDCS kind "${kind}" (M03A, M05A, M06A or M08A)`);
  if (kind === "M03A" || kind === "M05A") {
    if (timestamp_kind === undefined) throw new Error("TDCS timestamp_kind is required (live or revised)");
    if (timestamp_kind !== "live" && timestamp_kind !== "revised") throw new Error(`TDCS timestamp_kind must be live or revised, got "${timestamp_kind}"`);
    if (release !== undefined) throw new Error(`${kind} takes timestamp_kind, not release`);
    return;
  }
  if (timestamp_kind !== undefined) {
    throw new Error(kind === "M08A" ? "M08A has a single timestamp convention" : "M06A has no interval timestamp");
  }
  if (release !== undefined && release !== "live" && release !== "revised") throw new Error(`${kind} release must be live or revised, got "${release}"`);
}

// M03A/M05A: `timestamp_kind` ("live" = stamp is the interval end, "revised" = stamp is the interval start) is required and
// never guessed. M08A: the stamp is the interval start; M08A and M06A record `release` ("live"|"revised", default null),
// which is reported only and never shifts time. M06A rows carry no interval.
export function parseTdcs(kind, csvText, options = {}) {
  checkKind(kind, options);
  const columns = COLUMNS[kind];
  const numeric = new Set(NUMERIC[kind]);
  const lines = csvText.replace(/^﻿/, "").split(/\r?\n/).filter((line) => line.trim() !== "");
  return lines.map((line, index) => {
    const where = `${kind} line ${index + 1}`;
    const cells = line.split(",").map((cell) => cell.trim());
    if (cells.length !== columns.length) throw new Error(`${kind} row has ${cells.length} columns, expected ${columns.length}: ${line}`);
    const row = {};
    columns.forEach((column, k) => {
      if (numeric.has(column)) {
        const value = cells[k] === "" ? NaN : Number(cells[k]);
        if (!Number.isFinite(value)) throw new Error(`${where}: ${column} "${cells[k]}" is not a number`);
        row[column] = value;
      } else row[column] = cells[k];
    });
    if (!Object.hasOwn(VEHICLE_TYPE_CODES, row.VehicleType)) throw new Error(`${where}: VehicleType "${row.VehicleType}" is not one of ${Object.keys(VEHICLE_TYPE_CODES).join(", ")}`);
    if (kind === "M06A") {
      if (row.TripEnd !== "Y" && row.TripEnd !== "N") throw new Error(`${where}: TripEnd "${row.TripEnd}" is not Y or N`);
      for (const column of ["DetectionTimeO", "DetectionTimeD"]) {
        if (!STAMP.test(row[column])) throw new Error(`${where}: ${column} "${row[column]}" is not a timestamp`);
        row[column] = normalizeTdcsStamp(row[column], `${where}: ${column}`);
      }
      row.TripInformation = parseTripInformation(row.TripInformation, where);
      row.release = options.release ?? null;
      return row;
    }
    row.TimeStamp = normalizeTdcsStamp(row.TimeStamp, `${where}: TimeStamp`);
    const ms = intervalStamp(row.TimeStamp, where);
    row.TimeStamp = formatMinute(ms); // intervalStamp rejected nonzero seconds, so a ":00" is dropped
    if (kind === "M08A") {
      Object.assign(row, interval(ms, true));
      row.release = options.release ?? null;
    } else {
      Object.assign(row, interval(ms, options.timestamp_kind === "revised"));
    }
    if (kind === "M05A") {
      row.speed = row.Speed; // R18: the unit of Speed is not established; no threshold is applied here
      row.unit = "unverified";
    }
    return row;
  });
}

export const parseM05a = (csvText, options) => parseTdcs("M05A", csvText, options);

function quantile(sorted, fraction) {
  if (sorted.length === 0) return null;
  const index = (sorted.length - 1) * fraction;
  const left = Math.floor(index);
  return sorted[left] + (sorted[Math.ceil(index)] - sorted[left]) * (index - left);
}

// Pairing keys on the interval stamp (m7): "10:00:00" and "10:00" are one stamp, and a stamp off the 5-minute boundary or with
// nonzero seconds throws instead of silently failing to pair. M04A and M05A rows are both interval rows.
const pairKey = (row, from, to) => `${formatMinute(intervalStamp(normalizeTdcsStamp(row.TimeStamp, "pairing"), "pairing"))}|${row[from]}>${row[to]}|${row.VehicleType}`;

// R18 diagnostic. For each M05A row and the M04A row with the same TimeStamp text, gantry pair and vehicle type, the ratio
// is M05A speed ÷ (gantry distance ÷ M04A travel time), with the distance in km and the travel time in seconds. A ratio
// near 1 would mean km/h; this function reports the quantiles and decides nothing. Stamps are paired on their normalised
// text and never shifted. M04A rows carry no interval, so the caller names each side's convention (`m05a_kind`,
// `m04a_kind`, "live" or "revised") and a mismatch throws, because it would pair with a one-interval shift. `gantry_distance_km` is a number (one pair) or an
// object or Map keyed "from>to". Rows with no distance, no M04A partner, Volume 0 or no travel time are not paired.
// Role rule (R18): run it only on data whose role the controller confirms.
export function checkM05aUnits({ m05a, m04a, gantry_distance_km, m05a_kind, m04a_kind }) {
  const known = (kind) => kind === "live" || kind === "revised";
  if (!known(m05a_kind) || !known(m04a_kind)) throw new Error("checkM05aUnits requires m05a_kind and m04a_kind, each live or revised");
  if (m05a_kind !== m04a_kind) throw new Error(`checkM05aUnits: m05a_kind (${m05a_kind}) and m04a_kind (${m04a_kind}) differ, so the stamps would pair one interval apart`);
  const distanceOf = (from, to) => {
    if (typeof gantry_distance_km === "number") return gantry_distance_km;
    const key = `${from}>${to}`;
    return gantry_distance_km instanceof Map ? gantry_distance_km.get(key) : gantry_distance_km?.[key];
  };
  for (const value of gantry_distance_km instanceof Map ? gantry_distance_km.values() : typeof gantry_distance_km === "number" ? [gantry_distance_km] : Object.values(gantry_distance_km ?? {})) {
    if (!(value > 0) || !Number.isFinite(value)) throw new Error(`gantry_distance_km must be positive and finite, got ${value}`);
  }
  const travel = new Map();
  for (const row of m04a) {
    const key = pairKey(row, "GantryFrom", "GantryTo");
    if (travel.has(key)) throw new Error(`duplicate M04A row for ${key}`);
    travel.set(key, row);
  }
  const ratios = [];
  const seen = new Set();
  for (const row of m05a) {
    const key = pairKey(row, "GantryFrom", "GantryTo");
    if (seen.has(key)) throw new Error(`duplicate M05A row for ${key}`);
    seen.add(key);
    const partner = travel.get(key);
    const distance = distanceOf(row.GantryFrom, row.GantryTo);
    const speed = row.speed ?? row.Speed;
    if (!partner || distance === undefined || !(row.Volume > 0) || !(partner.Volume > 0) || !(partner.TravelTime > 0) || !(speed > 0)) continue;
    ratios.push(speed / (distance / (partner.TravelTime / 3600)));
  }
  ratios.sort((a, b) => a - b);
  return { pairs: ratios.length, ratio_quantiles: { p05: quantile(ratios, 0.05), p50: quantile(ratios, 0.5), p95: quantile(ratios, 0.95) } };
}
