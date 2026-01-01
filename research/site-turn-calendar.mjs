import { isRecord, requireValid } from "./road-map.mjs";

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
