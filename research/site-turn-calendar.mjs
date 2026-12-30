import { isRecord, requireValid } from "./road-map.mjs";
import { countryForPoint } from "../studio/js/country-coarse.js";
import { countryData } from "../studio/js/countries/index.js";

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const ALL_DAYS = (1 << WEEKDAYS.length) - 1;
const MINUTES_PER_DAY = 1440;
const MINUTE_MS = 60_000;
const weekdayList = String.raw`(?:Mo|Tu|We|Th|Fr|Sa|Su)(?:\s*-\s*(?:Mo|Tu|We|Th|Fr|Sa|Su))?`;
const dayAndTime = new RegExp(String.raw`^(${weekdayList}(?:\s*,\s*${weekdayList})*)(?:\s+(.*))?$`);

function weekdayMask(text) {
  let mask = 0;
  for (const term of text.split(",")) {
    const [from, to = from] = term.split("-").map(day => WEEKDAYS.indexOf(day.trim()));
    for (let day = from;; day = (day + 1) % WEEKDAYS.length) {
      mask |= 1 << day;
      if (day === to) break;
    }
  }
  return mask;
}

function timeRanges(text, mask) {
  if (!text || text === "24/7") return [{ weekdays: mask, from_minute: 0, until_minute: MINUTES_PER_DAY }];
  const ranges = [];
  for (const term of text.split(",")) {
    const value = term.trim().match(/^(\d\d):([0-5]\d)\s*-\s*(\d\d):([0-5]\d)$/);
    if (!value) return null;
    const [, firstHour, firstMinute, lastHour, lastMinute] = value.map(Number);
    const from = firstHour * 60 + firstMinute, until = lastHour * 60 + lastMinute;
    if (from >= MINUTES_PER_DAY || until > MINUTES_PER_DAY || from === until) return null;
    if (from < until) ranges.push({ weekdays: mask, from_minute: from, until_minute: until });
    else {
      ranges.push({ weekdays: mask, from_minute: from, until_minute: MINUTES_PER_DAY });
      if (until > 0) ranges.push({ weekdays: (mask << 1 & ALL_DAYS) | (mask >> 6), from_minute: 0, until_minute: until });
    }
  }
  return ranges;
}

/** Parse the weekly time subset of OSM conditional turn syntax. */
export function parseConditionalTurn(text) {
  if (typeof text !== "string" || !text.trim() || text.trimEnd().endsWith(";")) return null;
  const clause = /\s*([a-z_]+)\s*@\s*(?:\(([^()]*)\)|([^();]+))\s*(?:;|$)/gy;
  const calendar = [];
  let value;
  while (clause.lastIndex < text.length) {
    const match = clause.exec(text);
    if (!match) return null;
    const [, rule, grouped, simple] = match;
    if (value !== undefined && value !== rule) return null;
    value = rule;
    for (const term of (grouped ?? simple).split(";")) {
      const pattern = term.trim();
      if (!pattern) return null;
      const day = pattern.match(dayAndTime);
      const ranges = day ? timeRanges(day[2], weekdayMask(day[1])) : timeRanges(pattern, ALL_DAYS);
      if (!ranges) return null;
      calendar.push(...ranges);
    }
  }
  return { value, calendar };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const inMonths = new RegExp(`^(${MONTHS.join("|")})(?:\\s*-\\s*(${MONTHS.join("|")}))?\\s*:?\\s+(.*)$`);

/** As parseConditionalTurn, on the date the clock starts at: what holds in other months is left out, and public holidays listed
 *  with other days (PH) are ASSUMED not to be that day ("no @ (Apr-Sep: Sa-Su,PH 12:00-18:00; Oct-Mar: ...)", Ginza's car-free
 *  weekends). A rule for holidays alone stays unread. */
export function parseConditionalOn(text, clock) {
  const plain = parseConditionalTurn(text);
  if (plain || typeof text !== "string") return plain;
  const month = Number(new Intl.DateTimeFormat("en-GB", { timeZone: clock.time_zone, month: "numeric" }).format(new Date(clock.start_time))) - 1;
  const kept = term => {
    const season = term.trim().match(inMonths);
    if (season) {
      const [from, to] = [MONTHS.indexOf(season[1]), MONTHS.indexOf(season[2] ?? season[1])];
      if (from <= to ? month < from || month > to : month < from && month > to) return [];
    }
    const days = season ? season[3] : term.trim();
    return [days.replace(/\s*,\s*PH\b|\bPH\s*,\s*/g, "")];
  };
  const clause = /^\s*([a-z_]+)\s*@\s*\(([^()]*)\)\s*$/.exec(text);
  if (!clause) return null;
  const terms = clause[2].split(";").flatMap(kept);
  return terms.length ? parseConditionalTurn(`${clause[1]} @ (${terms.join("; ")})`) : { value: clause[1], calendar: [] };
}

export function validateTurnCalendarClock(clock) {
  const { start_time, time_zone } = clock ?? {};
  const iso = typeof start_time === "string" && start_time.match(/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/);
  const startMs = iso && Date.parse(start_time);
  const wall = iso && new Date(`${iso[1]}Z`);
  requireValid(isRecord(clock) && iso && Number.isFinite(startMs) && Number.isFinite(wall.getTime()) &&
    wall.toISOString().slice(0, 19) === iso[1], "Turn calendar requires a valid ISO start time with an explicit UTC offset");
  requireValid(typeof time_zone === "string" && /^(?:UTC|[A-Za-z][A-Za-z0-9_+.-]*(?:\/[A-Za-z0-9_+.-]+)+)$/.test(time_zone),
    "Turn calendar requires an IANA time zone");
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat("en-GB", { timeZone: time_zone, weekday: "short", hour: "numeric", minute: "numeric", hourCycle: "h23" });
  } catch {
    throw new Error(`Unknown turn calendar time zone: ${time_zone}`);
  }
  return { start_time: new Date(startMs).toISOString(), time_zone: formatter.resolvedOptions().timeZone, formatter };
}

