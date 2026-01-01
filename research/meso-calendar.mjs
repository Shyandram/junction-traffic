// DGPA office calendar (data.gov.tw dataset 14718) and the N3S day pool (plan R9).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { mulberry32 } from "../cosim/demand.mjs";
import { canonicalJson } from "../studio/lab/provenance.mjs";

const HEADER = "西元日期,星期,是否放假,備註";
const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"]; // index = getUTCDay()
const WORKING_WEEKDAYS = new Set(["一", "二", "三", "四", "五"]);
// Dataset 14718 API notes: 「是否放假」0 表示該日要上班，2 表示該日放假.
const HOLIDAY_FLAG = { 0: false, 2: true };

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const utc = (date) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8)));
const DAY_MS = 86_400_000;

export function parseDgpaCalendar(csvText) {
  const lines = csvText.replace(/^﻿/, "").split(/\r?\n/).filter((line) => line !== "");
  if (lines[0] !== HEADER) throw new Error(`DGPA calendar header must be ${HEADER}, got ${lines[0]}`);
  const calendar = new Map();
  for (const line of lines.slice(1)) {
    const [date, weekday, flag, note, ...rest] = line.split(",");
    if (rest.length || note === undefined || !/^\d{8}$/.test(date)) throw new Error(`DGPA calendar: bad row ${line}`);
    if (!Object.hasOwn(HOLIDAY_FLAG, flag)) throw new Error(`DGPA calendar: 是否放假 must be 0 or 2 on ${date}, got ${flag}`);
    if (WEEKDAYS[new Date(utc(date)).getUTCDay()] !== weekday) throw new Error(`DGPA calendar: weekday ${weekday} does not match ${date}`);
    if (calendar.has(date)) throw new Error(`DGPA calendar: duplicate ${date}`);
    calendar.set(date, { weekday, holiday: HOLIDAY_FLAG[flag], note });
  }
  return calendar;
}

// The fixture files are the downloaded bytes; 114.csv is Big5 without a BOM, 115.csv UTF-8 with one.
export function readDgpaCalendar(path, encoding) {
  return parseDgpaCalendar(new TextDecoder(encoding, { fatal: true }).decode(readFileSync(path)));
}

export function mergeCalendars(calendars) {
  const merged = new Map();
  for (const calendar of calendars) {
    for (const [date, day] of calendar) {
      if (merged.has(date)) throw new Error(`DGPA calendar: ${date} appears in two files`);
      merged.set(date, day);
    }
  }
  return new Map([...merged].sort(([a], [b]) => (a < b ? -1 : 1)));
}

// R9: Mon–Fri working days, minus the working day just before and just after a run of ≥ breakRunDays holiday dates
// (weekends count when the calendar marks them 2). Runs are found over the whole calendar, so a break that starts
// outside [from, to] still excludes its neighbour inside.
export function eligibleDays(calendar, { from, to, breakRunDays }) {
  const dates = [...calendar.keys()].sort();
  for (let k = 1; k < dates.length; k++) {
    if (utc(dates[k]) - utc(dates[k - 1]) !== DAY_MS) throw new Error(`DGPA calendar is not contiguous between ${dates[k - 1]} and ${dates[k]}`);
  }
  if (!calendar.has(from) || !calendar.has(to)) throw new Error(`DGPA calendar does not cover ${from}..${to}`);
  const nextToBreak = new Set();
  for (let k = 0; k < dates.length;) {
    if (!calendar.get(dates[k]).holiday) { k++; continue; }
    let end = k;
    while (end + 1 < dates.length && calendar.get(dates[end + 1]).holiday) end++;
    if (end - k + 1 >= breakRunDays) {
      if (k > 0) nextToBreak.add(dates[k - 1]);
      if (end + 1 < dates.length) nextToBreak.add(dates[end + 1]);
    }
    k = end + 1;
  }
  return dates.filter((date) => {
    const day = calendar.get(date);
    return date >= from && date <= to && WORKING_WEEKDAYS.has(day.weekday) && !day.holiday && !nextToBreak.has(date);
  });
}

// R9: Fisher–Yates with mulberry32(seed); every holdoutEvery-th position (1-based) is holdout.
export function registerSplit(days, { seed, holdoutEvery }) {
  const order = [...days];
  const random = mulberry32(seed);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const permutation = order.map((date, index) => ({ date, partition: index % holdoutEvery === holdoutEvery - 1 ? "holdout" : "train" }));
  const dates = (partition) => permutation.filter((p) => p.partition === partition).map((p) => p.date).sort();
  return {
    permutation,
    assignment_sha256: sha256(canonicalJson(permutation)),
    holdout_sha256: sha256(canonicalJson(dates("holdout"))),
    train_sha256: sha256(canonicalJson(dates("train"))),
  };
}
