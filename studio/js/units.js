// The unit the driver reads speeds in, by country: one rule for the panel, the labels and the dashboard. The port and what it
// sends stay in m/s.

import { countryData } from "./countries/index.js";

const miles = country => Boolean(countryData(country).units);
const SETTINGS = { half: "distance", crashKmh: "speed" };
const per = country => (miles(country) ? 3600 / countryData(country).units.speed[1] / 1000 : 3.6);   // the unit's number for 1 m/s

export const speedUnit = country => countryData(country).units?.speed[0] ?? "km/h";
export const speedNumber = (mps, country) => (Number.isFinite(mps) ? Math.round(mps * per(country)) : null);
export const speedText = (mps, country) => `${speedNumber(mps, country) ?? "—"} ${speedUnit(country)}`;

export const STEP = 5;
// One press of − or ＋ (`way` -1 or 1) from `mps`: five of the unit more or less, to a round five, stopping at the limit where it
// lies on the way.
export function stepSpeed(mps, way, country, limit_mps) {
  const k = per(country), from = mps * k, slack = 0.05;
  let to = STEP * Math.round(from / STEP + way);
  const limit = limit_mps * k;
  if (Number.isFinite(limit) && (limit - from) * way > slack && (to - limit) * way > slack) to = limit;
  return Math.max(0, to / k);
}

// A speed as a chart plots it, from the unit the data is written in ("m/s" or "km/h").
export const speedFactor = (unit, country) => per(country) / (unit === "km/h" ? 3.6 : 1);

// An experiment's results as the panel shows them: where miles are read, every speed (a statistic or a run's value) in mph.
// The files the lab writes keep their own units. Elsewhere the data is shown as written.
export function localResults(data, country) {
  if (!miles(country)) return data;
  const isSpeed = unit => unit === "m/s" || unit === "km/h";
  const scaled = (value, k) => (Number.isFinite(value) ? value * k : value);
  const stat = s => {
    if (!isSpeed(s?.unit)) return s;
    const k = speedFactor(s.unit, country), out = { ...s, unit: speedUnit(country) };
    for (const key of ["mean", "sd", "min", "max", "value"]) if (key in out) out[key] = scaled(out[key], k);
    if (Array.isArray(out.ci95)) out.ci95 = out.ci95.map(v => scaled(v, k));
    return out;
  };
  // The settings a run was made with that are a speed or a distance, in the units they were typed in.
  const settings = values => values && Object.fromEntries(Object.entries(values).map(([key, value]) => [key,
    SETTINGS[key] && Number.isFinite(value) ? toTyped(value, SETTINGS[key], country) : value]));
  const point = p => ({ ...p, ...(p.values && { values: settings(p.values) }),
    ...(p.metrics && { metrics: Object.fromEntries(Object.entries(p.metrics).map(([name, s]) => [name, stat(s)])) }) });
  const { summary, runs, series, experiment } = data;
  const names = experiment?.names && Object.fromEntries(Object.entries(experiment.names).map(([key, name]) => [key,
    SETTINGS[key] ? String(name).replace(METRIC[SETTINGS[key]][0], typedUnit(SETTINGS[key], country).unit) : name]));
  // The distribution chart's values are bare numbers in the unit of the metric asked for.
  const asked = series && summary?.points?.map(p => p.metrics?.[data.requestedMetric]).find(Boolean);
  const k = isSpeed(asked?.unit) ? speedFactor(asked.unit, country) : 1;
  return { ...data, ...(k !== 1 && { series: series.map(e => ({ ...e, values: e.values.map(v => scaled(v, k)) })) }), summary: summary && { ...summary, points: summary.points?.map(point),
    paired: summary.paired && { ...summary.paired, points: summary.paired.points?.map(point) } },
    ...(names && { experiment: { ...experiment, names } }),
    runs: runs && runs.map(run => ({ ...run, ...(run.parameters && { parameters: settings(run.parameters) }), ...(run.metrics && { metrics: run.metrics.map(stat) }) })) };
}

// A number somebody types: the unit of the scene's country, and how many stored units (km/h, or metres) make one of it.
const METRIC = { speed: ["km/h", 1], distance: ["公尺", 1] };
export function typedUnit(kind, country) {
  const [unit, per] = countryData(country).units?.[kind] ?? METRIC[kind];
  return { unit, per };
}
export function toTyped(stored, kind, country) {
  const { per } = typedUnit(kind, country);
  return per === 1 ? stored : Math.round(stored / per);
}
// whole: the stored value must be a whole number (the lab's integer options). Metric countries store what was typed.
// A half width and the like, read rather than typed: the same unit and rounding as the field it came from.
export const distanceText = (metres, country) => `${toTyped(metres, "distance", country)} ${typedUnit("distance", country).unit}`;
export function toStored(typed, kind, country, { whole = false } = {}) {
  const { per } = typedUnit(kind, country);
  if (per === 1) return typed;
  return whole ? Math.round(typed * per) : Math.round(typed * per * 1e4) / 1e4;
}
export function typedRange([min, max], kind, country, { whole = false } = {}) {
  const { per } = typedUnit(kind, country);
  if (per === 1) return [min, max];
  let low = Math.ceil(min / per), high = Math.floor(max / per);
  while (toStored(low, kind, country, { whole }) < min) low++;
  while (toStored(high, kind, country, { whole }) > max) high--;
  return [low, high];
}

// A distance read off the screen: metres, yards or feet by country; `places` decimals, else one below ten.
export function lengthText(metres, country, places = null) {
  const [unit, one] = countryData(country).units?.distance ?? METRIC.distance, value = metres / one;
  return `${value.toFixed(places ?? (Math.abs(value) < 10 ? 1 : 0))} ${unit}`;
}

// Length × width (× height), one unit at the end.
export const sizeText = (metres, country) => `${metres.map((value, i) => (i < metres.length - 1
  ? lengthText(value, country, 1).split(" ")[0] : lengthText(value, country, 1))).join(" × ").replace("公尺", "m").replace("英尺", "ft").replace("碼", "yd")}`;

// The measures inside an event's text (written by the sources in SI) as the scene's country reads them; downloads keep SI.
const decimals = number => number.split(".")[1]?.length ?? 0;
export function localMeasures(text, country) {
  if (!text) return text;
  return String(text)
    .replace(/Δv /g, "Impact delta-v ").replace(/法向閉合 /g, "Closing speed ")
    .replace(/(-?\d+(?:\.\d+)?) m\/s(?![²^\w])/g, (_, n) => {
      const value = Number(n) * per(country);
      return `${value.toFixed(Math.abs(value) < 10 ? 1 : 0)} ${speedUnit(country)}`;
    })
    .replace(/(?:(\d+(?:\.\d+)?)\/)?(-?\d+(?:\.\d+)?) m(?![\/\w²³^·*])/g, (_, first, n) => {
      const write = v => lengthText(Number(v), country, decimals(v));
      return first === undefined ? write(n) : `${write(first).split(" ")[0]}/${write(n)}`;
    })
    .replace(/(\d+(?:\.\d+)?) cm(?![\/\w²³])/g, (_, n) => (countryData(country).units?.inches ? `${(Number(n) / 2.54).toFixed(1)} in` : `${n} cm`));
}