export function compileTurnCalendar(clock, stepNs, durationTicks) {
  const { start_time, formatter } = validateTurnCalendarClock(clock);
  const origin = Date.parse(start_time);
  const step = BigInt(stepNs);
  const tickAt = time => Math.min(durationTicks, Number((BigInt(time - origin) * 1_000_000n + step - 1n) / step));
  const cache = new Map();
  return calendar => {
    const key = JSON.stringify(calendar);
    if (cache.has(key)) return cache.get(key);
    const intervals = [];
    for (let time = origin, tick = 0; tick < durationTicks;) {
      const nextMinute = (Math.floor(time / MINUTE_MS) + 1) * MINUTE_MS;
      const untilTick = tickAt(nextMinute);
      if (untilTick > tick) {
        const local = Object.fromEntries(formatter.formatToParts(time).filter(({ type }) => type !== "literal")
          .map(({ type, value }) => [type, value]));
        const bit = 1 << WEEKDAYS.indexOf(local.weekday.slice(0, 2));
        const minute = Number(local.hour) * 60 + Number(local.minute);
        if (calendar.some(row => (row.weekdays & bit) && row.from_minute <= minute && minute < row.until_minute)) {
          if (intervals.at(-1)?.until_tick === tick) intervals.at(-1).until_tick = untilTick;
          else intervals.push({ tick, until_tick: untilTick });
        }
      }
      time = nextMinute;
      tick = untilTick;
    }
    cache.set(key, intervals);
    return intervals;
  };
}

// The zone of a place that names none, by its country (countries/); elsewhere the zone of the longitude's whole hour (Etc/GMT
// counts the other way round).
export function zoneOf({ lat, lon }) {
  const zone = countryData(countryForPoint(lat, lon)).zone(lon);
  if (zone) return zone;
  const hours = Math.round(lon / 15);
  return hours ? `Etc/GMT${hours > 0 ? "-" : "+"}${Math.abs(hours)}` : "UTC";
}

/** `hour`:00 local time of a fixed ordinary Wednesday (ASSUMED; no daylight-saving change that day) at the place. */
export function defaultClock(origin, hour) {
  const time_zone = zoneOf(origin);
  const wall = Date.parse(`2026-06-10T${String(hour).padStart(2, "0")}:00:00Z`);
  const format = new Intl.DateTimeFormat("en-GB", { timeZone: time_zone, timeZoneName: "longOffset" });
  const [, sign = "+", hours = "0", minutes = "0"] = /GMT([+-])(\d\d):(\d\d)/.exec(format.format(wall)) ?? [];
  const offset = (sign === "-" ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) * MINUTE_MS;
  return { start_time: new Date(wall - offset).toISOString(), time_zone };
}

/** The map to choose routes on: a turn banned at any time in the first `seconds` of the clock is banned outright, one that is not is
 *  no rule. A vehicle planned through a ban waits at it until it lifts. */
export function routingMap(map, clock, seconds) {
  if (!clock || !map.route_restrictions?.some(rule => rule.calendar)) return map;
  const evaluate = compileTurnCalendar(clock, 100_000_000, Math.ceil(seconds * 10));
  return { ...map, route_restrictions: map.route_restrictions.flatMap(({ calendar, ...rule }) =>
    !calendar ? [rule] : evaluate(calendar).length ? [rule] : []) };
}

/** Whether a parsed weekly calendar covers the clock's start. */
export function activeAt(clock, calendar) {
  return compileTurnCalendar(clock, 1_000_000_000, 1)(calendar).length > 0;
}
